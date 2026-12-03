import React from "react";
import { StyleSheet, View } from "react-native";
import { AppHeader } from "@/components/app-header";
import { InAppBrowserSheet } from "@/components/in-app-browser-sheet";
import { COLORS } from "@/theme/tokens";

/**
 * Coque de l'app admin : bandeau « PULSE ADMIN » (nom + déconnexion) puis
 * l'écran d'administration. Pas de navigation joueur, pas de bottom-nav.
 */
export function AdminShellLayout({ children }: { children: React.ReactNode }) {
  return (
    <View style={styles.root}>
      <AppHeader />
      <View style={styles.body}>{children}</View>
      <InAppBrowserSheet />
    </View>
  );
}

export default AdminShellLayout;

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.deep,
  },
  body: {
    flex: 1,
  },
});
