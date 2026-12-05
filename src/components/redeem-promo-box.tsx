"use client";

/**
 * Saisie d'un code promo par le joueur (page Paramètres).
 * Le crédit est immédiat et ne peut être obtenu qu'une fois par code.
 */

import { useState } from "react";
import { Loader2, Ticket } from "lucide-react";
import { useApp } from "@/components/providers";
import { cn } from "@/lib/format";

export function RedeemPromoBox() {
  const { setBalance } = useApp();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const submit = async () => {
    const value = code.trim().toUpperCase();
    if (!value || busy) return;
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch("/api/promo/redeem", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: value }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        amount?: number;
        balance?: number;
        error?: string;
      };
      if (!res.ok) {
        setResult({ ok: false, text: data.error ?? "Code refusé" });
        return;
      }
      if (typeof data.balance === "number") setBalance(data.balance);
      setResult({ ok: true, text: `Code accepté : ${data.amount ?? 0} crédités sur ton solde.` });
      setCode("");
    } catch {
      setResult({ ok: false, text: "Connexion impossible" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-3.5">
      <div className="flex items-center gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-elev text-ink">
          <Ticket className="h-4 w-4" strokeWidth={2.1} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-display text-[11.5px] font-medium text-ink">J&apos;ai un code promo</p>
          <p className="text-[10px] text-mist">Crédité immédiatement, une seule fois par code.</p>
        </div>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <input
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          placeholder="BONUS123"
          maxLength={32}
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          onKeyDown={(e) => {
            if (e.key === "Enter") void submit();
          }}
          className="h-10 min-w-0 flex-1 rounded-xl border border-edge bg-white px-3 font-mono text-[12px] font-bold tracking-wider text-ink outline-none placeholder:font-normal placeholder:tracking-normal placeholder:text-dim focus:border-ink"
        />
        <button
          type="button"
          onClick={() => void submit()}
          disabled={busy || !code.trim()}
          className={cn(
            "inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-ink px-3.5 font-display text-[11px] font-semibold text-white active:scale-[0.99]",
            (busy || !code.trim()) && "opacity-50"
          )}
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          Utiliser
        </button>
      </div>
      {result ? (
        <p
          className={cn(
            "mt-2 rounded-lg px-2.5 py-1.5 text-[10.5px] font-medium",
            result.ok ? "bg-emerald-500/12 text-emerald-700" : "bg-betclic-red/10 text-betclic-red"
          )}
        >
          {result.text}
        </p>
      ) : null}
    </div>
  );
}
