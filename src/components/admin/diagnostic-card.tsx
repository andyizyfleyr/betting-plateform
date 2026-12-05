"use client";

/**
 * Carte « État du système » : une liste de contrôles en français simple.
 * Vert = tout va bien, orange = à surveiller, rouge = à réparer maintenant.
 * L'administrateur sait ainsi quoi faire sans appeler un développeur.
 */

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  CircleHelp,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Stethoscope,
} from "lucide-react";
import { cn } from "@/lib/format";

type Status = "ok" | "warn" | "error" | "info";

interface Check {
  id: string;
  label: string;
  status: Status;
  detail: string;
  hint?: string;
  value?: string | number;
}

interface Report {
  generatedAt: string;
  overall: Status;
  counts: Record<Status, number>;
  checks: Check[];
}

const STATUS_STYLE: Record<Status, { bg: string; fg: string; label: string }> = {
  ok: { bg: "bg-emerald-500/12", fg: "text-emerald-700", label: "OK" },
  warn: { bg: "bg-amber-400/18", fg: "text-amber-700", label: "À surveiller" },
  error: { bg: "bg-betclic-red/12", fg: "text-betclic-red", label: "À réparer" },
  info: { bg: "bg-slate-400/12", fg: "text-slate-600", label: "Info" },
};

function StatusIcon({ status }: { status: Status }) {
  if (status === "ok") return <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" strokeWidth={2.6} />;
  if (status === "warn") return <AlertTriangle className="h-3.5 w-3.5 text-amber-600" strokeWidth={2.6} />;
  if (status === "error") return <ShieldAlert className="h-3.5 w-3.5 text-betclic-red" strokeWidth={2.6} />;
  return <CircleHelp className="h-3.5 w-3.5 text-slate-500" strokeWidth={2.4} />;
}

function timeLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}

export function DiagnosticCard() {
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/diagnostic", { cache: "no-store" });
      if (!res.ok) {
        setError(res.status === 403 ? "Réservé aux administrateurs" : "Lecture impossible");
        return;
      }
      setReport((await res.json()) as Report);
    } catch {
      setError("Connexion impossible");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const attention = report ? report.counts.warn + report.counts.error : 0;

  return (
    <div className="glass-card rounded-2xl p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-1.5 font-display text-[14px] font-semibold text-ink">
            <Stethoscope className="h-4 w-4 text-sky-600" strokeWidth={2.3} />
            État du système
          </h2>
          <p className="mt-0.5 text-[10.5px] leading-relaxed text-mist">
            {report
              ? attention === 0
                ? `Tout va bien. Contrôlé à ${timeLabel(report.generatedAt)}.`
                : `${attention} point(s) à regarder. Contrôlé à ${timeLabel(report.generatedAt)}.`
              : "Vérification de la base, du téléphone marchand, des paiements et des applis."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-elev text-mist transition-colors hover:text-ink"
          aria-label="Relancer le contrôle"
        >
          {loading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={2.4} />
          )}
        </button>
      </div>

      {error ? (
        <p className="mt-3 rounded-lg bg-betclic-red/10 px-2.5 py-2 text-[11px] font-medium text-betclic-red">
          {error}
        </p>
      ) : null}

      {report ? (
        <ul className="mt-2.5 space-y-1.5">
          {report.checks.map((c) => {
            const style = STATUS_STYLE[c.status];
            return (
              <li
                key={c.id}
                className={cn("rounded-xl px-2.5 py-2", style.bg)}
                title={c.hint ?? undefined}
              >
                <div className="flex items-start gap-2">
                  <span className="mt-0.5 shrink-0">
                    <StatusIcon status={c.status} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="font-display text-[11.5px] font-semibold text-ink">{c.label}</p>
                      {c.status !== "ok" && c.status !== "info" ? (
                        <span className={cn("shrink-0 text-[9px] font-bold uppercase", style.fg)}>
                          {style.label}
                        </span>
                      ) : null}
                    </div>
                    <p className="text-[10.5px] leading-snug text-mist">{c.detail}</p>
                    {c.hint ? (
                      <p className={cn("mt-1 text-[10px] leading-snug font-medium", style.fg)}>
                        → {c.hint}
                      </p>
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : loading ? (
        <div className="flex items-center justify-center py-6">
          <Loader2 className="h-4 w-4 animate-spin text-dim" />
        </div>
      ) : null}
    </div>
  );
}
