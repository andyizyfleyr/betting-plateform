import { adminOtaAssetUrl } from "@/lib/public-assets";
import { NextRequest, NextResponse } from "next/server";
import adminMeta from "@/lib/admin-expo-meta.json";
import { appOriginHost, isAppOriginHost } from "@/lib/app-origin";

/**
 * Canal OTA **dédié à l'app admin** (`admin-app/`), séparé de `/api/expo`
 * (app joueur). Un bundle n'est publié que si `admin-app/scripts/export-admin-ota.js`
 * a écrit `public/admin-expo/*` et `src/lib/admin-expo-meta.json`.
 *
 * Aucun mélange possible entre les deux apps :
 * - runtimeVersion distinct (`pulse-admin-sdk52-v1`) ;
 * - tout binaire d'une autre génération reçoit `noUpdateAvailable` ;
 * - les assets sont servis sous `/admin-expo/…` uniquement.
 */

const MULTIPART_BOUNDARY = "pulse-admin-ota-v1";

interface AdminOtaAsset {
  hash: string;
  key: string;
  contentType: string;
  fileExtension: string;
  relativePath: string;
}

interface AdminOtaMeta {
  id: string;
  createdAt: string;
  appVersion: string;
  versionCode: number;
  runtimeVersion: string;
  sdkVersion: string;
  easProjectId: string | null;
  launchAsset: AdminOtaAsset;
  assets: AdminOtaAsset[];
}

// Le fichier est généré par `admin-app/scripts/export-admin-ota.js`.
const META = adminMeta as unknown as AdminOtaMeta;

const RUNTIME_VERSION: string = META.runtimeVersion || "pulse-admin-sdk52-v1";
const APP_VERSION: string = META.appVersion || "1.0.0";
const ANDROID_VERSION_CODE: number = META.versionCode || 1;
const EAS_PROJECT_ID: string | null = META.easProjectId ?? null;

function resolvePublicOrigin(req: NextRequest): string {
  const xfHost = req.headers.get("x-forwarded-host");
  const rawHost =
    xfHost?.split(",")[0]?.trim() ||
    req.headers.get("host")?.trim() ||
    appOriginHost();
  const cleanHost = rawHost.replace(/:443$/, "");
  const proto =
    isAppOriginHost(cleanHost) ||
    cleanHost.endsWith(".netlify.app") ||
    cleanHost.endsWith(".vercel.app") ||
    cleanHost.endsWith(".e2b.app") ||
    req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() === "https" ||
    req.nextUrl.protocol === "https:"
      ? "https"
      : "http";
  return `${proto}://${cleanHost}`;
}

function isUpdatesClient(req: NextRequest): boolean {
  const h = req.headers;
  if (
    h.get("expo-platform") ||
    h.get("exponent-platform") ||
    h.get("expo-protocol-version") ||
    h.get("expo-runtime-version") ||
    h.get("expo-updates-environment")
  ) {
    return true;
  }
  const accept = (h.get("accept") || "").toLowerCase();
  return (
    (accept.includes("multipart/mixed") || accept.includes("application/expo+json")) &&
    !accept.includes("text/html")
  );
}

function baseHeaders(protocolVersion: "0" | "1"): Record<string, string> {
  return {
    "expo-protocol-version": protocolVersion,
    "expo-sfv-version": "0",
    "expo-manifest-filters": "",
    "expo-server-defined-headers": "",
    "Cache-Control": "private, no-store, max-age=0",
    "CDN-Cache-Control": "private, no-store",
    "Access-Control-Allow-Origin": "*",
  };
}

function buildMultipart(
  parts: Array<{ name: "manifest" | "extensions" | "directive"; contentType: string; body: string }>,
  protocolVersion: "0" | "1"
): NextResponse {
  const chunks: string[] = [];
  for (const part of parts) {
    chunks.push(
      `--${MULTIPART_BOUNDARY}\r\n` +
        `Content-Disposition: form-data; name="${part.name}"\r\n` +
        `Content-Type: ${part.contentType}\r\n\r\n` +
        `${part.body}\r\n`
    );
  }
  chunks.push(`--${MULTIPART_BOUNDARY}--\r\n`);
  return new NextResponse(chunks.join(""), {
    status: 200,
    headers: {
      "Content-Type": `multipart/mixed; boundary=${MULTIPART_BOUNDARY}`,
      ...baseHeaders(protocolVersion),
    },
  });
}

function buildNoOp(acceptsMultipart: boolean): NextResponse {
  if (acceptsMultipart) {
    return buildMultipart(
      [
        {
          name: "directive",
          contentType: "application/json; charset=utf-8",
          body: JSON.stringify({ type: "noUpdateAvailable" }),
        },
      ],
      "1"
    );
  }
  return new NextResponse(null, { status: 204, headers: baseHeaders("1") });
}

