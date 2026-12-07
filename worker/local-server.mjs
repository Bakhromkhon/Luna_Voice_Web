#!/usr/bin/env node
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { chmod, lstat, mkdir, readFile, readdir, realpath, rmdir, rm, stat, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { homedir } from "node:os";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { handleRequest } from "./telegram-auth.mjs";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SCHEMA_PATH = join(ROOT, "worker", "schema.sql");
const SESSION_USER_BASE = 42424240;
const STATIC_ROOT_FILES = new Set([
  "index.html",
  "telegram.html",
  "corpus_ru.json",
  "PRIVACY.md",
]);
const MIME_TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".md", "text/markdown; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".webmanifest", "application/manifest+json; charset=utf-8"],
]);
const STATIC_HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; " +
    "worker-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
  "Permissions-Policy": "microphone=(self), camera=(), geolocation=(), payment=()",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};
const MINI_APP_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; " +
  "worker-src 'self' blob:; frame-ancestors 'self' https://web.telegram.org " +
  "https://*.telegram.org; object-src 'none'; base-uri 'none'; form-action 'none'";

function staticHeaders(pathname) {
  if (pathname !== "/telegram.html" && pathname !== "/telegram") return STATIC_HEADERS;
  const headers = { ...STATIC_HEADERS, "Content-Security-Policy": MINI_APP_CSP };
  delete headers["X-Frame-Options"];
  return headers;
}

function isWithin(parent, candidate) {
  const path = relative(parent, candidate);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !path.startsWith(sep));
}

function normalizeSqliteRow(row) {
  if (!row) return null;
  return Object.fromEntries(Object.entries(row));
}

