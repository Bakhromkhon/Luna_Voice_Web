/* Telegram initData Ed25519 verifier test using Telegram's published sample.
 * The sample is from the official Mini Apps documentation and is not a secret.
 */
"use strict";

const assert = require("node:assert/strict");
const auth = require("../assets/tg-auth.js");

const SAMPLE = "user=%7B%22id%22%3A279058397%2C%22first_name%22%3A%22Vladislav%20%2B%20-%20%3F%20%5C%2F%22%2C%22last_name%22%3A%22Kibenko%22%2C%22username%22%3A%22vdkfrost%22%2C%22language_code%22%3A%22ru%22%2C%22is_premium%22%3Atrue%2C%22allows_write_to_pm%22%3Atrue%2C%22photo_url%22%3A%22https%3A%5C%2F%5C%2Ft.me%5C%2Fi%5C%2Fuserpic%5C%2F320%5C%2F4FPEE4tmP3ATHa57u6MqTDih13LTOiMoKoLDRG4PnSA.svg%22%7D&chat_instance=8134722200314281151&chat_type=private&auth_date=1733584787&hash=2174df5b000556d044f3f020384e879c8efcab55ddea2ced4eb752e93e7080d6&signature=zL-ucjNyREiHDE8aihFwpfR9aggP2xiAo3NSpfe-p7IbCisNlDKlo7Kb6G4D0Ao2mBrSgEk4maLSdv6MLIlADQ";
const BOT_ID = 7342037359;
const OLD_ENOUGH = 10 * 365 * 86400;

const valid = auth.verifyInitData(SAMPLE, { botId: BOT_ID, maxAgeSeconds: OLD_ENOUGH });
assert.equal(valid.ok, true);
assert.equal(valid.user.id, 279058397);
assert.equal(valid.user.username, "vdkfrost");

const tampered = auth.verifyInitData(SAMPLE.replace("Vladislav", "Vladislava"), { botId: BOT_ID, maxAgeSeconds: OLD_ENOUGH });
assert.equal(tampered.ok, false);
assert.equal(tampered.reason, "bad_signature");

const wrongBot = auth.verifyInitData(SAMPLE, { botId: 9061426626, maxAgeSeconds: OLD_ENOUGH });
assert.equal(wrongBot.ok, false);
assert.equal(wrongBot.reason, "bad_signature");

const expired = auth.verifyInitData(SAMPLE, { botId: BOT_ID, maxAgeSeconds: 60 });
assert.equal(expired.ok, false);
assert.equal(expired.reason, "expired");

const missing = auth.verifyInitData("", { botId: BOT_ID });
assert.equal(missing.ok, false);
assert.equal(missing.reason, "missing_init_data");

console.log("tg-auth: 5 checks passed");
