import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

/** Hôte R2 public (logos personnalisés) — origin exact, jamais affiché. */
function r2RemotePattern(): { protocol: "https"; hostname: string; pathname: string } | null {
  try {
    const raw = process.env.NEXT_PUBLIC_R2_PUBLIC_ORIGIN;
    if (!raw) return null;
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    return { protocol: "https", hostname: u.hostname, pathname: "/**" };
  } catch {
    return null;
  }
}

const nextConfig: NextConfig = {
  poweredByHeader: false,
  images: {
    // #10 : borne à 1920 — le jeu par défaut de Next inclut 2048/3840, ce qui
    // sert des variantes géantes inutiles (hero carrousel, fonds).
    deviceSizes: [640, 750, 828, 1080, 1200, 1920],
    // #6b : logos d'équipes servis via /_next/image (redimensionnés ~500px → taille réelle).
    remotePatterns: [
      { protocol: "https", hostname: "a.espncdn.com", pathname: "/**" },
      { protocol: "https", hostname: "media.api-sports.io", pathname: "/**" },
      ...(r2RemotePattern() ? [r2RemotePattern()!] : []),
    ],
  },
  experimental: {
    optimisticRouting: true,
    staleTimes: {
      dynamic: 0,
      static: 60,
    },
  },
  async headers() {
    return [
      {
        source: "/Pulse-Bet-Android.apk",
        headers: [
          {
            key: "Content-Type",
            value: "application/vnd.android.package-archive",
          },
          {
            key: "Content-Disposition",
            value: 'attachment; filename="Pulse-Bet-Android.apk"',
          },
          {
            key: "Cache-Control",
            value: "public, max-age=3600, must-revalidate",
          },
        ],
      },
      {
        source: "/expo-sdk52/:file*.hbc",
        headers: [
          {
            key: "Content-Type",
            value: "application/javascript",
          },
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        source: "/expo-sdk52/assets/:asset*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
    ];
  },
};

// Nécessaire uniquement pour que `next dev` expose les bindings Cloudflare
// (Hyperdrive, etc.) au lieu d'un environnement Node nu.
if (process.env.NODE_ENV === "development") {
  initOpenNextCloudflareForDev();
}

export default nextConfig;
