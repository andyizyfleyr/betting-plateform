"use client";

/**
 * Carte « Maintenance & annonce » de l'administration.
 *
 * Permet, sans développeur et sans déploiement :
 * - de fermer les paris / dépôts / retraits / inscriptions en un clic ;
 * - d'afficher un message aux joueurs (bandeau rouge) ;
 * - de publier une annonce libre (info, alerte ou incident) qui expire toute seule.
 *
 * Les blocages sont appliqués côté serveur (`lib/maintenance.ts`) : l'interface
 * ne fait que piloter le réglage `maintenance`.
 */

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Loader2, Megaphone, Save } from "lucide-react";
import { cn } from "@/lib/format";

interface MaintenanceSettings {
  enabled: boolean;
  message: string;
  blockBets: boolean;
  blockDeposits: boolean;
  blockWithdrawals: boolean;
  blockSignups: boolean;
  endsAt: string | null;
  announceEnabled: boolean;
  announceMessage: string;
  announceTone: "info" | "warning" | "critical";
  announceUntil: string | null;
}

const DEFAULTS: MaintenanceSettings = {
  enabled: false,
  message: "",
  blockBets: true,
  blockDeposits: true,
  blockWithdrawals: true,
  blockSignups: false,
  endsAt: null,
  announceEnabled: false,
  announceMessage: "",
  announceTone: "info",
  announceUntil: null,
};

/** `2026-12-05T18:30:00.000Z` → `2026-12-05T18:30` (valeur d'un input datetime-local). */
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const d = new Date(t - new Date(t).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}

function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function Switch({
  checked,
  onChange,
  label,
  hint,
  tone = "default",
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: string;
  tone?: "default" | "danger";
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={cn(
        "flex items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left transition-colors",
        checked
          ? tone === "danger"
            ? "border-betclic-red/40 bg-betclic-red/8"
            : "border-emerald-500/30 bg-emerald-500/8"
          : "border-edge bg-elev/40"
      )}
    >
      <span className="min-w-0">
        <span className="block font-display text-[11.5px] font-semibold text-ink">{label}</span>
        {hint ? <span className="block text-[10px] text-mist">{hint}</span> : null}
      </span>
      <span
        className={cn(
          "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors",
          checked ? (tone === "danger" ? "bg-betclic-red" : "bg-emerald-600") : "bg-slate-300"
        )}
      >
        <span
          className={cn(
            "inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform",
            checked ? "translate-x-5" : "translate-x-0.5"
          )}
        />
      </span>
    </button>
  );
}