function makeDatabaseBinding(database, faults) {
  function boundStatement(sql, values) {
    return {
      sql,
      values,
      async run() {
        if (faults.failNextWrite) {
          faults.failNextWrite = false;
          throw new Error("injected_write_failure");
        }
        const result = database.prepare(sql).run(...values);
        return { meta: { changes: Number(result.changes) } };
      },
      async first() {
        return normalizeSqliteRow(database.prepare(sql).get(...values));
      },
      async all() {
        return { results: database.prepare(sql).all(...values).map(normalizeSqliteRow) };
      },
    };
  }

  return {
    prepare(sql) {
      return {
        bind(...values) {
          return boundStatement(sql, values);
        },
      };
    },
    async batch(statements) {
      if (faults.failNextBatch) {
        faults.failNextBatch = false;
        throw new Error("injected_batch_failure");
      }
      if (faults.delayNextBatchMs > 0) {
        const delay = faults.delayNextBatchMs;
        faults.delayNextBatchMs = 0;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      database.exec("BEGIN IMMEDIATE");
      try {
        const results = [];
        for (const statement of statements) {
          const result = database.prepare(statement.sql).run(...statement.values);
          results.push({ meta: { changes: Number(result.changes) } });
        }
        database.exec("COMMIT");
        return results;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

function bufferFrom(value) {
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (typeof value === "string") return Buffer.from(value);
  throw new TypeError("The local object store accepts only bounded binary values.");
}

function makeFileBucket(directory, faults) {
  function objectPath(key) {
    if (
      typeof key !== "string" ||
      (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key) &&
        !/^acct\/[0-9a-f]{32}\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key))
    ) {
      throw new Error("invalid_object_key");
    }
    return join(directory, key);
  }

  return {
    async put(key, value) {
      if (faults.failNextPut) {
        faults.failNextPut = false;
        throw new Error("injected_put_failure");
      }
      if (faults.delayNextPutMs > 0) {
        const delay = faults.delayNextPutMs;
        faults.delayNextPutMs = 0;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      const path = objectPath(key);
      const bytes = bufferFrom(value);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, bytes, { mode: 0o600 });
      await chmod(path, 0o600);
      return { size: bytes.byteLength, key };
    },
    async get(key) {
      let bytes;
      try {
        bytes = await readFile(objectPath(key));
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
      const copy = Uint8Array.from(bytes);
      return {
        key,
        size: copy.byteLength,
        body: new Response(copy).body,
        async arrayBuffer() {
          return copy.slice().buffer;
        },
      };
    },
    async head(key) {
      try {
        const info = await stat(objectPath(key));
        return { key, size: info.size };
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async delete(keys) {
      if (faults.failNextDelete) {
        faults.failNextDelete = false;
        throw new Error("injected_delete_failure");
      }
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        const path = objectPath(key);
        await rm(path, { force: true });
        const parent = dirname(path);
        if (parent !== directory) {
          try { await rmdir(parent); } catch { /* not empty */ }
          const grandparent = dirname(parent);
          if (grandparent !== directory) {
            try { await rmdir(grandparent); } catch { /* not empty */ }
          }
        }
      }
    },
    async list({ prefix = "" } = {}) {
      if (
        prefix !== "" &&
        !/^acct\/[0-9a-f]{32}\/$/.test(prefix)
      ) {
        throw new Error("invalid_object_prefix");
      }
      const objects = [];
      async function walk(current, relativePath) {
        for (const entry of await readdir(current, { withFileTypes: true })) {
          const next = join(current, entry.name);
          const key = relativePath ? `${relativePath}/${entry.name}` : entry.name;
          if (entry.isDirectory()) {
            await walk(next, key);
          } else if (entry.isFile() && key.startsWith(prefix)) {
            const info = await stat(next);
            objects.push({ key, uploaded: new Date(info.mtimeMs) });
          }
        }
      }
      await walk(directory, "");
      return { objects };
    },
  };
}

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function bytesToBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function createLocalIdentity(keyPair, account) {
  const user = {
    id: SESSION_USER_BASE + account,
    first_name: `Локальный тест ${account}`,
    language_code: "ru",
  };
  const fields = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: crypto.randomUUID(),
    user: JSON.stringify(user),
  };
  const checkString = Object.keys(fields)
    .sort()
    .map((key) => `${key}=${fields[key]}`)
    .join("\n");
  const signedData = new TextEncoder().encode(`9061426626:WebAppData\n${checkString}`);
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "Ed25519" }, keyPair.privateKey, signedData),
  );
  return {
    user,
    init_data: `${new URLSearchParams(fields).toString()}&signature=${bytesToBase64Url(signature)}`,
  };
}

function isLocalRequest(request, origin) {
  const url = new URL(request.url);
  if (url.origin !== origin) return false;
  const requestOrigin = request.headers.get("Origin");
  if (requestOrigin && requestOrigin !== origin) return false;
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  return !fetchSite || fetchSite === "same-origin" || fetchSite === "none";
}

async function sendResponse(nodeResponse, response) {
  const headers = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  nodeResponse.writeHead(response.status, headers);
  if (!response.body) {
    nodeResponse.end();
    return;
  }
  await pipeline(Readable.fromWeb(response.body), nodeResponse);
}

function requestToWebRequest(incoming, origin) {
  const url = new URL(incoming.url || "/", origin);
  if (url.origin !== origin) throw new Error("host_rejected");
  const method = incoming.method || "GET";
  const init = { method, headers: incoming.headers };
  if (!["GET", "HEAD"].includes(method)) {
    init.body = Readable.toWeb(incoming);
    init.duplex = "half";
  }
  return new Request(url, init);
}

function staticPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\") || decoded.split("/").includes("..")) return null;
  if (decoded === "/") return join(ROOT, "index.html");
  if (decoded === "/assets" || decoded.startsWith("/assets/")) {
    return resolve(ROOT, `.${decoded}`);
  }
  if (!decoded.startsWith("/")) return null;
  const name = decoded.slice(1);
  return STATIC_ROOT_FILES.has(name) ? join(ROOT, name) : null;
}

