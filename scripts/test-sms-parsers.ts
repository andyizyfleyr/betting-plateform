import { parseSms, normalizeTxnRef } from "@/lib/sms-payment/parsers";
import { signSmsGatewayPayload, verifySmsGatewayRequest, smsFingerprint } from "@/lib/sms-payment/signature";

const cases: Array<{ name: string; sender: string; body: string }> = [
  {
    name: "Moov (SMS réel de la capture)",
    sender: "Moov Money",
    body:
      'Vous avez reçu 19 750 FCFA le 2026-11-27 15:43:14 de FABRIZZIA MAHOUWENAN ATONDE +22892361329. Motif : ""\nSolde : 22,781 FCFA.\nRef : 032549536824. Merci d\u2019utiliser Moov Money.',
  },
  {
    name: "MTN MoMo",
    sender: "MTN MoMo",
    body:
      "Vous avez recu 5 000 FCFA de KOFFI Jean 22997000000. Transaction ID: MP26112712345. Votre nouveau solde est de 15 000 FCFA. Merci d'utiliser MTN MoMo.",
  },
  {
    name: "Celtiis Cash",
    sender: "Celtiis Cash",
    body:
      "Vous avez recu 10000 FCFA de DOSSOU Arnaud 01970000000 le 27/11/2026. ID transaction : CL26112712345. Solde : 10000 FCFA.",
  },
  { name: "SMS publicitaire (non crédit)", sender: "Moov Money", body: "Profitez de 20% bonus sur vos transferts Moov Money aujourd'hui !" },
];

for (const c of cases) {
  const p = parseSms({ sender: c.sender, body: c.body });
  console.log(`${c.name}: kind=${p.kind} op=${p.operator} montant=${p.amount} ref=${p.txnRef} nom=${JSON.stringify(p.senderName)} tel=${p.senderPhone}`);
}

console.log("normalizeTxnRef:", normalizeTxnRef(" 032549536824. "), normalizeTxnRef("ab"), normalizeTxnRef("MP-1234"));

process.env.SMS_GATEWAY_SECRET = "0123456789abcdef0123456789abcdef";
const ts = String(Date.now());
const raw = JSON.stringify({ messages: [] });
const sig = signSmsGatewayPayload(process.env.SMS_GATEWAY_SECRET, ts, raw);
const h = new Headers({ "x-pulse-device": "pixel-1", "x-pulse-timestamp": ts, "x-pulse-signature": sig });
console.log("signature valide:", verifySmsGatewayRequest(h, raw));
const bad = new Headers({ "x-pulse-device": "pixel-1", "x-pulse-timestamp": ts, "x-pulse-signature": sig.replace(/.$/, "0") });
console.log("signature falsifiée:", verifySmsGatewayRequest(bad, raw));
const old = new Headers({ "x-pulse-device": "pixel-1", "x-pulse-timestamp": String(Date.now() - 10 * 60_000), "x-pulse-signature": signSmsGatewayPayload(process.env.SMS_GATEWAY_SECRET, String(Date.now() - 10 * 60_000), raw) });
console.log("horodatage ancien:", verifySmsGatewayRequest(old, raw));
console.log("empreinte:", smsFingerprint({ sender: "a", body: "b", receivedAt: "2026-11-27T15:43:14.000Z" }).slice(0, 16));
