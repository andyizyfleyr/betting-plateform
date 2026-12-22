const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { parseArgs, planChannelPrune, executePlan } = require("./prune-old-ota.cjs");

// 1. Validation des arguments
assert.deepEqual(parseArgs([]), {
  keep: 5,
  channel: "all",
  deleteMode: false,
  includeAssets: false,
});
assert.deepEqual(parseArgs(["--keep=3", "--channel=mobile", "--delete", "--include-assets"]), {
  keep: 3,
  channel: "mobile",
  deleteMode: true,
  includeAssets: true,
});
assert.throws(() => parseArgs(["--keep=0"]));
assert.throws(() => parseArgs(["--keep=abc"]));
assert.throws(() => parseArgs(["--channel=unknown"]));
assert.throws(() => parseArgs(["--bogus"]));

// 2. Planification et exécution dans un répertoire temporaire isolé
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-ota-prune-test-"));
try {
  const dir = path.join(tmp, "public", "expo-sdk52");
  const assetsDir = path.join(dir, "assets");
  fs.mkdirSync(assetsDir, { recursive: true });

  const files = [
    ["AppEntry-active.hbc", 1000, 1000], // volontairement le plus ancien : doit être gardé
    ["AppEntry-new1.hbc", 1000, 5000],
    ["AppEntry-new2.hbc", 1000, 4000],
    ["AppEntry-old1.hbc", 1000, 3000],
    ["AppEntry-old2.hbc", 1000, 2000],
  ];
  const timestamps = new Map();
  for (const [name, size, ts] of files) {
    const full = path.join(dir, name);
    fs.writeFileSync(full, Buffer.alloc(size, 1));
    timestamps.set(`public/expo-sdk52/${name}`, ts);
  }
  // Icône statique : jamais supprimée
  fs.writeFileSync(path.join(dir, "icon.png"), Buffer.from("png"));
  // Assets : 1 actif + 1 orphelin
  fs.writeFileSync(path.join(assetsDir, "asset-active"), Buffer.alloc(100, 2));
  fs.writeFileSync(path.join(assetsDir, "asset-orphan"), Buffer.alloc(200, 3));

  const meta = {
    launchAsset: { relativePath: "/expo-sdk52/AppEntry-active.hbc" },
    assets: [{ relativePath: "/expo-sdk52/assets/asset-active" }],
  };

  // Par défaut sans --include-assets
  const planNoAssets = planChannelPrune({
    name: "mobile",
    dir,
    meta,
    keep: 3,
    includeAssets: false,
    repoRoot: tmp,
    timestamps,
  });
  assert.deepEqual(
    planNoAssets.keepBundles.map((b) => b.name),
    ["AppEntry-active.hbc", "AppEntry-new1.hbc", "AppEntry-new2.hbc"]
  );
  assert.deepEqual(
    planNoAssets.removeBundles.map((b) => b.name),
    ["AppEntry-old1.hbc", "AppEntry-old2.hbc"]
  );
  assert.equal(planNoAssets.removeAssets.length, 0);
  assert.equal(executePlan(planNoAssets, false), 0);
  assert(fs.existsSync(path.join(dir, "AppEntry-old1.hbc")));

  // Avec --include-assets + suppression réelle
  const planWithAssets = planChannelPrune({
    name: "mobile",
    dir,
    meta,
    keep: 3,
    includeAssets: true,
    repoRoot: tmp,
    timestamps,
  });
  assert.deepEqual(
    planWithAssets.removeAssets.map((a) => a.name),
    ["asset-orphan"]
  );
  assert.equal(executePlan(planWithAssets, true), 3);
  assert(fs.existsSync(path.join(dir, "AppEntry-active.hbc")));
  assert(fs.existsSync(path.join(dir, "AppEntry-new1.hbc")));
  assert(fs.existsSync(path.join(dir, "AppEntry-new2.hbc")));
  assert(fs.existsSync(path.join(dir, "icon.png")));
  assert(fs.existsSync(path.join(assetsDir, "asset-active")));
  assert(!fs.existsSync(path.join(dir, "AppEntry-old1.hbc")));
  assert(!fs.existsSync(path.join(dir, "AppEntry-old2.hbc")));
  assert(!fs.existsSync(path.join(assetsDir, "asset-orphan")));

  // Erreur explicite si le bundle actif manque
  fs.unlinkSync(path.join(dir, "AppEntry-active.hbc"));
  assert.throws(() =>
    planChannelPrune({
      name: "mobile",
      dir,
      meta,
      keep: 3,
      includeAssets: false,
      repoRoot: tmp,
      timestamps,
    })
  );

  console.log("Purge OTA : validation, rétention, protection actif/icônes et dry-run OK.");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
