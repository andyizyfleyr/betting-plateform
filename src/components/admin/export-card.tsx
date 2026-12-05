"use client";

/**
 * Carte « Exports comptables » : fichiers CSV prêts pour Excel.
 * Sert à rapprocher les dépôts/retraits Mobile Money et à tenir la comptabilité
 * sans passer par un développeur.
 */

import { useState } from "react";
import { Download, FileSpreadsheet } from "lucide-react";
import { cn } from "@/lib/format";

type Kind = "deposits" | "withdrawals" | "bets" | "players";

const KINDS: { id: Kind; label: string; hint: string }[] = [
  { id: "deposits", label: "Dépôts", hint: "Montants reçus, moyens, références" },
  { id: "withdrawals", label: "Retraits", hint: "Demandes, statuts, destinations" },
  { id: "bets", label: "Paris", hint: "Mises, cotes, résultats" },
  { id: "players", label: "Joueurs", hint: "Inscriptions, soldes, pays" },
];

/** Dates par défaut : le mois en cours. */
function monthBounds(): { from: string; to: string } {
  const now = new Date();
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0));
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { from: iso(first), to: iso(last) };
}

export function ExportCard() {
  const initial = monthBounds();
  const [kind, setKind] = useState<Kind>("deposits");
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);

  const url = `/api/admin/export?type=${kind}&from=${from}&to=${to}`;

  return (
    <section className="glass-card rounded-xl p-4">
      <h2 className="flex items-center gap-1.5 font-display text-[12.5px] font-bold text-ink">
        <FileSpreadsheet className="h-4 w-4 text-emerald-600" strokeWidth={2.2} />
        Exports comptables (CSV)
      </h2>
      <p className="mt-1 text-[10.5px] leading-relaxed text-mist">
        Un fichier qui s&apos;ouvre dans Excel ou Google Sheets. Utile pour vérifier les
        mouvements Mobile Money et pour la comptabilité. Chaque export est noté au journal.
      </p>

      <div className="mt-2.5 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        {KINDS.map((k) => (
          <button
            key={k.id}
            type="button"
            title={k.hint}
            onClick={() => setKind(k.id)}
            className={cn(
              "rounded-xl border px-2 py-1.5 text-[10.5px] font-semibold",
              kind === k.id ? "border-ink bg-ink text-white" : "border-edge bg-white text-ink"
            )}
          >
            {k.label}
          </button>
        ))}
      </div>

      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">
          <span className="text-[9.5px] font-semibold uppercase tracking-wider text-mist">Du</span>
          <input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="h-9 rounded-xl border border-edge bg-white px-2 text-[11px] text-ink outline-none"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[9.5px] font-semibold uppercase tracking-wider text-mist">Au</span>
          <input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="h-9 rounded-xl border border-edge bg-white px-2 text-[11px] text-ink outline-none"
          />
        </label>
        <a
          href={url}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 font-display text-[10.5px] font-semibold text-white active:scale-[0.99]"
        >
          <Download className="h-3.5 w-3.5" strokeWidth={2.4} />
          Télécharger
        </a>
      </div>
    </section>
  );
}
