"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { SupportChat } from "@/components/support-chat";
import { AppHeader } from "@/components/app-header";
import { DesktopBetslipSidebar } from "@/components/desktop-betslip-sidebar";
import { DesktopLeaguesSidebar } from "@/components/desktop-leagues-sidebar";
import { DesktopSidebar } from "@/components/desktop-sidebar";
import { NavigationTransitionLayer } from "@/components/pulse-flash-loader";
import { RouteWarmup } from "@/components/route-warmup";
import { MaintenanceBanner } from "@/components/maintenance-banner";
import { PtrIndicator } from "@/components/ptr-indicator";
import { useApp } from "@/components/providers";
import { cn } from "@/lib/format";

export function MainShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { user } = useApp();

  const isAdminShell =
    user?.role === "admin" ||
    pathname === "/admin" ||
    pathname.startsWith("/admin/");

  if (isAdminShell) {
    return (
      <div className="flex min-h-dvh w-full bg-deep lg:flex-row">
        <SupportChat />
        <DesktopSidebar />
        <div className="flex min-h-dvh min-w-0 flex-1 flex-col">
          <MaintenanceBanner />
          <AppHeader />
          <main className="flex-1">
            <NavigationTransitionLayer>{children}</NavigationTransitionLayer>
          </main>
        </div>
      </div>
    );
  }

  const isBetslipRoute =
    pathname === "/betslip" || pathname.startsWith("/betslip/");

  // Fiche match et page résultat : mêmes pages plein écran (hero maison, pas
  // de barre du haut). Fusionnée dans l'arbre commun avec des clés stables :
  // la couche de navigation — et donc les écrans montés pour le retour —
  // survit au changement de branche (scroll restoration au retour).
  const isMatchDetail =
    /^\/matchs\/\d+\/?$/.test(pathname) ||
    /^\/resultats\/\d+\/?$/.test(pathname);

  // Topbar masquée sur web mobile pour les pages qui gèrent leur propre haut de page :
  // Prédictions, Betslip, Mes paris (y compris détails de coupons), Compte, Résultats,
  // et les sous-pages Matchs (/matchs/tous, /matchs/virtuels) — l'accueil /matchs
  // conserve la topbar (logo + solde) et sa barre de recherche.
  // Le desktop (lg+) conserve sa barre de navigation.
  const hideTopbarMobile =
    /^\/(predictions|betslip|paris|parametres|resultats)(\/|$)/.test(pathname) ||
    /^\/matchs\/(tous|virtuels)(\/|$)/.test(pathname);

  return (
    <div
      className={cn(
        "relative flex min-h-dvh w-full flex-col",
        isMatchDetail ? "bg-[#f2f4f7]" : "bg-deep",
      )}
    >
      {/* Indicateur du pull-to-refresh, dans la rangée de la topbar */}
      <PtrIndicator />
      {isMatchDetail ? null : (
        <div
          key="support"
          className={pathname === "/parametres" ? "" : "hidden lg:block"}
        >
          <SupportChat />
        </div>
      )}
      <RouteWarmup key="warmup" />
      {isMatchDetail ? null : <MaintenanceBanner key="banner" />}
      {isMatchDetail ? null : hideTopbarMobile ? (
        <div key="topbar" className="shrink-0">
          {/* Bandeau blanc pleine largeur (12px) à la place de la topbar sur mobile */}
          <div className="h-[calc(12px+env(safe-area-inset-top,0px))] w-full bg-white lg:hidden" />
          <div className="hidden lg:block">
            <AppHeader />
          </div>
        </div>
      ) : (
        <div key="topbar" className="shrink-0">
          <AppHeader />
        </div>
      )}

      {/* Disposition 3 colonnes sur desktop (Ligues | Matchs / Contenu | Betslip),
          1 colonne sur mobile — plein écran (sans colonnes) sur les fiches. */}
      <div
        key="content"
        className={cn(
          "flex w-full flex-1 flex-col",
          isMatchDetail
            ? ""
            : "mx-auto max-w-[1680px] lg:grid lg:items-start lg:gap-3 lg:px-2.5 lg:py-3 " +
                (isBetslipRoute
                  ? "lg:grid-cols-[240px_minmax(0,1fr)] xl:grid-cols-[252px_minmax(0,1fr)]"
                  : "lg:grid-cols-[240px_minmax(0,1fr)_308px] xl:grid-cols-[252px_minmax(0,1fr)_324px]"),
        )}
      >
        {isMatchDetail ? null : <DesktopLeaguesSidebar key="leagues" />}
        <main
          key="page"
          className={cn(
            isMatchDetail
              ? "min-h-dvh w-full"
              : "min-w-0 flex-1 pb-[calc(68px+env(safe-area-inset-bottom,0px))] lg:pb-0",
          )}
        >
          <NavigationTransitionLayer>{children}</NavigationTransitionLayer>
        </main>
        {isMatchDetail || isBetslipRoute ? null : (
          <DesktopBetslipSidebar key="betslip" />
        )}
      </div>
    </div>
  );
}
