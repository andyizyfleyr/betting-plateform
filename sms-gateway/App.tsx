import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  PermissionsAndroid,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import * as SecureStore from "expo-secure-store";
import Constants from "expo-constants";
import { formatRelative, gateway, makeDeviceId, type GatewayStatus } from "./src/gateway";

const SECRET_KEY = "pulse_sms_gateway_secret";
const CONFIG_KEY = "pulse_sms_gateway_config";

const C = {
  bg: "#090D16",
  card: "#111827",
  edge: "#1F2937",
  ink: "#F9FAFB",
  mist: "#9CA3AF",
  dim: "#6B7280",
  red: "#E11D2E",
  win: "#22C55E",
  warn: "#F59E0B",
};

interface StoredConfig {
  endpoint: string;
  deviceId: string;
  label: string;
  allowedSenders: string;
}

/**
 * Android n'accorde `RECEIVE_SMS` / `READ_SMS` que sur demande explicite : une
 * permission déclarée dans le manifeste ne suffit pas. Sans cet appel, l'app
 * n'affiche que la permission « notifications » et aucun SMS n'est capté.
 */
async function requestSmsPermissions(): Promise<boolean> {
  if (Platform.OS !== "android") return false;
  try {
    const result = await PermissionsAndroid.requestMultiple([
      PermissionsAndroid.PERMISSIONS.RECEIVE_SMS,
      PermissionsAndroid.PERMISSIONS.READ_SMS,
    ]);
    return Object.values(result).every((value) => value === PermissionsAndroid.RESULTS.GRANTED);
  } catch {
    return false;
  }
}

const DEFAULT_ENDPOINT =
  (Constants.expoConfig?.extra as { defaultEndpoint?: string } | undefined)?.defaultEndpoint ??
  "https://betting-plateform.netlify.app";

const DEFAULT_SENDERS = "Moov Money,MoovMoney,Moov,MTN MoMo,MOMO,MTN,Celtiis Cash,Celtiis";

