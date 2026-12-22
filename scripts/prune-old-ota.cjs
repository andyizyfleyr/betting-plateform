#!/usr/bin/env node
/**
 * Purge contrôlée des anciens bundles OTA Hermes (`.hbc`) dans `public/expo-sdk52/`
 * et `public/admin-expo/`.
 *
 * Par défaut, le script s'exécute en mode simulation (`--dry-run`) et ne supprime
 * AUCUN fichier. La suppression réelle exige explicitement `--delete`.
 *
 * Garanties de sécurité :
 * - Le bundle actif (`launchAsset` de `src/lib/expo-sdk52-meta.json` et
 *   `src/lib/admin-expo-meta.json`) est TOUJOURS conservé.
 * - Les icônes et images statiques ne sont jamais supprimées.
 * - Les `N` bundles `.hbc` les plus récents par canal sont triés par date de
 *   commit Git d'ajout (fiable même après un `git clone` où tous les mtimes sont
 *   identiques), avec repli sur `mtimeMs` si Git est indisponible.
 * - Les fichiers d'`assets/` ne sont ciblés qu'avec `--include-assets`.
 *
 * Exemples :
 *   node scripts/prune-old-ota.cjs                          # simulation (keep=5)
 *   node scripts/prune-old-ota.cjs --keep=3 --channel=mobile
 *   node scripts/prune-old-ota.cjs --keep=5 --delete         # suppression réelle
 *   node scripts/prune-old-ota.cjs --keep=1 --include-assets --delete
 */

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");

const CHANNELS = {
  mobile: {
    name: "mobile",
    dir: path.join(REPO_ROOT, "public", "expo-sdk52"),
    metaPath: path.join(REPO_ROOT, "src", "lib", "expo-sdk52-meta.json"),
  },
  admin: {
    name: "admin",
    dir: path.join(REPO_ROOT, "public", "admin-expo"),
    metaPath: path.join(REPO_ROOT, "src", "lib", "admin-expo-meta.json"),
  },
};

function parseArgs(argv) {
  let keep = 5;
  let channel = "all";
  let deleteMode = false;
  let includeAssets = false;

  for (const arg of argv) {
    if (arg === "--dry-run") {
      deleteMode = false;
    } else if (arg === "--delete") {
      deleteMode = true;
    } else if (arg === "--include-assets") {
      includeAssets = true;
    } else if (arg.startsWith("--keep=")) {
      const val = arg.slice("--keep=".length);
      if (!/^[1-9]\d{0,3}$/.test(val)) {
        throw new Error(`Valeur --keep invalide : "${val}" (entier >= 1 attendu).`);
      }
      keep = Number(val);
    } else if (arg.startsWith("--channel=")) {
      const val = arg.slice("--channel=".length);
      if (!["all", "mobile", "admin"].includes(val)) {
        throw new Error(`Canal invalide : "${val}" (all, mobile ou admin attendu).`);
      }
      channel = val;
    } else {
      throw new Error(
        `Argument inconnu : "${arg}". Options : --dry-run, --delete, --keep=N, --channel=all|mobile|admin, --include-assets.`
      );
    }
  }

  return { keep, channel, deleteMode, includeAssets };
}

/**
 * Récupère en une seule commande Git l'horodatage (en secondes Unix) du commit
 * ayant ajouté chaque fichier `.hbc` sous `relDir`.
 */
function loadGitAddedTimestamps(repoRoot, relDir) {
  const map = new Map();
  try {
    const out = execFileSync(
      "git",
      ["log", "--diff-filter=A", "--format=@@%ct", "--name-only", "--", relDir],
      { cwd: repoRoot, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }
    );
    let currentTs = 0;
    for (const rawLine of out.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith("@@")) {
        const parsed = Number(line.slice(2));
        currentTs = Number.isFinite(parsed) ? parsed : 0;
      } else if (currentTs > 0 && !map.has(line)) {
        // `git log` parcourt du plus récent au plus ancien : on garde le plus récent ajout.
        map.set(line, currentTs * 1000);
      }
    }
  } catch {
    // Repli silencieux sur mtimeMs si hors dépôt Git.
  }
  return map;
}

function formatMb(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
}

function assertInsideDir(baseDir, candidatePath) {
  const resolvedBase = path.resolve(baseDir) + path.sep;
  const resolvedCandidate = path.resolve(candidatePath);
  if (!resolvedCandidate.startsWith(resolvedBase)) {
    throw new Error(`Chemin hors du répertoire autorisé : ${candidatePath}`);
  }
}

/**
 * Calcule le plan de conservation/suppression pour un canal donné sans rien modifier.
 */
