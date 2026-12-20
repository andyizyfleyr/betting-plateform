import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  InteractionManager,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { PullToRefresh } from "@/components/pull-to-refresh";
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  History,
  RefreshCw,
  X,
} from "lucide-react-native";
import { PulseFlashLoader } from "@/components/pulse-flash-loader";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { filterTransactions, paymentStatus, transactionGroup, TRANSACTION_FILTERS, type TransactionFilter } from "@/lib/transaction-display";
import {
  InfiniteScrollLoader,
  useInfiniteBatch,
} from "@/components/infinite-scroll-loader";
import { useApp } from "@/context/app-context";
import {
  api,
  type ClientWalletData,
  type ClientWalletEntry,
} from "@/lib/api";
import {
  getCachedWallet,
  getCachedWalletUpdatedAt,
} from "@/lib/entity-cache";
import { eur, formatPlacedAt } from "@/lib/format";
import { createIdempotencyKey } from "@/lib/http";
import { useRouter } from "@/lib/router";
import { COLORS } from "@/theme/tokens";

function walletTxSignature(w: ClientWalletData | null): string {
  if (!w) return "";
  return JSON.stringify([w.balance, w.entries]);
}

const TransactionRow = memo(function TransactionRow({ item, cancelling, busy, onCancel }: { item: ClientWalletEntry; cancelling: boolean; busy: boolean; onCancel: (rawId: number) => void }) {
  const positive = item.amount > 0;
  const negative = item.amount < 0;
  const canCancel = item.type === "withdrawal" && item.canCancel && item.rawId != null;
  const status = paymentStatus(item);
  return <View style={styles.txRow}><View style={styles.txLeft}><View style={[styles.txIconCircle, positive ? styles.txIconPos : negative ? styles.txIconNeg : styles.txIconNeutral]}>{positive ? <ArrowDownLeft size={16} color={COLORS.win} /> : <ArrowUpRight size={16} color={negative ? COLORS.betclicRed : "#7b8492"} />}</View><View style={{flex: 1, minWidth: 0}}><Text numberOfLines={2} style={styles.txTitle}>{item.title}</Text><Text numberOfLines={2} style={styles.txSub}>{item.subtitle} · {formatPlacedAt(item.createdAt)}</Text>{status ? <Text style={[styles.statusBadge, status === "En attente" ? styles.pendingBadge : styles.neutralBadge]}>{status}</Text> : null}</View></View><View style={styles.txRight}><Text style={[styles.txAmount, {color: positive ? COLORS.win : negative ? COLORS.betclicRed : "#667080"}]}>{positive ? `+${eur(item.amount)}` : negative ? `-${eur(Math.abs(item.amount))}` : eur(0)}</Text>{canCancel ? <Pressable accessibilityRole="button" accessibilityLabel="Annuler ce retrait" disabled={busy} onPress={() => item.rawId != null && onCancel(item.rawId)} style={[styles.cancelBtn, busy && {opacity: 0.5}]}>{cancelling ? <ActivityIndicator size="small" color={COLORS.ink} /> : <X size={12} color={COLORS.betclicRed} />}<Text style={styles.cancelBtnText}>Annuler</Text></Pressable> : null}</View></View>;
});

