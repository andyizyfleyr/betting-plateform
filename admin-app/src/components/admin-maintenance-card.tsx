import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Megaphone, Save, Wrench } from "lucide-react-native";
import { api } from "@/lib/api";
import { COLORS } from "@/theme/tokens";

/**
 * Carte « Maintenance & annonce » de l'app admin mobile.
 * Pilote le réglage `maintenance` (même clé que le web), appliqué côté serveur.
 */

interface MaintenanceSettings {
  enabled: boolean;
  message: string;
  blockBets: boolean;
  blockDeposits: boolean;
  blockWithdrawals: boolean;
  blockSignups: boolean;
  endsAt: string | null;
  announceEnabled: boolean;
  announceMessage: string;
  announceTone: "info" | "warning" | "critical";
  announceUntil: string | null;
}

const DEFAULTS: MaintenanceSettings = {
  enabled: false,
  message: "",
  blockBets: true,
  blockDeposits: true,
  blockWithdrawals: true,
  blockSignups: false,
  endsAt: null,
  announceEnabled: false,
  announceMessage: "",
  announceTone: "info",
  announceUntil: null,
};

function Toggle({
  label,
  hint,
  value,
  onChange,
  danger,
}: {
  label: string;
  hint?: string;
  value: boolean;
  onChange: (v: boolean) => void;
  danger?: boolean;
}) {
  const activeBg = danger ? COLORS.betclicRed : "#059669";
  return (
    <Pressable
      onPress={() => onChange(!value)}
      style={[styles.toggleRow, value && { borderColor: `${activeBg}66`, backgroundColor: `${activeBg}14` }]}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.toggleLabel}>{label}</Text>
        {hint ? <Text style={styles.toggleHint}>{hint}</Text> : null}
      </View>
      <View style={[styles.switchTrack, { backgroundColor: value ? activeBg : "#cbd5e1" }]}>
        <View style={[styles.switchKnob, value ? { marginLeft: 18 } : { marginLeft: 2 }]} />
      </View>
    </Pressable>
  );
}

