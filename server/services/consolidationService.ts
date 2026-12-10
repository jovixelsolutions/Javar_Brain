import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { BrainEventBus } from '../events/eventBus.ts';
import type { ShortTermMemoryStore } from '../memory/shortTermMemory.ts';
import type { MemoryRepository } from '../repositories/memoryRepository.ts';
import { ExtractionService } from './extractionService.ts';

export interface ConsolidationSummary {
  run_id: string;
  trigger_type: string;
  promoted_count: number;
  linked_count: number;
  duplicates_found: number;
  conflicts_flagged: number;
  metadata_enriched: number;
  stm_expired_purged: number;
  stm_protected_count: number;
  started_at: string;
  completed_at: string;
}

export class ConsolidationService {
  private readonly db: DatabaseSync;
  private readonly repo: MemoryRepository;
  private readonly stm: ShortTermMemoryStore;
  private readonly eventBus: BrainEventBus;
  private timer: NodeJS.Timeout | null = null;

  constructor(params: {
    db: DatabaseSync;
    repo: MemoryRepository;
    stm: ShortTermMemoryStore;
    eventBus: BrainEventBus;
  }) {
    this.db = params.db;
    this.repo = params.repo;
    this.stm = params.stm;
    this.eventBus = params.eventBus;
  }

  public startScheduler(intervalMs: number): void {
    if (this.timer || intervalMs <= 0) return;
    this.timer = setInterval(() => {
      try {
        this.runConsolidation('scheduled');
      } catch {
        // Keep background scheduler resilient
      }
    }, intervalMs);
    this.timer.unref();
  }

