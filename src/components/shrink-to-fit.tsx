"use client";

import { useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/format";

/**
 * Texte sur une seule ligne qui réduit automatiquement sa police pour
 * tenir dans la largeur disponible — jamais de troncature en « … ».
 *
 * Équivalent web de `adjustsFontSizeToFit` (React Native) : on mesure la
 * largeur du texte et on décroît la police de 0.5 px en 0.5 px jusqu'à ce
 * qu'elle tienne, avec `minFontSize` comme plancher.
 */
export function ShrinkToFit({
  text,
  className,
  baseFontSize = 13,
  minFontSize = 8.5,
}: {
  text: string;
  className?: string;
  baseFontSize?: number;
  minFontSize?: number;
}) {
  const ref = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      let size = baseFontSize;
      el.style.fontSize = `${size}px`;
      while (size > minFontSize && el.scrollWidth > el.clientWidth) {
        size = Math.max(minFontSize, size - 0.5);
        el.style.fontSize = `${size}px`;
      }
    };
    fit();
    const parent = el.parentElement;
    const ro = parent ? new ResizeObserver(fit) : null;
    if (parent && ro) ro.observe(parent);
    return () => ro?.disconnect();
  }, [text, baseFontSize, minFontSize]);

  return (
    <span ref={ref} className={cn("whitespace-nowrap", className)}>
      {text}
    </span>
  );
}
