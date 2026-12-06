/* Telegram initData Ed25519 verifier test using a synthetic signed fixture.
 * No real Telegram user data is present. The fixture uses a disposable test key.
 */
"use strict";

const assert = require("node:assert/strict");
const auth = require("../assets/tg-auth.js");

const BOT_ID = 7342037359;
const TEST_PUBLIC_KEY = "5f4364ea1be3393c7cb785ec47c58477241ec6245a10f97491865c7d821e457f";
const SAMPLE = "user=%7B%22id%22%3A123456789%2C%22first_name%22%3A%22%D0%A2%D0%B5%D1%81%D1%82%22%2C%22last_name%22%3A%22%D0%93%D0%BE%D0%BB%D0%BE%D1%81%22%2C%22username%22%3A%22test_voice%22%2C%22language_code%22%3A%22ru%22%7D&chat_instance=1234567890123456789&chat_type=private&auth_date=1733584787&signature=14lMGU6JUmFeO1u__P-VR-5VNu89zH-mrHhvvzyDmMSbyPsbkvIWRkFWVEAwDJ-qOdk6bXUbjG_cd2fU5KJpDg";
const OLD_ENOUGH = 10 * 365 * 86400;

const valid = auth.verifyInitData(SAMPLE, { botId: BOT_ID, publicKeyHex: TEST_PUBLIC_KEY, maxAgeSeconds: OLD_ENOUGH });
assert.equal(valid.ok, true);
assert.equal(valid.user.id, 123456789);
assert.equal(valid.user.username, "test_voice");

const tampered = auth.verifyInitData(SAMPLE.replace("test_voice", "evil_voice"), { botId: BOT_ID, publicKeyHex: TEST_PUBLIC_KEY, maxAgeSeconds: OLD_ENOUGH });
assert.equal(tampered.ok, false);
assert.equal(tampered.reason, "bad_signature");

const wrongBot = auth.verifyInitData(SAMPLE, { botId: 9061426626, publicKeyHex: TEST_PUBLIC_KEY, maxAgeSeconds: OLD_ENOUGH });
assert.equal(wrongBot.ok, false);
assert.equal(wrongBot.reason, "bad_signature");

const expired = auth.verifyInitData(SAMPLE, { botId: BOT_ID, publicKeyHex: TEST_PUBLIC_KEY, maxAgeSeconds: 60 });
assert.equal(expired.ok, false);
assert.equal(expired.reason, "expired");

const missing = auth.verifyInitData("", { botId: BOT_ID, publicKeyHex: TEST_PUBLIC_KEY });
assert.equal(missing.ok, false);
assert.equal(missing.reason, "missing_init_data");

console.log("tg-auth: 5 checks passed");
