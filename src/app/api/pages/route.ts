import { NextResponse } from "next/server";
import { ensureSeeded } from "@/db/seed";
import { ensureContentPages, listPublishedPages } from "@/lib/content-pages";

export const dynamic = "force-dynamic";

/**
 * GET /api/pages — sommaire public des pages publiées (titre, adresse, ordre).
 * Aucun contenu long ici : il est chargé page par page.
 */
export async function GET() {
  try {
    await ensureSeeded();
    await ensureContentPages();
    const pages = await listPublishedPages();
    return NextResponse.json(
      {
        pages: pages.map((p) => ({
          slug: p.slug,
          title: p.title,
          showInMenu: p.showInMenu,
          position: p.position,
        })),
      },
      { headers: { "Cache-Control": "public, max-age=60, s-maxage=60" } }
    );
  } catch {
    return NextResponse.json({ pages: [] }, { status: 200 });
  }
}
