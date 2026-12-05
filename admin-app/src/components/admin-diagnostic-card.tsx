import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { AlertTriangle, CheckCircle2, RefreshCw, ShieldAlert, Stethoscope } from "lucide-react-native";
import { requestJson } from "@/lib/http";
import { COLORS } from "@/theme/tokens";

/**
 * Carte « État du système » de l'app admin : les mêmes contrôles que le web
 * (base, téléphone marchand, paiements SMS, dépôts/retraits, applis, sauvegarde).
 */

type Status = "ok" | "warn" | "error" | "info";

interface Check {
  id: string;
  label: string;
  status: Status;
  detail: string;
  hint?: string;
}

interface Report {
  generatedAt: string;
  overall: Status;
  counts: Record<Status, number>;
  checks: Check[];
}

const COLOR: Record<Status, string> = {
  ok: "#059669",
  warn: "#b45309",
  error: COLORS.betclicRed,
  info: "#64748b",
};

function Icon({ status }: { status: Status }) {
  if (status === "ok") return <CheckCircle2 size={13} color={COLOR.ok} strokeWidth={2.6} />;
  if (status === "warn") return <AlertTriangle size={13} color={COLOR.warn} strokeWidth={2.6} />;
  if (status === "error") return <ShieldAlert size={13} color={COLOR.error} strokeWidth={2.6} />;
  return <ActivityIndicator size="small" color={COLOR.info} />;
}

export function AdminDiagnosticCard() {
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await requestJson<Report>("/api/admin/diagnostic", { forceRefresh: true });
      setReport(res);
    } catch {
      /* garde l'affichage précédent */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const attention = report ? report.counts.warn + report.counts.error : 0;

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>
            <Stethoscope size={12} color="#0284c7" strokeWidth={2.3} /> État du système
          </Text>
          <Text style={styles.sub}>
            {report
              ? attention === 0
                ? "Tout va bien."
                : `${attention} point(s) à regarder.`
              : "Vérification en cours…"}
          </Text>
        </View>
        <Pressable onPress={() => void load()} hitSlop={8} style={styles.refresh}>
          {loading ? (
            <ActivityIndicator size="small" color={COLORS.mist} />
          ) : (
            <RefreshCw size={14} color={COLORS.mist} strokeWidth={2.4} />
          )}
        </Pressable>
      </View>

      {report ? (
        <View style={{ gap: 6, marginTop: 8 }}>
          {report.checks.map((c) => (
            <View key={c.id} style={[styles.row, { borderLeftColor: COLOR[c.status] }]}>
              <View style={{ marginTop: 1 }}>
                <Icon status={c.status} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.rowLabel}>{c.label}</Text>
                <Text style={styles.rowDetail}>{c.detail}</Text>
                {c.hint ? <Text style={[styles.rowHint, { color: COLOR[c.status] }]}>→ {c.hint}</Text> : null}
              </View>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: "#ffffff",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.edge,
    padding: 12,
  },
  header: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { color: COLORS.ink, fontSize: 13, fontWeight: "700" },
  sub: { color: COLORS.mist, fontSize: 10, marginTop: 2 },
  refresh: { padding: 4 },
  row: {
    flexDirection: "row",
    gap: 7,
    borderLeftWidth: 3,
    paddingLeft: 7,
    paddingVertical: 3,
  },
  rowLabel: { color: COLORS.ink, fontSize: 11.5, fontWeight: "600" },
  rowDetail: { color: COLORS.mist, fontSize: 10, lineHeight: 14 },
  rowHint: { fontSize: 9.5, fontWeight: "600", marginTop: 2 },
});
