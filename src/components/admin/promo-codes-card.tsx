"use client";

/**
 * Carte « Codes promo » : l'administrateur crée un code, fixe le montant offert,
 * la limite d'utilisation et une date d'expiration. Le joueur saisit le code
 * dans l'app et reçoit le crédit une seule fois.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { cn } from "@/lib/format";

interface Promo {
  id: number;
  code: string;
  amount: number;
  maxUses: number;
  usedCount: number;
  active: boolean;
  note: string;
  expiresAt: string | null;
  createdAt: string;
}

function randomCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 6; i += 1) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return `BONUS${out}`;
}

function dateLabel(iso: string | null): string {
  if (!iso) return "sans expiration";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "sans expiration";
  return `jusqu'au ${d.toLocaleDateString("fr-FR")}`;
}

export function PromoCodesCard() {
  const [codes, setCodes] = useState<Promo[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [code, setCode] = useState(randomCode());
  const [amount, setAmount] = useState("5");
  const [maxUses, setMaxUses] = useState("50");
  const [expires, setExpires] = useState("");
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/promo", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as { codes: Promo[] };
        setCodes(data.codes ?? []);
      }
    } catch {
      setError("Chargement impossible");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const totalGiven = useMemo(
    () => codes.reduce((sum, c) => sum + c.amount * c.usedCount, 0),
    [codes]
  );

  const create = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/promo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          code,
          amount: Number(amount.replace(",", ".")),
          maxUses: Number(maxUses) || 0,
          note,
          expiresAt: expires ? new Date(`${expires}T23:59:59`).toISOString() : null,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { promo?: Promo; error?: string };
      if (!res.ok || !data.promo) {
        setError(data.error ?? "Création impossible");
        return;
      }
      setNotice(`Code ${data.promo.code} créé.`);
      setCode(randomCode());
      setNote("");
      await load();
    } catch {
      setError("Connexion impossible");
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (promo: Promo) => {
    await fetch("/api/admin/promo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "toggle", id: promo.id, active: !promo.active }),
    }).catch(() => undefined);
    await load();
  };

  const remove = async (promo: Promo) => {
    if (!window.confirm(`Supprimer le code ${promo.code} ? Les crédits déjà versés restent acquis.`)) return;
    await fetch("/api/admin/promo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete", id: promo.id }),
    }).catch(() => undefined);
    await load();
  };

  return (
    <section className="glass-card mb-3 rounded-2xl p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-1.5 font-display text-[12px] font-semibold text-ink">
            <span className="h-[14px] w-[3px] shrink-0 rounded-full bg-betclic-red" />
            Codes promo
          </h2>
          <p className="mt-0.5 text-[10px] leading-relaxed text-mist">
            Le joueur saisit le code dans ses Paramètres et reçoit le montant une seule fois.
          </p>
        </div>
        <span className="shrink-0 rounded-full bg-elev px-2 py-0.5 text-[9.5px] font-semibold text-mist">
          {totalGiven.toFixed(2)} offerts
        </span>
      </div>

      <div className="mt-2.5 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        <label className="col-span-2 block sm:col-span-1">
          <span className="mb-0.5 block text-[9px] font-semibold uppercase tracking-wider text-mist">Code</span>
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            className="h-9 w-full rounded-lg border border-edge bg-white px-2 font-mono text-[11px] font-bold tracking-wider text-ink outline-none focus:border-ink"
          />
        </label>
        <label className="block">
          <span className="mb-0.5 block text-[9px] font-semibold uppercase tracking-wider text-mist">Montant</span>
          <input
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal"
            className="h-9 w-full rounded-lg border border-edge bg-white px-2 text-[11px] text-ink outline-none focus:border-ink"
          />
        </label>
        <label className="block">
          <span className="mb-0.5 block text-[9px] font-semibold uppercase tracking-wider text-mist">
            Utilisations (0 = ∞)
          </span>
          <input
            value={maxUses}
            onChange={(e) => setMaxUses(e.target.value.replace(/[^0-9]/g, ""))}
            inputMode="numeric"
            className="h-9 w-full rounded-lg border border-edge bg-white px-2 text-[11px] text-ink outline-none focus:border-ink"
          />
        </label>
        <label className="block">
          <span className="mb-0.5 block text-[9px] font-semibold uppercase tracking-wider text-mist">
            Expire le
          </span>
          <input
            type="date"
            value={expires}
            onChange={(e) => setExpires(e.target.value)}
            className="h-9 w-full rounded-lg border border-edge bg-white px-2 text-[11px] text-ink outline-none"
          />
        </label>
      </div>
      <input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Note interne (ex. campagne Facebook décembre)"
        className="mt-1.5 h-9 w-full rounded-lg border border-edge bg-white px-2.5 text-[11px] text-ink outline-none placeholder:text-dim focus:border-ink"
      />

      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          onClick={() => void create()}
          disabled={busy}
          className={cn(
            "inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink px-3 font-display text-[10.5px] font-semibold text-white",
            busy && "opacity-60"
          )}
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" strokeWidth={2.6} />}
          Créer le code
        </button>
        <button
          type="button"
          onClick={() => setCode(randomCode())}
          className="h-9 rounded-lg border border-edge bg-white px-2.5 text-[10px] font-semibold text-mist"
        >
          Code au hasard
        </button>
      </div>

      {error ? (
        <p className="mt-2 rounded-lg bg-betclic-red/10 px-2.5 py-1.5 text-[10.5px] font-medium text-betclic-red">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="mt-2 rounded-lg bg-emerald-500/12 px-2.5 py-1.5 text-[10.5px] font-medium text-emerald-700">
          {notice}
        </p>
      ) : null}

      {loading ? (
        <div className="flex justify-center py-4">
          <Loader2 className="h-4 w-4 animate-spin text-dim" />
        </div>
      ) : codes.length ? (
        <ul className="mt-2.5 max-h-[260px] space-y-1 overflow-y-auto">
          {codes.map((c) => {
            const expired = c.expiresAt ? Date.parse(c.expiresAt) < Date.now() : false;
            const exhausted = c.maxUses > 0 && c.usedCount >= c.maxUses;
            return (
              <li
                key={c.id}
                className={cn(
                  "flex items-center gap-2 rounded-lg border px-2.5 py-1.5",
                  c.active && !expired && !exhausted
                    ? "border-edge bg-white"
                    : "border-edge bg-elev/50"
                )}
              >
                <span className="font-mono text-[11px] font-bold tracking-wider text-ink">{c.code}</span>
                <span className="text-[10px] text-mist">
                  {c.amount} · {c.usedCount}
                  {c.maxUses > 0 ? `/${c.maxUses}` : ""} utilisé(s) · {dateLabel(c.expiresAt)}
                </span>
                {expired ? (
                  <span className="rounded bg-amber-400/25 px-1.5 text-[8.5px] font-bold text-amber-800">
                    EXPIRÉ
                  </span>
                ) : exhausted ? (
                  <span className="rounded bg-slate-300/50 px-1.5 text-[8.5px] font-bold text-slate-600">
                    ÉPUISÉ
                  </span>
                ) : null}
                <span className="flex-1" />
                <button
                  type="button"
                  onClick={() => void toggle(c)}
                  className={cn(
                    "shrink-0 rounded-md px-2 py-0.5 text-[9px] font-bold",
                    c.active ? "bg-emerald-600 text-white" : "bg-slate-300 text-slate-700"
                  )}
                >
                  {c.active ? "Actif" : "Coupé"}
                </button>
                <button
                  type="button"
                  onClick={() => void remove(c)}
                  aria-label="Supprimer"
                  className="shrink-0 rounded-md p-1 text-dim hover:text-betclic-red"
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={2.2} />
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-2 text-[10.5px] text-mist">Aucun code pour le moment.</p>
      )}
    </section>
  );
}
