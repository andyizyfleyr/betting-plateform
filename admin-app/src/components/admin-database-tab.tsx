import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  AlertTriangle,
  Archive,
  Database,
  HardDrive,
  RefreshCw,
  Trash2,
  Wifi,
} from "lucide-react-native";
import { api } from "@/lib/api";
import type { AdminDbOverviewResponse, AdminDbTable } from "@/lib/admin-types";
import { useApp } from "@/context/app-context";
import { COLORS } from "@/theme/tokens";

/**
 * Onglet « Base de données » de l'app admin — miroir mobile de
 * `src/components/admin/database-tab.tsx` (web) : état de la base active,
 * compteur d'egress (5 Go/mois sur Neon Free), archivage R2 et purge ciblée.
 *
 * Restent côté web (jamais exposés ici) : changement d'URL de base et
 * transfert entre deux bases.
 */

function bytesFr(value: number): string {
  const n = Number.isFinite(value) ? Math.max(0, value) : 0;
  if (n < 1024) return `${Math.round(n)} o`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} Ko`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} Mo`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} Go`;
}

function numberFr(value: number): string {
  return String(Math.round(Number.isFinite(value) ? value : 0)).replace(
    /\B(?=(\d{3})+(?!\d))/g,
    " "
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

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.kpi}>
      <Text style={styles.kpiLabel}>{label}</Text>
      <Text style={styles.kpiValue}>{value}</Text>
    </View>
  );
}

const MONTHLY_BUDGET_BYTES = 5 * 1024 * 1024 * 1024; // 5 Go — Neon Free / projet / mois

export function AdminDatabaseTab() {
  const { toast } = useApp();
  const [data, setData] = useState<AdminDbOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<AdminDbTable | null>(null);
  const [purgeConfirm, setPurgeConfirm] = useState("");
  const [historyDays, setHistoryDays] = useState("365");
  const [showHistory, setShowHistory] = useState(false);

  const load = useCallback(async (mode: "init" | "refresh") => {
    if (mode === "init") setLoading(true);
    try {
      const next = await api.admin.databaseOverview();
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
    async (key: string, body: Record<string, unknown>, success: string) => {
      setBusy(key);
      try {
        await api.admin.databaseAction(body);
        toast({ kind: "success", title: success });
        setPurgeTarget(null);
        setPurgeConfirm("");
        setShowHistory(false);
        await load("refresh");
      } catch (err) {
        toast({
          kind: "error",
          title: "Action impossible",
          description: err instanceof Error ? err.message : undefined,
        });
      } finally {
        setBusy(null);
      }
    },
    [load, toast]
  );

  if (loading && !data) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={COLORS.betclicRed} />
        <Text style={styles.centerText}>Chargement de la base…</Text>
      </View>
    );
  }

  const egress = data?.egress;
  const monthly = egress?.monthlyEstimateBytes ?? 0;
  const share = Math.min(100, (monthly / MONTHLY_BUDGET_BYTES) * 100);
  const archive = data?.archive ?? null;
  const tables = [...(data?.tables ?? [])].sort((a, b) => b.sizeBytes - a.sizeBytes);
  const purgeable = new Set(data?.purgeable ?? []);
  const topRoutes = [...(egress?.routes ?? [])].sort((a, b) => b.bytes - a.bytes).slice(0, 5);

  return (
    <View style={styles.content}>
      <View style={styles.topRow}>
        <Text style={styles.topRowText}>Base, egress et archivage</Text>
        <Pressable onPress={() => void load("refresh")} style={styles.miniBtn}>
          <Text style={styles.miniBtnText}>Actualiser</Text>
        </Pressable>
      </View>

      {error ? (
        <View style={styles.errorCard}>
          <AlertTriangle size={15} color={COLORS.betclicRed} strokeWidth={2.2} />
          <Text style={styles.errorText}>{error}</Text>
          <Pressable onPress={() => void load("init")} style={styles.miniBtn}>
            <Text style={styles.miniBtnText}>Réessayer</Text>
          </Pressable>
        </View>
      ) : null}

      {/* 1 — Base active */}
      <Card
        title="Base active"
        right={
          <View style={styles.badge}>
            <Database size={11} color={COLORS.dim} strokeWidth={2.2} />
            <Text style={styles.badgeText}>{data?.activeEnvKey ?? "DATABASE_URL"}</Text>
          </View>
        }
        hint={`${data?.host ?? "—"} · ${data?.serverVersion ?? ""}${
          data?.usesPooler ? " · pooler" : ""
        }`}
      >
        <View style={styles.kpiRow}>
          <Kpi label="Taille" value={bytesFr(data?.sizeBytes ?? 0)} />
          <Kpi label="Tables" value={numberFr(tables.length)} />
        </View>
        <View style={styles.kpiRow}>
          <Kpi label="Lignes estimées" value={numberFr(tables.reduce((s, t) => s + t.rows, 0))} />
          <Kpi label="Schéma" value={data?.database ?? "—"} />
        </View>
      </Card>

      {/* 2 — Egress */}
      <Card
        title="Transfert réseau (egress)"
        right={
          <View style={styles.badge}>
            <Wifi size={11} color={COLORS.dim} strokeWidth={2.2} />
            <Text style={styles.badgeText}>Neon Free · 5 Go/mois</Text>
          </View>
        }
        hint="Estimation mémoire des octets lus en base (aucune requête SQL pour l'afficher)."
      >
        <View style={styles.kpiRow}>
          <Kpi label="Depuis le démarrage" value={bytesFr(egress?.totalBytes ?? 0)} />
          <Kpi label="Estimation mensuelle" value={bytesFr(monthly)} />
        </View>
        <View style={styles.gaugeTrack}>
          <View
            style={[
              styles.gaugeFill,
              {
                width: `${Math.max(2, share)}%`,
                backgroundColor: share > 80 ? COLORS.betclicRed : COLORS.emerald,
              },
            ]}
          />
        </View>
        <Text style={styles.cardHint}>
          {share.toFixed(2)} % du plafond mensuel · {numberFr(egress?.totalQueries ?? 0)} requêtes ·{" "}
          {bytesFr(egress?.bytesPerHour ?? 0)}/h
        </Text>
        {topRoutes.length > 0 ? (
          <View style={styles.stack}>
            <Text style={styles.subTitle}>Routes les plus consommatrices (fenêtre courante)</Text>
            {topRoutes.map((route) => (
              <View key={route.route} style={styles.row}>
                <Text style={styles.rowBodyText} numberOfLines={1}>
                  {route.route}
                </Text>
                <Text style={styles.rowValue}>{bytesFr(route.bytes)}</Text>
              </View>
            ))}
          </View>
        ) : null}
        <Pressable
          disabled={busy === "egress"}
          onPress={() => void runAction("egress", { action: "reset-egress" }, "Compteur remis à zéro")}
          style={[styles.btn, styles.btnGhost, busy === "egress" && { opacity: 0.6 }]}
        >
          <RefreshCw size={13} color={COLORS.ink} strokeWidth={2.2} />
          <Text style={styles.btnGhostText}>Réinitialiser le compteur</Text>
        </Pressable>
      </Card>

      {/* 3 — Archivage R2 */}
      <Card
        title="Archivage R2"
        right={
          <View style={styles.badge}>
            <Archive size={11} color={COLORS.dim} strokeWidth={2.2} />
            <Text style={styles.badgeText}>quotidien 03:15</Text>
          </View>
        }
        hint={
          archive
            ? `Dernier passage ${archive.at} · ${archive.trigger ?? "manuel"} · ${
                archive.ok ? "OK" : `échec${archive.reason ? ` (${archive.reason})` : ""}`
              } · ${numberFr(archive.totalDeleted)} ligne(s) supprimée(s) après archivage · rétention ${archive.retentionDays} j`
            : "Aucun passage d'archivage enregistré."
        }
      >
        <Pressable
          disabled={busy === "archive"}
          onPress={() => void runAction("archive", { action: "archive-now" }, "Archivage lancé")}
          style={[styles.btn, styles.btnOk, busy === "archive" && { opacity: 0.6 }]}
        >
          {busy === "archive" ? (
            <ActivityIndicator size="small" color="#fff" />
          ) : (
            <Text style={styles.btnText}>Archiver maintenant</Text>
          )}
        </Pressable>
      </Card>

      {/* 4 — Tables */}
      <Card
        title="Tables"
        right={<Text style={styles.badgeText}>{numberFr(tables.length)}</Text>}
        hint="Seules les tables historiques listées comme purgeables acceptent une purge manuelle."
      >
        <View style={styles.stack}>
          {tables.map((table) => (
            <View key={table.name} style={styles.tableRow}>
              <View style={styles.rowIcon}>
                <HardDrive size={12} color={COLORS.ink} strokeWidth={2.2} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowBodyText}>{table.name}</Text>
                <Text style={styles.rowMeta}>
                  {numberFr(table.rows)} ligne(s) · {bytesFr(table.sizeBytes)} ·{" "}
                  {table.columns.length} colonne(s)
                </Text>
                {purgeTarget?.name === table.name ? (
                  <View style={styles.purgeBox}>
                    <Text style={styles.reviewLabel}>
                      Saisissez « {table.name} » pour confirmer la purge complète
                    </Text>
                    <TextInput
                      value={purgeConfirm}
                      onChangeText={setPurgeConfirm}
                      placeholder={table.name}
                      placeholderTextColor={COLORS.dim}
                      autoCapitalize="none"
                      style={styles.input}
                    />
                    <View style={styles.reviewActions}>
                      <Pressable
                        onPress={() => {
                          setPurgeTarget(null);
                          setPurgeConfirm("");
                        }}
                        style={[styles.btn, styles.btnGhost]}
                      >
                        <Text style={styles.btnGhostText}>Annuler</Text>
                      </Pressable>
                      <Pressable
                        disabled={purgeConfirm.trim() !== table.name || busy === "purge-table"}
                        onPress={() =>
                          void runAction(
                            "purge-table",
                            { action: "purge-table", table: table.name, confirm: purgeConfirm.trim() },
                            `Table ${table.name} purgée`
                          )
                        }
                        style={[
                          styles.btn,
                          styles.btnBad,
                          (purgeConfirm.trim() !== table.name || busy === "purge-table") && {
                            opacity: 0.5,
                          },
                        ]}
                      >
                        <Text style={styles.btnText}>Purger</Text>
                      </Pressable>
                    </View>
                  </View>
                ) : null}
              </View>
              {purgeable.has(table.name) && purgeTarget?.name !== table.name ? (
                <Pressable
                  onPress={() => {
                    setPurgeTarget(table);
                    setPurgeConfirm("");
                  }}
                  style={styles.iconBtn}
                >
                  <Trash2 size={13} color={COLORS.betclicRed} strokeWidth={2.2} />
                </Pressable>
              ) : null}
            </View>
          ))}
        </View>
      </Card>

      {/* 5 — Purge d'historique */}
      <Card
        title="Purge d'historique"
        hint="Supprime définitivement les lignes historiques plus anciennes que le nombre de jours choisi (archivage R2 préalable recommandé)."
      >
        {showHistory ? (
          <View style={styles.stack}>
            <Text style={styles.reviewLabel}>Conserver les N derniers jours</Text>
            <TextInput
              value={historyDays}
              onChangeText={setHistoryDays}
              keyboardType="number-pad"
              style={styles.input}
              placeholder="365"
              placeholderTextColor={COLORS.dim}
            />
            <View style={styles.reviewActions}>
              <Pressable onPress={() => setShowHistory(false)} style={[styles.btn, styles.btnGhost]}>
                <Text style={styles.btnGhostText}>Annuler</Text>
              </Pressable>
              <Pressable
                disabled={busy === "purge-history"}
                onPress={() => {
                  const days = Number(historyDays);
                  if (!Number.isFinite(days) || days <= 0) {
                    toast({ kind: "error", title: "Nombre de jours invalide" });
                    return;
                  }
                  void runAction(
                    "purge-history",
                    { action: "purge-history-all", days },
                    "Purge d'historique effectuée"
                  );
                }}
                style={[styles.btn, styles.btnBad, busy === "purge-history" && { opacity: 0.6 }]}
              >
                <Text style={styles.btnText}>Purger</Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <Pressable onPress={() => setShowHistory(true)} style={[styles.btn, styles.btnGhost]}>
            <Trash2 size={13} color={COLORS.ink} strokeWidth={2.2} />
            <Text style={styles.btnGhostText}>Purger l'historique…</Text>
          </Pressable>
        )}
      </Card>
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
  cardHint: { color: COLORS.dim, fontSize: 10.5, lineHeight: 15 },
  stack: { gap: 8, marginTop: 2 },
  subTitle: { color: COLORS.ink, fontSize: 11, fontWeight: "600" },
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
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: COLORS.elev,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  badgeText: { color: COLORS.dim, fontSize: 9.5, fontWeight: "600" },
  gaugeTrack: {
    height: 7,
    borderRadius: 999,
    backgroundColor: COLORS.elev,
    overflow: "hidden",
  },
  gaugeFill: { height: "100%", borderRadius: 999 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  rowBodyText: { flex: 1, color: COLORS.ink, fontSize: 11.5, fontWeight: "500" },
  rowValue: { color: COLORS.dim, fontSize: 10.5 },
  rowMeta: { color: COLORS.dim, fontSize: 10, lineHeight: 14 },
  tableRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  rowIcon: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: COLORS.elev,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  iconBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: COLORS.redSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  purgeBox: { gap: 6, marginTop: 6 },
  reviewLabel: { color: COLORS.ink, fontSize: 10.5, fontWeight: "600" },
  reviewActions: { flexDirection: "row", gap: 8, marginTop: 2 },
  input: {
    borderWidth: 1,
    borderColor: COLORS.edge,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    color: COLORS.ink,
    fontSize: 11.5,
    backgroundColor: COLORS.elev,
  },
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
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  topRowText: { color: COLORS.dim, fontSize: 10.5 },
  btn: {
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
});
