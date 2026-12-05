import React, { useCallback, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Constants from "expo-constants";
import { DownloadCloud, ShieldAlert } from "lucide-react-native";
import { useApp } from "@/context/app-context";
import {
  getOtaRuntimeDiagnostics,
  manualCheckAndApplyOtaUpdate,
} from "@/lib/ota-updates";
import { COLORS } from "@/theme/tokens";

/**
 * Carte « Application » : version de l'APK, runtime et mise à jour OTA
 * réellement en cours d'exécution, plus un bouton pour forcer la vérification.
 *
 * Elle répond à la question « pourquoi l'écran ne change pas ? » : si le
 * `runtimeVersion` de l'APK diffère de celui du canal (`pulse-admin-sdk52-v2`),
 * aucune mise à jour ne peut être téléchargée — il faut réinstaller l'APK.
 */

const EXPECTED_RUNTIME = "pulse-admin-sdk52-v2";

function formatWhen(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("fr-FR", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function AdminAppVersionCard() {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const diag = getOtaRuntimeDiagnostics();

  const expectedRuntime =
    typeof Constants.expoConfig?.runtimeVersion === "string" &&
    Constants.expoConfig.runtimeVersion.length > 0
      ? Constants.expoConfig.runtimeVersion
      : EXPECTED_RUNTIME;

  const runtimeMismatch =
    diag.isSupported &&
    Boolean(diag.runtimeVersion) &&
    diag.runtimeVersion !== expectedRuntime;

  const check = useCallback(async () => {
    setBusy(true);
    try {
      const result = await manualCheckAndApplyOtaUpdate();
      if (result.status === "reloaded") return;
      if (result.status === "up_to_date") {
        toast({
          kind: "info",
          title: "Application à jour",
          description: `OTA ${diag.shortUpdateId ?? "intégrée à l'APK"}`,
        });
      } else if (result.status === "error") {
        toast({
          kind: "error",
          title: "Mise à jour impossible",
          description: result.message,
        });
      } else {
        toast({
          kind: "error",
          title: "OTA indisponible dans cet APK",
          description: "Réinstalle l'APK Pulse Admin (1.1.0 / code 2 ou plus récent).",
        });
      }
    } finally {
      setBusy(false);
    }
  }, [diag.shortUpdateId, toast]);

  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <Text style={styles.title}>Application</Text>
        <View style={styles.pill}>
          <Text style={styles.pillText}>v{diag.appVersion}</Text>
        </View>
      </View>

      <View style={styles.grid}>
        <View style={styles.kpi}>
          <Text style={styles.kpiLabel}>Runtime</Text>
          <Text style={styles.kpiValue} numberOfLines={1}>
            {diag.runtimeVersion || "—"}
          </Text>
        </View>
        <View style={styles.kpi}>
          <Text style={styles.kpiLabel}>Mise à jour (OTA)</Text>
          <Text style={styles.kpiValue} numberOfLines={1}>
            {diag.isSupported
              ? diag.shortUpdateId ?? "intégrée à l'APK"
              : "indisponible"}
          </Text>
        </View>
      </View>

      {diag.createdAtIso ? (
        <Text style={styles.meta}>
          Mise à jour publiée le {formatWhen(diag.createdAtIso)}
          {diag.isEmbeddedLaunch ? " · bundle intégré" : ""}
        </Text>
      ) : null}

      {runtimeMismatch ? (
        <View style={styles.warn}>
          <ShieldAlert size={13} color={COLORS.amber} strokeWidth={2.2} />
          <Text style={styles.warnText}>
            Cet APK tourne en {diag.runtimeVersion} alors que le canal publie en{" "}
            {expectedRuntime} : il ne peut recevoir aucune mise à jour. Réinstalle
            l&apos;APK Pulse Admin récent.
          </Text>
        </View>
      ) : null}

      <Pressable
        onPress={() => void check()}
        disabled={busy}
        style={[styles.btn, busy && { opacity: 0.6 }]}
      >
        {busy ? (
          <ActivityIndicator size="small" color={COLORS.ink} />
        ) : (
          <DownloadCloud size={13} color={COLORS.ink} strokeWidth={2.2} />
        )}
        <Text style={styles.btnText}>Vérifier les mises à jour</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.edge,
    padding: 12,
    gap: 8,
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  title: { color: COLORS.ink, fontSize: 13, fontWeight: "700" },
  pill: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: COLORS.elev,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  pillText: { color: COLORS.dim, fontSize: 9.5, fontWeight: "600" },
  grid: { flexDirection: "row", gap: 8 },
  kpi: {
    flex: 1,
    backgroundColor: COLORS.elev,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 2,
  },
  kpiLabel: {
    color: COLORS.dim,
    fontSize: 9.5,
    textTransform: "uppercase",
    letterSpacing: 0.3,
  },
  kpiValue: { color: COLORS.ink, fontSize: 12, fontWeight: "700" },
  meta: { color: COLORS.dim, fontSize: 10.5, lineHeight: 14 },
  warn: {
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
  btn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: 12,
    backgroundColor: COLORS.elev,
    borderWidth: 1,
    borderColor: COLORS.edge,
  },
  btnText: { color: COLORS.ink, fontSize: 11.5, fontWeight: "600" },
});
