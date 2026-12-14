/**
 * Tests de contrat pour le système des matchs virtuels (60 s, grille UTC).
 *
 * À exécuter après chaque déploiement :
 *   npm run test:virtual
 *   node scripts/contract-virtual.mjs https://be-plateform.vercel.app
 *
 * Valide :
 *  - Slim payload borné (< 500 Ko)
 *  - Un seul match live par créneau (plafond 2)
 *  - startsAt aligné sur la grille UTC (multiple de 60 s)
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
const BASE = process.argv[2] || "https://be-plateform.vercel.app";
const SLOT_MS = 60_000;
const MATCH_SECONDS = 60;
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
      `${name} terminé seulement après 60 s`,
      elapsed >= MATCH_SECONDS - CLOCK_TOLERANCE_S,
      `${elapsed.toFixed(1)} s écoulées`,
    );
    check(`${name} minute = Terminé`, match.minute === "Terminé", `« ${match.minute} »`);
    return elapsed;
  }

  // live : le tick a droit à quelques secondes de retard, pas plus.
  check(
    `${name} live entre 0 et 70 s`,
    elapsed >= -0.5 && elapsed <= MATCH_SECONDS + 10,
    `${elapsed.toFixed(1)} s écoulées`,
  );
  const shown = clockSeconds(match.minute);
  const expected = Math.floor(
    Math.max(0, Math.min(MATCH_SECONDS, elapsed)),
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
  check("Plafond de 2 directs max", live.length <= 2, `(${live.length} live)`);

  // 2. Grille UTC : startsAt multiple de 60 000 ms (epoch)
  const gridViolations = virtual.filter(
    (m) => new Date(m.startsAt).getTime() % SLOT_MS !== 0,
  );
  check(
    "startsAt aligné grille UTC (60 s)",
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
    return started + SLOT_MS <= Date.parse(slim.serverTime);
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

    // Les deux réponses peuvent encadrer une bascule 0:00 ou 60 s : elle est
    // légitime. Hors de ces bornes, les statuts doivent être identiques.
    const crossedBoundary =
      slimElapsed !== null &&
      detailElapsed !== null &&
      [0, MATCH_SECONDS].some(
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
