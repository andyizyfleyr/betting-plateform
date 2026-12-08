"use client";

import { useEffect } from "react";

/**
 * Filet de sécurité de la console admin : une erreur d'affichage d'un onglet
 * reste locale (bouton « Réessayer ») au lieu de remplacer toute la page par
 * l'écran d'erreur de Next.js.
 */
export default function AdminErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[admin] erreur d'affichage", error);
  }, [error]);

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="font-display text-[14px] font-semibold text-ink">Une erreur est survenue</p>
      <p className="max-w-sm text-[11px] text-mist">
        L&apos;affichage de cette section a rencontré une erreur. Réessayez — le reste de la
        console n&apos;est pas affecté.
      </p>
      <button
        type="button"
        onClick={() => reset()}
        className="rounded-xl border border-edge bg-white px-3 py-2 text-[11px] font-semibold text-ink active:scale-[0.98]"
      >
        Réessayer
      </button>
    </div>
  );
}
