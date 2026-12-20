import "./src/lib/rn-polyfills";
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Pressable, StyleSheet, Text, View } from "react-native";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  initialWindowMetrics,
  SafeAreaProvider,
} from "react-native-safe-area-context";
import { AppProvider, useApp } from "@/context/app-context";
import { PulseSplashScreen } from "@/components/pulse-splash-screen";
import { AutoOtaUpdateCoordinator } from "@/lib/ota-updates";
import {
  ensureMobileFocusManagerBound,
  mobileQueryClient,
} from "@/lib/query-client";
import {
  RouteEntryProvider,
  ScreenActiveProvider,
  RouterProvider,
  usePathname,
  useRouteEntry,
  useRouter,
  type RouteEntry,
} from "@/lib/router";
import { isBiometricModeActive, persistAuthToken, verifyBiometricUnlock } from "@/lib/http";
import { COLORS } from "@/theme/tokens";
import { InAppBrowserSheet } from "@/components/in-app-browser-sheet";
import { PushCoordinator } from "@/components/push-coordinator";
import { unregisterPushDevice } from "@/lib/push-notifications";

import IndexRedirect from "./app/index";
import MainShellLayout from "./app/(main)/_layout";
import AuthScreen from "./app/auth";
import MatchsHomeScreen from "./app/(main)/matchs/index";
import TousMatchsScreen from "./app/(main)/matchs/tous";
import VirtuelsMatchsScreen from "./app/(main)/matchs/virtuels";
import MatchDetailScreen from "./app/(main)/matchs/[id]";
import PredictionsListScreen from "./app/(main)/predictions/index";
import PredictionDetailScreen from "./app/(main)/predictions/[id]";
import BetslipScreen from "./app/(main)/betslip";
import ParisScreen from "./app/(main)/paris/index";
import SimpleBetDetailScreen from "./app/(main)/paris/simple/[id]";
import ComboBetDetailScreen from "./app/(main)/paris/combine/[id]";
import ResultatsListScreen from "./app/(main)/resultats/index";
import ResultatDetailScreen from "./app/(main)/resultats/[id]";
import ParametresScreen from "./app/(main)/parametres/index";
import DepotScreen from "./app/(main)/parametres/depot";
import RetraitScreen from "./app/(main)/parametres/retrait";
import TransfertScreen from "./app/(main)/parametres/transfert";
import TransactionsScreen from "./app/(main)/parametres/transactions";
import AdminScreen from "./app/(main)/admin";

// Maintient le splash système Android jusqu'au premier rendu du Splash HD React Native
SplashScreen.preventAutoHideAsync().catch(() => {});
ensureMobileFocusManagerBound();

const MAX_MOUNTED_SCREENS = 8;

function isAuthRoute(pathname: string): boolean {
  return pathname === "/auth" || pathname.startsWith("/auth/");
}

/** Rendu d'un écran pour un chemin donné (sans dépendre du routeur global). */
function screenForPathname(pathname: string): React.ReactNode {
  if (pathname === "/" || pathname === "") {
    return <IndexRedirect />;
  }
  if (isAuthRoute(pathname)) {
    return (
      <>
        <AuthScreen />
        <InAppBrowserSheet />
      </>
    );
  }

  if (pathname === "/matchs") {
    return <MatchsHomeScreen />;
  }
  if (pathname === "/matchs/tous") {
    return <TousMatchsScreen />;
  }
  if (pathname === "/matchs/virtuels") {
    return <VirtuelsMatchsScreen />;
  }
  if (pathname.startsWith("/matchs/")) {
    return <MatchDetailScreen />;
  }
  if (pathname === "/predictions") {
    return <PredictionsListScreen />;
  }
  if (pathname.startsWith("/predictions/")) {
    return <PredictionDetailScreen />;
  }
  if (pathname === "/betslip") {
    return <BetslipScreen />;
  }
  if (pathname === "/paris") {
    return <ParisScreen />;
  }
  if (pathname.startsWith("/paris/simple/")) {
    return <SimpleBetDetailScreen />;
  }
  if (pathname.startsWith("/paris/combine/")) {
    return <ComboBetDetailScreen />;
  }
  if (pathname === "/resultats") {
    return <ResultatsListScreen />;
  }
  if (pathname.startsWith("/resultats/")) {
    return <ResultatDetailScreen />;
  }
  if (pathname === "/parametres") {
    return <ParametresScreen />;
  }
  if (pathname === "/parametres/depot") {
    return <DepotScreen />;
  }
  if (pathname === "/parametres/transfert") {
    return <TransfertScreen />;
  }
  if (pathname === "/parametres/retrait") {
    return <RetraitScreen />;
  }
  if (pathname === "/parametres/transactions") {
    return <TransactionsScreen />;
  }
  if (pathname === "/admin") {
    return <AdminScreen />;
  }
  return <MatchsHomeScreen />;
}

