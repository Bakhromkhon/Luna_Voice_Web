#!/usr/bin/env node
/* Build the allowlisted static-assets directory for the R04.3 Worker. */
import { cp, lstat, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const DIST = join(ROOT, "dist");
const ROOT_FILES = [
  "index.html",
  "telegram.html",
  "404.html",
  "corpus_ru.json",
  "PRIVACY.md",
  "robots.txt",
  "LICENSE",
];
const ASSET_DIRS = ["assets"];

const HEADERS = `/*
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'
  Permissions-Policy: microphone=(self), camera=(), geolocation=(), payment=()
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  Cache-Control: no-store

/telegram.html
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org; object-src 'none'; base-uri 'none'; form-action 'none'
`;

async function copyFile(source, destination) {
  const info = await lstat(source);
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new Error(`Not a regular file: ${source}`);
  }
  await mkdir(dirname(destination), { recursive: true });
  await cp(source, destination);
}

async function copyTree(source, destination) {
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error(`Symbolic link is not allowed: ${entry.name}`);
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isDirectory()) await copyTree(from, to);
    else await copyFile(from, to);
  }
}

await rm(DIST, { recursive: true, force: true });
await mkdir(DIST, { recursive: true });
for (const name of ROOT_FILES) {
  await copyFile(join(ROOT, name), join(DIST, name));
}
for (const name of ASSET_DIRS) {
  const source = join(ROOT, name);
  const info = await lstat(source);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error(`Asset directory is not a regular directory: ${source}`);
  }
  await copyTree(source, join(DIST, name));
}
await writeFile(join(DIST, "_headers"), HEADERS, { mode: 0o644 });

const copied = [];
async function walk(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await walk(path);
    else copied.push(relative(DIST, path));
  }
}
await walk(DIST);
console.log(`Static assets: ${copied.length} files in ${relative(ROOT, DIST)}${sep}`);
