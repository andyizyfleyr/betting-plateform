import React, { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Info, TriangleAlert, Wrench, X } from "lucide-react-native";
import { api } from "@/lib/api";
import { COLORS } from "@/theme/tokens";

/**
 * Bandeau d'information joueur (app mobile).
 * - maintenance : l'administration a fermé les paris / dépôts / retraits ;
 * - annonce : message libre (promo, incident) avec sa couleur.
 * Rafraîchi toutes les 60 s via `/api/config`.
 */

interface MaintenancePayload {
  active: boolean;
  message: string;
  endsAt: string | null;
  areas: string[];
  announce: {
    enabled: boolean;
    message: string;
    tone: "info" | "warning" | "critical";
    until: string | null;
  };
}

const AREA_TEXT: Record<string, string> = {
  bets: "paris",
  deposits: "dépôts",
  withdrawals: "retraits",
  signups: "inscriptions",
};

function endLabel(iso: string | null): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const d = new Date(t);
  const day = String(d.getDate()).padStart(2, "0");
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `Retour prévu : ${day}/${month} ${hh}:${mm}`;
}

export function MaintenanceBanner() {
  const [state, setState] = useState<MaintenancePayload | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const res = (await api.config()) as { maintenance?: MaintenancePayload };
        if (!stopped && res?.maintenance) setState(res.maintenance);
      } catch {
        /* silencieux */
      }
    };
    void load();
    const id = setInterval(load, 60_000);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, []);

  if (!state) return null;
  const isMaintenance = state.active;
  const showAnnounce = Boolean(state.announce?.enabled && state.announce.message);
  if (!isMaintenance && !showAnnounce) return null;

  const key = `${isMaintenance ? state.message : ""}|${showAnnounce ? state.announce.message : ""}`;
  if (dismissed === key) return null;

  const tone = isMaintenance ? "critical" : state.announce.tone;
  const message = isMaintenance ? state.message : state.announce.message;
  const areas = (state.areas ?? []).map((a) => AREA_TEXT[a] ?? a).filter(Boolean);
  const suffix = isMaintenance
    ? [areas.length ? `Suspendu : ${areas.join(", ")}.` : "", endLabel(state.endsAt)]
        .filter(Boolean)
        .join(" ")
    : endLabel(state.announce.until);

  const bg =
    tone === "critical" ? COLORS.betclicRed : tone === "warning" ? "#fbbf24" : "#0284c7";
  const fg = tone === "warning" ? "#451a03" : "#ffffff";
  const Icon = isMaintenance ? Wrench : tone === "critical" ? TriangleAlert : Info;

  return (
    <View style={[styles.root, { backgroundColor: bg }]}>
      <Icon size={13} color={fg} strokeWidth={2.4} />
      <View style={styles.textWrap}>
        <Text style={[styles.message, { color: fg }]}>{message}</Text>
        {suffix ? <Text style={[styles.suffix, { color: fg }]}>{suffix}</Text> : null}
      </View>
      <Pressable hitSlop={8} onPress={() => setDismissed(key)} accessibilityLabel="Masquer">
        <X size={13} color={fg} strokeWidth={2.6} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 7,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  textWrap: { flex: 1, minWidth: 0 },
  message: { fontSize: 11, fontWeight: "600", lineHeight: 15 },
  suffix: { fontSize: 9.5, opacity: 0.85, marginTop: 2 },
});