function planChannelPrune({
  name,
  dir,
  meta,
  keep,
  includeAssets,
  repoRoot = REPO_ROOT,
  timestamps = null,
}) {
  if (!meta?.launchAsset?.relativePath) {
    throw new Error(`Manifeste invalide pour le canal "${name}" (launchAsset manquant).`);
  }
  const activeBundleName = path.basename(meta.launchAsset.relativePath);
  if (!fs.existsSync(dir)) {
    throw new Error(`Répertoire OTA introuvable : ${dir}`);
  }

  const activeBundlePath = path.join(dir, activeBundleName);
  if (!fs.existsSync(activeBundlePath)) {
    throw new Error(`Bundle actif introuvable (${name}) : ${activeBundlePath}`);
  }

  const relDir = path.relative(repoRoot, dir).split(path.sep).join("/");
  const gitTs = timestamps ?? loadGitAddedTimestamps(repoRoot, relDir);

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const bundles = [];
  for (const entry of entries) {
    if (entry.name === "assets") continue;
    const fullPath = path.join(dir, entry.name);
    const stat = fs.lstatSync(fullPath);
    if (stat.isSymbolicLink()) {
      throw new Error(`Lien symbolique interdit : ${fullPath}`);
    }
    if (!stat.isFile() || !entry.name.endsWith(".hbc")) continue;
    const relPath = path.relative(repoRoot, fullPath).split(path.sep).join("/");
    const ts = gitTs.get(relPath) ?? stat.mtimeMs;
    bundles.push({
      file: fullPath,
      name: entry.name,
      relPath,
      size: stat.size,
      ts,
      isActive: entry.name === activeBundleName,
    });
  }

  // Le bundle actif est toujours en tête, puis les autres du plus récent au plus ancien.
  bundles.sort((a, b) => {
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    if (b.ts !== a.ts) return b.ts - a.ts;
    return a.name.localeCompare(b.name);
  });

  const keepBundles = bundles.slice(0, keep);
  const removeBundles = bundles.slice(keep);

  const removeAssets = [];
  let keptAssetsCount = 0;
  const assetsDir = path.join(dir, "assets");
  if (fs.existsSync(assetsDir)) {
    const activeAssetNames = new Set(
      (meta.assets || []).map((a) => path.basename(a.relativePath))
    );
    for (const entry of fs.readdirSync(assetsDir, { withFileTypes: true })) {
      const fullPath = path.join(assetsDir, entry.name);
      const stat = fs.lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        throw new Error(`Lien symbolique interdit : ${fullPath}`);
      }
      if (!stat.isFile()) continue;
      if (activeAssetNames.has(entry.name)) {
        keptAssetsCount++;
      } else if (includeAssets) {
        removeAssets.push({
          file: fullPath,
          name: entry.name,
          relPath: path.relative(repoRoot, fullPath).split(path.sep).join("/"),
          size: stat.size,
        });
      }
    }
  }

  const reclaimedBytes =
    removeBundles.reduce((sum, b) => sum + b.size, 0) +
    removeAssets.reduce((sum, a) => sum + a.size, 0);

  return {
    name,
    dir,
    activeBundleName,
    keepBundles,
    removeBundles,
    keptAssetsCount,
    removeAssets,
    reclaimedBytes,
  };
}

function executePlan(plan, deleteMode) {
  if (!deleteMode) return 0;
  let deleted = 0;
  for (const item of [...plan.removeBundles, ...plan.removeAssets]) {
    assertInsideDir(plan.dir, item.file);
    fs.unlinkSync(item.file);
    deleted++;
  }
  return deleted;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const selected =
    opts.channel === "all"
      ? [CHANNELS.mobile, CHANNELS.admin]
      : [CHANNELS[opts.channel]];

  console.log(
    opts.deleteMode
      ? `=== PURGE OTA RÉELLE (keep=${opts.keep}, channel=${opts.channel}, includeAssets=${opts.includeAssets}) ===`
      : `=== SIMULATION OTA — AUCUNE SUPPRESSION (keep=${opts.keep}, channel=${opts.channel}, includeAssets=${opts.includeAssets}) ===`
  );

  if (opts.includeAssets && opts.keep > 1) {
    console.warn(
      "Attention : --include-assets avec --keep > 1 peut supprimer un asset référencé par un ancien bundle conservé."
    );
  }

  let totalRemovedFiles = 0;
  let totalReclaimedBytes = 0;

  for (const ch of selected) {
    const meta = JSON.parse(fs.readFileSync(ch.metaPath, "utf8"));
    const plan = planChannelPrune({
      name: ch.name,
      dir: ch.dir,
      meta,
      keep: opts.keep,
      includeAssets: opts.includeAssets,
    });

    console.log(`\nCanal "${plan.name}" (${path.relative(REPO_ROOT, plan.dir)}) :`);
    console.log(`  Bundle actif protégé : ${plan.activeBundleName}`);
    console.log(`  Bundles conservés (${plan.keepBundles.length}) :`);
    for (const b of plan.keepBundles) {
      const dateStr = new Date(b.ts).toISOString().slice(0, 10);
      const tag = b.isActive ? " [ACTIF]" : "";
      console.log(`    - ${b.name} (${formatMb(b.size)}, ${dateStr})${tag}`);
    }
    console.log(
      `  Bundles à supprimer : ${plan.removeBundles.length} (${formatMb(
        plan.removeBundles.reduce((s, b) => s + b.size, 0)
      )})`
    );
    if (opts.includeAssets) {
      console.log(
        `  Assets orphelins à supprimer : ${plan.removeAssets.length} (${formatMb(
          plan.removeAssets.reduce((s, a) => s + a.size, 0)
        )})`
      );
    }

    if (opts.deleteMode) {
      const count = executePlan(plan, true);
      totalRemovedFiles += count;
    } else {
      totalRemovedFiles += plan.removeBundles.length + plan.removeAssets.length;
    }
    totalReclaimedBytes += plan.reclaimedBytes;
  }

  console.log(
    opts.deleteMode
      ? `\nTerminé : ${totalRemovedFiles} fichier(s) supprimé(s), ${formatMb(totalReclaimedBytes)} libérés.`
      : `\nSimulation terminée : ${totalRemovedFiles} fichier(s) éligible(s), ${formatMb(totalReclaimedBytes)} libérables.`
  );

  if (!opts.deleteMode) {
    console.log(
      "\nRappel avant toute suppression réelle :\n" +
        "  1. Vérifiez la sauvegarde complète R2 : node scripts/r2-public.cjs --verify-public --only=ota-all\n" +
        "  2. Relancez avec --delete pour appliquer la purge."
    );
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`Purge OTA : ${err.message}`);
    process.exitCode = 1;
  }
}

module.exports = { parseArgs, planChannelPrune, executePlan };
