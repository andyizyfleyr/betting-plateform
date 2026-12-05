/**
 * Pages de contenu éditables par l'administrateur (règles, conditions, jeu
 * responsable, FAQ, contact…).
 *
 * Objectif : plus jamais besoin de toucher au code pour changer un texte légal
 * ou ajouter une page d'information. Tout vit en base, tout s'édite depuis
 * l'admin, et les pages publiées sont visibles sur `/info/<slug>`.
 */

import { sql } from "drizzle-orm";
import { db } from "@/db";

export interface ContentPage {
  id: number;
  slug: string;
  title: string;
  body: string;
  published: boolean;
  showInMenu: boolean;
  position: number;
  updatedAt: string;
}

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Modèles de départ, écrits une seule fois puis modifiables par l'admin. */
const DEFAULT_PAGES: Array<Omit<ContentPage, "id" | "updatedAt">> = [
  {
    slug: "regles-des-paris",
    title: "Règles des paris",
    body: [
      "## Comment parier",
      "Choisis un match, clique sur la cote qui t'intéresse, saisis ta mise puis valide. Un ticket est créé immédiatement.",
      "",
      "## Mise minimale et maximale",
      "La mise minimale dépend de ta devise et s'affiche sous le champ de mise. Une mise maximale peut s'appliquer à certains marchés.",
      "",
      "## Règlement",
      "Un pari est réglé dès que le résultat officiel est connu. Les paris « en direct » restent réglés selon le résultat final.",
      "",
      "## Annulation",
      "Si un match est annulé ou reporté au-delà de 48 h, la mise est remboursée automatiquement.",
      "",
      "## Réclamation",
      "En cas de désaccord sur un règlement, ouvre une réclamation depuis ton ticket. L'équipe répond dans les 24 h.",
    ].join("\n"),
    published: true,
    showInMenu: true,
    position: 10,
  },
  {
    slug: "conditions-generales",
    title: "Conditions générales",
    body: [
      "## Objet",
      "Ce document définit les conditions d'utilisation du service de paris sportifs.",
      "",
      "## Compte joueur",
      "Un seul compte par personne. Le compte est strictement personnel et ne peut pas être cédé.",
      "",
      "## Âge légal",
      "L'inscription est réservée aux personnes majeures. Toute inscription frauduleuse entraîne la fermeture du compte.",
      "",
      "## Dépôts et retraits",
      "Les dépôts sont crédités après vérification du paiement. Les retraits sont traités par l'équipe, dans la limite des moyens de paiement disponibles.",
      "",
      "## Suspension",
      "L'exploitant peut suspendre un compte en cas de suspicion de fraude, de triche ou de manipulation des marchés.",
    ].join("\n"),
    published: true,
    showInMenu: true,
    position: 20,
  },
  {
    slug: "jeu-responsable",
    title: "Jeu responsable",
    body: [
      "## Le jeu doit rester un loisir",
      "Ne mise jamais plus que ce que tu peux perdre. Ne cherche pas à « te refaire » après une perte.",
      "",
      "## Limites personnelles",
      "Tu peux fixer toi-même un plafond de mise dans tes réglages, ou demander une suspension de compte à l'équipe.",
      "",
      "## Signaux d'alerte",
      "- Tu penses au jeu en permanence.",
      "- Tu empruntes de l'argent pour parier.",
      "- Tu caches tes paris à ton entourage.",
      "",
      "## Besoin d'aide ?",
      "Écris au support : une suspension temporaire peut être activée immédiatement, sans justification.",
    ].join("\n"),
    published: true,
    showInMenu: true,
    position: 30,
  },
  {
    slug: "confidentialite",
    title: "Confidentialité",
    body: [
      "## Données collectées",
      "Nous conservons ton nom, ton e-mail, ton pays et l'historique de tes opérations pour faire fonctionner ton compte.",
      "",
      "## Ce que nous ne faisons pas",
      "Nous ne vendons ni ne partageons tes données avec des tiers publicitaires.",
      "",
      "## Conservation",
      "Les données de jeu sont conservées le temps nécessaire à la comptabilité et aux obligations légales.",
      "",
      "## Tes droits",
      "Tu peux demander la correction ou la suppression de tes données depuis la messagerie du support.",
    ].join("\n"),
    published: true,
    showInMenu: true,
    position: 40,
  },
  {
    slug: "faq",
    title: "Questions fréquentes",
    body: [
      "## Mon dépôt n'apparaît pas",
      "Un dépôt par SMS est crédité dès que l'opérateur confirme. Si le SMS n'est pas reconnu, garde la référence de transaction et écris au support.",
      "",
      "## Combien de temps pour un retrait ?",
      "Les retraits sont traités manuellement, en général dans la journée.",
      "",
      "## Puis-je annuler un pari ?",
      "Un pari validé ne peut pas être annulé par le joueur. En cas d'erreur manifeste, écris au support.",
      "",
      "## Mon bonus est bloqué",
      "Le bonus se débloque après un certain volume de mises, à cote minimale. Le détail est affiché sur ton compte.",
    ].join("\n"),
    published: true,
    showInMenu: true,
    position: 50,
  },
  {
    slug: "contact",
    title: "Nous contacter",
    body: [
      "## Messagerie",
      "Le plus rapide : la messagerie intégrée, accessible depuis le bouton de discussion. Réponse sous 24 h.",
      "",
      "## Urgence de paiement",
      "Indique la référence de ta transaction (le « Ref » du SMS) pour un traitement immédiat.",
    ].join("\n"),
    published: true,
    showInMenu: true,
    position: 60,
  },
];

