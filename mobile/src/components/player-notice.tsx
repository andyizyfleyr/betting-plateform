import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { Info } from "lucide-react-native";
import { usePlayerTexts } from "@/lib/player-texts";
import { COLORS } from "@/theme/tokens";

/**
 * Consignes rédigées par l'administrateur (dépôt / retrait).
 * Vide = rien ne s'affiche.
 */
export function PlayerNotice({ kind }: { kind: "deposit" | "withdrawal" }) {
  const texts = usePlayerTexts();
  const message = kind === "deposit" ? texts.depositHelp : texts.withdrawalHelp;
  if (!message) return null;

  return (
    <View style={styles.root}>
      <Info size={13} color="#0284c7" strokeWidth={2.4} />
      <Text style={styles.text}>{message}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 7,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(2,132,199,0.25)",
    backgroundColor: "rgba(2,132,199,0.07)",
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 8,
  },
  text: { flex: 1, minWidth: 0, color: COLORS.ink, fontSize: 11, lineHeight: 15 },
});
