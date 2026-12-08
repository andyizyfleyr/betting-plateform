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

  // Fiche match et page résultat : mêmes pages plein écran (hero maison, pas de barre du haut).
  const isMatchDetail =
    /^\/matchs\/\d+\/?$/.test(pathname) ||
    /^\/resultats\/\d+\/?$/.test(pathname);
  if (isMatchDetail) {
    return (
      <div className="min-h-dvh w-full bg-[#f2f4f7]">
        <main className="min-h-dvh w-full">
          <NavigationTransitionLayer>{children}</NavigationTransitionLayer>
        </main>
      </div>
    );
  }

  // Topbar masquée sur web mobile pour les pages qui gèrent leur propre haut de page :
  // Prédictions, Betslip, Mes paris (y compris détails de coupons), Compte, Résultats.
  // Le desktop (lg+) conserve sa barre de navigation.
  const hideTopbarMobile =
    /^\/(predictions|betslip|paris|parametres|resultats)(\/|$)/.test(pathname);

  return (
    <div className="flex min-h-dvh w-full flex-col bg-deep">
      <div className={pathname === "/parametres" ? "" : "hidden lg:block"}>
        <SupportChat />
      </div>
      <RouteWarmup />
      <MaintenanceBanner />
      {hideTopbarMobile ? (
        <>
          {/* Bandeau blanc pleine largeur (12px) à la place de la topbar sur mobile */}
          <div className="h-[calc(12px+env(safe-area-inset-top,0px))] w-full shrink-0 bg-white lg:hidden" />
          <div className="hidden lg:block">
            <AppHeader />
          </div>
        </>
      ) : (
        <AppHeader />
      )}

      {/* Disposition 3 colonnes sur desktop (Ligues | Matchs / Contenu | Betslip), 1 colonne sur mobile */}
      <div
        className={cn(
          "mx-auto flex w-full max-w-[1680px] flex-1 flex-col lg:grid lg:items-start lg:gap-3 lg:px-2.5 lg:py-3",
          isBetslipRoute
            ? "lg:grid-cols-[240px_minmax(0,1fr)] xl:grid-cols-[252px_minmax(0,1fr)]"
            : "lg:grid-cols-[240px_minmax(0,1fr)_308px] xl:grid-cols-[252px_minmax(0,1fr)_324px]",
        )}
      >
        <DesktopLeaguesSidebar />
        <main
          className={cn(
            "min-w-0 flex-1 pb-[calc(68px+env(safe-area-inset-bottom,0px))] lg:pb-0",
          )}
        >
          <NavigationTransitionLayer>{children}</NavigationTransitionLayer>
        </main>
        {!isBetslipRoute && <DesktopBetslipSidebar />}
      </div>
    </div>
  );
}
