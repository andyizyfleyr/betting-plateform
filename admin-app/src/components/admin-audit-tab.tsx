import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { AlertTriangle, History, RefreshCw, Search, UserCog } from "lucide-react-native";
import { COLORS } from "@/theme/tokens";
import { api } from "@/lib/api";

/**
 * Journal d'audit (app admin mobile).
 * Même source que le web : `GET /api/admin/audit`.
 */

interface AuditEntry {
  id: number;
  actorId: number;
  actorLabel: string;
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
  details: Record<string, unknown> | null;
  createdAt: string;
}

interface AuditPayload {
  entries: AuditEntry[];
  actions: { action: string; count: number }[];
  actors: { actorId: number; actorLabel: string; count: number }[];
  total: number;
  retentionDays: number;
}

const ACTION_LABELS: Record<string, string> = {
  setBalance: "Solde modifié",
  setUserStakeLimit: "Plafond de mise",
  suspendUser: "Joueur suspendu",
  restoreUser: "Joueur rétabli",
  resetUserPassword: "Mot de passe réinitialisé",
  grantAdmin: "Accès admin accordé",
  revokeAdmin: "Accès admin retiré",
  approveDeposit: "Dépôt validé",
  rejectDeposit: "Dépôt refusé",
  approveWithdrawal: "Retrait approuvé",
  rejectWithdrawal: "Retrait refusé",
  voidMatch: "Match annulé",
  deleteMatch: "Match supprimé",
  resolveQuestion: "Pronostic réglé",
  setScenarioMode: "Mode scénario",
  forceMatchFinalScore: "Score final forcé",
  setBettingLimits: "Limites de paris",
  updateSetting: "Réglage modifié",
  purgeTable: "Table vidée",
  purgeHistory: "Purge d'historique",
};

const CRITICAL = new Set([
  "setBalance",
  "approveDeposit",
  "approveWithdrawal",
  "rejectWithdrawal",
  "forceMatchFinalScore",
  "purgeTable",
  "purgeHistory",
  "grantAdmin",
  "revokeAdmin",
  "voidMatch",
  "deleteMatch",
]);

const TINTS: Record<string, { bg: string; fg: string }> = {
  user: { bg: "#e0f2fe", fg: "#0369a1" },
  admin: { bg: "#ede9fe", fg: "#6d28d9" },
  deposit: { bg: "#dcfce7", fg: "#047857" },
  withdrawal: { bg: "#fef3c7", fg: "#b45309" },
  match: { bg: "#fee2e2", fg: "#b91c1c" },
  question: { bg: "#e0e7ff", fg: "#4338ca" },
  setting: { bg: "#e2e8f0", fg: "#334155" },
  database: { bg: "#ffe4e6", fg: "#be123c" },
  platform: { bg: "#ccfbf1", fg: "#0f766e" },
};

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(d, today)) return "Aujourd'hui";
  if (same(d, yesterday)) return "Hier";
  return d.toLocaleDateString("fr-FR", { day: "numeric", month: "long" });
}