/**
 * Couche d'écran montée : les écrans visités restent montés (masqués) pour
 * préserver scroll + état local au retour (scroll restoration). Seul l'écran
 * actif est visible et interactif.
 */
const ScreenLayer = memo(function ScreenLayer({
  entry,
  visible,
}: {
  entry: RouteEntry;
  visible: boolean;
}) {
  const screen = useMemo(
    () => screenForPathname(entry.pathname),
    [entry.pathname],
  );
  return (
    <RouteEntryProvider entry={entry}>
      <ScreenActiveProvider value={visible}>
      <View
        style={[
          StyleSheet.absoluteFillObject,
          visible ? styles.screenLayerVisible : styles.screenLayerHidden,
        ]}
        pointerEvents={visible ? "auto" : "none"}
        accessibilityElementsHidden={!visible}
        importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
        collapsable={false}
      >
        <ScreenErrorBoundary
          key={entry.pathname}
          visible={visible}
          resetOnReturn={!['/parametres/depot', '/parametres/retrait', '/parametres/transfert'].includes(entry.pathname)}
        >{screen}</ScreenErrorBoundary>
      </View>
      </ScreenActiveProvider>
    </RouteEntryProvider>
  );
});

function ActiveScreenSwitch() {
  const pathname = usePathname();
  const entry = useRouteEntry();
  const { user } = useApp();

  // Pile d'écrans montés (LRU) : on n'ajoute que les routes « normales » ;
  // l'index et l'authentification vivent dans un overlay plein écran.
  const isSpecialRoute = (p: string) => p === "/" || p === "" || isAuthRoute(p);
  const [cachedPaths, setCachedPaths] = useState<string[]>(() =>
    isSpecialRoute(pathname) ? [] : [pathname],
  );
  const [prevPath, setPrevPath] = useState(pathname);
  if (pathname !== prevPath) {
    setPrevPath(pathname);
    if (!isSpecialRoute(pathname) && !cachedPaths.includes(pathname)) {
      setCachedPaths(
        [...cachedPaths, pathname].slice(-MAX_MOUNTED_SCREENS),
      );
    }
  }

  // À la déconnexion, on purge les écrans montés (aucun état de l'utilisateur
  // précédent ne doit survivre sous l'écran d'authentification).
  const userId = user?.id ?? null;
  const bootClearRef = useRef(true);
  const prevUserIdRef = useRef(userId);
  useEffect(() => {
    if (bootClearRef.current) {
      bootClearRef.current = false;
      prevUserIdRef.current = userId;
      return;
    }
    if (userId !== prevUserIdRef.current) {
      prevUserIdRef.current = userId;
      if (userId === null) setCachedPaths([]);
    }
  }, [userId]);

  // Dernière entrée connue par chemin : un écran caché conserve ses props
  // d'origine (params) jusqu'à son activation suivante.
  const entriesRef = useRef<Record<string, RouteEntry>>({});
  entriesRef.current[pathname] = entry;
  const entryFor = (path: string): RouteEntry =>
    path === pathname
      ? entry
      : (entriesRef.current[path] ?? { pathname: path, params: {} });

  const topIsAuth = isAuthRoute(pathname);
  const topIsIndex = pathname === "/" || pathname === "";
  const matchSegments = (pathname ?? "").split("/").filter(Boolean);
  const isMatchDetail =
    matchSegments.length === 2 &&
    matchSegments[0] === "matchs" &&
    matchSegments[1] !== "tous" &&
    matchSegments[1] !== "virtuels";

  const layers = cachedPaths
    // Le top spécial (index/auth) est rendu par l'overlay ci-dessous.
    .filter((path) => !(path === pathname && (topIsAuth || topIsIndex)))
    .map((path) => (
      <ScreenLayer
        key={path}
        entry={entryFor(path)}
        visible={path === pathname}
      />
    ));

  return (
    <>
      <StatusBar
        style={
          topIsIndex ? "light" : topIsAuth ? "dark" : isMatchDetail ? "light" : "dark"
        }
        translucent={isMatchDetail}
        backgroundColor={
          topIsIndex
            ? "#090D16"
            : topIsAuth
              ? COLORS.deep
              : isMatchDetail
                ? "transparent"
                : COLORS.white
        }
      />
      <MainShellLayout>{layers}</MainShellLayout>
      {topIsAuth || topIsIndex ? (
        <View style={styles.screenOverlay}>
          {topIsIndex ? <IndexRedirect /> : <AuthScreen />}
          {topIsAuth ? <InAppBrowserSheet /> : null}
        </View>
      ) : null}
    </>
  );
}

