import type { DatabaseSync } from 'node:sqlite';
import type { MemoryRecord, RetrievalHit, RetrievalQuery } from '../../shared/types.ts';
import type { ShortTermMemoryStore } from '../memory/shortTermMemory.ts';
import type { MemoryRepository } from '../repositories/memoryRepository.ts';
import { ExtractionService } from './extractionService.ts';

export class RetrievalService {
  private readonly db: DatabaseSync;
  private readonly repo: MemoryRepository;
  private readonly stm: ShortTermMemoryStore;
  private readonly extraction: ExtractionService;

  constructor(params: {
    db: DatabaseSync;
    repo: MemoryRepository;
    stm: ShortTermMemoryStore;
    extraction: ExtractionService;
  }) {
    this.db = params.db;
    this.repo = params.repo;
    this.stm = params.stm;
    this.extraction = params.extraction;
  }

  public async retrieve(query: RetrievalQuery, requesterRole: string): Promise<{
    hits: RetrievalHit[];
    total_candidates: number;
    mode_used: string;
    semantic_available: boolean;
  }> {
    const limit = Math.min(Math.max(query.limit ?? 25, 1), 100);
    const mode = query.mode ?? (query.location ? 'spatial' : query.query ? 'hybrid' : 'filter');
    const scoreMap = new Map<string, { memory: MemoryRecord; matchType: RetrievalHit['match_type']; score: number }>();

    const recordCandidate = (memory: MemoryRecord, matchType: RetrievalHit['match_type'], score: number) => {
      if (!this.repo.canAccess(memory, query.user_id, requesterRole)) return;
      if (!this.matchesFacets(memory, query)) return;
      const existing = scoreMap.get(memory.id);
      if (!existing || score > existing.score) {
        scoreMap.set(memory.id, { memory, matchType, score });
      }
    };

    // 1. Exact search
    if (query.query && (mode === 'exact' || mode === 'hybrid')) {
      const q = query.query.trim();
      const rows = this.db
        .prepare(
          `SELECT * FROM memories
           WHERE deleted_at IS NULL
             AND (title = ? COLLATE NOCASE OR content = ? COLLATE NOCASE OR id = ? OR content LIKE ?)
           LIMIT 50`
        )
        .all(q, q, q, `%${q}%`) as Array<Record<string, unknown>>;
      for (const r of rows) {
        const mem = this.repo.mapMemoryRow(r);
        const isExact = mem.title.toLowerCase() === q.toLowerCase() || mem.content.toLowerCase() === q.toLowerCase() || mem.id === q;
        recordCandidate(mem, isExact ? 'exact' : 'fulltext', isExact ? 1.0 : 0.72);
      }
    }

    // 2. FTS5 Full-Text search
    if (query.query && (mode === 'fulltext' || mode === 'hybrid')) {
      const ftsTokens = query.query
        .replace(/[^\w\s]/g, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map((t) => `"${t}"*`)
        .join(' OR ');

      if (ftsTokens) {
        try {
          const ftsRows = this.db
            .prepare(
              `SELECT m.*, bm25(memories_fts) as rank
               FROM memories_fts f
               JOIN memories m ON m.id = f.memory_id
               WHERE memories_fts MATCH ? AND m.deleted_at IS NULL
               ORDER BY rank ASC
               LIMIT 60`
            )
            .all(ftsTokens) as Array<Record<string, unknown>>;
          for (const r of ftsRows) {
            const mem = this.repo.mapMemoryRow(r);
            const bmScore = Math.max(0.15, Math.min(0.95, 1 / (1 + Math.abs(Number(r.rank ?? 1)))));
            recordCandidate(mem, 'fulltext', bmScore);
          }
        } catch {
          // Fallback LIKE search if FTS query syntax had edge characters
        }
      }
    }

    // 3. Semantic vector search via gemini-embedding-2
    let semanticAvailable = false;
    if (query.query && (mode === 'semantic' || mode === 'hybrid')) {
      const qEmbed = await this.extraction.embedText(query.query);
      if (qEmbed) {
        semanticAvailable = true;
        const vecRows = this.db
          .prepare(
            `SELECT m.*, me.vector_json
             FROM memory_embeddings me
             JOIN memories m ON m.id = me.memory_id
             WHERE m.deleted_at IS NULL`
          )
          .all() as Array<Record<string, unknown>>;

        for (const r of vecRows) {
          const vec = JSON.parse(String(r.vector_json)) as number[];
          const sim = ExtractionService.cosineSimilarity(qEmbed.vector, vec);
          if (sim >= 0.35) {
            recordCandidate(this.repo.mapMemoryRow(r), 'semantic', Number(sim.toFixed(4)));
          }
        }
      }
    }

    // 4. Spatial / Geographical radius search
    if (query.location && (mode === 'spatial' || mode === 'hybrid')) {
      const radiusKm = query.location.radius_km ?? 50;
      const geoRows = this.db
        .prepare('SELECT * FROM memories WHERE deleted_at IS NULL AND lat IS NOT NULL AND lng IS NOT NULL')
        .all() as Array<Record<string, unknown>>;
      for (const r of geoRows) {
        const mem = this.repo.mapMemoryRow(r);
        if (mem.lat !== null && mem.lng !== null) {
          const dist = this.haversineKm(query.location.lat, query.location.lng, mem.lat, mem.lng);
          if (dist <= radiusKm) {
            const spatialScore = Math.max(0.2, 1 - dist / Math.max(radiusKm, 1));
            recordCandidate(mem, 'spatial', Number(spatialScore.toFixed(3)));
          }
        }
      }
    }

    // 5. Entity & Relationship graph search
    if ((query.entity_name || mode === 'graph') && (query.entity_name || query.query)) {
      const needle = (query.entity_name ?? query.query ?? '').trim();
      const entRows = this.db
        .prepare(
          `SELECT m.* FROM memories m
           JOIN memory_entities me ON me.memory_id = m.id
           JOIN entities e ON e.id = me.entity_id
           WHERE m.deleted_at IS NULL AND e.canonical_name LIKE ?
           LIMIT 50`
        )
        .all(`%${needle}%`) as Array<Record<string, unknown>>;
      for (const r of entRows) {
        recordCandidate(this.repo.mapMemoryRow(r), 'graph', 0.88);
      }
    }

    // 6. Facet / Chronological filter fallback when no text query is provided
    if (!query.query && !query.location && !query.entity_name) {
      const recentRows = this.db
        .prepare('SELECT * FROM memories WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT 200')
        .all() as Array<Record<string, unknown>>;
      for (const r of recentRows) {
        recordCandidate(this.repo.mapMemoryRow(r), 'filter', 1.0);
      }
    }

    // Optional 1-hop associative expansion
    if (query.include_related && scoreMap.size > 0) {
      const seedIds = Array.from(scoreMap.keys()).slice(0, 10);
      for (const seedId of seedIds) {
        const linked = this.db
          .prepare(
            `SELECT m.* FROM memory_links ml
             JOIN memories m ON (m.id = ml.target_memory_id OR m.id = ml.source_memory_id)
             WHERE (ml.source_memory_id = ? OR ml.target_memory_id = ?) AND m.id != ? AND m.deleted_at IS NULL`
          )
          .all(seedId, seedId, seedId) as Array<Record<string, unknown>>;
        for (const r of linked) {
          recordCandidate(this.repo.mapMemoryRow(r), 'graph', 0.65);
        }
      }
    }

    const sorted = Array.from(scoreMap.values()).sort((a, b) => {
      if (mode === 'chronological') {
        return new Date(b.memory.created_at).getTime() - new Date(a.memory.created_at).getTime();
      }
      return b.score - a.score;
    });

    const top = sorted.slice(0, limit);
    const hits: RetrievalHit[] = top.map((item) => {
      const media_assets = this.repo.getMediaByMemory(item.memory.id);
      const entities = this.db
        .prepare(
          `SELECT e.*, me.role, me.salience FROM entities e
           JOIN memory_entities me ON me.entity_id = e.id
           WHERE me.memory_id = ?`
        )
        .all(item.memory.id)
        .map((r) => {
          const rec = r as Record<string, unknown>;
          return {
            id: String(rec.id),
            user_id: String(rec.user_id),
            canonical_name: String(rec.canonical_name),
            entity_type: String(rec.entity_type),
            attributes: JSON.parse(String(rec.attributes_json || '{}')),
            role: String(rec.role),
            salience: Number(rec.salience),
          };
        });

      const related_links = this.db
        .prepare(
          `SELECT ml.*,
            CASE WHEN ml.source_memory_id = ? THEN m2.title ELSE m1.title END as linked_title
           FROM memory_links ml
           LEFT JOIN memories m1 ON m1.id = ml.source_memory_id
           LEFT JOIN memories m2 ON m2.id = ml.target_memory_id
           WHERE ml.source_memory_id = ? OR ml.target_memory_id = ?`
        )
        .all(item.memory.id, item.memory.id, item.memory.id) as unknown as RetrievalHit['related_links'];

      const stmCached = this.stm.get(`stm:${item.memory.user_id}:ltm_cache:${item.memory.id}`) !== null;

      return {
        memory: item.memory,
        match_type: item.matchType,
        relevance_score: item.score,
        media_assets,
        entities,
        related_links,
        stm_cached: stmCached,
      };
    });

    return {
      hits,
      total_candidates: sorted.length,
      mode_used: mode,
      semantic_available: semanticAvailable,
    };
  }

  private matchesFacets(memory: MemoryRecord, query: RetrievalQuery): boolean {
    if (!query.include_archived && memory.archived) return false;
    if (query.content_type && memory.content_type !== query.content_type) return false;
    if (query.memory_type && !memory.memory_types.includes(query.memory_type)) return false;
    if (query.categories?.length && !query.categories.some((c) => memory.categories.includes(c))) return false;
    if (query.tags?.length && !query.tags.some((t) => memory.tags.includes(t))) return false;
    if (query.date_range?.from && new Date(memory.created_at) < new Date(query.date_range.from)) return false;
    if (query.date_range?.to) {
      const end = new Date(query.date_range.to);
      if (query.date_range.to.length === 10) end.setUTCHours(23, 59, 59, 999);
      if (new Date(memory.created_at) > end) return false;
    }
    return true;
  }

  private haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
}
