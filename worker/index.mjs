import { handleRequest } from "./telegram-auth.mjs";

const BASE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; " +
  "worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'";
const MINI_APP_CSP = `${BASE_CSP}; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org`;
const NON_FRAMED_CSP = `${BASE_CSP}; frame-ancestors 'none'`;
const COMMON_HEADERS = {
  "Permissions-Policy": "microphone=(self), camera=(), geolocation=(), payment=()",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

function isMiniAppPath(pathname) {
  return pathname === "/telegram.html" || pathname === "/telegram";
}

function withSecurityHeaders(response, pathname) {
  const headers = new Headers(response.headers);
  const miniApp = isMiniAppPath(pathname);
  for (const [name, value] of Object.entries(COMMON_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  headers.set("Content-Security-Policy", miniApp ? MINI_APP_CSP : NON_FRAMED_CSP);
  if (miniApp) {
    headers.delete("X-Frame-Options");
  } else {
    headers.set("X-Frame-Options", "DENY");
  }
  if (!headers.has("Cache-Control")) headers.set("Cache-Control", "no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request, env) {
    const pathname = new URL(request.url).pathname;
    if (pathname.startsWith("/api/")) {
      return withSecurityHeaders(await handleRequest(request, env), pathname);
    }
    if (!env.ASSETS || typeof env.ASSETS.fetch !== "function") {
      return withSecurityHeaders(new Response("Not found", { status: 404 }), pathname);
    }
    return withSecurityHeaders(await env.ASSETS.fetch(request), pathname);
  },
};