export async function GET(req: NextRequest) {
  const origin = resolvePublicOrigin(req);

  // Page de contrôle pour un navigateur : état du canal, sans secret.
  if (!isUpdatesClient(req)) {
    const html = `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Pulse Admin · canal OTA</title>
<style>
  body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f4f5f7;color:#111827;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:16px}
  .card{width:100%;max-width:480px;background:#fff;border:1px solid #e5e7eb;border-radius:18px;padding:20px}
  h1{margin:0 0 4px;font-size:17px}
  .pill{display:inline-block;margin:8px 0 14px;padding:4px 10px;border-radius:999px;background:#dcfce7;color:#15803d;font-size:11px;font-weight:600}
  table{width:100%;border-collapse:collapse;font-size:12px}
  td{padding:6px 0;border-bottom:1px solid #f1f3f5;vertical-align:top}
  td:first-child{color:#6b7280;width:42%}
  code{font-family:ui-monospace,Menlo,monospace;font-size:11px;word-break:break-all}
</style></head>
<body><div class="card">
  <h1>Pulse Admin · canal OTA</h1>
  <span class="pill">Actif</span>
  <table>
    <tr><td>runtimeVersion</td><td><code>${RUNTIME_VERSION}</code></td></tr>
    <tr><td>Version app</td><td><code>${APP_VERSION} (${ANDROID_VERSION_CODE})</code></td></tr>
    <tr><td>Update ID</td><td><code>${META.id}</code></td></tr>
    <tr><td>Publié le</td><td><code>${META.createdAt}</code></td></tr>
    <tr><td>Bundle</td><td><code>${META.launchAsset.relativePath}</code></td></tr>
    <tr><td>Assets</td><td><code>${META.assets.length}</code></td></tr>
  </table>
</div></body></html>`;
    return new NextResponse(html, {
      status: 200,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  const platform = (
    req.headers.get("expo-platform") ||
    req.headers.get("exponent-platform") ||
    req.nextUrl.searchParams.get("platform") ||
    "android"
  ).toLowerCase();

  if (platform !== "android") {
    return NextResponse.json(
      { error: "Plateforme non prise en charge (Android uniquement)." },
      { status: 400 }
    );
  }

  const reqProtocol: "0" | "1" = req.headers.get("expo-protocol-version") === "1" ? "1" : "0";
  const accept = (req.headers.get("accept") || "").toLowerCase();
  const acceptsMultipart =
    accept.includes("multipart/mixed") && req.nextUrl.searchParams.get("format") !== "json";

  const requestedRuntime = (
    req.headers.get("expo-runtime-version") ||
    req.nextUrl.searchParams.get("runtime-version") ||
    ""
  ).trim();

  // Un APK d'une autre génération (app joueur incluse) ne reçoit jamais ce bundle.
  if (requestedRuntime && requestedRuntime !== RUNTIME_VERSION) {
    return buildNoOp(acceptsMultipart);
  }

  const currentUpdateId = (req.headers.get("expo-current-update-id") || "").trim();
  if (reqProtocol === "1" && currentUpdateId && currentUpdateId.toLowerCase() === META.id.toLowerCase()) {
    return buildNoOp(acceptsMultipart);
  }

  const manifest = {
    id: META.id,
    createdAt: META.createdAt,
    runtimeVersion: RUNTIME_VERSION,
    launchAsset: {
      hash: META.launchAsset.hash,
      key: META.launchAsset.key,
      contentType: META.launchAsset.contentType,
      fileExtension: META.launchAsset.fileExtension,
      url: adminOtaAssetUrl(META.launchAsset.relativePath, origin),
    },
    assets: META.assets.map((asset) => ({
      hash: asset.hash,
      key: asset.key,
      contentType: asset.contentType,
      fileExtension: asset.fileExtension,
      url: adminOtaAssetUrl(asset.relativePath, origin),
    })),
    metadata: {},
    extra: {
      ...(EAS_PROJECT_ID ? { eas: { projectId: EAS_PROJECT_ID } } : {}),
      expoClient: {
        name: "Pulse Admin",
        slug: "pulseadmin-android",
        version: APP_VERSION,
        runtimeVersion: RUNTIME_VERSION,
        sdkVersion: "52.0.0",
        platforms: ["android"],
        orientation: "portrait",
        primaryColor: "#e10014",
        userInterfaceStyle: "light",
        backgroundColor: "#090D16",
        jsEngine: "hermes",
        android: {
          package: "app.pulsebets.admin",
          versionCode: ANDROID_VERSION_CODE,
          backgroundColor: "#090D16",
        },
        updates: {
          enabled: true,
          url: `${origin}/api/admin-expo`,
          checkAutomatically: "ON_LOAD",
          fallbackToCacheTimeout: 0,
        },
        extra: { apiBaseUrl: origin },
      },
      scopeKey: "@andyizyfleur/pulseadmin-android",
    },
  };

  if (reqProtocol === "1" && acceptsMultipart) {
    return buildMultipart(
      [
        {
          name: "manifest",
          contentType: "application/json; charset=utf-8",
          body: JSON.stringify(manifest),
        },
        {
          name: "extensions",
          contentType: "application/json; charset=utf-8",
          body: JSON.stringify({ assetRequestHeaders: {} }),
        },
      ],
      "1"
    );
  }

  return new NextResponse(JSON.stringify(manifest), {
    status: 200,
    headers: {
      "Content-Type": "application/expo+json; charset=utf-8",
      ...baseHeaders(reqProtocol),
    },
  });
}
