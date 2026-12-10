import type { ContentType, ShortTermEntry } from '../../shared/types.ts';

export interface FastMemoryAdapter {
  set(entry: Omit<ShortTermEntry, 'access_count' | 'created_at' | 'expires_at'>): ShortTermEntry;
  get(key: string): ShortTermEntry | null;
  list(userId?: string): ShortTermEntry[];
  pin(key: string, pinned: boolean): ShortTermEntry | null;
  markPromoted(key: string, memoryId: string): void;
  delete(key: string): boolean;
  deleteByMemoryId(memoryId: string): number;
  getPromotionCandidates(): ShortTermEntry[];
  purgeExpired(): { expiredDeleted: number; protectedCount: number };
  getMetrics(): {
    entryCount: number;
    maxEntries: number;
    estimatedRamBytes: number;
    hits: number;
    misses: number;
    hitRate: number;
    pinnedCount: number;
  };
}

export class ShortTermMemoryStore implements FastMemoryAdapter {
  private readonly store = new Map<string, ShortTermEntry>();
  private readonly maxEntries: number;
  private readonly defaultTtlSeconds: number;
  private hits = 0;
  private misses = 0;

  constructor(maxEntries = 2000, defaultTtlSeconds = 1800) {
    this.maxEntries = maxEntries;
    this.defaultTtlSeconds = defaultTtlSeconds;
  }

  public set(input: Omit<ShortTermEntry, 'access_count' | 'created_at' | 'expires_at'>): ShortTermEntry {
    this.purgeExpired();
    const ttl = input.ttl_seconds > 0 ? input.ttl_seconds : this.defaultTtlSeconds;
    const now = Date.now();
    const entry: ShortTermEntry = {
      ...input,
      ttl_seconds: ttl,
      access_count: 1,
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + ttl * 1000).toISOString(),
    };

    if (this.store.has(entry.key)) {
      this.store.delete(entry.key);
    } else if (this.store.size >= this.maxEntries) {
      this.evictLeastImportant();
    }

    this.store.set(entry.key, entry);
    return entry;
  }

  public get(key: string): ShortTermEntry | null {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return null;
    }

    const nowMs = Date.now();
    if (new Date(entry.expires_at).getTime() <= nowMs && !entry.pinned && entry.importance < 0.75) {
      this.store.delete(key);
      this.misses += 1;
      return null;
    }

    // Refresh LRU position and access count
    entry.access_count += 1;
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits += 1;
    return entry;
  }

  public list(userId?: string): ShortTermEntry[] {
    this.purgeExpired();
    const items = Array.from(this.store.values());
    const filtered = userId ? items.filter((e) => e.user_id === userId) : items;
    return filtered.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  public pin(key: string, pinned: boolean): ShortTermEntry | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    entry.pinned = pinned;
    return entry;
  }

  public markPromoted(key: string, memoryId: string): void {
    const entry = this.store.get(key);
    if (entry) {
      entry.promoted_to_ltm = true;
      entry.memory_id = memoryId;
    }
  }

  public delete(key: string): boolean {
    return this.store.delete(key);
  }

  public deleteByMemoryId(memoryId: string): number {
    let count = 0;
    for (const [k, v] of this.store.entries()) {
      if (v.memory_id === memoryId) {
        this.store.delete(k);
        count += 1;
      }
    }
    return count;
  }

  public getPromotionCandidates(): ShortTermEntry[] {
    const candidates: ShortTermEntry[] = [];
    for (const entry of this.store.values()) {
      if (!entry.promoted_to_ltm && (entry.pinned || entry.importance >= 0.7 || entry.access_count >= 3)) {
        candidates.push(entry);
      }
    }
    return candidates;
  }

  public purgeExpired(): { expiredDeleted: number; protectedCount: number } {
    const nowMs = Date.now();
    let expiredDeleted = 0;
    let protectedCount = 0;

    for (const [key, entry] of this.store.entries()) {
      if (new Date(entry.expires_at).getTime() <= nowMs) {
        // Do not automatically delete important or pinned information simply because it is old
        if (entry.pinned || entry.importance >= 0.75) {
          protectedCount += 1;
          // Extend TTL window while awaiting consolidation
          entry.expires_at = new Date(nowMs + entry.ttl_seconds * 1000).toISOString();
        } else {
          this.store.delete(key);
          expiredDeleted += 1;
        }
      }
    }

    return { expiredDeleted, protectedCount };
  }

  private evictLeastImportant(): void {
    for (const [key, entry] of this.store.entries()) {
      if (!entry.pinned && entry.importance < 0.75) {
        this.store.delete(key);
        return;
      }
    }
    // If all entries are protected, evict oldest unpinned
    for (const [key, entry] of this.store.entries()) {
      if (!entry.pinned) {
        this.store.delete(key);
        return;
      }
    }
  }

  public getMetrics() {
    let estimatedRamBytes = 0;
    let pinnedCount = 0;
    for (const entry of this.store.values()) {
      estimatedRamBytes += Buffer.byteLength(JSON.stringify(entry), 'utf8');
      if (entry.pinned) pinnedCount += 1;
    }
    const total = this.hits + this.misses;
    return {
      entryCount: this.store.size,
      maxEntries: this.maxEntries,
      estimatedRamBytes,
      hits: this.hits,
      misses: this.misses,
      hitRate: total > 0 ? Number((this.hits / total).toFixed(3)) : 1,
      pinnedCount,
    };
  }

  public static buildKey(userId: string, scope: string, id: string): string {
    return `stm:${userId}:${scope}:${id}`;
  }
}

export type { ContentType };
