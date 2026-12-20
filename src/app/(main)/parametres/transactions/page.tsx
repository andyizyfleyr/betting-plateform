"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  History,
  RefreshCw,
  Loader2,
  X,
} from "lucide-react";
import { api, type ClientWalletData } from "@/lib/api";
import { getCachedWallet } from "@/lib/client-entity-cache";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { filterTransactions, paymentStatus, transactionGroup, TRANSACTION_FILTERS, type TransactionFilter } from "@/lib/transaction-display";
import { PullToRefresh } from "@/components/pull-to-refresh";
import {
  PulseFlashLoader,
  triggerRouteLoader,
} from "@/components/pulse-flash-loader";
import {
  InfiniteScrollSentinel,
  useInfiniteBatch,
} from "@/components/infinite-scroll-loader";
import { useApp } from "@/components/providers";
import { generateIdempotencyKey } from "@/lib/odds-lock";
import { cn, eur, formatPlacedAt } from "@/lib/format";

export default function TransactionsPage() {
  const router = useRouter();
  const { authReady, user, setBalance, toast, betsVersion } = useApp();
  const [wallet, setWallet] = useState<ClientWalletData | null>(() =>
    getCachedWallet()
  );
  const [kindFilter, setKindFilter] = useState<TransactionFilter>("all");
  const [loadError, setLoadError] = useState(false);
  const [selectedCancelId, setSelectedCancelId] = useState<number | null>(null);
  const [now] = useState(() => Date.now());
  const [cancellingId, setCancellingId] = useState<number | null>(null);
  const cancelSlotRef = useRef<Map<number, string>>(new Map());
  const cancelInFlightRef = useRef(false);

  const load = useCallback(
    async (forceRefresh = false) => {
      if (!user && authReady) return;
      try {
        const w = await api.wallet({ forceRefresh });
        // Fusion non destructive : un refresh qui revient sans entrées ne
        // vide jamais la liste déjà affichée (transaction en traitement).
        setWallet((prev) => {
          if (!prev) return w;
          const prevEntries = prev.entries ?? [];
          const nextEntries = w.entries ?? [];
          if (prevEntries.length > 0 && nextEntries.length === 0) {
            return { ...w, entries: prevEntries };
          }
          return w;
        });
        if (typeof w.balance === "number") setBalance(w.balance);
        setLoadError(false);
      } catch {
        setLoadError(true);
      }
    },
    [authReady, setBalance, user]
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(false);
    const id = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void load(false);
    }, 6_000);
    const onVisible = () => {
      if (!document.hidden) void load(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load, betsVersion, user?.balance]);

  const handlePullRefresh = useCallback(async () => {
    await load(true);
  }, [load]);

  const cancelWithdrawal = async (withdrawalId: number) => {
    if (cancellingId != null || cancelInFlightRef.current) return;
    cancelInFlightRef.current = true;
    const idemKey =
      cancelSlotRef.current.get(withdrawalId) ?? generateIdempotencyKey("wdcancel");
    cancelSlotRef.current.set(withdrawalId, idemKey);
    setCancellingId(withdrawalId);
    try {
      const res = await api.cancelWithdrawal(withdrawalId, idemKey);
      cancelSlotRef.current.delete(withdrawalId);
      setBalance(res.balance);
      void load();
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
  };

  const filteredTx = useMemo(() => filterTransactions(wallet?.entries ?? [], kindFilter), [wallet, kindFilter]);
  const batch = useInfiniteBatch(filteredTx.length, kindFilter);
  const visibleTx = useMemo(() => filteredTx.slice(0, batch.visibleCount), [filteredTx, batch.visibleCount]);

  if (!authReady && !user) {
    return <PulseFlashLoader />;
  }

  if (!user) {
    return (
      <div className="mx-auto w-full max-w-[1600px] px-2 pt-3 pb-6 lg:px-0">
        <div className="glass-card rounded-xl p-4 text-center">
          <p className="font-display text-[12px] font-medium text-ink">
            Connectez-vous pour consulter vos mouvements
          </p>
          <div className="mt-3 flex justify-center">
            <Link
              href="/auth?mode=login"
              className="btn-red rounded-xl px-4 py-2 text-[10.5px]"
            >
              Connexion
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <PullToRefresh onRefresh={handlePullRefresh}>
      <div className="mx-auto w-full max-w-[1080px] px-3 pb-10 pt-3 sm:px-5 lg:pt-6">
        <header className="mb-5 flex items-center gap-3">
          <button type="button" onClick={() => { if (typeof window !== "undefined" && window.history.length > 1) router.back(); else { triggerRouteLoader("/parametres"); router.push("/parametres"); } }} aria-label="Retour au compte" className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-[#e7e9ee] bg-white text-[#151b2b]"><ArrowLeft className="h-4 w-4" /></button>
          <div className="min-w-0"><p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#b81d2b]">PORTEFEUILLE</p><h1 className="text-xl font-bold tracking-tight text-[#151b2b]">Dernières opérations</h1><p className="mt-1 text-xs text-[#88909d]">Vos mouvements récents, en un coup d’œil</p></div>
        </header>
        <div className="mx-auto max-w-[760px] space-y-4">
          <section aria-label="Filtres des opérations" className="rounded-[20px] border border-[#e8eaf0] bg-white p-4">
            <div className="flex items-center justify-between gap-2"><div><h2 className="text-sm font-bold text-[#151b2b]">Historique</h2><p className="mt-1 text-[11px] text-[#89919e]">{wallet ? `${wallet.entries.length} mouvement${wallet.entries.length > 1 ? "s" : ""} chargé${wallet.entries.length > 1 ? "s" : ""} · Historique récent` : "Historique récent"}</p></div><button type="button" onClick={() => void load(true)} aria-label="Actualiser les opérations" className="grid h-10 w-10 place-items-center rounded-xl border border-[#e8eaf0] text-[#697385]"><RefreshCw className="h-4 w-4" /></button></div>
            <div className="no-scrollbar -mx-1 mt-3 flex gap-1.5 overflow-x-auto px-1 pb-1" aria-label="Filtrer les opérations">{TRANSACTION_FILTERS.map(({value,label}) => <button key={value} type="button" aria-pressed={kindFilter === value} onClick={() => setKindFilter(value)} className={cn("h-9 shrink-0 rounded-full border px-3.5 text-[11px] font-semibold", kindFilter === value ? "border-[#d7192d] bg-[#d7192d] text-white" : "border-[#e8eaf0] bg-white text-[#667080]")}>{label}</button>)}</div>
          </section>
          {loadError && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 p-3 text-xs text-amber-900"><span>{wallet ? "Actualisation impossible : les données affichées peuvent ne pas être à jour." : "Impossible de charger les opérations."}</span><button type="button" onClick={() => void load(true)} className="font-bold underline">Réessayer</button></div>}
          {wallet === null ? (!loadError && <div className="rounded-[20px] border border-[#e8eaf0] bg-white p-6"><PulseFlashLoader compact /></div>) : visibleTx.length === 0 ? <div className="rounded-[20px] border border-[#e8eaf0] bg-white px-5 py-9 text-center"><span className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-[#f4f5f7] text-[#8b93a0]"><History className="h-5 w-5" /></span><p className="mt-3 text-sm font-bold text-[#151b2b]">Aucune opération {kindFilter !== "all" ? "dans cette catégorie" : "pour le moment"}</p><p className="mt-1 text-xs text-[#89919e]">{kindFilter !== "all" ? "Essayez un autre filtre." : "Vos mouvements récents apparaîtront ici."}</p>{kindFilter !== "all" && <button type="button" onClick={() => setKindFilter("all")} className="mt-4 text-xs font-semibold text-betclic-red">Voir toutes les opérations</button>}</div> : <>
            <div className="space-y-2">{visibleTx.map((t, index) => {
              const group = transactionGroup(t, now);
              const showGroup = index === 0 || transactionGroup(visibleTx[index - 1], now) !== group;
              const positive = t.amount > 0, negative = t.amount < 0;
              const canCancel = t.type === "withdrawal" && t.canCancel && t.rawId != null;
              const status = paymentStatus(t);
              return <div key={t.id}>{showGroup && <h2 className="mb-2 mt-4 px-1 text-[10px] font-bold uppercase tracking-[0.12em] text-[#8e97a5]">{group}</h2>}<article className="flex items-center gap-3 rounded-2xl border border-[#e8eaf0] bg-white px-3.5 py-3"><span className={cn("grid h-10 w-10 shrink-0 place-items-center rounded-xl", positive ? "bg-[#eaf8f0] text-[#15803d]" : negative ? "bg-[#fff1f2] text-[#c91e32]" : "bg-[#f3f4f7] text-[#7b8492]")}>{positive ? <ArrowDownLeft className="h-4 w-4" /> : <ArrowUpRight className="h-4 w-4" />}</span><div className="min-w-0 flex-1"><p className="break-words text-xs font-bold text-[#151b2b]">{t.title}</p><p className="mt-1 break-words text-[11px] leading-relaxed text-[#89919e]">{t.subtitle} · {formatPlacedAt(t.createdAt)}</p>{status && <span className={cn("mt-1.5 inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold", status === "En attente" ? "bg-amber-50 text-amber-800" : "bg-[#f3f4f7] text-[#667080]")}>{status}</span>}</div><div className="flex shrink-0 flex-col items-end gap-2"><span className={cn("text-xs font-bold tabular-nums", positive ? "text-[#15803d]" : negative ? "text-[#c91e32]" : "text-[#667080]")}>{positive ? `+${eur(t.amount)}` : eur(t.amount)}</span>{canCancel && <button type="button" disabled={cancellingId != null} onClick={() => t.rawId != null && setSelectedCancelId(t.rawId)} className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-[#e8eaf0] px-2.5 text-[11px] font-semibold text-[#667080] disabled:opacity-50">{cancellingId === t.rawId ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3 w-3 text-betclic-red" />}Annuler</button>}</div></article></div>;
            })}</div>
            <InfiniteScrollSentinel hasMore={batch.hasMore} isLoadingMore={batch.isLoadingMore} onLoadMore={batch.loadMore} />
            {batch.hasMore && <button type="button" disabled={batch.isLoadingMore} onClick={batch.loadMore} className="w-full rounded-xl border border-[#e8eaf0] bg-white py-3 text-xs font-semibold text-[#525b6a] disabled:opacity-50">Afficher plus</button>}
          </>}
        </div>
      </div>
      <ConfirmDialog open={selectedCancelId != null} title="Annuler ce retrait ?" description="Le retrait en attente sera annulé et le montant recrédité sur votre solde." confirmLabel="Confirmer l’annulation" cancelLabel="Retour" onCancel={() => setSelectedCancelId(null)} onConfirm={() => { const id = selectedCancelId; setSelectedCancelId(null); if (id != null) void cancelWithdrawal(id); }} />
    </PullToRefresh>
  );
}