/** DDL idempotente + pages de départ (uniquement si la table est vide). */
export async function ensureContentPages(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS content_pages (
      id serial PRIMARY KEY,
      slug text NOT NULL UNIQUE,
      title text NOT NULL,
      body text NOT NULL DEFAULT '',
      published boolean NOT NULL DEFAULT true,
      show_in_menu boolean NOT NULL DEFAULT true,
      position integer NOT NULL DEFAULT 0,
      updated_by integer,
      updated_at timestamp NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS content_pages_position_idx ON content_pages (position, id)
  `);

  const count = await db.execute(sql`SELECT COUNT(*)::int AS n FROM content_pages`);
  const n = Number((count.rows?.[0] as { n?: number } | undefined)?.n ?? 0);
  if (n > 0) return;

  for (const page of DEFAULT_PAGES) {
    await db.execute(sql`
      INSERT INTO content_pages (slug, title, body, published, show_in_menu, position)
      VALUES (${page.slug}, ${page.title}, ${page.body}, ${page.published}, ${page.showInMenu}, ${page.position})
      ON CONFLICT (slug) DO NOTHING
    `);
  }
}

function rowToPage(r: Record<string, unknown>): ContentPage {
  return {
    id: Number(r.id),
    slug: String(r.slug),
    title: String(r.title),
    body: String(r.body ?? ""),
    published: Boolean(r.published),
    showInMenu: Boolean(r.show_in_menu),
    position: Number(r.position ?? 0),
    updatedAt: new Date(String(r.updated_at)).toISOString(),
  };
}

/** Pages publiées (menu public). */
export async function listPublishedPages(): Promise<ContentPage[]> {
  const res = await db.execute(sql`
    SELECT id, slug, title, body, published, show_in_menu, position, updated_at
    FROM content_pages WHERE published = true
    ORDER BY position, id
  `);
  return (res.rows as Array<Record<string, unknown>>).map(rowToPage);
}

/** Toutes les pages (admin). */
export async function listAllPages(): Promise<ContentPage[]> {
  const res = await db.execute(sql`
    SELECT id, slug, title, body, published, show_in_menu, position, updated_at
    FROM content_pages ORDER BY position, id
  `);
  return (res.rows as Array<Record<string, unknown>>).map(rowToPage);
}

export async function getPublishedPage(slug: string): Promise<ContentPage | null> {
  const res = await db.execute(sql`
    SELECT id, slug, title, body, published, show_in_menu, position, updated_at
    FROM content_pages WHERE slug = ${slug} AND published = true LIMIT 1
  `);
  const row = res.rows?.[0] as Record<string, unknown> | undefined;
  return row ? rowToPage(row) : null;
}

export interface PageInput {
  slug: string;
  title: string;
  body: string;
  published: boolean;
  showInMenu: boolean;
  position: number;
}

export function validatePageInput(input: Partial<PageInput>): string | null {
  if (!input.slug || !SLUG_RE.test(input.slug)) {
    return "Adresse invalide : lettres minuscules, chiffres et tirets uniquement (ex. regles-des-paris)";
  }
  if (!input.title || !input.title.trim()) return "Le titre est obligatoire";
  if (input.title.length > 120) return "Titre trop long (120 caractères maximum)";
  if ((input.body ?? "").length > 60_000) return "Texte trop long (60 000 caractères maximum)";
  return null;
}

export async function upsertPage(input: PageInput, actorId: number): Promise<ContentPage> {
  const res = await db.execute(sql`
    INSERT INTO content_pages (slug, title, body, published, show_in_menu, position, updated_by, updated_at)
    VALUES (${input.slug}, ${input.title.trim()}, ${input.body}, ${input.published}, ${input.showInMenu}, ${input.position}, ${actorId}, now())
    ON CONFLICT (slug) DO UPDATE SET
      title = EXCLUDED.title,
      body = EXCLUDED.body,
      published = EXCLUDED.published,
      show_in_menu = EXCLUDED.show_in_menu,
      position = EXCLUDED.position,
      updated_by = EXCLUDED.updated_by,
      updated_at = now()
    RETURNING id, slug, title, body, published, show_in_menu, position, updated_at
  `);
  return rowToPage(res.rows[0] as Record<string, unknown>);
}

export async function deletePage(id: number): Promise<boolean> {
  const res = await db.execute(sql`DELETE FROM content_pages WHERE id = ${id} RETURNING id`);
  return (res.rows?.length ?? 0) > 0;
}
