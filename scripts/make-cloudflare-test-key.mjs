#!/usr/bin/env node
/* Generate a disposable Ed25519 key for the local Wrangler smoke test.
 * The public hex goes into .dev.vars; the private JWK stays outside the repo.
 */
import { writeFileSync } from "node:fs";

const destination = process.argv[2];
if (!destination) {
  console.error("Usage: node scripts/make-cloudflare-test-key.mjs /tmp/luna-cf-key.json");
  process.exit(1);
}
const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
const hex = Array.from(publicKey, (byte) => byte.toString(16).padStart(2, "0")).join("");
writeFileSync(destination, JSON.stringify({ hex, jwk }), { mode: 0o600 });
console.log(`Private key: ${destination} (keep it out of Git)`);
console.log(`TELEGRAM_PUBLIC_KEY_HEX=${hex}`);