export function AdminMaintenanceCard({ onSaved }: { onSaved?: (msg: string) => void }) {
  const [value, setValue] = useState<MaintenanceSettings>(DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.admin.getSettings();
      const raw = (res.settings?.maintenance ?? {}) as Partial<MaintenanceSettings>;
      setValue({ ...DEFAULTS, ...raw });
    } catch {
      /* valeurs par défaut */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const set = <K extends keyof MaintenanceSettings>(k: K, v: MaintenanceSettings[K]) =>
    setValue((p) => ({ ...p, [k]: v }));

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.admin.saveSetting("maintenance", value as unknown as Record<string, unknown>);
      setSaved(true);
      onSaved?.(
        value.enabled
          ? "Mode maintenance enregistré"
          : value.announceEnabled
            ? "Annonce enregistrée"
            : "Maintenance désactivée"
      );
      setTimeout(() => setSaved(false), 2500);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Enregistrement impossible");
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={[styles.card, value.enabled && styles.cardActive]}>
      <View style={styles.rowBetween}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.title}>
            <Wrench size={12} color={COLORS.betclicRed} strokeWidth={2.3} /> Maintenance
          </Text>
          <Text style={styles.sub}>Ferme ce que tu veux. Toi, tu n&apos;es jamais bloqué.</Text>
        </View>
        <View style={[styles.badge, { backgroundColor: value.enabled ? COLORS.betclicRed : COLORS.elev }]}>
          <Text style={[styles.badgeText, { color: value.enabled ? "#ffffff" : COLORS.dim }]}>
            {value.enabled ? "FERMÉ" : "OUVERT"}
          </Text>
        </View>
      </View>

      {loading ? (
        <ActivityIndicator color={COLORS.betclicRed} style={{ marginTop: 10 }} />
      ) : (
        <View style={{ gap: 8, marginTop: 10 }}>
          <Toggle
            label="Mode maintenance"
            hint="Bandeau + blocage des zones cochées"
            value={value.enabled}
            onChange={(v) => set("enabled", v)}
            danger
          />
          <View style={[styles.grid, !value.enabled && { opacity: 0.55 }]}>
            <Toggle label="Paris" value={value.blockBets} onChange={(v) => set("blockBets", v)} />
            <Toggle label="Dépôts" value={value.blockDeposits} onChange={(v) => set("blockDeposits", v)} />
            <Toggle
              label="Retraits"
              value={value.blockWithdrawals}
              onChange={(v) => set("blockWithdrawals", v)}
            />
            <Toggle
              label="Inscriptions"
              value={value.blockSignups}
              onChange={(v) => set("blockSignups", v)}
            />
          </View>

          <Text style={styles.caps}>Message aux joueurs</Text>
          <TextInput
            value={value.message}
            onChangeText={(v) => set("message", v)}
            placeholder="Ex. Maintenance technique, retour dans 15 minutes."
            placeholderTextColor={COLORS.dim}
            multiline
            style={styles.textArea}
          />

          <View style={styles.announceBox}>
            <Text style={styles.caps}>
              <Megaphone size={11} color="#0284c7" strokeWidth={2.3} /> Annonce (sans fermer)
            </Text>
            <Toggle
              label="Afficher une annonce"
              value={value.announceEnabled}
              onChange={(v) => set("announceEnabled", v)}
            />
            <TextInput
              value={value.announceMessage}
              onChangeText={(v) => set("announceMessage", v)}
              placeholder="Ex. Bonus 100 % sur le 3e dépôt ce week-end."
              placeholderTextColor={COLORS.dim}
              multiline
              style={[styles.textArea, { backgroundColor: "#ffffff" }]}
            />
            <View style={styles.tones}>
              {(
                [
                  { id: "info", label: "Info", bg: "#0284c7" },
                  { id: "warning", label: "Alerte", bg: "#fbbf24" },
                  { id: "critical", label: "Urgent", bg: COLORS.betclicRed },
                ] as const
              ).map((t) => {
                const active = value.announceTone === t.id;
                return (
                  <Pressable
                    key={t.id}
                    onPress={() => set("announceTone", t.id)}
                    style={[styles.toneChip, active && { backgroundColor: t.bg }]}
                  >
                    <Text
                      style={[
                        styles.toneChipText,
                        active && { color: t.id === "warning" ? "#451a03" : "#ffffff" },
                      ]}
                    >
                      {t.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {error ? <Text style={styles.errorText}>{error}</Text> : null}

          <Pressable
            onPress={() => void save()}
            disabled={saving}
            style={[styles.saveBtn, { backgroundColor: saved ? "#059669" : COLORS.ink }]}
          >
            {saving ? (
              <ActivityIndicator size="small" color="#ffffff" />
            ) : (
              <Save size={13} color="#ffffff" strokeWidth={2.4} />
            )}
            <Text style={styles.saveText}>{saved ? "Enregistré" : "Enregistrer"}</Text>
          </Pressable>
          <Text style={styles.footNote}>Effet immédiat côté joueurs. Chaque changement est journalisé.</Text>
        </View>
      )}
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
  cardActive: { borderColor: `${COLORS.betclicRed}66`, backgroundColor: "#fff5f5" },
  rowBetween: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  title: { color: COLORS.ink, fontSize: 13, fontWeight: "700" },
  sub: { color: COLORS.mist, fontSize: 10, marginTop: 2 },
  badge: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
  badgeText: { fontSize: 9, fontWeight: "800", letterSpacing: 0.4 },
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderColor: COLORS.edge,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  toggleLabel: { color: COLORS.ink, fontSize: 11.5, fontWeight: "600" },
  toggleHint: { color: COLORS.mist, fontSize: 9.5, marginTop: 1 },
  switchTrack: { width: 40, height: 22, borderRadius: 11, justifyContent: "center" },
  switchKnob: { width: 18, height: 18, borderRadius: 9, backgroundColor: "#ffffff" },
  grid: { gap: 6 },
  caps: {
    color: COLORS.dim,
    fontSize: 9.5,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.5,
    marginTop: 2,
  },
  textArea: {
    minHeight: 54,
    borderWidth: 1,
    borderColor: COLORS.edge,
    borderRadius: 10,
    backgroundColor: COLORS.deep,
    color: COLORS.ink,
    fontSize: 11.5,
    paddingHorizontal: 10,
    paddingVertical: 8,
    textAlignVertical: "top",
  },
  announceBox: {
    borderWidth: 1,
    borderColor: COLORS.edge,
    borderRadius: 10,
    padding: 8,
    gap: 6,
    backgroundColor: "#f8fafc",
  },
  tones: { flexDirection: "row", gap: 6 },
  toneChip: {
    flex: 1,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.edge,
    backgroundColor: "#ffffff",
    paddingVertical: 6,
    alignItems: "center",
  },
  toneChipText: { color: COLORS.mist, fontSize: 10, fontWeight: "700" },
  errorText: { color: COLORS.betclicRed, fontSize: 10.5, fontWeight: "600" },
  saveBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 40,
    borderRadius: 11,
  },
  saveText: { color: "#ffffff", fontSize: 12, fontWeight: "700" },
  footNote: { color: COLORS.dim, fontSize: 9.5, textAlign: "center" },
});
