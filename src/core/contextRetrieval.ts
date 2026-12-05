// ─── HerNest context cache ────────────────────────────────────────
// A 1-minute session cache over Firestore reads, shared by Cleo's context
// gateway (cleo/contextGateway.ts) and invalidated after writes. The
// intent-routed retrieve() that used to live here was replaced by the
// gateway in Cleo Phase 2.

import { loadData } from "./firebase";

// ═══════════════════════════════════════════════════════════════════
// SESSION CACHE
// Single load per session, invalidated on data-changing events
// ═══════════════════════════════════════════════════════════════════

interface CacheEntry {
  data: Record<string, unknown> | null;
  loadedAt: number;
}

const SESSION_CACHE = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 60 * 1000; // 1 minute: a partner's changes reach Cleo quickly

function cacheKey(userId: string, collection: string): string {
  return `${userId}:${collection}`;
}

function getCached(userId: string, collection: string): Record<string, unknown> | null | undefined {
  const key = cacheKey(userId, collection);
  const entry = SESSION_CACHE.get(key);
  if (!entry) return undefined; // not cached
  if (Date.now() - entry.loadedAt > CACHE_TTL_MS) {
    SESSION_CACHE.delete(key);
    return undefined; // expired
  }
  return entry.data;
}

function setCache(userId: string, collection: string, data: Record<string, unknown> | null): void {
  SESSION_CACHE.set(cacheKey(userId, collection), { data, loadedAt: Date.now() });
}

// Invalidate specific collections (call after writes)
export function invalidateCache(userId: string, collections: string[]): void {
  for (const col of collections) {
    SESSION_CACHE.delete(cacheKey(userId, col));
  }
}

// Invalidate all cache for user (call on logout)
export function clearUserCache(userId: string): void {
  for (const key of SESSION_CACHE.keys()) {
    if (key.startsWith(`${userId}:`)) SESSION_CACHE.delete(key);
  }
}

async function loadWithCache(
  userId: string,
  collection: string
): Promise<Record<string, unknown> | null> {
  const cached = getCached(userId, collection);
  if (cached !== undefined) return cached;

  try {
    let data = await loadData(userId, collection);
    // The calendar Cleo sees includes connected calendars and email dates.
    if (collection === "calendar") {
      const synced = await loadData(userId, "calendar_synced").catch(() => null);
      const extra = (synced?.events as unknown[]) || [];
      if (extra.length) data = { ...(data || {}), events: [...(((data?.events as unknown[]) || [])), ...extra] };
    }
    setCache(userId, collection, data);
    return data;
  } catch {
    setCache(userId, collection, null);
    return null;
  }
}

// ═══════════════════════════════════════════════════════════════════
// CONVENIENCE: LOAD SINGLE MODULE WITH CACHE
// For use by other engines that need one collection
// ═══════════════════════════════════════════════════════════════════

export async function loadModule(
  userId: string,
  module: string
): Promise<Record<string, unknown> | null> {
  return loadWithCache(userId, module);
}

// ═══════════════════════════════════════════════════════════════════
// CACHE STATS (for debugging)
// ═══════════════════════════════════════════════════════════════════

export function getCacheStats(userId: string): { entries: number; keys: string[] } {
  const keys = [...SESSION_CACHE.keys()]
    .filter(k => k.startsWith(`${userId}:`))
    .map(k => k.split(":")[1]);
  return { entries: keys.length, keys };
}
