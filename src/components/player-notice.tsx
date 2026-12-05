"use client";

/**
 * Encart de consignes rédigé par l'administrateur (page Dépôt / Retrait).
 * Le texte vient de `/api/config` (réglage `player_texts`) : il change sans
 * redéploiement. Vide = rien ne s'affiche.
 */

import { Info } from "lucide-react";
import { usePlayerTexts } from "@/lib/player-texts-client";

export function PlayerNotice({ kind }: { kind: "deposit" | "withdrawal" }) {
  const texts = usePlayerTexts();
  const message = kind === "deposit" ? texts.depositHelp : texts.withdrawalHelp;
  if (!message) return null;

  return (
    <div className="flex items-start gap-2 rounded-xl border border-sky-500/25 bg-sky-500/8 px-3 py-2">
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-600" strokeWidth={2.4} />
      <p className="whitespace-pre-line text-[11px] leading-relaxed text-ink">{message}</p>
    </div>
  );
}
