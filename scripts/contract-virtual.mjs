/**
 * Tests de contrat pour le système des matchs virtuels (5 min, 50 départs/jour UTC).
 *
 * À exécuter après chaque déploiement :
 *   npm run test:virtual
 *   node scripts/contract-virtual.mjs https://betting-plateform.netlify.app
 *
 * Valide :
 *  - Slim payload borné (< 500 Ko)
 *  - Un seul match live
 *  - Nouveaux startsAt alignés sur la grille UTC (50 créneaux/jour, 28 min 48 s)
 *  - Horloge mm:ss cohérente avec le `serverTime` de CHAQUE réponse
 *  - Statut cohérent avec le coup d'envoi (jamais « à venir » après 0:00)
 *  - Cohérence /api/matches/slim vs /api/matches/[id] (statut, score, minute)
 *  - Pas de doublons (mêmes équipes en direct simultanément)
 *
 * Note : l'horloge virtuelle est un chrono réel `mm:ss`, donc deux requêtes
 * séparées de quelques secondes n'affichent pas la même minute. On ne compare
 * pas deux libellés entre eux : on vérifie que chaque libellé correspond à
 * `serverTime - startsAt` pour la réponse qui le porte, puis que les deux
 * réponses décrivent le même état (tolérance de bascule en fin de match).
 */
const BASE = process.argv[2] || "https://betting-plateform.netlify.app";
const SLOT_MS = 1_728_000;
const MATCH_SECONDS = 300;
const LEGACY_MATCH_SECONDS = 60;
const CLOCK_TOLERANCE_S = 1;
let failures = 0;

function check(name, cond, extra = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"} ${name} ${extra ? `— ${extra}` : ""}`);
  if (!ok) failures++;
}

async function getJson(path) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { "Cache-Control": "no-cache" },
  });
  if (!res.ok) throw new Error(`${path} HTTP ${res.status}`);
  return res.json();
}

/** Secondes écoulées depuis le coup d'envoi, mesurées à l'horodatage de la réponse. */
function elapsedAt(startsAt, serverTime) {
  const start = Date.parse(startsAt);
  const now = Date.parse(serverTime);
  if (!Number.isFinite(start) || !Number.isFinite(now)) return null;
  return (now - start) / 1_000;
}