function timeLabel(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function detailLine(entry: AuditEntry): string | null {
  const d = entry.details;
  if (!d) return null;
  const parts: string[] = [];
  if (typeof d.before === "number" && typeof d.after === "number") {
    parts.push(`${d.before} € → ${d.after} €`);
  }
  if (typeof d.amount === "number" && !("before" in d)) parts.push(`montant ${d.amount} €`);
  if (typeof d.deleted === "number") parts.push(`${d.deleted} ligne(s)`);
  if (typeof d.refundedCount === "number") parts.push(`${d.refundedCount} remboursement(s)`);
  if (typeof d.key === "string") parts.push(`clé « ${d.key} »`);
  if (typeof d.mode === "string") parts.push(`mode ${d.mode}`);
  return parts.length ? parts.join(" · ") : null;
}

export function AdminAuditTab() {
  const [data, setData] = useState<AuditPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [action, setAction] = useState("all");
  const [openId, setOpenId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const payload = await api.admin.audit({ limit: 200, days: 30, action });
      setData(payload as AuditPayload);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Journal indisponible");
    } finally {
      setLoading(false);
    }
  }, [action]);

  useEffect(() => {
    void load();
  }, [load]);

  const entries = useMemo(() => {
    const rows = data?.entries ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (e) =>
        e.summary.toLowerCase().includes(q) ||
        e.actorLabel.toLowerCase().includes(q) ||
        (ACTION_LABELS[e.action] ?? e.action).toLowerCase().includes(q)
    );
  }, [data, query]);

  return (
    <View style={{ gap: 10 }}>
      <View style={styles.headCard}>
        <View style={styles.rowBetween}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.title}>
              <History size={13} color={COLORS.betclicRed} strokeWidth={2.3} /> Journal d&apos;audit
            </Text>
            <Text style={styles.sub}>
              {data
                ? `${data.total} action(s) · 30 derniers jours`
                : "Chaque action de l'administration est enregistrée."}
            </Text>
          </View>
          <Pressable onPress={() => void load()} style={styles.refreshBtn}>
            <RefreshCw size={13} color="#ffffff" strokeWidth={2.4} />
          </Pressable>
        </View>

        <View style={styles.searchBox}>
          <Search size={13} color={COLORS.dim} strokeWidth={2.4} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Chercher un joueur, un montant…"
            placeholderTextColor={COLORS.dim}
            style={styles.searchInput}
          />
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          <Pressable
            onPress={() => setAction("all")}
            style={[styles.chip, action === "all" && styles.chipActive]}
          >
            <Text style={[styles.chipText, action === "all" && styles.chipTextActive]}>
              Tout ({data?.total ?? 0})
            </Text>
          </Pressable>
          {(data?.actions ?? []).map((a) => {
            const active = action === a.action;
            return (
              <Pressable
                key={a.action}
                onPress={() => setAction(active ? "all" : a.action)}
                style={[styles.chip, active && styles.chipActive]}
              >
                <Text style={[styles.chipText, active && styles.chipTextActive]}>
                  {ACTION_LABELS[a.action] ?? a.action} ({a.count})
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {error ? (
        <View style={styles.errorBox}>
          <AlertTriangle size={13} color={COLORS.betclicRed} strokeWidth={2.3} />
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      {loading && !data ? (
        <ActivityIndicator color={COLORS.betclicRed} style={{ marginTop: 16 }} />
      ) : entries.length === 0 ? (
        <View style={styles.card}>
          <Text style={styles.sub}>Aucune action enregistrée sur cette période.</Text>
        </View>
      ) : (
        entries.map((e, idx) => {
          const critical = CRITICAL.has(e.action);
          const tint = TINTS[e.targetType] ?? { bg: "#e2e8f0", fg: "#334155" };
          const open = openId === e.id;
          const prev = idx > 0 ? entries[idx - 1] : null;
          const showDay = !prev || dayLabel(prev.createdAt) !== dayLabel(e.createdAt);
          const detail = detailLine(e);
          return (
            <View key={e.id}>
              {showDay ? <Text style={styles.dayLabel}>{dayLabel(e.createdAt)}</Text> : null}
              <Pressable
                onPress={() => setOpenId(open ? null : e.id)}
                style={[
                  styles.card,
                  critical && { borderColor: "#f59e0b55", backgroundColor: "#fffbeb" },
                ]}
              >
                <View style={styles.rowBetween}>
                  <View style={[styles.badge, { backgroundColor: tint.bg }]}>
                    <Text style={[styles.badgeText, { color: tint.fg }]}>
                      {ACTION_LABELS[e.action] ?? e.action}
                    </Text>
                  </View>
                  <Text style={styles.time}>
                    {critical ? "⚠ " : ""}
                    {timeLabel(e.createdAt)}
                  </Text>
                </View>
                <Text style={styles.summary}>{e.summary}</Text>
                <Text style={styles.actor}>
                  <UserCog size={9} color={COLORS.dim} strokeWidth={2.4} /> {e.actorLabel}
                  {detail ? ` · ${detail}` : ""}
                </Text>
                {open && e.details ? (
                  <Text style={styles.details}>{JSON.stringify(e.details, null, 2)}</Text>
                ) : null}
              </Pressable>
            </View>
          );
        })
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  headCard: {
    backgroundColor: "#ffffff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.edge,
    padding: 12,
    gap: 8,
  },
  rowBetween: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  title: { color: COLORS.ink, fontSize: 13, fontWeight: "700" },
  sub: { color: COLORS.mist, fontSize: 10.5, marginTop: 2 },
  refreshBtn: {
    height: 30,
    width: 30,
    borderRadius: 15,
    backgroundColor: "#475569",
    alignItems: "center",
    justifyContent: "center",
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderColor: COLORS.edge,
    borderRadius: 10,
    paddingHorizontal: 9,
    height: 38,
    backgroundColor: COLORS.deep,
  },
  searchInput: { flex: 1, color: COLORS.ink, fontSize: 12, paddingVertical: 0 },
  chips: { gap: 6, paddingVertical: 2 },
  chip: {
    borderWidth: 1,
    borderColor: COLORS.edge,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
    backgroundColor: "#ffffff",
  },
  chipActive: { backgroundColor: COLORS.ink, borderColor: COLORS.ink },
  chipText: { color: COLORS.mist, fontSize: 10.5, fontWeight: "600" },
  chipTextActive: { color: "#ffffff" },
  dayLabel: {
    color: COLORS.dim,
    fontSize: 10,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.5,
    marginTop: 8,
    marginBottom: 4,
  },
  card: {
    backgroundColor: "#ffffff",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.edge,
    padding: 10,
    marginBottom: 6,
  },
  badge: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
  badgeText: { fontSize: 9.5, fontWeight: "700" },
  time: { color: COLORS.dim, fontSize: 10, fontVariant: ["tabular-nums"] },
  summary: { color: COLORS.ink, fontSize: 11.5, lineHeight: 16, marginTop: 4 },
  actor: { color: COLORS.dim, fontSize: 10, marginTop: 3 },
  details: {
    color: "#e2e8f0",
    backgroundColor: "#0f172a",
    borderRadius: 8,
    padding: 8,
    marginTop: 6,
    fontSize: 9.5,
    lineHeight: 13,
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#fecaca",
    backgroundColor: "#fef2f2",
    padding: 9,
  },
  errorText: { color: COLORS.betclicRed, fontSize: 11, fontWeight: "600" },
});
