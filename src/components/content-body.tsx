import type { ReactNode } from "react";

/**
 * Rendu du texte écrit par l'administrateur dans l'éditeur de pages.
 * Format volontairement simple (pas de HTML, donc rien à casser) :
 *   `## Titre`   → sous-titre
 *   `- texte`    → puce
 *   `**gras**`   → gras en ligne
 *   ligne vide   → nouveau paragraphe
 */

function inline(text: string, keyPrefix: string): ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean);
  return parts.map((part, i) =>
    part.startsWith("**") && part.endsWith("**") ? (
      <strong key={`${keyPrefix}-${i}`} className="font-semibold text-ink">
        {part.slice(2, -2)}
      </strong>
    ) : (
      <span key={`${keyPrefix}-${i}`}>{part}</span>
    )
  );
}

export function ContentBody({ body }: { body: string }) {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let paragraph: string[] = [];
  let bullets: string[] = [];

  const flushParagraph = () => {
    if (!paragraph.length) return;
    const key = `p-${blocks.length}`;
    blocks.push(
      <p key={key} className="text-[12px] leading-relaxed text-ink/85">
        {inline(paragraph.join(" "), key)}
      </p>
    );
    paragraph = [];
  };

  const flushBullets = () => {
    if (!bullets.length) return;
    const key = `ul-${blocks.length}`;
    blocks.push(
      <ul key={key} className="ml-4 list-disc space-y-1 text-[12px] leading-relaxed text-ink/85">
        {bullets.map((item, i) => (
          <li key={`${key}-${i}`}>{inline(item, `${key}-${i}`)}</li>
        ))}
      </ul>
    );
    bullets = [];
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      flushParagraph();
      flushBullets();
      continue;
    }
    if (line.startsWith("## ")) {
      flushParagraph();
      flushBullets();
      blocks.push(
        <h2
          key={`h-${blocks.length}`}
          className="mt-1 font-display text-[13.5px] font-semibold text-ink"
        >
          {inline(line.slice(3).trim(), `h-${blocks.length}`)}
        </h2>
      );
      continue;
    }
    if (line.startsWith("- ")) {
      flushParagraph();
      bullets.push(line.slice(2).trim());
      continue;
    }
    flushBullets();
    paragraph.push(line.trim());
  }
  flushParagraph();
  flushBullets();

  return <div className="flex flex-col gap-2.5">{blocks}</div>;
}