  public stopScheduler(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public runConsolidation(triggerType: 'manual' | 'scheduled' | 'event' = 'manual'): ConsolidationSummary {
    const startedAt = new Date().toISOString();
    const runId = `CONS_${Date.now()}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    let promotedCount = 0;
    let linkedCount = 0;
    let duplicatesFound = 0;
    let conflictsFlagged = 0;
    let metadataEnriched = 0;

    // 1. Promote important STM entries to permanent LTM
    const candidates = this.stm.getPromotionCandidates();
    for (const c of candidates) {
      const mem = this.repo.createMemory({
        user_id: c.user_id,
        supplier_module: 'STM_CONSOLIDATOR',
        title: String(c.metadata?.title ?? c.content.slice(0, 64)),
        content: c.content,
        content_type: c.content_type,
        memory_types: [c.memory_type, 'consolidated'],
        categories: [c.memory_type],
        source_system: 'SHORT_TERM_MEMORY',
        source_ref: c.key,
        retention_policy: 'permanent',
        tags: Array.isArray(c.metadata?.tags) ? (c.metadata.tags as string[]) : [],
        metadata: { promoted_from_stm: c.key, access_count: c.access_count, importance: c.importance },
      });
      this.stm.markPromoted(c.key, mem.id);
      promotedCount += 1;
    }

    // 2. Purge expired non-important STM entries while protecting important ones
    const purgeResult = this.stm.purgeExpired();

    // 3. Connect memories sharing canonical entities
    const sharedEntityPairs = this.db
      .prepare(
        `SELECT me1.memory_id as src_id, me2.memory_id as tgt_id, e.canonical_name
         FROM memory_entities me1
         JOIN memory_entities me2 ON me1.entity_id = me2.entity_id AND me1.memory_id < me2.memory_id
         JOIN entities e ON e.id = me1.entity_id
         JOIN memories m1 ON m1.id = me1.memory_id AND m1.deleted_at IS NULL
         JOIN memories m2 ON m2.id = me2.memory_id AND m2.deleted_at IS NULL
         WHERE m1.user_id = m2.user_id
         LIMIT 100`
      )
      .all() as Array<{ src_id: string; tgt_id: string; canonical_name: string }>;

    for (const p of sharedEntityPairs) {
      const exists = this.db
        .prepare(
          `SELECT id FROM memory_links
           WHERE ((source_memory_id = ? AND target_memory_id = ?) OR (source_memory_id = ? AND target_memory_id = ?))
             AND relationship_type = 'entity_link'`
        )
        .get(p.src_id, p.tgt_id, p.tgt_id, p.src_id);
      if (!exists) {
        this.repo.linkMemories({
          source_memory_id: p.src_id,
          target_memory_id: p.tgt_id,
          relationship_type: 'entity_link',
          weight: 0.85,
          evidence: `Consolidation linked shared entity: ${p.canonical_name}`,
          created_by: 'BRAIN_CONSOLIDATOR',
        });
        linkedCount += 1;
      }
    }

    // 4. Semantic vector near-duplicate detection (cosine >= 0.92) without deletion
    const embedRows = this.db
      .prepare(
        `SELECT me.memory_id, me.vector_json, m.user_id, m.title
         FROM memory_embeddings me
         JOIN memories m ON m.id = me.memory_id
         WHERE m.deleted_at IS NULL
         ORDER BY m.created_at DESC
         LIMIT 80`
      )
      .all() as Array<{ memory_id: string; vector_json: string; user_id: string; title: string }>;

    const parsedVectors = embedRows.map((r) => ({
      id: r.memory_id,
      userId: r.user_id,
      title: r.title,
      vec: JSON.parse(r.vector_json) as number[],
    }));

    for (let i = 0; i < parsedVectors.length; i++) {
      for (let j = i + 1; j < parsedVectors.length; j++) {
        if (parsedVectors[i].userId !== parsedVectors[j].userId) continue;
        const sim = ExtractionService.cosineSimilarity(parsedVectors[i].vec, parsedVectors[j].vec);
        if (sim >= 0.92) {
          const exists = this.db
            .prepare(
              `SELECT id FROM memory_links
               WHERE ((source_memory_id = ? AND target_memory_id = ?) OR (source_memory_id = ? AND target_memory_id = ?))
                 AND relationship_type = 'duplicate_of'`
            )
            .get(parsedVectors[i].id, parsedVectors[j].id, parsedVectors[j].id, parsedVectors[i].id);
          if (!exists) {
            this.repo.linkMemories({
              source_memory_id: parsedVectors[i].id,
              target_memory_id: parsedVectors[j].id,
              relationship_type: 'duplicate_of',
              weight: Number(sim.toFixed(3)),
              evidence: `Semantic similarity ${sim.toFixed(3)} >= 0.92`,
              created_by: 'BRAIN_CONSOLIDATOR',
            });
            duplicatesFound += 1;
          }
        }
      }
    }

    // 5. Enrich incomplete metadata flags (e.g., missing tags or subject_key)
    const untagged = this.db
      .prepare("SELECT id, title, content_type FROM memories WHERE tags_json = '[]' AND deleted_at IS NULL LIMIT 50")
      .all() as Array<{ id: string; title: string; content_type: string }>;
    for (const row of untagged) {
      const autoTag = row.content_type;
      this.db
        .prepare('UPDATE memories SET tags_json = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify([autoTag]), new Date().toISOString(), row.id);
      metadataEnriched += 1;
    }

    // Count existing open conflicts detected
    const openConflicts = (
      this.db.prepare("SELECT COUNT(*) as cnt FROM conflict_records WHERE resolution_status = 'preserved_open'").get() as {
        cnt: number;
      }
    ).cnt;
    conflictsFlagged = openConflicts;

    const completedAt = new Date().toISOString();
    const summary: ConsolidationSummary = {
      run_id: runId,
      trigger_type: triggerType,
      promoted_count: promotedCount,
      linked_count: linkedCount,
      duplicates_found: duplicatesFound,
      conflicts_flagged: conflictsFlagged,
      metadata_enriched: metadataEnriched,
      stm_expired_purged: purgeResult.expiredDeleted,
      stm_protected_count: purgeResult.protectedCount,
      started_at: startedAt,
      completed_at: completedAt,
    };

    this.db
      .prepare(
        `INSERT INTO consolidation_runs (id, trigger_type, promoted_count, linked_count, duplicates_found, conflicts_flagged, metadata_enriched, started_at, completed_at, summary_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        runId,
        triggerType,
        promotedCount,
        linkedCount,
        duplicatesFound,
        conflictsFlagged,
        metadataEnriched,
        startedAt,
        completedAt,
        JSON.stringify(summary)
      );

    this.eventBus.emitBrainEvent({
      type: 'consolidation:completed',
      source: 'BRAIN_CONSOLIDATOR',
      payload: summary as unknown as Record<string, unknown>,
    });

    return summary;
  }
}
