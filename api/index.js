// Vercel Serverless Function entry point for AeroGlobe 3D (Node.js 22 ESM, zero external deps).
// Reuses a single warm module instance across Fluid Compute invocations and hydrates state from Upstash Redis.

import { createRequestHandler } from '../src/server.js';

let singleton = null;

function getApp() {
  if (!singleton) {
    singleton = createRequestHandler({
      serverless: true,
      snapshotCacheMs: 3000
    });
  }
  return singleton;
}

/**
 * Normalizes Vercel rewrite URLs (`/api/index.js?__route=flights&provider=opensky` -> `/api/flights?provider=opensky`)
 * while leaving direct `/api/...` paths untouched.
 */
export function normalizeVercelRequestUrl(rawUrl, host = 'localhost') {
  const parsed = new URL(rawUrl || '/api/health', `http://${host}`);
  const rewrittenRoute = parsed.searchParams.get('__route');
  if (rewrittenRoute !== null) {
    parsed.searchParams.delete('__route');
    const cleanRoute = rewrittenRoute.replace(/^\/+/, '');
    const qs = parsed.searchParams.toString();
    return `/api/${cleanRoute}${qs ? `?${qs}` : ''}`;
  }
  return `${parsed.pathname}${parsed.search}`;
}

/**
 * Reads Vercel Fluid Compute's waitUntil() from the runtime request context symbol without external dependencies.
 */
export function getVercelWaitUntil() {
  const ctx = globalThis[Symbol.for('@vercel/request-context')]?.get?.();
  if (ctx && typeof ctx.waitUntil === 'function') {
    return (promise) => ctx.waitUntil(promise);
  }
  return null;
}

export default async function vercelHandler(req, res) {
  req.url = normalizeVercelRequestUrl(req.url, req.headers?.host || 'localhost');
  const app = getApp();
  const waitUntil = getVercelWaitUntil();
  return app.handler(req, res, { waitUntil });
}
