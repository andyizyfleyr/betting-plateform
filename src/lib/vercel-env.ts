/**
 * Administration de l'environnement Vercel depuis l'app admin
 * (changement de `DATABASE_URL` + redéploiement de la production).
 *
 * Pourquoi passer par l'API Vercel plutôt que par une bascule locale :
 * une instance serverless ne voit que ses propres variables d'environnement.
 * Modifier l'URL dans le processus courant ne changerait la base que pour
 * l'instance qui a traité la requête — les autres continueraient d'écrire dans
 * l'ancienne. La seule bascule fiable est donc « variable Vercel + redéploiement ».
 *
 * Sécurité :
 * - `VERCEL_TOKEN` (scope projet, accès « production ») n'est jamais renvoyé au
 *   client ni journalisé ;
 * - l'URL de connexion n'est jamais réémise en clair : seule l'empreinte `host`
 *   est retournée pour l'affichage.
 */

const VERCEL_API = "https://api.vercel.com";

const DEFAULT_PROJECT_ID = "prj_olQAkQ0f1k5Rwxzq1zY5tU8Zem6K";
const DEFAULT_TEAM_ID = "team_RrKrDTzP2RkQwEuYCR4JwShM";

function token(): string | null {
  const raw = process.env.VERCEL_TOKEN?.trim();
  return raw ? raw : null;
}

function projectId(): string {
  return (process.env.VERCEL_PROJECT_ID ?? DEFAULT_PROJECT_ID).trim();
}

function teamId(): string {
  return (process.env.VERCEL_TEAM_ID ?? DEFAULT_TEAM_ID).trim();
}

export function vercelAdminConfigured(): boolean {
  return token() !== null;
}

/** Hôte seul (jamais l'URL complète) pour l'affichage côté app. */
export function hostOfDatabaseUrl(url: string): string {
  try {
    const parsed = new URL(url.trim());
    return parsed.hostname || "?";
  } catch {
    return "?";
  }
}

interface VercelEnvVar {
  id: string;
  key: string;
  type?: string;
  target?: string[];
}

async function vercelFetch(
  path: string,
  init?: { method?: string; body?: unknown }
): Promise<Record<string, unknown>> {
  const auth = token();
  if (!auth) throw new Error("VERCEL_TOKEN absent : aucune bascule possible depuis l'app");

  const separator = path.includes("?") ? "&" : "?";
  const url = `${VERCEL_API}${path}${separator}teamId=${encodeURIComponent(teamId())}`;

  const res = await fetch(url, {
    method: init?.method ?? "GET",
    headers: {
      Authorization: `Bearer ${auth}`,
      "Content-Type": "application/json",
    },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    cache: "no-store",
  });

  let payload: Record<string, unknown> = {};
  try {
    payload = (await res.json()) as Record<string, unknown>;
  } catch {
    payload = {};
  }

  if (!res.ok) {
    const message =
      (payload?.error as { message?: string } | undefined)?.message ??
      `Vercel a refusé la requête (${res.status})`;
    throw new Error(message);
  }
  return payload;
}

async function findEnvVar(key: string): Promise<VercelEnvVar | null> {
  const payload = await vercelFetch(`/v9/projects/${encodeURIComponent(projectId())}/env`);
  const envs = (payload.envs as VercelEnvVar[] | undefined) ?? [];
  return envs.find((item) => item.key === key) ?? null;
}

export interface DatabaseSwitchResult {
  ok: boolean;
  host: string;
  envId: string | null;
  deploymentId: string | null;
  redeployStarted: boolean;
  warning?: string;
}

/**
 * Remplace `DATABASE_URL` (production) par `url`, puis relance un déploiement de
 * production pour que la nouvelle valeur soit réellement prise en compte.
 */
export async function switchProductionDatabaseUrl(
  url: string,
  options?: { redeploy?: boolean }
): Promise<DatabaseSwitchResult> {
  const trimmed = url.trim();
  if (!/^postgres(?:ql)?:\/\//i.test(trimmed)) {
    throw new Error("L'URL doit commencer par postgres:// ou postgresql://");
  }
  const host = hostOfDatabaseUrl(trimmed);
  const existing = await findEnvVar("DATABASE_URL");
  if (!existing) throw new Error("Variable DATABASE_URL introuvable sur le projet Vercel");

  await vercelFetch(
    `/v9/projects/${encodeURIComponent(projectId())}/env/${encodeURIComponent(existing.id)}`,
    {
      method: "PATCH",
      body: {
        value: trimmed,
        target: existing.target ?? ["production"],
        type: existing.type ?? "encrypted",
      },
    }
  );

  const result: DatabaseSwitchResult = {
    ok: true,
    host,
    envId: existing.id,
    deploymentId: null,
    redeployStarted: false,
  };

  if (options?.redeploy !== false) {
    try {
      const deployment = await redeployProduction();
      result.deploymentId = deployment.deploymentId;
      result.redeployStarted = true;
    } catch (err) {
      result.warning =
        err instanceof Error
          ? `Variable mise à jour mais redéploiement impossible : ${err.message}`
          : "Variable mise à jour mais redéploiement impossible";
    }
  }

  return result;
}

/** Relance le dernier déploiement de production (aucun nouveau commit). */
export async function redeployProduction(): Promise<{
  ok: boolean;
  deploymentId: string;
  url: string | null;
}> {
  const latest = await vercelFetch(
    `/v6/deployments?projectId=${encodeURIComponent(projectId())}&target=production&state=READY&limit=1`
  );
  const deployments = (latest.deployments as Array<{ uid?: string; url?: string }> | undefined) ?? [];
  const current = deployments[0];
  if (!current?.uid) {
    throw new Error("Aucun déploiement de production à relancer");
  }

  const created = (await vercelFetch(`/v13/deployments?forceNew=1`, {
    method: "POST",
    body: {
      name: (process.env.VERCEL_ADMIN_PROJECT_NAME ?? "be-plateform").trim(),
      deploymentId: current.uid,
      target: "production",
    },
  })) as { id?: string; url?: string };

  if (!created.id) throw new Error("Vercel n'a pas renvoyé d'identifiant de déploiement");
  return { ok: true, deploymentId: created.id, url: created.url ?? null };
}

export interface VercelEnvStatus {
  configured: boolean;
  projectId: string;
  teamId: string;
  databaseUrlManaged: boolean;
  databaseVarId: string | null;
}

/** État de la configuration Vercel (sans jamais révéler de secret ni d'URL). */
export async function vercelEnvStatus(): Promise<VercelEnvStatus> {
  const base: VercelEnvStatus = {
    configured: vercelAdminConfigured(),
    projectId: projectId(),
    teamId: teamId(),
    databaseUrlManaged: false,
    databaseVarId: null,
  };
  if (!base.configured) return base;
  try {
    const found = await findEnvVar("DATABASE_URL");
    return {
      ...base,
      databaseUrlManaged: Boolean(found),
      databaseVarId: found?.id ?? null,
    };
  } catch {
    return base;
  }
}
