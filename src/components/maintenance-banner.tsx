"use client";

/**
 * Bandeau d'information joueur (web).
 *
 * Affiche :
 * - le message de **maintenance** quand l'administration a fermé tout ou partie
 *   de la plateforme (paris, dépôts, retraits…) ;
 * - ou une **annonce** libre (promo, incident réseau) avec sa couleur.
 *
 * Lit `/api/config` (public, cache 60 s) : aucun rechargement de page requis,
 * l'information apparaît en moins d'une minute après l'enregistrement admin.
 */

import { useEffect, useState } from "react";
import { Info, TriangleAlert, Wrench, X } from "lucide-react";
import { cn } from "@/lib/format";

interface MaintenancePayload {
  active: boolean;
  message: string;
  endsAt: string | null;
  areas: string[];
  announce: {
    enabled: boolean;
    message: string;
    tone: "info" | "warning" | "critical";
    until: string | null;
  };
}

const AREA_TEXT: Record<string, string> = {
  bets: "paris",
  deposits: "dépôts",
  withdrawals: "retraits",
  signups: "inscriptions",
};

function endLabel(iso: string | null): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const date = new Date(t);
  return `Retour prévu : ${date.toLocaleString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })}`;
}

export function MaintenanceBanner() {
  const [state, setState] = useState<MaintenancePayload | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);

  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const res = await fetch("/api/config", { cache: "no-store" });
        if (!res.ok) return;
        const body = (await res.json()) as { maintenance?: MaintenancePayload };
        if (!stop && body.maintenance) setState(body.maintenance);
      } catch {
        /* silencieux : un bandeau ne doit jamais gêner la navigation */
      }
    };
    void load();
    const id = setInterval(load, 60_000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, []);

  if (!state) return null;

  const isMaintenance = state.active;
  const showAnnounce = state.announce?.enabled && state.announce.message;
  if (!isMaintenance && !showAnnounce) return null;

  const key = `${isMaintenance ? state.message : ""}|${showAnnounce ? state.announce.message : ""}`;
  if (dismissed === key) return null;

  const tone = isMaintenance ? "critical" : state.announce.tone;
  const message = isMaintenance ? state.message : state.announce.message;
  const areas = state.areas.map((a) => AREA_TEXT[a] ?? a).filter(Boolean);
  const suffix = isMaintenance
    ? [areas.length ? `Suspendu : ${areas.join(", ")}.` : "", endLabel(state.endsAt)].filter(Boolean).join(" ")
    : endLabel(state.announce.until);

  const Icon = isMaintenance ? Wrench : tone === "critical" ? TriangleAlert : Info;

  return (
    <div
      className={cn(
        "relative z-[70] flex items-start gap-2 px-3 py-2 text-[11px] font-medium leading-snug",
        tone === "critical" && "bg-betclic-red text-white",
        tone === "warning" && "bg-amber-400 text-amber-950",
        tone === "info" && "bg-sky-600 text-white"
      )}
      role="status"
      aria-live="polite"
    >
      <Icon className="mt-px h-3.5 w-3.5 shrink-0" strokeWidth={2.4} />
      <div className="min-w-0 flex-1">
        <p>{message}</p>
        {suffix ? <p className="mt-0.5 text-[10px] opacity-80">{suffix}</p> : null}
      </div>
      <button
        type="button"
        onClick={() => setDismissed(key)}
        aria-label="Masquer l'information"
        className="mt-px shrink-0 opacity-70 active:opacity-100"
      >
        <X className="h-3.5 w-3.5" strokeWidth={2.6} />
      </button>
    </div>
  );
}