export default function App() {
  const [status, setStatus] = useState<GatewayStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const [endpoint, setEndpoint] = useState(DEFAULT_ENDPOINT);
  const [secret, setSecret] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [label, setLabel] = useState("Téléphone marchand");
  const [allowedSenders, setAllowedSenders] = useState(DEFAULT_SENDERS);

  const refresh = useCallback(async () => {
    if (!gateway.available) {
      setLoading(false);
      return;
    }
    try {
      const next = await gateway.status();
      setStatus(next);
      if (next.endpoint) setEndpoint(next.endpoint);
      if (next.deviceId) setDeviceId(next.deviceId);
      if (next.label) setLabel(next.label);
      if (next.allowedSenders) setAllowedSenders(next.allowedSenders);
    } catch (err) {
      console.warn("[sms-gateway] statut illisible", err);
    } finally {
      setLoading(false);
    }
  }, []);

  // Restauration du secret (stockage sécurisé du téléphone) au démarrage.
  useEffect(() => {
    void (async () => {
      try {
        const storedRaw = await SecureStore.getItemAsync(CONFIG_KEY);
        const storedSecret = await SecureStore.getItemAsync(SECRET_KEY);
        if (storedRaw) {
          const parsed = JSON.parse(storedRaw) as StoredConfig;
          setEndpoint(parsed.endpoint || DEFAULT_ENDPOINT);
          setDeviceId(parsed.deviceId || makeDeviceId());
          setLabel(parsed.label || "Téléphone marchand");
          setAllowedSenders(parsed.allowedSenders || DEFAULT_SENDERS);
        } else {
          setDeviceId(makeDeviceId());
        }
        if (storedSecret) setSecret(storedSecret);
      } catch {
        setDeviceId(makeDeviceId());
      }
      await refresh();
    })();
  }, [refresh]);

  useEffect(() => {
    const id = setInterval(() => void refresh(), 15_000);
    return () => clearInterval(id);
  }, [refresh]);

  // Demande une seule fois par lancement : au premier démarrage sans
  // permission, l'écran système « Autoriser Pulse SMS à envoyer et consulter
  // les SMS » doit apparaître, sinon l'app ne capte rien.
  const askedSmsPermissions = useRef(false);
  useEffect(() => {
    if (!gateway.available || !status || askedSmsPermissions.current) return;
    askedSmsPermissions.current = true;
    if (!status.smsPermission || !status.readSmsPermission) {
      void (async () => {
        await requestSmsPermissions();
        await refresh();
      })();
    }
  }, [status, refresh]);

  const ensureSmsPermissions = async () => {
    setBusy("permissions");
    try {
      const granted = await requestSmsPermissions();
      await refresh();
      if (granted) {
        Alert.alert(
          "Permission SMS accordée",
          "Appuyez sur « Resynchroniser la boîte SMS » pour récupérer les SMS reçus depuis l'installation."
        );
        return;
      }
      Alert.alert(
        "Permission SMS refusée",
        "Android n'a pas accordé l'accès aux SMS. Ouvrez les réglages de l'application, activez « SMS », puis revenez ici.",
        [
          { text: "Plus tard", style: "cancel" },
          { text: "Ouvrir les réglages", onPress: () => void gateway.openAppSettings() },
        ]
      );
    } finally {
      setBusy(null);
    }
  };

  // Déjà accordées : le bouton ouvre les réglages pour révoquer/autoriser à la main.
  const handlePermissionPress = () => {
    if (status?.smsPermission && status?.readSmsPermission) {
      void gateway.openAppSettings().catch(() => undefined);
      return;
    }
    void ensureSmsPermissions();
  };

  const save = async () => {
    if (!gateway.available) return;
    const cleanSecret = secret.trim();
    if (cleanSecret.length < 16) {
      Alert.alert("Secret trop court", "Le secret doit contenir au moins 16 caractères.");
      return;
    }
    if (!/^https:\/\//.test(endpoint.trim())) {
      Alert.alert("Adresse invalide", "L'adresse du serveur doit commencer par https://");
      return;
    }
    setSaving(true);
    try {
      const stored: StoredConfig = {
        endpoint: endpoint.trim().replace(/\/+$/, ""),
        deviceId: deviceId.trim(),
        label: label.trim() || "Téléphone marchand",
        allowedSenders: allowedSenders.trim() || DEFAULT_SENDERS,
      };
      await SecureStore.setItemAsync(SECRET_KEY, cleanSecret);
      await SecureStore.setItemAsync(CONFIG_KEY, JSON.stringify(stored));
      const next = await gateway.configure({ ...stored, secret: cleanSecret });
      setStatus(next);
      await gateway.start("configure");
      setEditing(false);
      await refresh();
      Alert.alert(
        "Appareil connecté",
        "Le relais démarre. Pensez à autoriser les SMS et à désactiver l'optimisation de batterie."
      );
    } catch (err) {
      Alert.alert("Échec", err instanceof Error ? err.message : "Configuration impossible");
    } finally {
      setSaving(false);
    }
  };

  const runAction = async (key: string, action: () => Promise<unknown>, message?: string) => {
    setBusy(key);
    try {
      await action();
      if (message) Alert.alert("OK", message);
      await refresh();
    } catch (err) {
      Alert.alert("Action impossible", err instanceof Error ? err.message : "Erreur");
    } finally {
      setBusy(null);
    }
  };

  if (loading) {
    return (
      <SafeAreaView style={[styles.screen, styles.center]}>
        <StatusBar barStyle="light-content" />
        <ActivityIndicator color={C.red} />
        <Text style={styles.muted}>Chargement…</Text>
      </SafeAreaView>
    );
  }

  if (!gateway.available) {
    return (
      <SafeAreaView style={styles.screen}>
        <StatusBar barStyle="light-content" />
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.title}>Pulse SMS</Text>
          <View style={styles.card}>
            <Text style={styles.warn}>Module natif indisponible</Text>
            <Text style={styles.body}>
              Cette version d&apos;Expo (Expo Go) ne contient pas le récepteur de SMS. Générez
              l&apos;APK avec :{"\n\n"}
              <Text style={styles.code}>npm run prebuild</Text>
              {"\n"}
              <Text style={styles.code}>npm run build:apk</Text>
              {"\n\n"}
              puis installez l&apos;APK sur le téléphone marchand (voir README.md).
            </Text>
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  const configured = status?.configured ?? false;
  const showForm = !configured || editing;

  return (
    <SafeAreaView style={styles.screen}>
      <StatusBar barStyle="light-content" />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <View>
            <Text style={styles.title}>Pulse SMS</Text>
            <Text style={styles.subtitle}>
              Relais des SMS de confirmation Mobile Money
            </Text>
          </View>
          <View style={[styles.pill, status?.serviceRunning ? styles.pillOk : styles.pillOff]}>
            <Text style={[styles.pillText, status?.serviceRunning ? styles.ok : styles.off]}>
              {status?.serviceRunning ? "Actif" : "Arrêté"}
            </Text>
          </View>
        </View>

        {configured && !editing ? (
          <>
            <View style={styles.card}>
              <Text style={styles.cardTitle}>État de l&apos;appareil</Text>
              <Row label="Identifiant" value={status?.deviceId ?? "—"} mono />
              <Row label="Nom" value={status?.label ?? "—"} />
              <Row
                label="Dernier envoi"
                value={formatRelative(status?.lastUploadAt ?? 0)}
                tone={
                  status?.lastUploadAt && Date.now() - status.lastUploadAt < 5 * 60_000
                    ? "ok"
                    : "warn"
                }
              />
              <Row label="File locale" value={`${status?.pending ?? 0} SMS`} />
              <Row
                label="Batterie"
                value={status?.batteryLevel != null && status.batteryLevel >= 0 ? `${status.batteryLevel} %` : "—"}
              />
              {status?.lastError ? (
                <Text style={styles.error}>Dernière erreur : {status.lastError}</Text>
              ) : null}
            </View>

            <View style={styles.card}>
              <Text style={styles.cardTitle}>Autorisations</Text>
              <ToggleRow
                label="Réception des SMS"
                ok={Boolean(status?.smsPermission)}
                action={status?.smsPermission ? "Ouvrir" : "Autoriser"}
                busy={busy === "permissions"}
                onPress={handlePermissionPress}
              />
              <ToggleRow
                label="Lecture de l'historique SMS"
                ok={Boolean(status?.readSmsPermission)}
                action={status?.readSmsPermission ? "Ouvrir" : "Autoriser"}
                busy={busy === "permissions"}
                onPress={handlePermissionPress}
              />
              <ToggleRow
                label="Batterie sans restriction"
                ok={Boolean(status?.batteryExempt)}
                action="Régler"
                busy={busy === "battery"}
                onPress={() =>
                  void runAction("battery", () => gateway.requestBatteryExemption())
                }
              />
              <ToggleRow
                label="Service au premier plan"
                ok={Boolean(status?.serviceRunning)}
                action={status?.serviceRunning ? "Relancer" : "Démarrer"}
                busy={busy === "service"}
                onPress={() =>
                  void runAction("service", () => gateway.start("manual"), "Service démarré")
                }
              />
            </View>

            <Pressable
              style={[styles.primary, busy === "test" && styles.disabled]}
              disabled={busy === "test"}
              onPress={() =>
                void runAction(
                  "test",
                  async () => {
                    const res = await gateway.flushNow();
                    if (!res.ok) throw new Error(res.error ?? "Envoi refusé par le serveur");
                  },
                  "Connexion au serveur vérifiée : envoi signé accepté."
                )
              }
            >
              {busy === "test" ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.primaryText}>Tester la connexion</Text>
              )}
            </Pressable>

            <Pressable
              style={[styles.ghost, busy === "import" && styles.disabled]}
              disabled={busy === "import"}
              onPress={() =>
                void runAction("import", async () => {
                  const res = await gateway.importInbox(30);
                  const summary = [
                    `${res.scanned} SMS parcourus sur 30 jours`,
                    `${res.queued} transmis`,
                    `${res.already} déjà transmis`,
                  ];
                  if (res.ignored > 0) summary.push(`${res.ignored} expéditeurs ignorés`);
                  if (!res.ok) {
                    throw new Error(
                      `${summary.join(" · ")} — ${res.error ?? "envoi refusé par le serveur"}`
                    );
                  }
                  Alert.alert(
                    "Boîte SMS resynchronisée",
                    `${summary.join(" · ")}.\nFile locale : ${res.pending} SMS.`
                  );
                })
              }
            >
              {busy === "import" ? (
                <ActivityIndicator color={C.ink} />
              ) : (
                <Text style={styles.ghostText}>Resynchroniser la boîte SMS</Text>
              )}
            </Pressable>
            <Text style={styles.hint}>
              Relit les SMS des 30 derniers jours déjà reçus par le téléphone (téléphone éteint,
              application arrêtée ou permission refusée au moment de l&apos;arrivée). Les SMS déjà
              connus du serveur sont ignorés.
            </Text>

            <View style={styles.card}>
              <Text style={styles.cardTitle}>Derniers SMS envoyés</Text>
              {(status?.history ?? []).length === 0 ? (
                <Text style={styles.muted}>Aucun SMS relayé pour le moment.</Text>
              ) : (
                (status?.history ?? []).slice(0, 8).map((item, index) => (
                  <View key={`${item.receivedAt}-${index}`} style={styles.historyRow}>
                    <View style={styles.historyHead}>
                      <Text style={styles.historySender}>{item.sender}</Text>
                      <Text style={styles.historyTime}>
                        {formatRelative(item.sentAt ?? item.receivedAt)}
                      </Text>
                    </View>
                    <Text style={styles.historyBody} numberOfLines={2}>
                      {item.body}
                    </Text>
                  </View>
                ))
              )}
            </View>

            <Pressable style={styles.secondary} onPress={() => setEditing(true)}>
              <Text style={styles.secondaryText}>Modifier la configuration</Text>
            </Pressable>
          </>
        ) : null}

        {showForm ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>
              {configured ? "Modifier la configuration" : "Connecter cet appareil"}
            </Text>
            <Field label="Adresse du serveur" value={endpoint} onChange={setEndpoint} />
            <Field
              label="Secret partagé (SMS_GATEWAY_SECRET)"
              value={secret}
              onChange={setSecret}
              secureTextEntry
            />
            <Field label="Identifiant de l'appareil" value={deviceId} onChange={setDeviceId} />
            <Field label="Nom affiché dans l'admin" value={label} onChange={setLabel} />
            <Field
              label="Expéditeurs SMS autorisés (séparés par des virgules)"
              value={allowedSenders}
              onChange={setAllowedSenders}
              multiline
            />
            <Text style={styles.hint}>
              Le secret doit être identique à la variable <Text style={styles.code}>SMS_GATEWAY_SECRET</Text>{" "}
              définie sur Vercel. Il reste stocké dans le coffre chiffré du téléphone.
            </Text>
            <Pressable
              style={[styles.primary, (saving || !secret) && styles.disabled]}
              disabled={saving || !secret}
              onPress={() => void save()}
            >
              {saving ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.primaryText}>Enregistrer et démarrer</Text>
              )}
            </Pressable>
            {configured ? (
              <Pressable style={styles.secondary} onPress={() => setEditing(false)}>
                <Text style={styles.secondaryText}>Annuler</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        <Text style={styles.footer}>
          L&apos;application lit uniquement les SMS des expéditeurs autorisés, les stocke dans une
          file locale et les envoie signés (HMAC SHA-256). Sans réseau, la file est renvoyée plus
          tard, sans doublon.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

function Row({ label, value, mono, tone }: { label: string; value: string; mono?: boolean; tone?: "ok" | "warn" }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text
        style={[
          styles.rowValue,
          mono && styles.mono,
          tone === "ok" && { color: C.win },
          tone === "warn" && { color: C.warn },
        ]}
        numberOfLines={1}
      >
        {value}
      </Text>
    </View>
  );
}

function ToggleRow({
  label,
  ok,
  action,
  onPress,
  busy,
}: {
  label: string;
  ok: boolean;
  action: string;
  onPress: () => void;
  busy?: boolean;
}) {
  return (
    <View style={styles.row}>
      <View style={styles.rowLeft}>
        <View style={[styles.dot, { backgroundColor: ok ? C.win : C.red }]} />
        <Text style={styles.rowLabel}>{label}</Text>
      </View>
      <Pressable onPress={onPress} disabled={busy} style={styles.chip}>
        <Text style={styles.chipText}>{busy ? "…" : action}</Text>
      </Pressable>
    </View>
  );
}

function Field({
  label,
  value,
  onChange,
  secureTextEntry,
  multiline,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  secureTextEntry?: boolean;
  multiline?: boolean;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        secureTextEntry={secureTextEntry}
        multiline={multiline}
        autoCapitalize="none"
        autoCorrect={false}
        placeholderTextColor={C.dim}
        style={[styles.input, multiline && styles.inputMultiline]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.bg },
  center: { alignItems: "center", justifyContent: "center", gap: 12 },
  content: { padding: 16, paddingBottom: 40, gap: 12 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { color: C.ink, fontSize: 22, fontWeight: "800" },
  subtitle: { color: C.mist, fontSize: 12, marginTop: 2 },
  card: {
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.edge,
    borderRadius: 16,
    padding: 14,
    gap: 10,
  },
  cardTitle: { color: C.ink, fontSize: 14, fontWeight: "700" },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  rowLeft: { flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 },
  rowLabel: { color: C.mist, fontSize: 12, flexShrink: 1 },
  rowValue: { color: C.ink, fontSize: 12, fontWeight: "600", maxWidth: "60%" },
  mono: { fontFamily: "monospace", fontSize: 11 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  pill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  pillOk: { backgroundColor: "rgba(34,197,94,0.15)" },
  pillOff: { backgroundColor: "rgba(225,29,46,0.15)" },
  pillText: { fontSize: 11, fontWeight: "700" },
  ok: { color: C.win },
  off: { color: C.red },
  warn: { color: C.warn, fontSize: 12, fontWeight: "600" },
  error: { color: C.red, fontSize: 11 },
  muted: { color: C.dim, fontSize: 12 },
  body: { color: C.ink, fontSize: 12, lineHeight: 18 },
  code: { fontFamily: "monospace", color: C.warn },
  hint: { color: C.dim, fontSize: 11, lineHeight: 16 },
  primary: {
    backgroundColor: C.red,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: "center",
  },
  primaryText: { color: "#fff", fontSize: 14, fontWeight: "700" },
  ghost: {
    borderWidth: 1,
    borderColor: C.edge,
    borderRadius: 14,
    paddingVertical: 13,
    alignItems: "center",
  },
  ghostText: { color: C.ink, fontSize: 13, fontWeight: "600" },
  disabled: { opacity: 0.5 },
  secondary: { paddingVertical: 10, alignItems: "center" },
  secondaryText: { color: C.mist, fontSize: 12, textDecorationLine: "underline" },
  chip: {
    borderWidth: 1,
    borderColor: C.edge,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  chipText: { color: C.ink, fontSize: 11, fontWeight: "600" },
  field: { gap: 4 },
  fieldLabel: { color: C.mist, fontSize: 11 },
  input: {
    backgroundColor: "#0B1220",
    borderWidth: 1,
    borderColor: C.edge,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 10,
    color: C.ink,
    fontSize: 12,
  },
  inputMultiline: { minHeight: 60, textAlignVertical: "top" },
  historyRow: { borderTopWidth: 1, borderTopColor: C.edge, paddingTop: 8, gap: 2 },
  historyHead: { flexDirection: "row", justifyContent: "space-between" },
  historySender: { color: C.ink, fontSize: 11, fontWeight: "700" },
  historyTime: { color: C.dim, fontSize: 10 },
  historyBody: { color: C.mist, fontSize: 11, lineHeight: 15 },
  footer: { color: C.dim, fontSize: 10.5, lineHeight: 15, paddingHorizontal: 4 },
});
