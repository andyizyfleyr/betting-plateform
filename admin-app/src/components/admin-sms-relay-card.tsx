import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  PermissionsAndroid,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import * as SecureStore from "expo-secure-store";
import { MessageSquare, Radio, RefreshCw, ShieldCheck, ShieldX } from "lucide-react-native";
import { useApp } from "@/context/app-context";
import { API_BASE_URL } from "@/lib/http";
import { COLORS } from "@/theme/tokens";
import { formatRelative, gateway, makeDeviceId, type GatewayStatus } from "@/lib/sms-gateway";

/**
 * Relais SMS **intégré à l'app admin** : ce téléphone fait le travail de
 * l'application « Pulse SMS » du téléphone marchand.
 *
 * Une seule configuration (adresse serveur + secret partagé), puis le module
 * natif tourne tout seul : réception des SMS de l'opérateur (app fermée
 * comprise), file locale, envoi signé HMAC, relecture de la boîte SMS.
 *
 * Si l'APK n'a pas été régénéré après l'intégration du module (runtime
 * `pulse-admin-sdk52-v1`), `gateway.available` vaut `false` et la carte affiche
 * simplement l'explication — aucun plantage.
 */

const CONFIG_KEY = "pulse_admin_sms_relay_config";
const SECRET_KEY = "pulse_admin_sms_relay_secret";
// Liste stricte : seuls les émetteurs de confirmations de transfert.
// « Moov » ou « MTN » seuls capteraient publicités, forfaits, points de fidélité et codes OTP.
const DEFAULT_SENDERS = "Moov Money,MoovMoney,MTN MoMo,MTNMoMo,Celtiis Cash,CeltiisCash";

type StoredConfig = {
  endpoint: string;
  deviceId: string;
  label: string;
  allowedSenders: string;
};

/** Android n'accorde `RECEIVE_SMS` / `READ_SMS` que sur demande explicite. */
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

