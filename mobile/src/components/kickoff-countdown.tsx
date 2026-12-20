import React, { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { getAlignedServerNow } from "@/lib/live-clock";
import { useForegroundScreen } from "@/lib/router";
import { COLORS } from "@/theme/tokens";

const DAYS_FULL = [
  "dimanche",
  "lundi",
  "mardi",
  "mercredi",
  "jeudi",
  "vendredi",
  "samedi",
];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function KickoffCountdown({ startsAt }: { startsAt: string }) {
  const foreground = useForegroundScreen();
  const target = new Date(startsAt).getTime();
  const [now, setNow] = useState(() => getAlignedServerNow());
  const diff = target - now;
  const underFiveMin = Number.isFinite(target) && diff > 0 && diff < 300_000;
  const underOneHour = Number.isFinite(target) && diff > 0 && diff < 3_600_000;

  useEffect(() => {
    if (!foreground) return;
    setNow(getAlignedServerNow());
    const interval = underFiveMin ? 5_000 : underOneHour ? 15_000 : 30_000;
    const id = setInterval(() => setNow(getAlignedServerNow()), interval);
    return () => clearInterval(id);
  }, [foreground, underFiveMin, underOneHour]);

  if (!Number.isFinite(target) || diff <= 12_000) {
    return (
      <View style={styles.urgentPill}>
        <View style={styles.urgentDot} />
        <Text style={styles.urgentText}>Imminent</Text>
      </View>
    );
  }

  if (diff < 60_000) {
    const secs = Math.max(15, Math.ceil(diff / 5_000) * 5);
    return (
      <View style={styles.urgentPill}>
        <View style={styles.urgentDot} />
        <Text style={styles.urgentText}>Dans {secs} s</Text>
      </View>
    );
  }

  if (underOneHour) {
    const mins = Math.max(1, Math.round(diff / 60_000));
    return (
      <View style={styles.soonPill}>
        <Text style={styles.soonText}>Dans {mins} min</Text>
      </View>
    );
  }

  const kickoffDate = new Date(target);
  const nowDate = new Date(now);
  const sameDay =
    kickoffDate.getFullYear() === nowDate.getFullYear() &&
    kickoffDate.getMonth() === nowDate.getMonth() &&
    kickoffDate.getDate() === nowDate.getDate();

  const tomorrowDate = new Date(nowDate);
  tomorrowDate.setDate(nowDate.getDate() + 1);
  const isTomorrow =
    kickoffDate.getFullYear() === tomorrowDate.getFullYear() &&
    kickoffDate.getMonth() === tomorrowDate.getMonth() &&
    kickoffDate.getDate() === tomorrowDate.getDate();

  const timeStr = `${pad2(kickoffDate.getHours())}:${pad2(kickoffDate.getMinutes())}`;
  const label = sameDay
    ? `Aujourd'hui ${timeStr}`
    : isTomorrow
      ? `Demain ${timeStr}`
      : `${DAYS_FULL[kickoffDate.getDay()]} ${kickoffDate.getDate()} · ${timeStr}`;

  return (
    <View style={styles.datePill}>
      <Text style={styles.soonText}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  urgentPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 999,
    backgroundColor: "rgba(225, 0, 20, 0.15)",
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    flexShrink: 0,
  },
  urgentDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.betclicRed,
    shadowColor: "#e10014",
    shadowOpacity: 0.85,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 0 },
    elevation: 2,
  },
  urgentText: {
    fontSize: 10,
    fontWeight: "600",
    color: COLORS.betclicRedDeep,
    fontVariant: ["tabular-nums"],
  },
  soonPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 999,
    backgroundColor: "transparent",
    paddingHorizontal: 0,
    paddingVertical: 0,
    flexShrink: 0,
  },
  datePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: 999,
    backgroundColor: "transparent",
    paddingHorizontal: 0,
    paddingVertical: 0,
    flexShrink: 0,
  },
  soonText: {
    fontSize: 10,
    fontWeight: "600",
    color: COLORS.dim,
    fontVariant: ["tabular-nums"],
  },
});
