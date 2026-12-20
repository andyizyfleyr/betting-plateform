import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { ensureSeeded } from "@/db/seed";
import { ensureContentPages, getPublishedPage, listPublishedPages } from "@/lib/content-pages";
import { ContentBody } from "@/components/content-body";
import { SPORTS_MARKET_RULES } from "@/lib/sports-market-rules";

export const dynamic = "force-dynamic";

/** Pages d'information (règles, conditions, FAQ…) — texte écrit par l'admin. */
export default async function InfoPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  await ensureSeeded();
  await ensureContentPages();

  const page = await getPublishedPage(slug);
  if (!page) notFound();

  const others = (await listPublishedPages()).filter((p) => p.slug !== page.slug && p.showInMenu);

  return (
    <div className="mx-auto w-full max-w-[820px] px-2 pt-3 pb-10 lg:px-0">
      <Link
        href="/info"
        className="mb-2 inline-flex items-center gap-1 text-[11px] font-medium text-mist hover:text-ink"
      >
        <ChevronLeft className="h-3.5 w-3.5" strokeWidth={2.4} />
        Informations
      </Link>

      <article className="glass-card rounded-2xl p-4 lg:p-5">
        <h1 className="font-display text-[17px] font-bold text-ink">{page.title}</h1>
        <p className="mt-0.5 text-[10px] text-dim">
          Mis à jour le{" "}
          {new Date(page.updatedAt).toLocaleDateString("fr-FR", {
            day: "2-digit",
            month: "long",
            year: "numeric",
          })}
        </p>
        <div className="mt-3">
          <ContentBody body={page.body} />
          {page.slug === "regles-des-paris" ? <ContentBody body={SPORTS_MARKET_RULES} /> : null}
        </div>
      </article>

      {others.length ? (
        <nav className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {others.map((p) => (
            <Link
              key={p.slug}
              href={`/info/${p.slug}`}
              className="glass-card rounded-xl px-3 py-2 text-[11.5px] font-medium text-ink transition-colors hover:bg-white"
            >
              {p.title}
            </Link>
          ))}
        </nav>
      ) : null}
    </div>
  );
}
