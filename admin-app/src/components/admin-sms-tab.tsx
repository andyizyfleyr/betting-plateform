import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  AlertTriangle,
  BatteryMedium,
  Inbox,
  Phone,
  RefreshCw,
  ShieldCheck,
  ShieldX,
  Smartphone,
} from "lucide-react-native";
import { api } from "@/lib/api";
import type {
  AdminSmsInboxItem,
  AdminSmsOverviewResponse,
  AdminSmsPayment,
} from "@/lib/admin-types";
import { useApp } from "@/context/app-context";
import { AdminPushCard } from "@/components/admin-push-card";
import { AdminSmsRelayCard } from "@/components/admin-sms-relay-card";
import { formatPlacedAt } from "@/lib/format";
import { COLORS } from "@/theme/tokens";

/**
 * Onglet « Paiement SMS » de l'app admin — miroir mobile de
 * `src/components/admin/sms-payments-tab.tsx` (web) : état du canal, téléphone
 * marchand, demandes de paiement (validation / rejet motivé) et boîte de
 * réception des SMS (y compris les SMS non reconnus).
 */

type Tone = "pending" | "ok" | "bad" | "muted" | "info";

const STATUS_LABEL: Record<string, { label: string; tone: Tone }> = {
  awaiting_transfer: { label: "En attente de transfert", tone: "pending" },
  submitted: { label: "Réf. transmise", tone: "pending" },
  validated: { label: "Validé", tone: "ok" },
  rejected: { label: "Rejeté", tone: "bad" },
  expired: { label: "Expiré", tone: "muted" },
};

/** Nombre de SMS analysés affichés directement dans la carte. */
const SMS_PREVIEW_COUNT = 5;

const MATCH_RESULT_LABEL: Record<string, string> = {
  matched: "Rapproché",
  none: "Sans paiement associé",
  ambiguous: "Ambigu",
  expired: "Expiré",
  already: "Déjà traité",
};

function numberFr(value: number): string {
  return String(Math.round(Number.isFinite(value) ? value : 0)).replace(
    /\B(?=(\d{3})+(?!\d))/g,
    " "
  );
}

function minutesSince(iso: string | null): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((Date.now() - t) / 60_000));
}

function Pill({ label, tone }: { label: string; tone: Tone }) {
  const palette = {
    pending: { bg: COLORS.amberSoft, border: COLORS.amberBorder, fg: COLORS.amber },
    ok: { bg: COLORS.winSoft, border: COLORS.winBorder, fg: COLORS.win },
    bad: { bg: COLORS.redSoft, border: COLORS.redBorder, fg: COLORS.betclicRed },
    muted: { bg: COLORS.elev, border: COLORS.edge, fg: COLORS.dim },
    info: { bg: COLORS.elev, border: COLORS.edge, fg: COLORS.ink },
  }[tone];
  return (
    <View style={[styles.pill, { backgroundColor: palette.bg, borderColor: palette.border }]}>
      <Text style={[styles.pillText, { color: palette.fg }]}>{label}</Text>
    </View>
  );
}

function Card({
  title,
  right,
  hint,
  children,
}: {
  title: string;
  right?: React.ReactNode;
  hint?: string;
  children?: React.ReactNode;
}) {
  return (
    <View style={styles.card}>
      <View style={styles.cardHead}>
        <Text style={styles.cardTitle}>{title}</Text>
        {right}
      </View>
      {hint ? <Text style={styles.cardHint}>{hint}</Text> : null}
      {children}
    </View>
  );
}

function Kpi({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "ok" | "warn";
}) {
  return (
    <View style={styles.kpi}>
      <Text style={styles.kpiLabel}>{label}</Text>
      <Text
        style={[
          styles.kpiValue,
          tone === "ok" ? { color: COLORS.win } : null,
          tone === "warn" ? { color: COLORS.amber } : null,
        ]}
      >
        {value}
      </Text>
    </View>
  );
}