export default function TransactionsScreen() {
  const router = useRouter();
  const { authReady, sessionRestoring, user, setBalance, toast, betsVersion } =
    useApp();

  const userId = user?.id ?? null;
  const userBalance = user?.balance ?? 0;
  const userBalanceRef = useRef(userBalance);
  useEffect(() => {
    userBalanceRef.current = userBalance;
  }, [userBalance]);

  const [wallet, setWallet] = useState<ClientWalletData | null>(() =>
    getCachedWallet()
  );
  const [kindFilter, setKindFilter] = useState<TransactionFilter>("all");
  const [loadError, setLoadError] = useState(false);
  const [selectedCancelId, setSelectedCancelId] = useState<number | null>(null);
  const [now] = useState(() => Date.now());
  const [cancellingId, setCancellingId] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const cancelSlotRef = useRef<Map<number, string>>(new Map());
  const cancelInFlightRef = useRef(false);

  const load = useCallback(
    async (forceRefresh = false) => {
      if (userId == null && !sessionRestoring) return;
      try {
        const w = await api.wallet({ forceRefresh });
        // Fusion non destructive : on ne vide jamais la liste connue si un
        // refresh revient sans entrées (transaction en cours de traitement).
        setWallet((prev) => {
          if (walletTxSignature(prev) === walletTxSignature(w)) return prev;
          const prevEntries = prev?.entries ?? [];
          const nextEntries = w.entries ?? [];
          if (prevEntries.length > 0 && nextEntries.length === 0) {
            return { ...w, entries: prevEntries };
          }
          return w;
        });
        if (
          typeof w.balance === "number" &&
          Math.abs(userBalanceRef.current - w.balance) > 1e-5
        ) {
          setBalance(w.balance);
        }
        setLoadError(false);
      } catch {
        setLoadError(true);
      }
    },
    [sessionRestoring, setBalance, userId]
  );

  useEffect(() => {
    if (userId == null && !sessionRestoring) return;
    const cached = getCachedWallet();
    const freshEnough =
      cached !== null && Date.now() - getCachedWalletUpdatedAt() < 4_500;

    let interactionTask: ReturnType<
      typeof InteractionManager.runAfterInteractions
    > | null = null;
    if (!freshEnough) {
      interactionTask = InteractionManager.runAfterInteractions(() => {
        void load(false);
      });
    }

    const id = setInterval(() => void load(false), 8_000);
    return () => {
      interactionTask?.cancel();
      clearInterval(id);
    };
  }, [load, betsVersion, sessionRestoring, userId]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load(true);
    setRefreshing(false);
  }, [load]);

  const cancelWithdrawal = useCallback(
    async (withdrawalId: number) => {
      if (cancellingId != null || cancelInFlightRef.current) return;
      cancelInFlightRef.current = true;
      const idemKey =
        cancelSlotRef.current.get(withdrawalId) ??
        createIdempotencyKey("wdcancel");
      cancelSlotRef.current.set(withdrawalId, idemKey);
      setCancellingId(withdrawalId);
      try {
        const res = await api.cancelWithdrawal(withdrawalId, idemKey);
        cancelSlotRef.current.delete(withdrawalId);
        setBalance(res.balance);
        void load(true);
        toast({ kind: "success", title: "Retrait annulé et recrédité" });
      } catch (e) {
        toast({
          kind: "error",
          title: "Annulation impossible",
          description: e instanceof Error ? e.message : undefined,
        });
      } finally {
        cancelInFlightRef.current = false;
        setCancellingId(null);
      }
    },
    [cancellingId, load, setBalance, toast]
  );

  const filteredTx = useMemo(() => filterTransactions(wallet?.entries ?? [], kindFilter), [wallet, kindFilter]);
  const { visibleItems: visibleTx, hasMore, loadMore, onScrollCheck } = useInfiniteBatch(filteredTx, 10, kindFilter);

  if ((!authReady || sessionRestoring) && !user) {
    return (
      <View style={styles.page}>
        <PulseFlashLoader />
      </View>
    );
  }

  if (!user) {
    return (
      <View style={[styles.page, styles.guestWrap]}>
        <View style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>
            Connectez-vous pour consulter vos mouvements
          </Text>
          <Pressable
            onPress={() => router.push("/auth?mode=login")}
            style={styles.redBtn}
          >
            <Text style={styles.redBtnText}>Connexion</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return <>
    <PullToRefresh refreshing={refreshing} onRefresh={onRefresh}>
      <ScrollView style={styles.page} contentContainerStyle={styles.content} stickyHeaderIndices={[1]} showsVerticalScrollIndicator={false} overScrollMode="never" onScroll={onScrollCheck} scrollEventThrottle={16}>
        <View style={styles.headerRow}><Pressable accessibilityRole="button" accessibilityLabel="Retour au compte" onPress={() => router.back("/parametres")} style={styles.roundBackBtn}><ArrowLeft size={16} color={COLORS.ink} /></Pressable><View style={{flex: 1}}><Text style={styles.eyebrow}>PORTEFEUILLE</Text><Text style={styles.headerTitle}>Dernières opérations</Text><Text style={styles.headerSubtitle}>Vos mouvements récents, en un coup d’œil</Text></View></View>
        <View style={styles.stickyFilterWrap}><View style={styles.filterCard}><View style={styles.filterHeader}><View style={{flex: 1}}><Text style={styles.filterTitle}>Historique</Text><Text style={styles.filterSubtitle}>{wallet ? `${wallet.entries.length} mouvement${wallet.entries.length > 1 ? "s" : ""} chargé${wallet.entries.length > 1 ? "s" : ""} · Historique récent` : "Historique récent"}</Text></View><Pressable accessibilityRole="button" accessibilityLabel="Actualiser les opérations" onPress={() => void load(true)} style={styles.refreshBtn}><RefreshCw size={16} color="#697385" /></Pressable></View><ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>{TRANSACTION_FILTERS.map(({value,label}) => <Pressable key={value} accessibilityRole="button" accessibilityState={{selected: kindFilter === value}} onPress={() => setKindFilter(value)} style={[styles.filterPill, kindFilter === value && styles.filterPillActive]}><Text style={[styles.filterText, kindFilter === value && {color:"#fff"}]}>{label}</Text></Pressable>)}</ScrollView></View></View>
        <View style={styles.listArea}>
          {loadError ? <View accessibilityRole="alert" style={styles.errorBox}><Text style={styles.errorText}>{wallet ? "Actualisation impossible : les données affichées peuvent ne pas être à jour." : "Impossible de charger les opérations."}</Text><Pressable accessibilityRole="button" onPress={() => void load(true)}><Text style={styles.retryText}>Réessayer</Text></Pressable></View> : null}
          {wallet === null ? (!loadError ? <PulseFlashLoader compact /> : null) : visibleTx.length === 0 ? <View style={styles.emptyCard}><View style={styles.emptyIcon}><History size={20} color="#8b93a0" /></View><Text style={styles.emptyTitle}>Aucune opération {kindFilter !== "all" ? "dans cette catégorie" : "pour le moment"}</Text><Text style={styles.emptySub}>{kindFilter !== "all" ? "Essayez un autre filtre." : "Vos mouvements récents apparaîtront ici."}</Text>{kindFilter !== "all" ? <Pressable accessibilityRole="button" onPress={() => setKindFilter("all")}><Text style={styles.resetText}>Voir toutes les opérations</Text></Pressable> : null}</View> : <><View style={{gap: 8}}>{visibleTx.map((t,index) => <View key={t.id}>{(index === 0 || transactionGroup(visibleTx[index - 1], now) !== transactionGroup(t, now)) ? <Text style={styles.groupTitle}>{transactionGroup(t, now)}</Text> : null}<TransactionRow item={t} cancelling={cancellingId === t.rawId} busy={cancellingId != null} onCancel={setSelectedCancelId} /></View>)}</View><InfiniteScrollLoader hasMore={hasMore} />{hasMore ? <Pressable accessibilityRole="button" onPress={loadMore} style={styles.moreBtn}><Text style={styles.moreText}>Afficher plus</Text></Pressable> : null}</>}
        </View>
      </ScrollView>
    </PullToRefresh>
    <ConfirmDialog visible={selectedCancelId != null} title="Annuler ce retrait ?" description="Le retrait en attente sera annulé et le montant recrédité sur votre solde." confirmLabel="Confirmer l’annulation" cancelLabel="Retour" onCancel={() => setSelectedCancelId(null)} onConfirm={() => { const id = selectedCancelId; setSelectedCancelId(null); if (id != null) void cancelWithdrawal(id); }} />
  </>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: COLORS.deep },
  content: { paddingHorizontal: 14, paddingTop: 14, paddingBottom: 32 },
  guestWrap: { paddingHorizontal: 8, paddingTop: 16 },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 20 },
  roundBackBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: "#fff", borderWidth: 1, borderColor: "#e7e9ee", alignItems: "center", justifyContent: "center" },
  eyebrow: { color: "#b81d2b", fontWeight: "700", fontSize: 9, letterSpacing: 1.5 },
  headerTitle: { color: "#151b2b", fontWeight: "700", fontSize: 20, letterSpacing: -0.4 },
  headerSubtitle: { marginTop: 4, fontSize: 11, color: "#88909d" },
  stickyFilterWrap: { backgroundColor: COLORS.deep, paddingBottom: 8 },
  filterCard: { borderRadius: 20, borderWidth: 1, borderColor: "#e8eaf0", backgroundColor: "#fff", padding: 14 },
  filterHeader: { flexDirection: "row", alignItems: "center", gap: 8 },
  filterTitle: { fontSize: 14, fontWeight: "700", color: "#151b2b" },
  filterSubtitle: { marginTop: 4, fontSize: 10.5, color: "#89919e" },
  refreshBtn: { width: 40, height: 40, borderRadius: 12, borderWidth: 1, borderColor: "#e8eaf0", alignItems: "center", justifyContent: "center" },
  filterRow: { gap: 6, paddingTop: 12, paddingBottom: 2 },
  filterPill: { height: 36, paddingHorizontal: 14, borderRadius: 18, borderWidth: 1, borderColor: "#e8eaf0", backgroundColor: "#fff", justifyContent: "center" },
  filterPillActive: { borderColor: "#d7192d", backgroundColor: "#d7192d" },
  filterText: { fontSize: 11, fontWeight: "600", color: "#667080" },
  listArea: { gap: 8, paddingTop: 4 },
  groupTitle: { marginTop: 12, marginBottom: 8, paddingHorizontal: 2, fontSize: 10, fontWeight: "700", letterSpacing: 1, textTransform: "uppercase", color: "#8e97a5" },
  errorBox: { borderRadius: 12, backgroundColor: "#fffbeb", padding: 12, gap: 8 },
  errorText: { color: "#92400e", fontSize: 11, lineHeight: 16 },
  retryText: { color: "#92400e", fontSize: 11, fontWeight: "700", textDecorationLine: "underline" },
  emptyCard: { borderRadius: 20, borderWidth: 1, borderColor: "#e8eaf0", backgroundColor: "#fff", padding: 28, alignItems: "center" },
  emptyIcon: { width: 44, height: 44, borderRadius: 14, backgroundColor: "#f4f5f7", alignItems: "center", justifyContent: "center" },
  emptyTitle: { marginTop: 12, fontSize: 14, fontWeight: "700", color: "#151b2b", textAlign: "center" },
  emptySub: { marginTop: 5, fontSize: 11, color: "#89919e", textAlign: "center" },
  resetText: { marginTop: 16, color: COLORS.betclicRed, fontSize: 11, fontWeight: "700" },
  redBtn: { marginTop: 12, borderRadius: 12, backgroundColor: COLORS.betclicRed, paddingHorizontal: 16, paddingVertical: 8 },
  redBtnText: { fontSize: 10.5, fontWeight: "500", color: "#fff" },
  txRow: { borderRadius: 16, borderWidth: 1, borderColor: "#e8eaf0", backgroundColor: "#fff", paddingHorizontal: 14, paddingVertical: 12, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  txLeft: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 12 },
  txIconCircle: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  txIconPos: { backgroundColor: "#eaf8f0" }, txIconNeg: { backgroundColor: "#fff1f2" }, txIconNeutral: { backgroundColor: "#f3f4f7" },
  txTitle: { fontSize: 12, fontWeight: "700", color: "#151b2b" },
  txSub: { marginTop: 4, fontSize: 10.5, lineHeight: 15, color: "#89919e" },
  statusBadge: { overflow: "hidden", alignSelf: "flex-start", marginTop: 6, borderRadius: 12, paddingHorizontal: 8, paddingVertical: 2, fontSize: 10, fontWeight: "600" },
  pendingBadge: { backgroundColor: "#fffbeb", color: "#92400e" }, neutralBadge: { backgroundColor: "#f3f4f7", color: "#667080" },
  txRight: { alignItems: "flex-end", gap: 8 },
  txAmount: { fontSize: 12, fontWeight: "700", fontVariant: ["tabular-nums"] },
  cancelBtn: { minHeight: 32, borderRadius: 8, borderWidth: 1, borderColor: "#e8eaf0", paddingHorizontal: 10, flexDirection: "row", alignItems: "center", gap: 4 },
  cancelBtnText: { fontSize: 10.5, fontWeight: "600", color: "#667080" },
  moreBtn: { borderRadius: 12, borderWidth: 1, borderColor: "#e8eaf0", backgroundColor: "#fff", alignItems: "center", padding: 12 },
  moreText: { color: "#525b6a", fontSize: 11, fontWeight: "700" },
});