function RootBootCoordinator() {
  const { authReady, user, applyUser } = useApp();
  const router = useRouter();
  const [biometricLocked, setBiometricLocked] = useState(false);
  const unlocking = useRef(false);
  const unlock = useCallback(async () => {
    if (unlocking.current) return;
    unlocking.current = true;
    try { if (await verifyBiometricUnlock()) setBiometricLocked(false); } catch { /* l'utilisateur peut réessayer ou utiliser son mot de passe */ }
    finally { unlocking.current = false; }
  }, []);
  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "background" && user && isBiometricModeActive() && !unlocking.current) setBiometricLocked(true);
      if (state === "active" && biometricLocked) void unlock();
    });
    return () => listener.remove();
  }, [biometricLocked, unlock, user]);
  const handleUsePassword = async () => {
    await unregisterPushDevice().catch(() => {});
    await persistAuthToken(null);
    applyUser(null);
    setBiometricLocked(false);
    router.replace("/auth/connexion");
  };
  const [minSplashDone, setMinSplashDone] = useState(false);
  const [splashMounted, setSplashMounted] = useState(true);
  const nativeHiddenRef = useRef(false);

  const hideNativeSplash = useCallback(() => {
    if (nativeHiddenRef.current) return;
    nativeHiddenRef.current = true;
    SplashScreen.hideAsync().catch(() => {});
  }, []);

  useEffect(() => {
    const fallbackHide = setTimeout(hideNativeSplash, 140);
    const minDisplay = setTimeout(() => setMinSplashDone(true), 1150);
    return () => {
      clearTimeout(fallbackHide);
      clearTimeout(minDisplay);
    };
  }, [hideNativeSplash]);

  const splashReadyToExit = authReady && minSplashDone;

  return (
    <View style={styles.root} onLayout={hideNativeSplash}>
      <ActiveScreenSwitch />
      {!splashMounted ? <AutoOtaUpdateCoordinator /> : null}
      {biometricLocked && user ? <View style={{ ...StyleSheet.absoluteFillObject, zIndex: 10000, backgroundColor: "#090D16", alignItems: "center", justifyContent: "center", gap: 16 }}>
        <Text style={{ color: "white", fontSize: 16 }}>Pulse Bet est verrouillé</Text>
        <Pressable onPress={() => void unlock()} style={{ padding: 12 }}><Text style={{ color: "white" }}>Déverrouiller avec la biométrie</Text></Pressable>
        <Pressable onPress={() => void handleUsePassword()} style={{ padding: 12 }}><Text style={{ color: "white" }}>Utiliser le mot de passe</Text></Pressable>
      </View> : null}
      {splashMounted ? (
        <PulseSplashScreen
          exiting={splashReadyToExit}
          onExited={() => setSplashMounted(false)}
        />
      ) : null}
    </View>
  );
}

interface RootErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  RootErrorBoundaryState
> {
  state: RootErrorBoundaryState = { hasError: false, message: "" };

  static getDerivedStateFromError(error: unknown): RootErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error),
    };
  }

  componentDidCatch(error: unknown) {
    console.error("[PulseBet] erreur de rendu non gérée :", error);
    SplashScreen.hideAsync().catch(() => {});
  }

  private handleRetry = () => {
    // Réinitialise les caches de requêtes : une donnée mise en cache corrompue
    // ferait replanter l'application dès le remontage.
    try {
      mobileQueryClient.clear();
    } catch {
      /* ignore */
    }
    this.setState({ hasError: false, message: "" });
  };

  render() {
    if (this.state.hasError) {
      return (
        <View style={styles.errorBoundaryRoot}>
          <Text style={styles.errorBoundaryTitle}>PULSE BET</Text>
          <Text style={styles.errorBoundaryBody}>
            Une actualisation de l’affichage est nécessaire.
          </Text>
          {this.state.message ? (
            <Text style={styles.errorBoundaryDetail} numberOfLines={4}>
              {this.state.message}
            </Text>
          ) : null}
          <Pressable
            onPress={this.handleRetry}
            style={styles.errorBoundaryBtn}
          >
            <Text style={styles.errorBoundaryBtnText}>Réessayer</Text>
          </Pressable>
        </View>
      );
    }
    return this.props.children;
  }
}