function SmsRow({ sms }: { sms: AdminSmsInboxItem }) {
  const match =
    sms.matchResult != null
      ? MATCH_RESULT_LABEL[sms.matchResult] ?? sms.matchResult
      : null;
  return (
    <View style={styles.smsCard}>
      <View style={styles.paymentHead}>
        <Text style={styles.rowTitle}>{sms.sender}</Text>
        <Pill label="Analysé" tone="ok" />
      </View>
      <Text style={styles.smsBody}>{sms.body}</Text>
      <Text style={styles.rowMeta}>
        {formatPlacedAt(sms.receivedAt)}
        {sms.parsedAmount != null ? ` · ${numberFr(sms.parsedAmount)} F` : ""}
        {sms.parsedTxnRef ? ` · réf. ${sms.parsedTxnRef}` : ""}
        {match ? ` · ${match}` : ""}
      </Text>
    </View>
  );
}

export function AdminSmsTab() {
  const { toast } = useApp();
  const [data, setData] = useState<AdminSmsOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [review, setReview] = useState<{
    payment: AdminSmsPayment;
    kind: "validate" | "reject";
    note: string;
  } | null>(null);
  const [showAllSms, setShowAllSms] = useState(false);

  const load = useCallback(async (mode: "init" | "refresh") => {
    if (mode === "init") setLoading(true);
    try {
      const next = await api.admin.smsOverview();
      setData(next);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Chargement impossible");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load("init");
  }, [load]);

  const runAction = useCallback(
    async (payment: AdminSmsPayment, kind: "validate" | "reject", note: string) => {
      const trimmed = note.trim();
      if (trimmed.length < 3) {
        toast({ kind: "error", title: "Motif requis (3 caractères minimum)" });
        return;
      }
      setBusyId(payment.id);
      try {
        await api.admin.smsAction({
          action: kind,
          paymentId: payment.id,
          note: trimmed,
        });
        toast({
          kind: "success",
          title: kind === "validate" ? "Paiement validé" : "Paiement rejeté",
          description: payment.ref,
        });
        setReview(null);
        await load("refresh");
      } catch (err) {
        toast({
          kind: "error",
          title: "Action impossible",
          description: err instanceof Error ? err.message : undefined,
        });
      } finally {
        setBusyId(null);
      }
    },
    [load, toast]
  );

  // On n'affiche que les SMS réellement analysés par le moteur de parsing.
  const analysedSms = useMemo(
    () => (data?.inbox ?? []).filter((row) => row.parseStatus === "parsed"),
    [data?.inbox]
  );

  const payments = data?.payments ?? [];
  const pending = payments.filter(
    (p) => p.status === "awaiting_transfer" || p.status === "submitted"
  );
  const history = payments.filter(
    (p) => p.status !== "awaiting_transfer" && p.status !== "submitted"
  );

  if (loading && !data) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={COLORS.betclicRed} />
        <Text style={styles.centerText}>Chargement du canal SMS…</Text>
      </View>
    );
  }

  const device = data?.device ?? null;
  const offline = device ? !device.online : false;

  return (
    <View style={styles.content}>
      {error ? (
        <View style={styles.errorCard}>
          <AlertTriangle size={15} color={COLORS.betclicRed} strokeWidth={2.2} />
          <Text style={styles.errorText}>{error}</Text>
          <Pressable onPress={() => void load("init")} style={styles.miniBtn}>
            <Text style={styles.miniBtnText}>Réessayer</Text>
          </Pressable>
        </View>
      ) : null}

      {/* 1 — État du canal */}
      <Card
        title="Canal SMS"
        right={
          <Pill
            label={data?.config.gatewayConfigured ? "Armé" : "Non armé"}
            tone={data?.config.gatewayConfigured ? "ok" : "pending"}
          />
        }
        hint={
          data?.config.gatewayConfigured
            ? `Validation automatique · fenêtre ${(data?.config.windowMinutes ?? 43200) >= 1440 ? `${Math.round((data?.config.windowMinutes ?? 43200) / 1440)} j` : `${data?.config.windowMinutes ?? 30} min`} · ${data?.config.maxOpenPerUser ?? 3} demandes ouvertes max · ${data?.config.maxSubmitsPerHour ?? 6} envois/h`
            : "SMS_GATEWAY_SECRET absent côté serveur : validation manuelle uniquement"
        }
      >
        <View style={styles.stack}>
          {(data?.config.accounts ?? []).map((account) => (
            <View key={`${account.operator}-${account.number}`} style={styles.row}>
              <View style={styles.rowIcon}>
                <Phone size={13} color={COLORS.ink} strokeWidth={2.2} />
              </View>
              <View style={styles.rowBody}>
                <Text style={styles.rowTitle}>{account.label}</Text>
                <Text style={styles.rowMeta}>
                  {account.number} · {account.ussd}
                </Text>
              </View>
            </View>
          ))}
          {(data?.config.accounts ?? []).length === 0 ? (
            <Text style={styles.muted}>Aucun numéro marchand configuré.</Text>
          ) : null}
          <View style={styles.kpiRow}>
            <Kpi
              label="Crédits aujourd'hui"
              value={numberFr(data?.stats.todayCredited ?? 0)}
              tone="ok"
            />
            <Kpi
              label="Montant local"
              value={numberFr(data?.stats.todayAmountLocal ?? 0)}
            />
          </View>
          <View style={styles.kpiRow}>
            <Kpi label="En attente" value={numberFr(data?.stats.pending ?? 0)} tone="warn" />
            <Kpi
              label="SMS analysés"
              value={numberFr(analysedSms.length)}
              tone="ok"
            />
          </View>
        </View>
      </Card>

      {/* 2 — Téléphone marchand */}
      <Card
        title="Téléphone marchand"
        right={
          <Pill
            label={device ? (offline ? "Hors ligne" : "En ligne") : "Aucun appareil"}
            tone={device ? (offline ? "bad" : "ok") : "muted"}
          />
        }
        hint={device ? device.deviceId : "Aucun heartbeat reçu pour le moment."}
      >
        {device ? (
          <View style={styles.stack}>
            <View style={styles.kpiRow}>
              <Kpi
                label="Dernier contact"
                value={
                  minutesSince(device.lastSeenAt) != null
                    ? `il y a ${minutesSince(device.lastSeenAt)} min`
                    : "—"
                }
                tone={offline ? "warn" : "ok"}
              />
              <Kpi
                label="Dernier SMS"
                value={
                  minutesSince(device.lastSmsAt) != null
                    ? `il y a ${minutesSince(device.lastSmsAt)} min`
                    : "—"
                }
              />
            </View>
            <View style={styles.kpiRow}>
              <Kpi label="SMS traités" value={numberFr(device.smsCount)} />
              <Kpi label="File locale" value={numberFr(device.pendingCount)} />
            </View>
            <View style={styles.inlineMeta}>
              <Smartphone size={12} color={COLORS.dim} strokeWidth={2.2} />
              <Text style={styles.muted}>
                {device.label ?? "Téléphone gateway"} · v{device.appVersion ?? "?"}
              </Text>
              <BatteryMedium size={13} color={COLORS.dim} strokeWidth={2.2} />
              <Text style={styles.muted}>
                {device.batteryLevel != null ? `${device.batteryLevel} %` : "batterie ?"}
              </Text>
            </View>
            {offline ? (
              <View style={styles.warnCard}>
                <AlertTriangle size={14} color={COLORS.amber} strokeWidth={2.2} />
                <Text style={styles.warnText}>
                  Aucun heartbeat depuis{" "}
                  {device.minutesOffline != null ? `${device.minutesOffline} min` : "plus de 5 min"} :
                  les paiements ne seront pas validés automatiquement. Vérifiez que
                  l'app gateway est ouverte et connectée.
                </Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </Card>

      {/* 2 bis — Relais SMS intégré à cette application */}
      <AdminSmsRelayCard />

      {/* 3 — Demandes en attente */}
      <Card
        title="Demandes à traiter"
        right={<Pill label={String(pending.length)} tone="info" />}
        hint="Validez ou rejetez avec un motif : la raison est conservée dans le dossier du paiement."
      >
        <View style={styles.stack}>
          {pending.length === 0 ? (
            <Text style={styles.muted}>Aucune demande ouverte.</Text>
          ) : null}
          {pending.map((payment) => {
            const status = STATUS_LABEL[payment.status] ?? {
              label: payment.status,
              tone: "info" as Tone,
            };
            const inReview = review?.payment.id === payment.id;
            return (
              <View key={payment.id} style={styles.paymentCard}>
                <View style={styles.paymentHead}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.rowTitle}>
                      {numberFr(payment.amountLocal)} · {payment.operator}
                    </Text>
                    <Text style={styles.rowMeta}>
                      {payment.ref} · {payment.user}
                    </Text>
                  </View>
                  <Pill label={status.label} tone={status.tone} />
                </View>
                <Text style={styles.rowMeta}>
                  Créée {formatPlacedAt(payment.createdAt)} · {payment.attempts} tentative(s)
                  {payment.clientTxnRef ? ` · réf. ${payment.clientTxnRef}` : ""}
                </Text>
                {payment.failReason ? (
                  <Text style={styles.rowError}>{payment.failReason}</Text>
                ) : null}

                {inReview ? (
                  <View style={styles.reviewBox}>
                    <Text style={styles.reviewLabel}>
                      Motif {review.kind === "validate" ? "de validation" : "de rejet"}
                    </Text>
                    <TextInput
                      value={review.note}
                      onChangeText={(note) => setReview({ ...review, note })}
                      placeholder="Ex. : SMS Moov Ref 0325… confirmé, montant exact"
                      placeholderTextColor={COLORS.dim}
                      multiline
                      style={styles.reviewInput}
                    />
                    <View style={styles.reviewActions}>
                      <Pressable
                        onPress={() => setReview(null)}
                        style={[styles.btn, styles.btnGhost]}
                      >
                        <Text style={styles.btnGhostText}>Annuler</Text>
                      </Pressable>
                      <Pressable
                        disabled={busyId === payment.id}
                        onPress={() => void runAction(payment, review.kind, review.note)}
                        style={[
                          styles.btn,
                          review.kind === "validate" ? styles.btnOk : styles.btnBad,
                          busyId === payment.id && { opacity: 0.6 },
                        ]}
                      >
                        {busyId === payment.id ? (
                          <ActivityIndicator size="small" color="#fff" />
                        ) : (
                          <Text style={styles.btnText}>
                            {review.kind === "validate" ? "Valider" : "Rejeter"}
                          </Text>
                        )}
                      </Pressable>
                    </View>
                  </View>
                ) : (
                  <View style={styles.reviewActions}>
                    <Pressable
                      onPress={() => setReview({ payment, kind: "validate", note: "" })}
                      style={[styles.btn, styles.btnOk]}
                    >
                      <Text style={styles.btnText}>Valider</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => setReview({ payment, kind: "reject", note: "" })}
                      style={[styles.btn, styles.btnBad]}
                    >
                      <Text style={styles.btnText}>Rejeter</Text>
                    </Pressable>
                  </View>
                )}
              </View>
            );
          })}
        </View>
      </Card>

      {/* 4 — Historique */}
      <Card
        title="Historique récent"
        right={<Pill label={String(history.length)} tone="muted" />}
      >
        <View style={styles.stack}>
          {history.length === 0 ? <Text style={styles.muted}>Aucun paiement clôturé.</Text> : null}
          {history.map((payment) => {
            const status = STATUS_LABEL[payment.status] ?? {
              label: payment.status,
              tone: "info" as Tone,
            };
            return (
              <View key={payment.id} style={styles.row}>
                <View style={styles.rowBody}>
                  <Text style={styles.rowTitle}>
                    {numberFr(payment.amountLocal)} · {payment.user}
                  </Text>
                  <Text style={styles.rowMeta}>
                    {payment.ref} · {payment.operator} · {formatPlacedAt(payment.createdAt)}
                  </Text>
                  {payment.reviewNote ? (
                    <Text style={styles.rowMeta}>Motif : {payment.reviewNote}</Text>
                  ) : null}
                </View>
                <Pill label={status.label} tone={status.tone} />
              </View>
            );
          })}
        </View>
      </Card>

      {/* 5 — Boîte SMS : uniquement les SMS analysés */}
      <Card
        title="Boîte SMS reçus"
        right={
          <Pill
            label={`${numberFr(analysedSms.length)} analysé${analysedSms.length > 1 ? "s" : ""}`}
            tone={analysedSms.length > 0 ? "ok" : "muted"}
          />
        }
        hint={
          analysedSms.length > SMS_PREVIEW_COUNT
            ? `${SMS_PREVIEW_COUNT} derniers SMS analysés sur ${numberFr(analysedSms.length)}`
            : "SMS analysés par le moteur de parsing"
        }
      >
        <View style={styles.stack}>
          {analysedSms.length === 0 ? (
            <Text style={styles.muted}>Aucun SMS analysé pour le moment.</Text>
          ) : null}
          {analysedSms.slice(0, SMS_PREVIEW_COUNT).map((sms) => (
            <SmsRow key={sms.id} sms={sms} />
          ))}
        </View>
        {analysedSms.length > SMS_PREVIEW_COUNT ? (
          <Pressable
            onPress={() => setShowAllSms(true)}
            style={[styles.btn, styles.btnGhost]}
          >
            <Inbox size={13} color={COLORS.ink} strokeWidth={2.2} />
            <Text style={styles.btnGhostText}>Voir tout</Text>
          </Pressable>
        ) : null}
        <Pressable onPress={() => void load("refresh")} style={[styles.btn, styles.btnGhost]}>
          <RefreshCw size={13} color={COLORS.ink} strokeWidth={2.2} />
          <Text style={styles.btnGhostText}>Actualiser le canal</Text>
        </Pressable>
      </Card>

      {/* 6 — Alertes push administrateur */}
      <AdminPushCard />

      {/* Bottom sheet : liste complète des SMS analysés */}
      <Modal
        visible={showAllSms}
        transparent
        animationType="slide"
        onRequestClose={() => setShowAllSms(false)}
      >
        <View style={styles.sheetOverlay}>
          <Pressable
            style={styles.sheetBackdrop}
            onPress={() => setShowAllSms(false)}
          />
          <View style={styles.sheet}>
            <View style={styles.sheetHead}>
              <View style={styles.grabber} />
              <View style={styles.sheetTitleRow}>
                <Text style={styles.sheetTitle}>SMS analysés</Text>
                <View style={styles.sheetHeadActions}>
                  <Pill label={numberFr(analysedSms.length)} tone="muted" />
                  <Pressable
                    onPress={() => setShowAllSms(false)}
                    style={styles.sheetClose}
                    hitSlop={10}
                  >
                    <Text style={styles.sheetCloseText}>Fermer</Text>
                  </Pressable>
                </View>
              </View>
            </View>
            <ScrollView
              contentContainerStyle={styles.sheetBody}
              showsVerticalScrollIndicator
            >
              {analysedSms.map((sms) => (
                <SmsRow key={sms.id} sms={sms} />
              ))}
              {analysedSms.length === 0 ? (
                <Text style={styles.muted}>Aucun SMS analysé.</Text>
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.deep },
  content: { padding: 12, gap: 12, paddingBottom: 36 },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    backgroundColor: COLORS.deep,
  },
  centerText: { color: COLORS.dim, fontSize: 12 },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.edge,
    padding: 12,
    gap: 8,
  },
  cardHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  cardTitle: { color: COLORS.ink, fontSize: 13, fontWeight: "700", flexShrink: 1 },
  cardHeadLeft: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
  cardHint: { color: COLORS.dim, fontSize: 10.5, lineHeight: 15 },
  stack: { gap: 8, marginTop: 2 },
  kpiRow: { flexDirection: "row", gap: 8 },
  kpi: {
    flex: 1,
    backgroundColor: COLORS.elev,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 2,
  },
  kpiLabel: { color: COLORS.dim, fontSize: 9.5, textTransform: "uppercase", letterSpacing: 0.3 },
  kpiValue: { color: COLORS.ink, fontSize: 15, fontWeight: "700" },
  row: { flexDirection: "row", alignItems: "center", gap: 9 },
  rowBody: { flex: 1, gap: 2 },
  rowIcon: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: COLORS.elev,
    alignItems: "center",
    justifyContent: "center",
  },
  rowTitle: { color: COLORS.ink, fontSize: 12.5, fontWeight: "600" },
  rowMeta: { color: COLORS.dim, fontSize: 10.5, lineHeight: 14 },
  rowError: { color: COLORS.betclicRed, fontSize: 10.5 },
  muted: { color: COLORS.dim, fontSize: 11 },
  inlineMeta: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  pill: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  pillText: { fontSize: 9.5, fontWeight: "600" },
  warnCard: {
    flexDirection: "row",
    gap: 7,
    alignItems: "flex-start",
    backgroundColor: COLORS.amberSoft,
    borderWidth: 1,
    borderColor: COLORS.amberBorder,
    borderRadius: 10,
    padding: 9,
  },
  warnText: { flex: 1, color: COLORS.amber, fontSize: 10.5, lineHeight: 15 },
  errorCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: COLORS.redSoft,
    borderWidth: 1,
    borderColor: COLORS.redBorder,
    borderRadius: 12,
    padding: 10,
  },
  errorText: { flex: 1, color: COLORS.betclicRed, fontSize: 11 },
  miniBtn: {
    backgroundColor: COLORS.betclicRed,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  miniBtnText: { color: "#fff", fontSize: 10, fontWeight: "600" },
  paymentCard: {
    borderWidth: 1,
    borderColor: COLORS.edgeSoft,
    borderRadius: 12,
    padding: 10,
    gap: 6,
    backgroundColor: COLORS.surface,
  },
  paymentHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  reviewBox: { gap: 6, marginTop: 4 },
  reviewLabel: { color: COLORS.ink, fontSize: 11, fontWeight: "600" },
  reviewInput: {
    borderWidth: 1,
    borderColor: COLORS.edge,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    minHeight: 62,
    color: COLORS.ink,
    fontSize: 11.5,
    textAlignVertical: "top",
    backgroundColor: COLORS.elev,
  },
  reviewActions: { flexDirection: "row", gap: 8, marginTop: 2 },
  btn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: 12,
  },
  btnOk: { backgroundColor: COLORS.win },
  btnBad: { backgroundColor: COLORS.betclicRed },
  btnGhost: { backgroundColor: COLORS.elev, borderWidth: 1, borderColor: COLORS.edge },
  btnText: { color: "#fff", fontSize: 11.5, fontWeight: "600" },
  btnGhostText: { color: COLORS.ink, fontSize: 11.5, fontWeight: "600" },
  smsCard: {
    borderWidth: 1,
    borderColor: COLORS.edgeSoft,
    borderRadius: 12,
    padding: 10,
    gap: 4,
  },
  smsBody: { color: COLORS.mist, fontSize: 11, lineHeight: 15 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: COLORS.elev,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  chipActive: { backgroundColor: COLORS.ink, borderColor: COLORS.ink },
  sheetOverlay: { flex: 1, justifyContent: "flex-end" },
  sheetBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.5)",
  },
  sheet: {
    maxHeight: "85%",
    backgroundColor: COLORS.surface,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    borderColor: COLORS.edge,
    overflow: "hidden",
  },
  sheetHead: {
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.edge,
  },
  grabber: {
    width: 40,
    height: 4,
    borderRadius: 999,
    backgroundColor: COLORS.edge,
    alignSelf: "center",
  },
  sheetTitleRow: {
    marginTop: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  sheetTitle: { color: COLORS.ink, fontSize: 14, fontWeight: "700" },
  sheetHeadActions: { flexDirection: "row", alignItems: "center", gap: 8 },
  sheetClose: {
    height: 26,
    borderRadius: 999,
    paddingHorizontal: 11,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.elev,
    borderWidth: 1,
    borderColor: COLORS.edge,
  },
  sheetCloseText: { color: COLORS.ink, fontSize: 10.5, fontWeight: "600" },
  sheetBody: { padding: 12, gap: 8, paddingBottom: 40 },
  chipText: { color: COLORS.dim, fontSize: 9.5, fontWeight: "600" },
});
