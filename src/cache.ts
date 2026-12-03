import { del, get, keys, set } from 'idb-keyval';
import { MAP_CACHE_VERSION } from './input';

type CacheRecord<T> = {
  createdAt: number;
  expiresAt: number;
  value: T;
};

export const DAY_MS = 24 * 60 * 60 * 1000;

/** Returns a live record's value, deleting it if expired. Storage failures are treated as misses. */
export async function cacheGet<T>(key: string): Promise<T | undefined> {
  try {
    const record = await get<CacheRecord<T>>(key);
    if (!record) return undefined;
    if (record.expiresAt <= Date.now()) {
      await del(key);
      return undefined;
    }
    return record.value;
  } catch {
    return undefined;
  }
}

/** Stores a successful response. Only call this for complete, valid values. */
export async function cacheSet<T>(key: string, value: T, ttlMs: number): Promise<void> {
  const createdAt = Date.now();
  const record: CacheRecord<T> = { createdAt, expiresAt: createdAt + ttlMs, value };
  try {
    await set(key, record);
  } catch {
    // A full or unavailable IndexedDB should never stop map generation.
  }
}

/** Remove map bundles cached under another `MAP_CACHE_VERSION`, which are never read again. */
export async function removeStaleBundles(): Promise<void> {
  try {
    for (const key of await keys()) {
      if (typeof key === 'string' && key.startsWith('map:') && !key.startsWith(`map:${MAP_CACHE_VERSION}:`)) await del(key);
    }
  } catch {
    // Ignore: this only frees space.
  }
}
