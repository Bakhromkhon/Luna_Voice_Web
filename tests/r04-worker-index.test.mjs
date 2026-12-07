import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import worker from "../worker/index.mjs";

const config = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");

test("the Worker runs before static assets so Mini App headers cannot be bypassed", () => {
  assert.match(config, /"run_worker_first"\s*:\s*true/);
  assert.match(config, /"html_handling"\s*:\s*"none"/);
  assert.match(config, /"binding"\s*:\s*"ASSETS"/);
  assert.match(config, /"STT_ENABLED"\s*:\s*"false"/);
});

function assetEnv() {
  return {
    ASSETS: {
      async fetch() {
        return new Response("<!doctype html><title>asset</title>", {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      },
    },
  };
}

test("the Mini App page allows Telegram framing while other pages and API stay non-framed", async () => {
  const mini = await worker.fetch(new Request("https://voice.example/telegram.html"), assetEnv());
  assert.equal(mini.headers.get("X-Frame-Options"), null);
  assert.match(
    mini.headers.get("Content-Security-Policy"),
    /frame-ancestors 'self' https:\/\/web\.telegram\.org https:\/\/\*\.telegram\.org/,
  );

  const index = await worker.fetch(new Request("https://voice.example/"), assetEnv());
  assert.equal(index.headers.get("X-Frame-Options"), "DENY");
  assert.match(index.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/);

  const unknownApi = await worker.fetch(
    new Request("https://voice.example/api/unknown"),
    assetEnv(),
  );
  assert.equal(unknownApi.headers.get("X-Frame-Options"), "DENY");
  assert.equal(unknownApi.headers.get("Cache-Control"), "no-store");
});
