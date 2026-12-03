import React, { useEffect } from "react";
import { StyleSheet, Text, View } from "react-native";
import { ShieldAlert } from "lucide-react-native";
import { PulseFlashLoader } from "@/components/pulse-flash-loader";
import { useApp } from "@/context/app-context";
import { useRouter } from "@/lib/router";
import { COLORS } from "@/theme/tokens";

/**
 * Point d'entrée de l'app **Pulse Admin** :
 * - non connecté → écran de connexion ;
 * - connecté admin → tableau de bord d'administration ;
 * - connecté non-admin → écran « accès réservé » (aucun écran joueur n'est
 *   embarqué dans cette application).
 */
export default function IndexRedirectScreen() {
  const { authReady, user } = useApp();
  const router = useRouter();
  const isAdmin = user?.role === "admin";

  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      router.replace("/auth");
      return;
    }
    if (isAdmin) router.replace("/admin");
  }, [authReady, isAdmin, router, user]);

  if (authReady && user && !isAdmin) {
    return (
      <View style={styles.wrap}>
        <ShieldAlert size={34} color={COLORS.betclicRed} strokeWidth={2.2} />
        <Text style={styles.title}>Accès réservé</Text>
        <Text style={styles.body}>
          Cette application est destinée aux administrateurs Pulse Bet.
          Déconnectez-vous puis reconnectez-vous avec un compte administrateur.
        </Text>
      </View>
    );
  }

  return <PulseFlashLoader fullScreen />;
}

const styles = StyleSheet.create({
  wrap: {
    flex: 1,
    backgroundColor: COLORS.deep,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 32,
    gap: 10,
  },
  title: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "700",
  },
  body: {
    color: "#9CA3AF",
    fontSize: 12,
    textAlign: "center",
    lineHeight: 18,
  },
});
