"use client";

/**
 * Onglet « Contenu » : rédaction des pages d'information (règles, conditions,
 * jeu responsable, FAQ, contact, promos…).
 *
 * Le texte est publié immédiatement sur `/info/<adresse>`. Mise en forme simple :
 * `## Sous-titre`, `- puce`, `**gras**`, ligne vide = nouveau paragraphe.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Eye,
  FileText,
  Loader2,
  Plus,
  Save,
  Search,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/format";
import { PromoCodesCard } from "./promo-codes-card";

interface Page {
  id: number;
  slug: string;
  title: string;
  body: string;
  published: boolean;
  showInMenu: boolean;
  position: number;
  updatedAt: string;
}

interface Draft {
  slug: string;
  title: string;
  body: string;
  published: boolean;
  showInMenu: boolean;
  position: number;
  /** `null` = nouvelle page. */
  originalSlug: string | null;
}

const EMPTY: Draft = {
  slug: "",
  title: "",
  body: "",
  published: true,
  showInMenu: true,
  position: 100,
  originalSlug: null,
};

function slugify(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

export function ContentTab() {
  const [pages, setPages] = useState<Page[]>([]);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/pages", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as { pages: Page[] };
        setPages(data.pages ?? []);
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

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return pages;
    return pages.filter(
      (p) => p.title.toLowerCase().includes(q) || p.slug.includes(q)
    );
  }, [pages, query]);

  const open = (page: Page) => {
    setDraft({
      slug: page.slug,
      title: page.title,
      body: page.body,
      published: page.published,
      showInMenu: page.showInMenu,
      position: page.position,
      originalSlug: page.slug,
    });
    setError(null);
    setNotice(null);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/pages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: draft.slug,
          title: draft.title,
          body: draft.body,
          published: draft.published,
          showInMenu: draft.showInMenu,
          position: draft.position,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { page?: Page; error?: string };
      if (!res.ok || !data.page) {
        setError(data.error ?? "Enregistrement impossible");
        return;
      }
      setNotice(
        draft.published
          ? "Page enregistrée et visible sur le site."
          : "Page enregistrée en brouillon (invisible pour les joueurs)."
      );
      setDraft((d) => ({ ...d, originalSlug: data.page!.slug, slug: data.page!.slug }));
      await load();
    } catch {
      setError("Connexion impossible");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (page: Page) => {
    if (!window.confirm(`Supprimer définitivement la page « ${page.title} » ?`)) return;
    try {
      const res = await fetch(`/api/admin/pages?id=${page.id}`, { method: "DELETE" });
      if (!res.ok) {
        setError("Suppression impossible");
        return;
      }
      if (draft.originalSlug === page.slug) setDraft(EMPTY);
      setNotice("Page supprimée.");
      await load();
    } catch {
      setError("Connexion impossible");
    }
  };

  return (
    <div className="flex flex-col">
    <PromoCodesCard />
    <div className="grid grid-cols-1 gap-3 xl:grid-cols-[300px_minmax(0,1fr)]">
      {/* ── Liste ── */}
      <aside className="flex flex-col gap-2.5">
        <div className="flex h-10 items-center gap-2 rounded-xl border border-edge bg-white px-3">
          <Search className="h-4 w-4 shrink-0 text-dim" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Chercher une page…"
            className="w-full bg-transparent text-[11.5px] text-ink outline-none placeholder:text-dim"
          />
        </div>

        <button
          type="button"
          onClick={() => {
            setDraft(EMPTY);
            setError(null);
            setNotice(null);
          }}
          className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-ink font-display text-[11.5px] font-semibold text-white active:scale-[0.99]"
        >
          <Plus className="h-3.5 w-3.5" strokeWidth={2.6} />
          Nouvelle page
        </button>

        {loading ? (
          <div className="flex justify-center py-6">
            <Loader2 className="h-4 w-4 animate-spin text-dim" />
          </div>
        ) : (
          <ul className="glass-card divide-y divide-edge overflow-hidden rounded-2xl">
            {filtered.map((p) => (
              <li
                key={p.id}
                className={cn(
                  "flex items-center gap-1 px-2.5 py-2",
                  draft.originalSlug === p.slug && "bg-elev"
                )}
              >
                <button
                  type="button"
                  onClick={() => open(p)}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  <FileText className="h-3.5 w-3.5 shrink-0 text-mist" strokeWidth={2.2} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[11.5px] font-medium text-ink">{p.title}</span>
                    <span className="block truncate text-[9.5px] text-dim">/info/{p.slug}</span>
                  </span>
                  {!p.published ? (
                    <span className="shrink-0 rounded-full bg-amber-400/20 px-1.5 text-[8.5px] font-bold text-amber-700">
                      BROUILLON
                    </span>
                  ) : null}
                </button>
                <button
                  type="button"
                  onClick={() => void remove(p)}
                  aria-label="Supprimer"
                  className="shrink-0 rounded-md p-1 text-dim hover:text-betclic-red"
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={2.2} />
                </button>
              </li>
            ))}
            {!filtered.length ? (
              <li className="px-3 py-4 text-center text-[10.5px] text-mist">Aucune page.</li>
            ) : null}
          </ul>
        )}
      </aside>

      {/* ── Éditeur ── */}
      <section className="glass-card rounded-2xl p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 font-display text-[12px] font-semibold text-ink">
            <span className="h-[14px] w-[3px] shrink-0 rounded-full bg-betclic-red" />
            {draft.originalSlug ? "Modifier la page" : "Nouvelle page"}
          </h2>
          <div className="flex items-center gap-2">
            {draft.originalSlug ? (
              <a
                href={`/info/${draft.originalSlug}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-edge bg-white px-2.5 text-[10.5px] font-semibold text-ink"
              >
                <Eye className="h-3 w-3" strokeWidth={2.4} />
                Voir
              </a>
            ) : null}
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3 font-display text-[10.5px] font-semibold text-white",
                saving && "opacity-60"
              )}
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" strokeWidth={2.4} />
              )}
              Enregistrer
            </button>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-[10px] font-medium uppercase tracking-wider text-mist">
              Titre
            </span>
            <input
              value={draft.title}
              onChange={(e) =>
                setDraft((d) => ({
                  ...d,
                  title: e.target.value,
                  slug: d.originalSlug ? d.slug : slugify(e.target.value),
                }))
              }
              placeholder="Ex. Règles des paris"
              className="h-10 w-full rounded-xl border border-edge bg-white px-3 text-[12px] text-ink outline-none focus:border-ink"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-medium uppercase tracking-wider text-mist">
              Adresse (dans le lien)
            </span>
            <div className="flex h-10 items-center rounded-xl border border-edge bg-white px-3">
              <span className="shrink-0 text-[11px] text-dim">/info/</span>
              <input
                value={draft.slug}
                onChange={(e) => setDraft((d) => ({ ...d, slug: slugify(e.target.value) }))}
                placeholder="regles-des-paris"
                className="w-full bg-transparent text-[12px] text-ink outline-none"
              />
            </div>
          </label>
        </div>

        <label className="mt-2.5 block">
          <span className="mb-1 block text-[10px] font-medium uppercase tracking-wider text-mist">
            Texte de la page
          </span>
          <textarea
            value={draft.body}
            onChange={(e) => setDraft((d) => ({ ...d, body: e.target.value }))}
            rows={18}
            placeholder={"## Un sous-titre\nUn paragraphe normal.\n- une puce\n- une autre puce\n\n**Un mot en gras** au milieu d'une phrase."}
            className="w-full resize-y rounded-xl border border-edge bg-white px-3 py-2 font-mono text-[11.5px] leading-relaxed text-ink outline-none focus:border-ink"
          />
          <span className="mt-1 block text-[9.5px] text-mist">
            Mise en forme : <code className="rounded bg-elev px-1">## Titre</code> ·{" "}
            <code className="rounded bg-elev px-1">- puce</code> ·{" "}
            <code className="rounded bg-elev px-1">**gras**</code> · ligne vide = nouveau paragraphe.
          </span>
        </label>

        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setDraft((d) => ({ ...d, published: !d.published }))}
            className={cn(
              "h-9 rounded-xl px-3 text-[10.5px] font-semibold",
              draft.published ? "bg-emerald-600 text-white" : "bg-amber-400 text-amber-950"
            )}
          >
            {draft.published ? "Visible par les joueurs" : "Brouillon (invisible)"}
          </button>
          <button
            type="button"
            onClick={() => setDraft((d) => ({ ...d, showInMenu: !d.showInMenu }))}
            className={cn(
              "h-9 rounded-xl px-3 text-[10.5px] font-semibold",
              draft.showInMenu ? "bg-elev text-ink" : "bg-elev/50 text-dim"
            )}
          >
            {draft.showInMenu ? "Dans le sommaire Informations" : "Hors sommaire"}
          </button>
          <label className="flex items-center gap-1.5 text-[10px] text-mist">
            Ordre
            <input
              type="number"
              value={draft.position}
              onChange={(e) => setDraft((d) => ({ ...d, position: Number(e.target.value) || 0 }))}
              className="h-9 w-16 rounded-lg border border-edge bg-white px-2 text-[11px] text-ink outline-none"
            />
          </label>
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
      </section>
    </div>
    </div>
  );
}
