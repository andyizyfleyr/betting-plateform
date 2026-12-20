import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { virtualTeamAliases } from "@/lib/team-logos";
import { matches, type MatchRow } from "@/db/schema";
import { fullHydrationColumns } from "@/lib/match-hydration-projection";
import {
  sharesVirtualTeam,
  virtualPairKey,
  VIRTUAL_REMATCH_GAP_MS,
  virtualMaxLive,
} from "@/lib/virtual-fixtures";
import {
  formatVirtualClock,
  resolveVirtualDurationSeconds,
} from "@/lib/virtual-match";
import {
  virtualScenarioToScriptedEvents,
  virtualScenarioForMatch,
} from "@/db/virtual-sim";

// Le verrou transactionnel est partagé entre instances et utilisé par la création et le lancement.
export const VIRTUAL_SCHEDULE_LOCK = 781239401;
export interface ClaimVirtualKickoffOptions {
  /** Autorise l’avance d’un match planifié dans quelques minutes pour remplir un canal libre. */
  allowEarly?: boolean;
  /** Ignore exceptionnellement l’espacement global ; le plafond d’un direct reste actif. */
  ignoreRecentGap?: boolean;
}
export async function claimVirtualKickoff(
  m: MatchRow,
  now: number,
  options?: ClaimVirtualKickoffOptions,
): Promise<MatchRow | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = '2500ms'`);
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(${VIRTUAL_SCHEDULE_LOCK})`,
    );
    const [current] = await tx
      .select(fullHydrationColumns)
      .from(matches)
      .where(eq(matches.id, m.id))
      .for("update");
    if (
      !current ||
      current.source !== "virtual" ||
      current.status !== "upcoming"
    )
      return null;
    // Le départ reste sur le créneau UTC planifié. Un tick en retard de quelques
    // secondes ne doit jamais décaler la grille ; un créneau déjà entièrement
    // écoulé est refusé et sera recyclé par `ensureActiveSchedule`.
    if (!options?.allowEarly && current.startsAt.getTime() > now) return null;
    const durationMs = resolveVirtualDurationSeconds(current.virtualDurationSeconds) * 1_000;
    if (current.startsAt.getTime() + durationMs <= now) {
      return null;
    }
    // Un seul match par créneau : le plafond de directs simultanés ci-dessous suffit.
    const homeAliases = virtualTeamAliases(current.homeTeam).map((t) =>
      t.toLowerCase().trim(),
    );
    const awayAliases = virtualTeamAliases(current.awayTeam).map((t) =>
      t.toLowerCase().trim(),
    );
    const h = sql.join(
      homeAliases.map((t) => sql`${t}`),
      sql`, `,
    );
    const a = sql.join(
      awayAliases.map((t) => sql`${t}`),
      sql`, `,
    );
    const conflictRows = await tx
      .select({
        status: matches.status,
        homeTeam: matches.homeTeam,
        awayTeam: matches.awayTeam,
        startsAt: matches.startsAt,
        finishedAt: matches.finishedAt,
        virtualDurationSeconds: matches.virtualDurationSeconds,
      })
      .from(matches)
      .where(
        sql`${matches.source} = 'virtual' AND (${matches.status} = 'live' OR (${matches.status} = 'finished' AND COALESCE(${matches.finishedAt}, ${matches.startsAt} + (${matches.virtualDurationSeconds} * interval '1 second')) >= ${new Date(now - VIRTUAL_REMATCH_GAP_MS - 60 * 60_000)} AND ((lower(trim(${matches.homeTeam})) IN (${h}) AND lower(trim(${matches.awayTeam})) IN (${a})) OR (lower(trim(${matches.homeTeam})) IN (${a}) AND lower(trim(${matches.awayTeam})) IN (${h})))))`,
      );
    if (
      conflictRows.filter((row) => row.status === "live").length >=
      virtualMaxLive()
    )
      return null;
    const candidate = { home: current.homeTeam, away: current.awayTeam };
    for (const other of conflictRows) {
      if (
        other.status === "live" &&
        sharesVirtualTeam(candidate, {
          home: other.homeTeam,
          away: other.awayTeam,
        })
      )
        return null;
      const finishedAt =
        other.finishedAt?.getTime() ??
        other.startsAt.getTime() +
        resolveVirtualDurationSeconds(other.virtualDurationSeconds) * 1_000;
      if (
        other.status === "finished" &&
        virtualPairKey(current.homeTeam, current.awayTeam) ===
          virtualPairKey(other.homeTeam, other.awayTeam) &&
        now < finishedAt + VIRTUAL_REMATCH_GAP_MS
      )
        return null;
    }
    // Re-read under lock: an admin may have changed the plan since the tick
    // selected its candidate. A locked plan (including 0–0) always wins.
    if (current.scenarioLocked && !Array.isArray(current.scriptedEvents)) return null;
    const scenario = virtualScenarioForMatch(current);
    const scriptedEvents = virtualScenarioToScriptedEvents(
      scenario, resolveVirtualDurationSeconds(current.virtualDurationSeconds),
    );
    await tx
      .update(matches)
      .set({
        status: "live",
        // Conserve l'heure du créneau : la durée et l'horloge sont calculées
        // depuis `startsAt` côté moteur, API, web et mobile.
        startsAt: current.startsAt,
        homeScore: current.homeScore ?? 0,
        awayScore: current.awayScore ?? 0,
        minute: formatVirtualClock(0),
        scriptedEvents,
      })
      .where(and(eq(matches.id, m.id), eq(matches.status, "upcoming")));
    return { ...current, scriptedEvents };
  });
}
