"use client";

/**
 * Carte « Message aux joueurs » : notification sur le téléphone des joueurs.
 * L'administrateur choisit une audience, écrit un titre et un message, envoie.
 * L'historique montre combien d'appareils ont reçu le message et permet de
 * poursuivre un envoi resté en file.
 */

import { useCallback, useEffect, useState } from "react";
import { Loader2, Send, Users } from "lucide-react";
import { cn } from "@/lib/format";

type Audience = "all" | "active7" | "inactive30" | "balance" | "no_deposit";

interface AudienceDef {
  id: Audience;
  label: string;
  hint: string;
}

interface BroadcastRow {
  id: number;
  title: string;
  body: string;
  audience: Audience;
  targeted: number;
  sent: number;
  failed: number;
  pending: number;
  createdAt: string;
}

interface Progress {
  targeted: number;
  sent: number;
  pending: number;
  failed: number;
}

const AUDIENCE_SHORT: Record<string, string> = {
  all: "Tous",
  active7: "Actifs 7 j",
  inactive30: "Endormis 30 j",
  balance: "Avec solde",
  no_deposit: "Sans dépôt",
};

function dayLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function BroadcastCard() {
  const [audiences, setAudiences] = useState<AudienceDef[]>([]);
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const [history, setHistory] = useState<BroadcastRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [resuming, setResuming] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [audience, setAudience] = useState<Audience>("all");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/broadcast", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as {
          audiences: AudienceDef[];
          sizes: Record<string, number>;
          history: BroadcastRow[];
        };
        setAudiences(data.audiences ?? []);
        setSizes(data.sizes ?? {});
        setHistory(data.history ?? []);
      }
    } catch {
      /* silencieux */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const send = async () => {
    if (!title.trim() || !body.trim()) {
      setError("Écris un titre et un message.");
      return;
    }
    setSending(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/broadcast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "send", title, body, audience }),
      });
      const data = (await res.json().catch(() => ({}))) as { progress?: Progress; error?: string };
      if (!res.ok) {
        setError(data.error ?? "Envoi impossible");
        return;
      }
      const p = data.progress;
      setNotice(
        p
          ? `Message programmé pour ${p.targeted} appareil(s) — ${p.sent} envoyé(s)${
              p.pending > 0 ? `, ${p.pending} en cours` : ""
            }.`
          : "Message envoyé."
      );
      setTitle("");
      setBody("");
      await load();
    } catch {
      setError("Connexion impossible");
    } finally {
      setSending(false);
    }
  };

  const resume = async (id: number) => {
    setResuming(id);
    try {
      const res = await fetch("/api/admin/broadcast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resume", id }),
      });
      const data = (await res.json().catch(() => ({}))) as { progress?: Progress };
      if (data.progress) {
        setNotice(`Envoi poursuivi : ${data.progress.sent}/${data.progress.targeted}.`);
      }
      await load();
    } catch {
      setError("Connexion impossible");
    } finally {
      setResuming(null);
    }
  };

  const target = sizes[audience] ?? 0;
  const hasDevices = Object.values(sizes).some((n) => n > 0);

  return (
    <div className="glass-card rounded-2xl p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-1.5 font-display text-[12px] font-semibold text-ink">
            <span className="h-[14px] w-[3px] shrink-0 rounded-full bg-betclic-red" />
            Message aux joueurs
          </h2>
          <p className="mt-0.5 text-[10px] leading-relaxed text-mist">
            Notification sur le téléphone. Seuls les joueurs qui acceptent les notifications la reçoivent.
          </p>
        </div>
        <span className="flex shrink-0 items-center gap-1 rounded-full bg-elev px-2 py-0.5 text-[9.5px] font-semibold text-mist">
          <Users className="h-2.5 w-2.5" /> {sizes.all ?? 0}
        </span>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-6">
          <Loader2 className="h-4 w-4 animate-spin text-dim" />
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          {!hasDevices ? (
            <p className="rounded-lg bg-amber-400/15 px-2.5 py-2 text-[10.5px] leading-snug text-amber-800">
              Aucun téléphone enregistré pour l&apos;instant : les joueurs doivent ouvrir l&apos;appli
              mobile et accepter les notifications. Le message partira ensuite.
            </p>
          ) : null}

          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {audiences.map((a) => {
              const active = audience === a.id;
              const n = sizes[a.id] ?? 0;
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => setAudience(a.id)}
                  title={a.hint}
                  className={cn(
                    "flex items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-left",
                    active ? "border-ink bg-ink text-white" : "border-edge bg-elev/40 text-ink"
                  )}
                >
                  <span className="truncate text-[10.5px] font-semibold">{a.label}</span>
                  <span
                    className={cn(
                      "shrink-0 rounded-full px-1.5 text-[9.5px] font-semibold",
                      active ? "bg-white/20 text-white" : "bg-white text-mist"
                    )}
                  >
                    {n}
                  </span>
                </button>
              );
            })}
          </div>

          <input
            value={title}
            onChange={(e) => setTitle(e.target.value.slice(0, 80))}
            placeholder="Titre — ex. Bonus 100 % ce week-end"
            className="h-9 w-full rounded-xl border border-edge bg-elev/60 px-3 text-[11.5px] font-semibold text-ink outline-none placeholder:font-normal placeholder:text-dim focus:border-ink focus:bg-white"
          />
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value.slice(0, 400))}
            rows={3}
            placeholder="Message — ex. Dépose dès aujourd'hui et reçois 100 % de bonus sur ton 3e dépôt."
            className="w-full resize-y rounded-xl border border-edge bg-elev/60 px-3 py-2 text-[11.5px] text-ink outline-none placeholder:text-dim focus:border-ink focus:bg-white"
          />
          <div className="flex items-center justify-between text-[9.5px] text-dim">
            <span>{body.length}/400</span>
            <span>{target} appareil(s) recevront ce message</span>
          </div>

          {error ? (
            <p className="rounded-lg bg-betclic-red/10 px-2.5 py-1.5 text-[10.5px] font-medium text-betclic-red">
              {error}
            </p>
          ) : null}
          {notice ? (
            <p className="rounded-lg bg-emerald-500/12 px-2.5 py-1.5 text-[10.5px] font-medium text-emerald-700">
              {notice}
            </p>
          ) : null}

          <button
            type="button"
            onClick={() => void send()}
            disabled={sending || !title.trim() || !body.trim()}
            className={cn(
              "flex h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-ink font-display text-[11.5px] font-semibold text-white active:scale-[0.99]",
              (sending || !title.trim() || !body.trim()) && "opacity-50"
            )}
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-3.5 w-3.5" strokeWidth={2.4} />}
            {sending ? "Envoi en cours…" : "Envoyer la notification"}
          </button>

          {history.length ? (
            <div className="pt-1">
              <p className="mb-1 text-[9.5px] font-semibold uppercase tracking-wider text-dim">
                Derniers envois
              </p>
              <ul className="space-y-1">
                {history.slice(0, 5).map((h) => (
                  <li
                    key={h.id}
                    className="flex items-center justify-between gap-2 rounded-lg bg-elev/40 px-2.5 py-1.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[10.5px] font-semibold text-ink">{h.title}</p>
                      <p className="text-[9px] text-mist">
                        {dayLabel(h.createdAt)} · {AUDIENCE_SHORT[h.audience] ?? h.audience} ·{" "}
                        {h.sent}/{h.targeted} reçu(s)
                        {h.failed ? ` · ${h.failed} échec(s)` : ""}
                      </p>
                    </div>
                    {h.pending > 0 ? (
                      <button
                        type="button"
                        onClick={() => void resume(h.id)}
                        disabled={resuming === h.id}
                        className="shrink-0 rounded-lg bg-ink px-2 py-1 text-[9px] font-bold text-white"
                      >
                        {resuming === h.id ? "…" : "Poursuivre"}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
