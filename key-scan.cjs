#!/usr/bin/env node
/**
 * key-scan.cjs — Valide toutes les clés du .env contre les vrais services.
 * LECTURE SEULE : aucune écriture, aucun envoi d'argent, aucun SMS/mail.
 * Usage : node key-scan.cjs   (depuis la racine du projet, réseau ouvert)
 * Ne jamais committer ce fichier ni le .env.
 */
const fs = require("fs");

const env = fs.readFileSync(".env", "utf8");
const get = (k) => {
  const m = env.match(new RegExp("^" + k + "=(.*)$", "m"));
  return m ? m[1].replace(/^['"]|['"]$/g, "") : null;
};
const mask = (v) => (v ? v.slice(0, 7) + "…" + String(v.length) : "(vide)");
let fails = 0;
const done = (name, ok, detail) => {
  console.log(`${ok ? "✅" : "❌"} ${name}${detail ? " — " + detail : ""}`);
  if (!ok) fails++;
};
const fetchTimeout = (url, opts = {}, ms = 12000) =>
  fetch(url, { ...opts, signal: AbortSignal.timeout(ms) });

(async () => {
  // 1. PostgreSQL (Neon)
  try {
    const { Client } = require("pg");
    const c = new Client({
      connectionString: get("DATABASE_URL"),
      connectionTimeoutMillis: 12000,
      ssl: { rejectUnauthorized: false },
    });
    await c.connect();
    const r = await c.query(
      "select (select count(*) from matches) matches, (select count(*) from bets) bets, (select count(*) from deposits) deposits"
    );
    await c.end();
    done("DATABASE_URL (Neon)", true, JSON.stringify(r.rows[0]));
  } catch (e) {
    done("DATABASE_URL (Neon)", false, e.message.slice(0, 90));
  }

  // 2. Stripe (test)
  try {
    const r = await fetchTimeout("https://api.stripe.com/v1/balance", {
      headers: { Authorization: `Bearer ${get("STRIPE_SECRET_KEY")}` },
    });
    const j = await r.json();
    done(
      "STRIPE_SECRET_KEY",
      r.ok,
      r.ok ? `mode test, disponible ${j.available?.[0]?.amount ?? "?"} ${j.available?.[0]?.currency ?? ""}` : (j.error?.message || r.status).slice(0, 90)
    );
  } catch (e) {
    done("STRIPE_SECRET_KEY", false, e.message.slice(0, 90));
  }

  // 3. PayPal (sandbox)
  try {
    const body = new URLSearchParams({ grant_type: "client_credentials" });
    const r = await fetchTimeout("https://api-m.sandbox.paypal.com/v1/oauth2/token", {
      method: "POST",
      headers: {
        Authorization:
          "Basic " + Buffer.from(`${get("PAYPAL_CLIENT_ID")}:${get("PAYPAL_SECRET")}`).toString("base64"),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
    });
    const j = await r.json().catch(() => ({}));
    done("PAYPAL (sandbox)", r.ok, r.ok ? "token obtenu" : (j.error_description || r.status).slice(0, 90));
  } catch (e) {
    done("PAYPAL (sandbox)", false, e.message.slice(0, 90));
  }

  // 4. R2 — lecture seule (ListObjectsV2 / HeadBucket)
  try {
    const { S3Client, ListObjectsV2Command, HeadBucketCommand } = require("@aws-sdk/client-s3");
    const mk = (keyId, secret) =>
      new S3Client({
        region: "auto",
        endpoint: `https://${get("R2_ACCOUNT_ID")}.r2.cloudflarestorage.com`,
        credentials: { accessKeyId: keyId, secretAccessKey: secret },
      });
    const pub = mk(get("R2_ACCESS_KEY_ID"), get("R2_SECRET_ACCESS_KEY"));
    const l = await pub.send(new ListObjectsV2Command({ Bucket: get("R2_PUBLIC_BUCKET"), MaxKeys: 1 }));
    done("R2 public (" + get("R2_PUBLIC_BUCKET") + ")", true, `${l.KeyCount ?? 0} objet(s) listable(s)`);
    const priv = mk(get("R2_PRIVATE_ACCESS_KEY_ID"), get("R2_PRIVATE_SECRET_ACCESS_KEY"));
    await priv.send(new HeadBucketCommand({ Bucket: get("R2_PRIVATE_BUCKET") }));
    done("R2 privé (" + get("R2_PRIVATE_BUCKET") + ")", true, "HeadBucket OK");
  } catch (e) {
    done("R2", false, String(e.message || e).slice(0, 110));
  }

  // 5. PartyKit (host)
  try {
    const host = get("PARTYKIT_HOST");
    const r = await fetchTimeout(`https://${host}/`, {}, 8000);
    done("PARTYKIT_HOST", r.status < 500, `HTTP ${r.status} sur https://${host}/`);
  } catch (e) {
    done("PARTYKIT_HOST", false, e.message.slice(0, 90));
  }

  // 6. FCM — mint d'un token OAuth2 (aucune notification envoyée)
  try {
    const sa = JSON.parse(get("FCM_SERVICE_ACCOUNT_JSON"));
    const crypto = require("crypto");
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const jwt = [
      b64({ alg: "RS256", typ: "JWT" }),
      b64({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }),
      crypto.createSign("RSA-SHA256").update(`${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 })}`).sign(sa.private_key),
    ].join(".");
    const r = await fetchTimeout("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
    });
    const j = await r.json().catch(() => ({}));
    done("FCM_SERVICE_ACCOUNT_JSON", r.ok, r.ok ? "token FCM minté (aucune notif envoyée)" : (j.error_description || r.status).slice(0, 90));
  } catch (e) {
    done("FCM_SERVICE_ACCOUNT_JSON", false, e.message.slice(0, 90));
  }

  // 7. Secrets restants : contrôle de forme uniquement (pas de service dédié)
  const hex = (v, n) => v && /^[0-9a-f]+$/.test(v) && v.length === n;
  done("CRON_SECRET", hex(get("CRON_SECRET"), 64), "64 hex — test live : npm run dev puis curl -H \"Authorization: Bearer *** /api/cron/tick?mode=light");
  done("SMS_GATEWAY_SECRET", hex(get("SMS_GATEWAY_SECRET"), 64), "64 hex (aucun SMS envoyé)");
  done("TRANSFER_CODE_SECRET", hex(get("TRANSFER_CODE_SECRET"), 64), "64 hex");

  console.log(fails === 0 ? "\n🎉 TOUTES LES CLÉS VALIDES" : `\n💥 ${fails} échec(s) — voir détails ci-dessus`);
  process.exit(fails === 0 ? 0 : 1);
})();