interface ScreenErrorBoundaryState {
  hasError: boolean;
  message: string;
}

/**
 * Filet de sécurité par écran : une page en erreur n'emporte plus toute
 * l'application (la barre de navigation reste utilisable) et la navigation
 * vers une autre page réinitialise automatiquement la frontière.
 */
export class ScreenErrorBoundary extends React.Component<
  { children: React.ReactNode; visible: boolean; resetOnReturn?: boolean },
  ScreenErrorBoundaryState
> {
  state: ScreenErrorBoundaryState = { hasError: false, message: "" };

  static getDerivedStateFromError(error: unknown): ScreenErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error),
    };
  }

  componentDidCatch(error: unknown) {
    console.error("[PulseBet] écran en erreur :", error);
  }

  componentDidUpdate(previous: Readonly<{ children: React.ReactNode; visible: boolean; resetOnReturn?: boolean }>) {
    if (this.props.resetOnReturn !== false && !previous.visible && this.props.visible && this.state.hasError) {
      this.setState({ hasError: false, message: "" });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <View style={styles.screenErrorRoot}>
          <Text style={styles.screenErrorTitle}>Affichage indisponible</Text>
          <Text style={styles.screenErrorBody}>
            Cette page a rencontré une erreur. Réessayez — le reste de
            l’application reste accessible.
          </Text>
          {this.state.message ? (
            <Text style={styles.screenErrorDetail} numberOfLines={4}>
              {this.state.message}
            </Text>
          ) : null}
          <Pressable
            onPress={() => this.setState({ hasError: false, message: "" })}
            style={styles.screenErrorBtn}
          >
            <Text style={styles.screenErrorBtnText}>Réessayer</Text>
          </Pressable>
        </View>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <View style={styles.root}>
      <RootErrorBoundary>
        <QueryClientProvider client={mobileQueryClient}>
          <SafeAreaProvider initialMetrics={initialWindowMetrics}>
            <RouterProvider initialHref="/">
              <AppProvider>
                <PushCoordinator />
                <RootBootCoordinator />
              </AppProvider>
            </RouterProvider>
          </SafeAreaProvider>
        </QueryClientProvider>
      </RootErrorBoundary>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.deep,
  },
  screenLayerVisible: {
    zIndex: 1,
  },
  screenLayerHidden: {
    opacity: 0,
    zIndex: 0,
  },
  screenOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: COLORS.deep,
    zIndex: 10,
  },
  errorBoundaryRoot: {
    flex: 1,
    backgroundColor: "#090D16",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 28,
  },
  errorBoundaryTitle: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "700",
    fontStyle: "italic",
    marginBottom: 10,
  },
  errorBoundaryBody: {
    color: "#9CA3AF",
    fontSize: 11.5,
    textAlign: "center",
    marginBottom: 20,
  },
  errorBoundaryBtn: {
    backgroundColor: "#E10014",
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 10,
  },
  errorBoundaryBtnText: {
    color: "#FFFFFF",
    fontSize: 11.5,
    fontWeight: "500",
  },
  errorBoundaryDetail: {
    color: "#4B5563",
    fontSize: 9,
    textAlign: "center",
    marginBottom: 14,
    maxWidth: 300,
  },
  screenErrorRoot: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 28,
  },
  screenErrorTitle: {
    color: COLORS.ink,
    fontSize: 15,
    fontWeight: "700",
    marginBottom: 8,
  },
  screenErrorBody: {
    color: COLORS.mist,
    fontSize: 11.5,
    textAlign: "center",
    marginBottom: 12,
  },
  screenErrorDetail: {
    color: "#9CA3AF",
    fontSize: 9,
    textAlign: "center",
    marginBottom: 14,
    maxWidth: 300,
  },
  screenErrorBtn: {
    backgroundColor: "#E10014",
    paddingHorizontal: 20,
    paddingVertical: 11,
    borderRadius: 10,
  },
  screenErrorBtnText: {
    color: "#FFFFFF",
    fontSize: 11.5,
    fontWeight: "500",
  },
});