export function MaintenanceCard({ onSaved }: { onSaved?: (msg: string) => void }) {
  const [value, setValue] = useState<MaintenanceSettings>(DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/settings?key=maintenance", { cache: "no-store" });
      if (res.ok) {
        const body = (await res.json()) as { settings?: Partial<MaintenanceSettings> };
        setValue({ ...DEFAULTS, ...(body.settings ?? {}) });
      }
    } catch {
      /* garde les valeurs par défaut */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "maintenance", value }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? "Enregistrement impossible");
        return;
      }
      setSaved(true);
      onSaved?.(
        value.enabled
          ? "Mode maintenance enregistré — les joueurs voient le bandeau"
          : value.announceEnabled
            ? "Annonce enregistrée"
            : "Maintenance désactivée"
      );
      setTimeout(() => setSaved(false), 2_500);
    } catch {
      setError("Connexion impossible");
    } finally {
      setSaving(false);
    }
  };

  const set = <K extends keyof MaintenanceSettings>(key: K, v: MaintenanceSettings[K]) =>
    setValue((prev) => ({ ...prev, [key]: v }));

  return (
    <div
      className={cn(
        "glass-card rounded-2xl p-3.5",
        value.enabled && "border border-betclic-red/40 bg-betclic-red/5"
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-1.5 font-display text-[12px] font-semibold text-ink">
            <span className="h-[14px] w-[3px] shrink-0 rounded-full bg-betclic-red" />
            Maintenance &amp; annonce
          </h2>
          <p className="mt-0.5 text-[10px] leading-relaxed text-mist">
            Ferme ce que tu veux en un clic. Toi, administrateur, tu n&apos;es jamais bloqué.
          </p>
        </div>
        <span
          className={cn(
            "shrink-0 rounded-full px-2 py-0.5 text-[9.5px] font-semibold uppercase",
            value.enabled ? "bg-betclic-red text-white" : "bg-elev text-dim"
          )}
        >
          {value.enabled ? "Fermé" : "Ouvert"}
        </span>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-6">
          <Loader2 className="h-4 w-4 animate-spin text-dim" />
        </div>
      ) : (
        <div className="mt-3 space-y-2.5">
          <Switch
            checked={value.enabled}
            onChange={(v) => set("enabled", v)}
            label="Mode maintenance"
            hint="Affiche le bandeau et bloque les zones cochées ci-dessous"
            tone="danger"
          />

          <div className={cn("grid grid-cols-1 gap-2 sm:grid-cols-2", !value.enabled && "opacity-60")}>
            <Switch
              checked={value.blockBets}
              onChange={(v) => set("blockBets", v)}
              label="Bloquer les paris"
              hint="Sports + pronostics"
            />
            <Switch
              checked={value.blockDeposits}
              onChange={(v) => set("blockDeposits", v)}
              label="Bloquer les dépôts"
              hint="Carte, SMS, dépôt manuel"
            />
            <Switch
              checked={value.blockWithdrawals}
              onChange={(v) => set("blockWithdrawals", v)}
              label="Bloquer les retraits"
            />
            <Switch
              checked={value.blockSignups}
              onChange={(v) => set("blockSignups", v)}
              label="Fermer les inscriptions"
            />
          </div>

          <label className="block">
            <span className="mb-1 block text-[10px] font-medium uppercase tracking-wider text-mist">
              Message affiché aux joueurs
            </span>
            <textarea
              value={value.message}
              onChange={(e) => set("message", e.target.value)}
              rows={2}
              placeholder="Ex. Maintenance technique en cours, retour dans 15 minutes."
              className="w-full resize-y rounded-xl border border-edge bg-elev/60 px-3 py-2 text-[12px] text-ink outline-none placeholder:text-dim focus:border-ink focus:bg-white"
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-[10px] font-medium uppercase tracking-wider text-mist">
              Retour prévu (facultatif)
            </span>
            <input
              type="datetime-local"
              value={toLocalInput(value.endsAt)}
              onChange={(e) => set("endsAt", fromLocalInput(e.target.value))}
              className="h-10 w-full rounded-xl border border-edge bg-elev/60 px-3 text-[12px] text-ink outline-none focus:border-ink focus:bg-white"
            />
          </label>

          {/* ─── Annonce libre ─── */}
          <div className="rounded-xl border border-edge bg-elev/30 p-2.5">
            <div className="flex items-center gap-1.5">
              <Megaphone className="h-3.5 w-3.5 text-sky-600" strokeWidth={2.3} />
              <p className="font-display text-[11.5px] font-semibold text-ink">Annonce (sans fermer)</p>
            </div>
            <div className="mt-2 space-y-2">
              <Switch
                checked={value.announceEnabled}
                onChange={(v) => set("announceEnabled", v)}
                label="Afficher une annonce aux joueurs"
              />
              <textarea
                value={value.announceMessage}
                onChange={(e) => set("announceMessage", e.target.value)}
                rows={2}
                placeholder="Ex. Nouveau : bonus 100 % sur le 3e dépôt ce week-end."
                className="w-full resize-y rounded-xl border border-edge bg-white px-3 py-2 text-[12px] text-ink outline-none placeholder:text-dim focus:border-ink"
              />
              <div className="flex flex-wrap items-center gap-2">
                {(
                  [
                    { id: "info", label: "Info" },
                    { id: "warning", label: "Alerte" },
                    { id: "critical", label: "Urgent" },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => set("announceTone", t.id)}
                    className={cn(
                      "h-8 rounded-lg px-2.5 font-display text-[10px] font-semibold",
                      value.announceTone === t.id
                        ? t.id === "info"
                          ? "bg-sky-600 text-white"
                          : t.id === "warning"
                            ? "bg-amber-400 text-amber-950"
                            : "bg-betclic-red text-white"
                        : "bg-elev text-mist"
                    )}
                  >
                    {t.label}
                  </button>
                ))}
                <input
                  type="datetime-local"
                  value={toLocalInput(value.announceUntil)}
                  onChange={(e) => set("announceUntil", fromLocalInput(e.target.value))}
                  className="h-8 flex-1 rounded-lg border border-edge bg-white px-2 text-[10.5px] text-ink outline-none"
                  title="Fin d'affichage (facultatif)"
                />
              </div>
            </div>
          </div>

          {error ? (
            <p className="flex items-center gap-1.5 rounded-lg bg-betclic-red/10 px-2.5 py-1.5 text-[10.5px] font-medium text-betclic-red">
              <AlertTriangle className="h-3 w-3" strokeWidth={2.4} />
              {error}
            </p>
          ) : null}

          <button
            type="button"
            onClick={() => void save()}
            disabled={saving}
            className={cn(
              "flex h-10 w-full items-center justify-center gap-1.5 rounded-xl font-display text-[11.5px] font-semibold text-white transition-all active:scale-[0.99]",
              saved ? "bg-emerald-600" : "bg-ink",
              saving && "opacity-60"
            )}
          >
            {saving ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" strokeWidth={2.4} />
            )}
            {saved ? "Enregistré" : "Enregistrer"}
          </button>
          <p className="text-center text-[9.5px] text-dim">
            Effet immédiat (moins d&apos;une minute côté joueurs). Chaque changement est inscrit au journal.
          </p>
        </div>
      )}
    </div>
  );
}
