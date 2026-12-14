import React from "react";
import { StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { SupportChat } from "@/components/support-chat";
import { AppHeader } from "@/components/app-header";
import { MaintenanceBanner } from "@/components/maintenance-banner";
import { BetModal } from "@/components/bet-modal";
import { BottomNav } from "@/components/bottom-nav";
import { PtrIndicator } from "@/components/ptr-indicator";
import { ComboSheet } from "@/components/combo-slip";
import { InAppBrowserSheet } from "@/components/in-app-browser-sheet";
import { MarketSheet } from "@/components/market-sheet";
import { RechargeModal } from "@/components/recharge-modal";
import { usePathname } from "@/lib/router";
import { COLORS } from "@/theme/tokens";

export function MainShellLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  // La fiche match (et la page résultat, qui reprend son hero) gère elle-même sa barre :
  // pas de top bar globale.
  const segments = (pathname ?? "").split("/").filter(Boolean);
  const root = segments[0];
  const isMatchDetail =
    segments.length === 2 &&
    ((root === "matchs" &&
      segments[1] !== "tous" &&
      segments[1] !== "virtuels") ||
      root === "resultats");
  // Topbar masquée (même règle que le web mobile) : Prédictions, Betslip,
  // Mes paris (y compris détails de coupons), Compte, Résultats.
  // Sous-pages matchs uniquement (/matchs/tous, /matchs/virtuels) : l'accueil
  // /matchs garde la topbar (logo + solde) et sa barre de recherche.
  const isMatchsSubPage =
    root === "matchs" &&
    (segments[1] === "tous" || segments[1] === "virtuels");
  const hideTopbar =
    isMatchDetail ||
    root === "predictions" ||
    root === "betslip" ||
    root === "paris" ||
    root === "parametres" ||
    root === "resultats" ||
    isMatchsSubPage;
  // Hors fiches gérées par leur hero, un bandeau blanc (12px) remplace la topbar.
  const needsTopInset = hideTopbar && !isMatchDetail;

  return (
    <View style={styles.root}>
      <MaintenanceBanner />
      {hideTopbar ? null : <AppHeader />}
      {needsTopInset ? (
        <SafeAreaView edges={["top"]} style={styles.topStrip}>
          <View style={styles.topStripBar} />
        </SafeAreaView>
      ) : null}
      <View style={styles.body}>{children}</View>
      <BottomNav />

      {/* Indicateur du pull-to-refresh, dans la rangée de la topbar */}
      <PtrIndicator />

      <BetModal />
      <MarketSheet />
      <ComboSheet />
      <RechargeModal />
      <InAppBrowserSheet />
      <SupportChat />
    </View>
  );
}

export default MainShellLayout;

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.deep,
  },
  topStrip: {
    backgroundColor: "#FFFFFF",
  },
  topStripBar: {
    height: 12,
    backgroundColor: "#FFFFFF",
  },
  body: {
    flex: 1,
  },
});