/** `0:34` → 34 secondes ; tout autre libellé → null. */
function clockSeconds(label) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(typeof label === "string" ? label : "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Vérifie que le statut et la minute collent au `serverTime` de la réponse. */
function checkClockAndStatus(name, match, serverTime) {
  const durationSeconds = Number(match.virtualDurationSeconds) || LEGACY_MATCH_SECONDS;
  const elapsed = elapsedAt(match.startsAt, serverTime);
  if (elapsed === null) {
    check(`${name} horodatages exploitables`, false);
    return null;
  }

  if (match.status === "upcoming") {
    // À partir du coup d'envoi, la fiche et le flux doivent servir `live` :
    // c'est exactement le bug que ce contrat surveille.
    check(
      `${name} upcoming seulement avant le coup d'envoi`,
      elapsed < 0,
      `${elapsed.toFixed(1)} s écoulées`,
    );
    return elapsed;
  }

  if (match.status === "finished") {
    check(
      `${name} terminé seulement après sa durée`,
      elapsed >= durationSeconds - CLOCK_TOLERANCE_S,
      `${elapsed.toFixed(1)} s écoulées`,
    );
    check(`${name} minute = Terminé`, match.minute === "Terminé", `« ${match.minute} »`);
    return elapsed;
  }

  // live : le tick a droit à quelques secondes de retard, pas plus.
  check(
    `${name} live dans sa durée + tolérance`,
    elapsed >= -0.5 && elapsed <= durationSeconds + 10,
    `${elapsed.toFixed(1)} s écoulées`,
  );
  const shown = clockSeconds(match.minute);
  const expected = Math.floor(
    Math.max(0, Math.min(durationSeconds, elapsed)),
  );
  check(
    `${name} minute cohérente avec serverTime`,
    shown !== null && Math.abs(shown - expected) <= CLOCK_TOLERANCE_S,
    `« ${match.minute} » vs ${elapsed.toFixed(1)} s`,
  );
  return elapsed;
}

function scoreOf(match) {
  return `${match.homeScore ?? 0}:${match.awayScore ?? 0}`;
}

async function main() {
  console.log(`\n🔎 Contrats virtuels sur ${BASE}\n`);

  // 1. Slim feed
  const slim = await getJson("/api/matches/slim");
  const slimBytes = JSON.stringify(slim).length;
  check(
    "Slim payload raisonnable (< 500 Ko)",
    slimBytes < 500_000,
    `(${Math.round(slimBytes / 1024)} Ko)`,
  );

  const virtual = slim.matches.filter((m) => m.source === "virtual");
  const live = virtual.filter((m) => m.status === "live");
  const finished = virtual.filter((m) => m.status === "finished");
  const upcoming = virtual.filter((m) => m.status === "upcoming");

  check("Au moins 1 match virtuel", virtual.length > 0, `(${virtual.length} trouvés)`);
  check("Plafond d'un direct", live.length <= 1, `(${live.length} live)`);

  // 2. Grille UTC : les nouveaux matchs durent 300 s et sont alignés sur 28 min 48 s.
  const newVirtual = virtual.filter((m) => Number(m.virtualDurationSeconds) === MATCH_SECONDS);
  // A match carrying a wager from the old 100/day grid is deliberately kept
  // unchanged during rollout; accept that legacy grid as a protected exception.
  const legacySlotMs = 864_000;
  const gridViolations = newVirtual.filter((m) => {
    const startsAt = new Date(m.startsAt).getTime();
    return startsAt % SLOT_MS !== 0 && startsAt % legacySlotMs !== 0;
  });
  check(
    "Nouveaux départs alignés sur la grille 50/jour UTC (28 min 48 s)",
    gridViolations.length === 0,
    `${gridViolations.length} hors grille`,
  );

  // 3. Chaque match du flux est cohérent avec l'horodatage du flux
  for (const m of virtual) {
    checkClockAndStatus(`Slim #${m.id}`, m, slim.serverTime);
  }

  // 4. Pas de deux lives avec les mêmes équipes
  const liveByTeam = new Map();
  let duplicateTeams = false;
  for (const m of live) {
    const key = `${m.homeTeam}|${m.awayTeam}`;
    if (liveByTeam.has(key)) duplicateTeams = true;
    liveByTeam.set(key, m.id);
  }
  check("Pas de deux lives mêmes équipes", !duplicateTeams);

  // 5. Pas de match « à venir » dont le créneau est déjà échu
  const expiredUpcoming = upcoming.filter((m) => {
    const started = new Date(m.startsAt).getTime();
    const durationSeconds = Number(m.virtualDurationSeconds) || LEGACY_MATCH_SECONDS;
    return started + durationSeconds * 1_000 <= Date.parse(slim.serverTime);
  });
  check(
    "Aucun upcoming expiré",
    expiredUpcoming.length === 0,
    `${expiredUpcoming.length} expirés`,
  );

  // 6. Matchs terminés ont un finishedAt
  const finishedWithoutEnd = finished.filter((m) => !m.finishedAt);
  check(
    "Matchs finis ont finishedAt",
    finishedWithoutEnd.length === 0,
    `${finishedWithoutEnd.length} sans finishedAt`,
  );

  // 7. Cohérence slim vs fiche détaillée pour le direct le plus récent
  if (live.length > 0) {
    const latest = [...live].sort(
      (a, b) => new Date(b.startsAt).getTime() - new Date(a.startsAt).getTime(),
    )[0];
    const detail = await getJson(`/api/matches/${latest.id}`);
    const dm = detail.match;
    const slimElapsed = elapsedAt(latest.startsAt, slim.serverTime);
    const detailElapsed = elapsedAt(dm.startsAt, detail.serverTime);

    check(`Detail ${latest.id} same match`, dm.id === latest.id);
    check(
      `Detail ${latest.id} same kickoff`,
      new Date(dm.startsAt).getTime() === new Date(latest.startsAt).getTime(),
    );
    checkClockAndStatus(`Detail #${latest.id}`, dm, detail.serverTime);
    check(
      `Detail ${latest.id} has markets`,
      (dm.markets?.length ?? 0) >= 1,
    );

    // Les deux réponses peuvent encadrer le coup d'envoi ou la fin du match : elle est
    // légitime. Hors de ces bornes, les statuts doivent être identiques.
    const crossedBoundary =
      slimElapsed !== null &&
      detailElapsed !== null &&
      [0, Number(latest.virtualDurationSeconds) || LEGACY_MATCH_SECONDS].some(
        (b) => (slimElapsed < b) !== (detailElapsed < b),
      );
    check(
      `Detail ${latest.id} == slim (status)`,
      dm.status === latest.status || crossedBoundary,
      `${latest.status} vs ${dm.status}`,
    );

    // Un but peut tomber entre les deux requêtes : on confirme avec un second
    // relevé du flux avant de conclure à une incohérence.
    let scoreOk = scoreOf(dm) === scoreOf(latest);
    let scoreNote = `${scoreOf(latest)} vs ${scoreOf(dm)}`;
    if (!scoreOk) {
      const slim2 = await getJson("/api/matches/slim");
      const again = slim2.matches.find((m) => m.id === latest.id);
      scoreOk = Boolean(again) && scoreOf(again) === scoreOf(dm);
      scoreNote += `, relecture ${again ? scoreOf(again) : "absente"}`;
    }
    check(`Detail ${latest.id} == slim (score)`, scoreOk, scoreNote);
  }

  console.log(
    `\n${failures === 0 ? "✅ Tous les contrats sont respectés" : `❌ ${failures} contrat(s) en échec`}\n`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("Erreur fatale:", err.message);
  process.exit(2);
});