export function AdminSmsRelayCard() {
  const { toast } = useApp();
  const [status, setStatus] = useState<GatewayStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  const [endpoint, setEndpoint] = useState(API_BASE_URL);
  const [secret, setSecret] = useState("");
  const [deviceId, setDeviceId] = useState(() => makeDeviceId());
  const [label, setLabel] = useState("Téléphone marchand");
  const [senders, setSenders] = useState(DEFAULT_SENDERS);

  const refresh = useCallback(async () => {
    if (!gateway.available) return;
    try {
      setStatus(await gateway.status());
    } catch {
      // le service natif n'a pas répondu : on garde l'état précédent
    }
  }, []);

  // Restauration : pré-remplit le formulaire et ré-arme le relais au lancement.
  useEffect(() => {
    void (async () => {
      try {
        const raw = await SecureStore.getItemAsync(CONFIG_KEY);
        const storedSecret = await SecureStore.getItemAsync(SECRET_KEY);
        const stored: StoredConfig | null = raw ? (JSON.parse(raw) as StoredConfig) : null;
        if (stored) {
          if (stored.endpoint) setEndpoint(stored.endpoint);
          if (stored.deviceId) setDeviceId(stored.deviceId);
          if (stored.label) setLabel(stored.label);
          if (stored.allowedSenders) setSenders(stored.allowedSenders);
        }
        if (storedSecret) setSecret(storedSecret);

        if (!gateway.available) return;
        let next = await gateway.status();

        // Le natif a perdu ses réglages (réinstallation APK) : on les restaure
        // depuis le stockage sécurisé, sans redemander le secret à l'admin.
        if (!next.configured && stored && storedSecret) {
          next = await gateway.configure({ ...stored, secret: storedSecret });
          await gateway.start("restore");
          next = await gateway.status();
        }
        if (next.configured) {
          await gateway.start("app");
          next = await gateway.status();
        }
        setStatus(next);
      } catch {
        // silencieux : la carte reste utilisable manuellement
      }
    })();
  }, []);

  useEffect(() => {
    const id = setInterval(() => void refresh(), 15_000);
    return () => clearInterval(id);
  }, [refresh]);

  const notifyError = (title: string, err: unknown) =>
    toast({
      kind: "error",
      title,
      description: err instanceof Error ? err.message : undefined,
    });

  const save = async () => {
    const cleanSecret = secret.trim();
    if (cleanSecret.length < 16) {
      toast({ kind: "error", title: "Secret trop court", description: "16 caractères minimum." });
      return;
    }
    const cleanEndpoint = endpoint.trim().replace(/\/+$/, "");
    if (!/^https:\/\//.test(cleanEndpoint)) {
      toast({ kind: "error", title: "Adresse invalide", description: "Elle doit commencer par https://" });
      return;
    }
    const cleanSenders = senders.trim() || DEFAULT_SENDERS;
    const stored: StoredConfig = {
      endpoint: cleanEndpoint,
      deviceId: deviceId.trim() || makeDeviceId(),
      label: label.trim() || "Téléphone marchand",
      allowedSenders: cleanSenders,
    };
    setBusy("save");
    try {
      await SecureStore.setItemAsync(SECRET_KEY, cleanSecret);
      await SecureStore.setItemAsync(CONFIG_KEY, JSON.stringify(stored));
      const next = await gateway.configure({ ...stored, secret: cleanSecret });
      setStatus(next);
      await gateway.start("configure");
      const granted = await requestSmsPermissions();
      await refresh();
      setEditing(false);
      toast({
        kind: "success",
        title: granted ? "Relais SMS activé" : "Relais configuré",
        description: granted
          ? "Ce téléphone transmet désormais les SMS Mobile Money."
          : "Autorisez les SMS (bouton ci-dessous) pour qu'il fonctionne.",
      });
    } catch (err) {
      notifyError("Configuration impossible", err);
    } finally {
      setBusy(null);
    }
  };

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    try {
      await action();
      await refresh();
    } catch (err) {
      notifyError("Action impossible", err);
    } finally {
      setBusy(null);
    }
  };

  const askPermissions = () =>
    run("permissions", async () => {
      const granted = await requestSmsPermissions();
      if (!granted) {
        toast({
          kind: "error",
          title: "Permission SMS refusée",
          description: "Réglages Android → Applications → Pulse Admin → Autorisations → SMS.",
        });
        return;
      }
      await gateway.start("permissions");
      toast({
        kind: "success",
        title: "Permission SMS accordée",
        description: "Lancez la resynchronisation pour récupérer les SMS déjà reçus.",
      });
    });

  const resync = () =>
    run("resync", async () => {
      const res = await gateway.importInbox(30);
      if (!res.ok) {
        throw new Error(
          `${res.scanned} SMS lus · ${res.queued} transmis · ${res.error ?? "envoi refusé"}`
        );
      }
      toast({
        kind: "success",
        title: "Boîte SMS resynchronisée",
        description: `${res.scanned} SMS lus (30 j) · ${res.queued} transmis · ${res.already} déjà connus`,
      });
    });

  const test = () =>
    run("test", async () => {
      const res = await gateway.flushNow();
      if (!res.ok) throw new Error(res.error ?? "Envoi refusé par le serveur");
      toast({ kind: "success", title: "Connexion vérifiée", description: "Envoi signé accepté." });
    });

  const toggleService = () =>
    run("service", async () => {
      if (status?.serviceRunning) {
        await gateway.stop();
        toast({ kind: "success", title: "Relais arrêté" });
        return;
      }
      await gateway.start("manual");
      toast({ kind: "success", title: "Relais démarré" });
    });

  const battery = () =>
    run("battery", async () => {
      await gateway.requestBatteryExemption();
    });

  if (!gateway.available) {
    return (
      <View style={styles.card}>
        <View style={styles.head}>
          <Text style={styles.title}>Relais SMS de ce téléphone</Text>
          <Pill label="Indisponible" tone="muted" />
        </View>
        <Text style={styles.hint}>
          Cette version de l&apos;APK ne contient pas encore le module natif. Regénérez l&apos;APK admin
          (`npm run build:apk`) puis réinstallez-la : le relais apparaîtra ici et remplacera
          l&apos;application « Pulse SMS ».
        </Text>
      </View>
    );
  }

  const configured = status?.configured ?? false;
  const showForm = !configured || editing;
  const active = configured && Boolean(status?.serviceRunning);
  const permissionsOk = Boolean(status?.smsPermission) && Boolean(status?.readSmsPermission);

  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <Text style={styles.title}>Relais SMS de ce téléphone</Text>
        <Pill
          label={active ? "Actif" : configured ? "Configuré" : "À configurer"}
          tone={active ? "ok" : configured ? "pending" : "muted"}
        />
      </View>
      <Text style={styles.hint}>
        Ce téléphone reçoit les SMS Mobile Money et les transmet au serveur, signés. Plus besoin de
        l&apos;application « Pulse SMS » séparée.
      </Text>

      {showForm ? (
        <View style={styles.form}>
          <Field label="Adresse du serveur">
            <TextInput
              value={endpoint}
              onChangeText={setEndpoint}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="https://betting-plateform.netlify.app"
              placeholderTextColor={COLORS.dim}
              style={styles.input}
            />
          </Field>
          <Field label="Secret partagé (SMS_GATEWAY_SECRET)">
            <TextInput
              value={secret}
              onChangeText={setSecret}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              placeholder="32 caractères ou plus"
              placeholderTextColor={COLORS.dim}
              style={styles.input}
            />
          </Field>
          <Field label="Identifiant de ce téléphone">
            <TextInput
              value={deviceId}
              onChangeText={setDeviceId}
              autoCapitalize="characters"
              autoCorrect={false}
              placeholder="PHONE-XXXXXXXX"
              placeholderTextColor={COLORS.dim}
              style={styles.input}
            />
          </Field>
          <Field label="Nom affiché dans l'admin">
            <TextInput
              value={label}
              onChangeText={setLabel}
              placeholder="Téléphone marchand"
              placeholderTextColor={COLORS.dim}
              style={styles.input}
            />
          </Field>
          <Field label="Expéditeurs autorisés (séparés par des virgules)">
            <TextInput
              value={senders}
              onChangeText={setSenders}
              autoCapitalize="none"
              autoCorrect={false}
              multiline
              placeholder={DEFAULT_SENDERS}
              placeholderTextColor={COLORS.dim}
              style={[styles.input, styles.inputMultiline]}
            />
          </Field>

          <Pressable
            onPress={() => void save()}
            disabled={busy === "save"}
            style={[styles.primaryBtn, busy === "save" && styles.disabled]}
          >
            {busy === "save" ? (
              <ActivityIndicator size="small" color="#ffffff" />
            ) : (
              <>
                <Radio size={14} color="#ffffff" strokeWidth={2.4} />
                <Text style={styles.primaryBtnText}>Enregistrer et démarrer</Text>
              </>
            )}
          </Pressable>
          {configured ? (
            <Pressable onPress={() => setEditing(false)} style={styles.linkBtn}>
              <Text style={styles.linkText}>Annuler</Text>
            </Pressable>
          ) : null}
        </View>
      ) : (
        <View style={styles.body}>
          <View style={styles.stateRow}>
            {permissionsOk ? (
              <ShieldCheck size={14} color={COLORS.win} strokeWidth={2.3} />
            ) : (
              <ShieldX size={14} color={COLORS.betclicRed} strokeWidth={2.3} />
            )}
            <Text style={styles.stateText}>
              {permissionsOk ? "Permissions SMS accordées" : "Permissions SMS manquantes"}
            </Text>
            {!permissionsOk ? (
              <Pressable
                onPress={() => void askPermissions()}
                disabled={busy === "permissions"}
                style={styles.chip}
              >
                <Text style={styles.chipText}>
                  {busy === "permissions" ? "…" : "Autoriser"}
                </Text>
              </Pressable>
            ) : null}
          </View>

          <View style={styles.kpiRow}>
            <Kpi label="Identifiant" value={status?.deviceId || "—"} />
            <Kpi label="Dernier envoi" value={formatRelative(status?.lastUploadAt ?? 0)} />
          </View>
          <View style={styles.kpiRow}>
            <Kpi label="File locale" value={`${status?.pending ?? 0} SMS`} />
            <Kpi
              label="Batterie"
              value={
                status?.batteryLevel != null && status.batteryLevel >= 0
                  ? `${status.batteryLevel} %`
                  : "—"
              }
            />
          </View>

          {status?.lastError ? <Text style={styles.error}>{status.lastError}</Text> : null}

          <View style={styles.actions}>
            <Action
              label="Resynchroniser la boîte SMS"
              icon="resync"
              busy={busy === "resync"}
              onPress={() => void resync()}
              primary
            />
            <Action
              label="Tester la connexion"
              icon="test"
              busy={busy === "test"}
              onPress={() => void test()}
            />
            <Action
              label={status?.serviceRunning ? "Arrêter le relais" : "Démarrer le relais"}
              icon="service"
              busy={busy === "service"}
              onPress={() => void toggleService()}
            />
            <Action
              label={
                status?.batteryExempt ? "Batterie : sans restriction" : "Autoriser la batterie"
              }
              icon="battery"
              busy={busy === "battery"}
              onPress={() => void battery()}
            />
            <Action label="Modifier la configuration" icon="edit" onPress={() => setEditing(true)} />
          </View>

          <Text style={styles.footNote}>
            La resynchronisation relit les SMS des 30 derniers jours déjà reçus par le téléphone
            (téléphone éteint, app arrêtée ou permission refusée à leur arrivée). Les SMS déjà
            connus du serveur sont ignorés.
          </Text>
        </View>
      )}
    </View>
  );
}

