import "./src/lib/rn-polyfills";
import React, { useCallback, useEffect, useRef, useState } from "react";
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
import {
  ensureMobileFocusManagerBound,
  mobileQueryClient,
} from "@/lib/query-client";
import { RouterProvider, usePathname, useRouter } from "@/lib/router";
import {
  isBiometricModeActive,
  persistAuthToken,
  verifyBiometricUnlock,
} from "@/lib/http";
import { COLORS } from "@/theme/tokens";
import { InAppBrowserSheet } from "@/components/in-app-browser-sheet";
import { PushCoordinator } from "@/components/push-coordinator";
import { AutoOtaUpdateCoordinator } from "@/lib/ota-updates";

import IndexRedirect from "./app/index";
import AdminShellLayout from "./app/(main)/_layout";
import AuthScreen from "./app/auth";
import AdminScreen from "./app/(main)/admin";

// Maintient le splash système Android jusqu'au premier rendu du Splash HD React Native
SplashScreen.preventAutoHideAsync().catch(() => {});
ensureMobileFocusManagerBound();

/**
 * Application **Pulse Admin** — une seule zone : `/admin`.
 * Les routes de l'app joueur (matchs, paris, dépôt…) ne sont pas embarquées.
 */
function ActiveScreenSwitch() {
  const pathname = usePathname();

  if (pathname === "/" || pathname === "") {
    return (
      <>
        <StatusBar style="light" backgroundColor="#090D16" />
        <IndexRedirect />
      </>
    );
  }

  if (pathname === "/auth" || pathname.startsWith("/auth/")) {
    return (
      <View style={styles.authRoot}>
        <StatusBar style="dark" backgroundColor={COLORS.deep} />
        <AuthScreen />
        <InAppBrowserSheet />
      </View>
    );
  }

  // Toute autre route retombe sur l'administration (app mono-écran).
  return (
    <>
      <StatusBar style="dark" backgroundColor={COLORS.white} />
      <AdminShellLayout>
        <AdminScreen />
      </AdminShellLayout>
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
    try {
      if (await verifyBiometricUnlock()) setBiometricLocked(false);
    } catch {
      /* l'utilisateur peut réessayer ou utiliser son mot de passe */
    } finally {
      unlocking.current = false;
    }
  }, []);
  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) => {
      if (
        state === "background" &&
        user &&
        isBiometricModeActive() &&
        !unlocking.current
      )
        setBiometricLocked(true);
      if (state === "active" && biometricLocked) void unlock();
    });
    return () => listener.remove();
  }, [biometricLocked, unlock, user]);
  const usePassword = async () => {
    await persistAuthToken(null);
    applyUser(null);
    setBiometricLocked(false);
    router.replace("/auth");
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
    const minDisplay = setTimeout(() => setMinSplashDone(true), 900);
    return () => {
      clearTimeout(fallbackHide);
      clearTimeout(minDisplay);
    };
  }, [hideNativeSplash]);

  const splashReadyToExit = authReady && minSplashDone;

  return (
    <View style={styles.root} onLayout={hideNativeSplash}>
      <ActiveScreenSwitch />
      {biometricLocked && user ? (
        <View style={styles.lockOverlay}>
          <Text style={styles.lockTitle}>Pulse Admin est verrouillé</Text>
          <Pressable onPress={() => void unlock()} style={styles.lockBtn}>
            <Text style={styles.lockBtnText}>Déverrouiller avec la biométrie</Text>
          </Pressable>
          <Pressable onPress={() => void usePassword()} style={styles.lockBtn}>
            <Text style={styles.lockBtnText}>Utiliser le mot de passe</Text>
          </Pressable>
        </View>
      ) : null}
      {splashMounted ? (
        <PulseSplashScreen
          exiting={splashReadyToExit}
          onExited={() => setSplashMounted(false)}
        />
      ) : null}
    </View>
  );
}

interface RootWrapperState {
  hasError: boolean;
}

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  RootWrapperState
> {
  state: RootWrapperState = { hasError: false };

  static getDerivedStateFromError(): RootWrapperState {
    return { hasError: true };
  }

  componentDidCatch() {
    SplashScreen.hideAsync().catch(() => {});
  }

  private handleRetry = () => {
    this.setState({ hasError: false });
  };

  render() {
    if (this.state.hasError) {
      return (
        <View style={styles.errorBoundaryRoot}>
          <Text style={styles.errorBoundaryTitle}>PULSE ADMIN</Text>
          <Text style={styles.errorBoundaryBody}>
            Une actualisation de l’affichage est nécessaire.
          </Text>
          <Pressable onPress={this.handleRetry} style={styles.errorBoundaryBtn}>
            <Text style={styles.errorBoundaryBtnText}>Réessayer</Text>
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
                <AutoOtaUpdateCoordinator />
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
  authRoot: {
    flex: 1,
    backgroundColor: COLORS.deep,
  },
  lockOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 10000,
    backgroundColor: "#090D16",
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
  },
  lockTitle: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "600",
  },
  lockBtn: {
    padding: 12,
  },
  lockBtnText: {
    color: "#FFFFFF",
    fontSize: 13,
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
});