async function serveStatic(pathname, nodeResponse, method) {
  const candidate = staticPath(pathname);
  if (!candidate) {
    await sendResponse(nodeResponse, new Response("Not found", {
      status: 404,
      headers: { ...STATIC_HEADERS, "Content-Type": "text/plain; charset=utf-8" },
    }));
    return;
  }

  const root = await realpath(ROOT);
  let path;
  try {
    path = await realpath(candidate);
  } catch {
    path = null;
  }
  if (!path || !isWithin(root, path) || !isWithin(root, resolve(path))) {
    await sendResponse(nodeResponse, new Response("Not found", {
      status: 404,
      headers: { ...STATIC_HEADERS, "Content-Type": "text/plain; charset=utf-8" },
    }));
    return;
  }
  const info = await stat(path);
  if (!info.isFile() || info.size > 20 * 1024 * 1024) {
    await sendResponse(nodeResponse, new Response("Not found", {
      status: 404,
      headers: { ...STATIC_HEADERS, "Content-Type": "text/plain; charset=utf-8" },
    }));
    return;
  }
  const headers = {
    ...staticHeaders(pathname),
    "Content-Length": String(info.size),
    "Content-Type": MIME_TYPES.get(extname(path)) || "application/octet-stream",
  };
  nodeResponse.writeHead(200, headers);
  if (method === "HEAD") {
    nodeResponse.end();
    return;
  }
  await pipeline(createReadStream(path), nodeResponse);
}