function Pill({ label, tone }: { label: string; tone: "ok" | "pending" | "muted" }) {
  const palette = {
    ok: { bg: COLORS.winSoft, border: COLORS.winBorder, fg: COLORS.win },
    pending: { bg: COLORS.amberSoft, border: COLORS.amberBorder, fg: COLORS.amber },
    muted: { bg: COLORS.elev, border: COLORS.edge, fg: COLORS.dim },
  }[tone];
  return (
    <View style={[styles.pill, { backgroundColor: palette.bg, borderColor: palette.border }]}>
      <Text style={[styles.pillText, { color: palette.fg }]}>{label}</Text>
    </View>
  );
}

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.kpi}>
      <Text style={styles.kpiLabel}>{label}</Text>
      <Text style={styles.kpiValue} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      {children}
    </View>
  );
}

function Action({
  label,
  icon,
  onPress,
  busy,
  primary,
}: {
  label: string;
  icon: "resync" | "test" | "service" | "battery" | "edit";
  onPress: () => void;
  busy?: boolean;
  primary?: boolean;
}) {
  const Icon = icon === "battery" ? ShieldCheck : icon === "edit" ? MessageSquare : RefreshCw;
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      style={[styles.action, primary && styles.actionPrimary, busy && styles.disabled]}
    >
      {busy ? (
        <ActivityIndicator size="small" color={primary ? "#ffffff" : COLORS.ink} />
      ) : (
        <Icon size={13} color={primary ? "#ffffff" : COLORS.ink} strokeWidth={2.3} />
      )}
      <Text style={[styles.actionText, primary && styles.actionTextPrimary]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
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
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  title: { color: COLORS.ink, fontSize: 13, fontWeight: "700", flexShrink: 1 },
  hint: { color: COLORS.dim, fontSize: 10.5, lineHeight: 15 },
  pill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  pillText: { fontSize: 9.5, fontWeight: "700" },
  form: { gap: 8 },
  body: { gap: 8 },
  field: { gap: 3 },
  fieldLabel: { color: COLORS.mist, fontSize: 9.5, fontWeight: "600" },
  input: {
    borderWidth: 1,
    borderColor: COLORS.edge,
    borderRadius: 10,
    backgroundColor: COLORS.surface,
    paddingHorizontal: 10,
    paddingVertical: 8,
    color: COLORS.ink,
    fontSize: 12,
  },
  inputMultiline: { minHeight: 52, textAlignVertical: "top" },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 38,
    borderRadius: 10,
    backgroundColor: COLORS.betclicRed,
  },
  primaryBtnText: { color: "#ffffff", fontSize: 12, fontWeight: "700" },
  linkBtn: { alignItems: "center", paddingVertical: 4 },
  linkText: { color: COLORS.dim, fontSize: 11, textDecorationLine: "underline" },
  disabled: { opacity: 0.55 },
  stateRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  stateText: { color: COLORS.mist, fontSize: 11, flex: 1 },
  chip: {
    borderWidth: 1,
    borderColor: COLORS.edge,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
    backgroundColor: COLORS.elev,
  },
  chipText: { color: COLORS.ink, fontSize: 10, fontWeight: "600" },
  kpiRow: { flexDirection: "row", gap: 8 },
  kpi: {
    flex: 1,
    borderRadius: 10,
    backgroundColor: COLORS.elev,
    paddingHorizontal: 8,
    paddingVertical: 6,
    gap: 1,
  },
  kpiLabel: { color: COLORS.dim, fontSize: 9, textTransform: "uppercase" },
  kpiValue: { color: COLORS.ink, fontSize: 11.5, fontWeight: "700" },
  error: { color: COLORS.betclicRed, fontSize: 10.5 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  action: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: COLORS.elev,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  actionPrimary: { backgroundColor: COLORS.betclicRed, borderColor: COLORS.betclicRed },
  actionText: { color: COLORS.ink, fontSize: 10.5, fontWeight: "600" },
  actionTextPrimary: { color: "#ffffff" },
  footNote: { color: COLORS.dim, fontSize: 9.5, lineHeight: 14 },
});
