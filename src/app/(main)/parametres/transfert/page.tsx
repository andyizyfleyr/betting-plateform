"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { TransferCodeSheet } from "@/components/transfer-code-sheet";
import { useApp } from "@/components/providers";
import { PulseFlashLoader } from "@/components/pulse-flash-loader";
import { api } from "@/lib/api";
import { getCachedWallet } from "@/lib/client-entity-cache";
import { eur } from "@/lib/format";
import { BALANCE_MASK, useBalanceHidden } from "@/lib/balance-visibility";

export default function TransferPage() {
  const router = useRouter();
  const { authReady, user, betsVersion } = useApp();
  const hidden = useBalanceHidden();
  const [wallet, setWallet] = useState(() => getCachedWallet());
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void api.config.currency().then(c => { if (active) setEnabled(c.transferCodesEnabled === true); }).catch(() => { if (active) setEnabled(false); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!user) return;
    let active = true;
    void api.wallet({ forceRefresh: true }).then(w => { if (active) setWallet(w); }).catch(() => {});
    return () => { active = false; };
  }, [betsVersion, user]);
  if (!authReady && !user) return <PulseFlashLoader />;
  if (!user) return <div className="mx-auto max-w-lg p-5 text-center text-sm">Connectez-vous pour transférer. <Link className="text-betclic-red" href="/auth?mode=login">Connexion</Link></div>;
  return <div className="mx-auto w-full max-w-[1080px] px-3 pb-10 pt-3 sm:px-5 lg:pt-6"><div className="mb-5 flex items-center gap-3"><button type="button" disabled={busy} aria-label="Retour au compte" onClick={() => { if (window.history.length > 1) router.back(); else router.push("/parametres"); }} className="grid h-10 w-10 place-items-center rounded-full border border-[#e7e9ee] bg-white disabled:opacity-50"><ArrowLeft className="h-4 w-4" /></button><div><p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#b81d2b]">PORTEFEUILLE</p><h1 className="text-xl font-bold tracking-tight text-[#151b2b]">Transférer</h1><p className="mt-1 text-xs text-[#88909d]">Envoyez ou recevez avec un code</p></div></div><div className="mx-auto max-w-[680px]">{enabled === null ? <p role="status" className="rounded-xl bg-white p-4 text-xs text-[#7a8391]">Chargement du service…</p> : enabled ? <TransferCodeSheet embedded open onClose={() => router.push("/parametres")} onBusyChange={setBusy} withdrawable={hidden ? BALANCE_MASK : wallet?.summary.withdrawable == null ? "indisponible" : eur(wallet.summary.withdrawable)} withdrawableEur={wallet?.summary.withdrawable} /> : <p role="status" className="rounded-xl bg-white p-4 text-xs text-[#7a8391]">Service de transfert indisponible. Réessayez plus tard.</p>}</div></div>;
}