async function assertSafeDataDirectory(path) {
  const relativePath = relative(ROOT, path);
  if (relativePath === "" || (!relativePath.startsWith(`..${sep}`) && relativePath !== "..")) {
    throw new Error("Local API data directory must be outside all Git worktrees.");
  }
  let current = path;
  while (true) {
    try {
      await lstat(join(current, ".git"));
      throw new Error("Local API data directory must be outside all Git worktrees.");
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

export async function startLocalServer({
  dataDir = process.env.LUNA_LOCAL_DATA_DIR ||
    join(homedir(), "Library", "Application Support", "LUNA Voice Web Local"),
  host = "127.0.0.1",
  port = Number(process.env.LUNA_LOCAL_PORT || 8768),
  syntheticIdentity = process.env.LUNA_LOCAL_SYNTHETIC === "1",
  aiBinding = null,
  sttEnabled = false,
  logRequests = true,
  cloudAccessMode = "open",
  pilotAllowlist = "",
  cloudLimits = {},
  faults = null,
} = {}) {
  if (!syntheticIdentity) {
    throw new Error("Set LUNA_LOCAL_SYNTHETIC=1 to enable disposable synthetic sign-in.");
  }
  if (host !== "127.0.0.1") throw new Error("The local API can bind only to 127.0.0.1.");
  const absoluteDataDir = resolve(dataDir);
  await mkdir(absoluteDataDir, { recursive: true, mode: 0o700 });
  const canonicalDataDir = await realpath(absoluteDataDir);
  await assertSafeDataDirectory(canonicalDataDir);
  await chmod(canonicalDataDir, 0o700);
  const objectDir = join(canonicalDataDir, "objects");
  await mkdir(objectDir, { recursive: true, mode: 0o700 });
  await chmod(objectDir, 0o700);

  const databasePath = join(canonicalDataDir, "local.sqlite");
  try {
    if ((await lstat(databasePath)).isSymbolicLink()) {
      throw new Error("Local SQLite file must not be a symbolic link.");
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const database = new DatabaseSync(databasePath);
  await chmod(databasePath, 0o600);
  const audioTable = database.prepare(
    "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'cloud_audio'",
  ).get();
  if (audioTable) {
    const columns = database.prepare("PRAGMA table_info(cloud_audio)").all();
    if (!columns.some((column) => column.name === "idempotency_key")) {
      database.exec("ALTER TABLE cloud_audio ADD COLUMN idempotency_key TEXT");
    }
  }
  const operationsTable = database.prepare(
    "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'cloud_operations'",
  ).get();
  if (operationsTable) {
    const columns = database.prepare("PRAGMA table_info(cloud_operations)").all();
    if (!columns.some((column) => column.name === "lease_token")) {
      database.exec("ALTER TABLE cloud_operations ADD COLUMN lease_token TEXT");
    }
  }
  database.exec(await readFile(SCHEMA_PATH, "utf8"));
  const faultState = {
    failNextPut: false,
    failNextDelete: false,
    failNextBatch: false,
    failNextWrite: false,
    delayNextPutMs: 0,
    delayNextBatchMs: 0,
    ...(faults || {}),
  };
  const db = makeDatabaseBinding(database, faultState);
  const audio = makeFileBucket(objectDir, faultState);
  const keyPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKeyHex = bytesToHex(new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey)));
  const csrfHmacKey = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  let origin = "";
  const env = {
    APP_ORIGIN: "",
    BOT_ID: "9061426626",
    TELEGRAM_PUBLIC_KEY_HEX: publicKeyHex,
    CSRF_HMAC_KEY: csrfHmacKey,
    LOCAL_DEV_MODE: "1",
    CLOUD_ACCESS_MODE: cloudAccessMode === "pilot" ? "pilot" : "open",
    PILOT_ALLOWLIST: String(pilotAllowlist || ""),
    DB: db,
    AUDIO: audio,
    AI: aiBinding || undefined,
    STT_ENABLED: sttEnabled ? "true" : "false",
    ...Object.fromEntries(
      Object.entries(cloudLimits).map(([name, value]) => [name, String(value)]),
    ),
  };

  const server = createServer(async (incoming, outgoing) => {
    try {
      const expectedHost = `127.0.0.1:${server.address().port}`;
      if (incoming.headers.host !== expectedHost) {
        await sendResponse(outgoing, new Response(null, {
          status: 421,
          headers: { ...STATIC_HEADERS, "Cache-Control": "no-store" },
        }));
        return;
      }
      const requestUrl = new URL(incoming.url || "/", origin);
      if (requestUrl.origin !== origin) {
        await sendResponse(outgoing, new Response(null, { status: 400, headers: STATIC_HEADERS }));
        return;
      }
      const request = requestToWebRequest(incoming, origin);

      if (requestUrl.pathname === "/api/dev/identity") {
        if (!isLocalRequest(request, origin) || request.method !== "GET") {
          await sendResponse(outgoing, new Response(null, { status: 403, headers: STATIC_HEADERS }));
          return;
        }
        const accountValue = requestUrl.searchParams.get("account") || "1";
        const account = Number(accountValue);
        if (!Number.isSafeInteger(account) || account < 1 || account > 2) {
          await sendResponse(outgoing, new Response(null, { status: 400, headers: STATIC_HEADERS }));
          return;
        }
        const identity = await createLocalIdentity(keyPair, account);
        await sendResponse(outgoing, Response.json(identity, {
          headers: {
            ...STATIC_HEADERS,
            "Cache-Control": "no-store",
            "Content-Type": "application/json; charset=utf-8",
          },
        }));
        return;
      }

      if (requestUrl.pathname.startsWith("/api/")) {
        await sendResponse(outgoing, await handleRequest(request, env));
        return;
      }
      if (!["GET", "HEAD"].includes(request.method)) {
        await sendResponse(outgoing, new Response(null, { status: 405, headers: STATIC_HEADERS }));
        return;
      }
      await serveStatic(requestUrl.pathname, outgoing, request.method);
    } catch (error) {
      if (logRequests) {
        const method = incoming.method || "GET";
        console.error(`[local-api] ${method} failed (${error?.message || "internal error"})`);
      }
      if (!outgoing.headersSent) {
        await sendResponse(outgoing, new Response(
          JSON.stringify({ error: { code: "local_server_error" } }),
          { status: 500, headers: { ...STATIC_HEADERS, "Content-Type": "application/json; charset=utf-8" } },
        ));
      } else {
        outgoing.destroy();
      }
    }
  });

  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  try {
    await new Promise((resolveListen, rejectListen) => {
      server.once("error", rejectListen);
      server.listen(port, host, resolveListen);
    });
  } catch (error) {
    database.close();
    throw error;
  }
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    database.close();
    throw new Error("Local API did not bind to a TCP port.");
  }
  origin = `http://${host}:${address.port}`;
  env.APP_ORIGIN = origin;

  return {
    origin,
    dataDir: canonicalDataDir,
    server,
    faults: faultState,
    async close() {
      await new Promise((resolveClose, rejectClose) => {
        server.close((error) => error ? rejectClose(error) : resolveClose());
      });
      database.close();
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const app = await startLocalServer();
    console.log(`LUNA Voice local candidate: ${app.origin}/telegram.html?local=1`);
    console.log("Synthetic-only mode. Data stays in ~/Library/Application Support/LUNA Voice Web Local.");
    const stop = async () => {
      await app.close();
      process.exit(0);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  } catch (error) {
    console.error(`Local API did not start: ${error?.message || error}`);
    process.exitCode = 1;
  }
}
