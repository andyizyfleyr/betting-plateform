import React, { useEffect, useState } from "react";
import { BackHandler, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { ArrowLeft } from "lucide-react-native";
import { TransferCodeSheet } from "@/components/transfer-code-sheet";
import { PulseFlashLoader } from "@/components/pulse-flash-loader";
import { useApp } from "@/context/app-context";
import { api } from "@/lib/api";
import { getCachedWallet } from "@/lib/entity-cache";
import { eur } from "@/lib/format";
import { BALANCE_MASK, useBalanceHidden } from "@/lib/balance-visibility";
import { useActivePathname, useRouter } from "@/lib/router";
import { COLORS } from "@/theme/tokens";

export default function TransfertScreen() {
  const router = useRouter();
  const activePath = useActivePathname();
  const { user, authReady, sessionRestoring, betsVersion } = useApp();
  const hidden = useBalanceHidden();
  const [wallet, setWallet] = useState(() => getCachedWallet());
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { let active = true; void api.config().then(c => { if (active) setEnabled(c.transferCodesEnabled === true); }).catch(() => { if (active) setEnabled(false); }); return () => { active = false; }; }, []);
  useEffect(() => { if (!user) return; let active = true; void api.wallet({ forceRefresh: true }).then(w => { if (active) setWallet(w); }).catch(() => {}); return () => { active = false; }; }, [betsVersion, user]);
  useEffect(() => { if (!busy || activePath !== "/parametres/transfert") return; const sub = BackHandler.addEventListener("hardwareBackPress", () => true); return () => sub.remove(); }, [activePath, busy]);
  if ((!authReady || sessionRestoring) && !user) return <View style={styles.page}><PulseFlashLoader /></View>;
  if (!user) return <View style={styles.page}><Text style={styles.message}>Connectez-vous pour transférer.</Text><Pressable onPress={() => router.push("/auth?mode=login")}><Text style={{ color: COLORS.betclicRed, textAlign: "center" }}>Connexion</Text></Pressable></View>;
  return <ScrollView style={styles.page} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled"><View style={styles.header}><Pressable accessibilityRole="button" accessibilityLabel="Retour au compte" disabled={busy} onPress={() => router.back("/parametres")} style={[styles.back, busy && { opacity: 0.5 }]}><ArrowLeft size={17} color={COLORS.ink} /></Pressable><View style={{ flex: 1 }}><Text style={styles.eyebrow}>PORTEFEUILLE</Text><Text style={styles.title}>Transférer</Text><Text style={styles.subtitle}>Envoyez ou recevez avec un code</Text></View></View>{enabled === null ? <Text style={styles.message}>Chargement du service…</Text> : enabled ? <TransferCodeSheet embedded open onClose={() => router.back("/parametres")} onBusyChange={setBusy} withdrawable={hidden ? BALANCE_MASK : wallet?.summary.withdrawable == null ? "indisponible" : eur(wallet.summary.withdrawable)} withdrawableEur={wallet?.summary.withdrawable} /> : <Text style={styles.message}>Service de transfert indisponible. Réessayez plus tard.</Text>}</ScrollView>;
}
const styles = StyleSheet.create({ page: { flex: 1, backgroundColor: COLORS.deep }, content: { paddingHorizontal: 14, paddingTop: 14, paddingBottom: 32 }, header: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 20 }, back: { width: 40, height: 40, borderRadius: 20, backgroundColor: "white", borderWidth: 1, borderColor: "#e7e9ee", alignItems: "center", justifyContent: "center" }, eyebrow: { color: "#b81d2b", fontWeight: "700", fontSize: 9, letterSpacing: 1.5 }, title: { color: "#151b2b", fontWeight: "700", fontSize: 20 }, subtitle: { color: "#88909d", fontSize: 11, marginTop: 3 }, message: { color: "#7a8391", fontSize: 12, padding: 16 } });
