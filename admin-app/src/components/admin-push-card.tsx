import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { BellRing, RefreshCw, Send } from "lucide-react-native";
import { useApp } from "@/context/app-context";
import { COLORS } from "@/theme/tokens";
import {
  adminPushDeviceState,
  disableAdminPush,
  enableAdminPush,
  fetchAdminPushSummary,
  loadAdminNotifications,
  sendAdminTestPush,
  type AdminPushSummary,
} from "@/lib/admin-push";

/**
 * Carte « Alertes push » de l'app admin : activation sur cet appareil,
 * état serveur (nombre d'appareils) et envoi d'un test.
 */
export function AdminPushCard() {
  const { toast } = useApp();
  const [moduleReady] = useState(() => loadAdminNotifications() !== null);
  const [enabled, setEnabled] = useState(false);
  const [permission, setPermission] = useState<string>("undetermined");
  const [summary, setSummary] = useState<AdminPushSummary | null>(null);
  const [busy, setBusy] = useState<"toggle" | "test" | "refresh" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (mode: "init" | "silent" = "init") => {
    if (mode === "init") setBusy((b) => b ?? "refresh");
    try {
      const [device, server] = await Promise.all([
        adminPushDeviceState(),
        fetchAdminPushSummary().catch(() => null),
      ]);
      setEnabled(Boolean(device.token));
      setPermission(device.permission);
      if (server) setSummary(server);
      setError(null);

      // Jeton déjà connu et autorisation accordée : on réenregistre en silence
      // (le serveur peut avoir purgé l'appareil, ex. DeviceNotRegistered).
      if (device.token && device.permission === "granted") {
        await enableAdminPush(false).catch(() => {});
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "État des notifications indisponible");
    } finally {
      setBusy((b) => (b === "refresh" ? null : b));
    }
  }, []);

  useEffect(() => {
    void refresh("silent");
  }, [refresh]);

  const toggle = async () => {
    if (busy) return;
    setBusy("toggle");
    setError(null);
    try {
      if (enabled) {
        await disableAdminPush();
        setEnabled(false);
        toast({ kind: "success", title: "Alertes désactivées sur cet appareil" });
      } else {
        await enableAdminPush(true);
        setEnabled(true);
        toast({ kind: "success", title: "Alertes activées sur cet appareil" });
      }
      const server = await fetchAdminPushSummary().catch(() => null);
      if (server) setSummary(server);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Activation impossible";
      setError(message);
      toast({ kind: "error", title: "Alertes push", description: message });
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    if (busy) return;
    setBusy("test");
    setError(null);
    try {
      const result = await sendAdminTestPush();
      setSummary({
        devices: result.devices,
        pending: result.pending,
        lastSentAt: result.lastSentAt,
      });
      const detail = result.errors?.[0];
      if (detail) setError(detail);
      toast({
        kind: result.sent > 0 ? "success" : "error",
        title: result.sent > 0 ? "Test envoyé" : "Aucun envoi",
        description: detail
          ? detail
          : result.sent > 0
            ? `${result.sent} notification(s) · ${result.devices} appareil(s)`
            : "Vérifiez que les alertes sont activées sur au moins un appareil.",
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Envoi impossible";
      setError(message);
      toast({ kind: "error", title: "Test impossible", description: message });
    } finally {
      setBusy(null);
    }
  };

  const lastSent = summary?.lastSentAt
    ? new Date(summary.lastSentAt).toLocaleString("fr-FR", {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "jamais";

  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <View style={styles.headLeft}>
          <BellRing size={15} color={COLORS.ink} strokeWidth={2.2} />
          <Text style={styles.title}>Alertes push administrateur</Text>
        </View>
        <View
          style={[
            styles.pill,
            enabled ? styles.pillOk : styles.pillMuted,
          ]}
        >
          <Text style={[styles.pillText, { color: enabled ? COLORS.win : COLORS.dim }]}>
            {enabled ? "Actives" : "Inactives"}
          </Text>
        </View>
      </View>

      <Text style={styles.hint}>
        Dépôt SMS à valider et passerelle muette depuis plus de 5 minutes.
        Pipeline séparé de l'app joueur : seuls les appareils admin les reçoivent.
      </Text>

      <View style={styles.kpiRow}>
        <View style={styles.kpi}>
          <Text style={styles.kpiLabel}>Appareils</Text>
          <Text style={styles.kpiValue}>{summary?.devices ?? "—"}</Text>
        </View>
        <View style={styles.kpi}>
          <Text style={styles.kpiLabel}>En file</Text>
          <Text style={styles.kpiValue}>{summary?.pending ?? "—"}</Text>
        </View>
        <View style={styles.kpi}>
          <Text style={styles.kpiLabel}>Dernier envoi</Text>
          <Text style={styles.kpiValueSm} numberOfLines={1}>
            {lastSent}
          </Text>
        </View>
      </View>

      {summary?.fcmConfigured === false ? (
        <Text style={styles.warn}>
          Clé Firebase absente côté serveur (FCM_SERVICE_ACCOUNT_JSON) : les alertes restent en
          file jusqu'à son ajout.
        </Text>
      ) : null}

      {!moduleReady ? (
        <Text style={styles.warn}>
          Module de notifications absent de cette APK : reconstruisez l'application admin.
        </Text>
      ) : permission === "denied" ? (
        <Text style={styles.warn}>
          Notifications bloquées dans Android : ouvrez Réglages → Applications → Pulse Admin →
          Notifications.
        </Text>
      ) : null}

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <View style={styles.actions}>
        <Pressable
          disabled={busy !== null || !moduleReady}
          onPress={() => void toggle()}
          style={[styles.btn, enabled ? styles.btnGhost : styles.btnPrimary, busy !== null && { opacity: 0.6 }]}
        >
          {busy === "toggle" ? (
            <ActivityIndicator size="small" color={enabled ? COLORS.ink : "#fff"} />
          ) : (
            <Text style={enabled ? styles.btnGhostText : styles.btnText}>
              {enabled ? "Désactiver sur cet appareil" : "Activer sur cet appareil"}
            </Text>
          )}
        </Pressable>
        <Pressable
          disabled={busy !== null}
          onPress={() => void test()}
          style={[styles.btn, styles.btnGhost, busy !== null && { opacity: 0.6 }]}
        >
          {busy === "test" ? (
            <ActivityIndicator size="small" color={COLORS.ink} />
          ) : (
            <>
              <Send size={13} color={COLORS.ink} strokeWidth={2.2} />
              <Text style={styles.btnGhostText}>Envoyer un test</Text>
            </>
          )}
        </Pressable>
      </View>

      <Pressable
        onPress={() => void refresh("init")}
        style={[styles.btn, styles.btnGhost]}
        disabled={busy !== null}
      >
        {busy === "refresh" ? (
          <ActivityIndicator size="small" color={COLORS.ink} />
        ) : (
          <>
            <RefreshCw size={13} color={COLORS.ink} strokeWidth={2.2} />
            <Text style={styles.btnGhostText}>Actualiser l'état push</Text>
          </>
        )}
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
    gap: 10,
  },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  headLeft: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
  title: { color: COLORS.ink, fontSize: 13, fontWeight: "700", flexShrink: 1 },
  pill: { borderRadius: 999, borderWidth: 1, paddingHorizontal: 8, paddingVertical: 2 },
  pillOk: { backgroundColor: COLORS.winSoft, borderColor: COLORS.winBorder },
  pillMuted: { backgroundColor: COLORS.elev, borderColor: COLORS.edge },
  pillText: { fontSize: 10, fontWeight: "700" },
  hint: { color: COLORS.dim, fontSize: 10.5, lineHeight: 15 },
  kpiRow: { flexDirection: "row", gap: 8 },
  kpi: {
    flex: 1,
    backgroundColor: COLORS.elev,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.edge,
    padding: 8,
    gap: 2,
  },
  kpiLabel: { color: COLORS.dim, fontSize: 9.5, fontWeight: "600", textTransform: "uppercase" },
  kpiValue: { color: COLORS.ink, fontSize: 15, fontWeight: "700" },
  kpiValueSm: { color: COLORS.ink, fontSize: 11.5, fontWeight: "600" },
  warn: { color: COLORS.amber, fontSize: 10.5, lineHeight: 15 },
  error: { color: COLORS.betclicRed, fontSize: 10.5, lineHeight: 15 },
  actions: { flexDirection: "row", gap: 8 },
  btn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 10,
  },
  btnPrimary: { backgroundColor: COLORS.betclicRed },
  btnGhost: { backgroundColor: COLORS.elev, borderWidth: 1, borderColor: COLORS.edge },
  btnText: { color: "#fff", fontSize: 11.5, fontWeight: "600" },
  btnGhostText: { color: COLORS.ink, fontSize: 11.5, fontWeight: "600" },
});
