import Link from "next/link";
import { ChevronRight, FileText } from "lucide-react";
import { ensureSeeded } from "@/db/seed";
import { ensureContentPages, listPublishedPages } from "@/lib/content-pages";

export const dynamic = "force-dynamic";

/** Sommaire des pages d'information rédigées par l'administrateur. */
export default async function InfoIndexPage() {
  await ensureSeeded();
  await ensureContentPages();
  const pages = (await listPublishedPages()).filter((p) => p.showInMenu);

  return (
    <div className="mx-auto w-full max-w-[820px] px-2 pt-3 pb-10 lg:px-0">
      <h1 className="mb-2 font-display text-[17px] font-bold text-ink">Informations</h1>

      {pages.length ? (
        <ul className="glass-card divide-y divide-edge overflow-hidden rounded-2xl">
          {pages.map((p) => (
            <li key={p.slug}>
              <Link
                href={`/info/${p.slug}`}
                className="flex items-center gap-2.5 px-3.5 py-3 transition-colors hover:bg-white"
              >
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-elev text-mist">
                  <FileText className="h-4 w-4" strokeWidth={2.1} />
                </span>
                <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink">
                  {p.title}
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-dim" strokeWidth={2.2} />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="glass-card rounded-2xl px-4 py-6 text-center text-[11.5px] text-mist">
          Aucune page publiée pour l&apos;instant.
        </p>
      )}
    </div>
  );
}
