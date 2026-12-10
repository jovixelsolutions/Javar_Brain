import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  AccessLevel,
  ClaimType,
  ContentType,
  EntityRecord,
  GeoLocationData,
  MediaAssetRecord,
  MemoryLinkRecord,
  MemoryRecord,
  MemoryVersionRecord,
  RelationshipType,
  VerificationStatus,
} from '../../shared/types.ts';
import type { LocalFilesystemObjectStorage } from '../storage/objectStorage.ts';
import type { ShortTermMemoryStore } from '../memory/shortTermMemory.ts';

export interface CreateMemoryInput {
  id?: string;
  user_id: string;
  owner_id?: string;
  supplier_module: string;
  title: string;
  content: string;
  content_type: ContentType;
  memory_types?: string[];
  categories?: string[];
  source_system: string;
  source_ref?: string | null;
  provenance?: Record<string, unknown>;
  claim_type?: ClaimType;
  verification_status?: VerificationStatus;
  confidence_score?: number;
  access_level?: AccessLevel;
  shared_with?: string[];
  retention_policy?: 'transient' | 'short_term' | 'permanent' | 'scheduled_purge';
  expires_at?: string | null;
  metadata?: Record<string, unknown>;
  tags?: string[];
  location?: GeoLocationData | null;
  extraction_status?: string;
}

export class MemoryRepository {
  private readonly db: DatabaseSync;
  private readonly objectStorage: LocalFilesystemObjectStorage;
  private readonly stm: ShortTermMemoryStore;

  constructor(db: DatabaseSync, objectStorage: LocalFilesystemObjectStorage, stm: ShortTermMemoryStore) {
    this.db = db;
    this.objectStorage = objectStorage;
    this.stm = stm;
  }

  public ensureUserExists(userId: string): void {
    const row = this.db.prepare('SELECT id FROM users WHERE id = ?').get(userId);
    if (!row) {
      const now = new Date().toISOString();
      this.db
        .prepare(
          `INSERT INTO users (id, display_name, role, organization_id, quota_bytes, used_bytes, retention_policy, preferences_json, created_at, updated_at)
           VALUES (?, ?, 'user', 'ORG_JAVAR', 1073741824, 0, 'indefinite', '{}', ?, ?)`
        )
        .run(userId, userId, now, now);
    }
  }

  public recordSensoryInput(params: {
    source_system: string;
    input_format: string;
    validation_status: 'valid' | 'quarantined' | 'rejected';
    processing_pathway: string;
    processing_status: 'queued' | 'processing' | 'completed' | 'failed';
    user_id: string;
    payload_summary: string;
    error_message?: string;
  }): string {
    const id = `SENS_${Date.now()}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO sensory_queue (id, source_system, input_format, validation_status, processing_pathway, processing_status, user_id, payload_summary, error_message, received_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        params.source_system,
        params.input_format,
        params.validation_status,
        params.processing_pathway,
        params.processing_status,
        params.user_id,
        params.payload_summary.slice(0, 500),
        params.error_message ?? null,
        now,
        params.processing_status === 'completed' || params.processing_status === 'failed' ? now : null
      );
    return id;
  }

  public createMemory(input: CreateMemoryInput, extractedText = ''): MemoryRecord {
    this.ensureUserExists(input.user_id);
    const now = new Date().toISOString();
    const id = input.id ?? `MEM_${Date.now()}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const memoryTypes = Array.from(new Set(input.memory_types?.length ? input.memory_types : ['semantic']));
    const categories = Array.from(new Set(input.categories?.length ? input.categories : ['general']));
    const tags = Array.from(new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean)));
    const contentHash = crypto
      .createHash('sha256')
      .update(`${input.content_type}|${input.title.trim().toLowerCase()}|${input.content.trim()}`)
      .digest('hex');

    const lat = input.location?.lat ?? null;
    const lng = input.location?.lng ?? null;

    this.db
      .prepare(
        `INSERT INTO memories (
          id, user_id, owner_id, supplier_module, title, content, content_type,
          memory_types_json, categories_json, source_system, source_ref, provenance_json,
          claim_type, verification_status, confidence_score, claim_frequency,
          access_level, shared_with_json, retention_policy, expires_at,
          archived, deleted_at, version, parent_version_id, content_hash,
          metadata_json, tags_json, location_json, lat, lng, extraction_status,
          last_verified_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 0, NULL, 1, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.user_id,
        input.owner_id ?? input.user_id,
        input.supplier_module,
        input.title,
        input.content,
        input.content_type,
        JSON.stringify(memoryTypes),
        JSON.stringify(categories),
        input.source_system,
        input.source_ref ?? null,
        JSON.stringify(input.provenance ?? {}),
        input.claim_type ?? 'fact',
        input.verification_status ?? 'unverified',
        input.confidence_score ?? 0.5,
        input.access_level ?? 'private',
        JSON.stringify(input.shared_with ?? []),
        input.retention_policy ?? 'permanent',
        input.expires_at ?? null,
        contentHash,
        JSON.stringify(input.metadata ?? {}),
        JSON.stringify(tags),
        input.location ? JSON.stringify(input.location) : null,
        lat,
        lng,
        input.extraction_status ?? 'completed',
        input.verification_status === 'verified' ? now : null,
        now,
        now
      );

    // Sync FTS5 index
    this.db
      .prepare(
        `INSERT INTO memories_fts (memory_id, title, content, tags, categories, extracted_text)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.title, input.content, tags.join(' '), categories.join(' '), extractedText);

    // Record initial version v1
    this.db
      .prepare(
        `INSERT INTO memory_versions (id, memory_id, version, title, content, metadata_json, tags_json, categories_json, changed_by, change_reason, created_at)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        `VER_${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
        id,
        input.title,
        input.content,
        JSON.stringify(input.metadata ?? {}),
        JSON.stringify(tags),
        JSON.stringify(categories),
        input.supplier_module,
        'Initial ingestion',
        now
      );

    // Episodic record if memory_types includes episodic or content_type is event
    if (memoryTypes.includes('episodic') || input.content_type === 'event') {
      const participants = Array.isArray(input.metadata?.participants) ? input.metadata.participants : [input.user_id, input.supplier_module];
      this.db
        .prepare(
          `INSERT INTO episodic_events (id, memory_id, user_id, event_type, participants_json, context_json, occurred_at, retention_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'active')`
        )
        .run(
          `EPI_${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
          id,
          input.user_id,
          String(input.metadata?.event_type ?? 'interaction_event'),
          JSON.stringify(participants),
          JSON.stringify(input.metadata ?? {}),
          String(input.metadata?.occurred_at ?? now)
        );
    }

    // Procedural workflow record if memory_types includes procedural
    if (memoryTypes.includes('procedural')) {
      const steps = Array.isArray(input.metadata?.steps)
        ? input.metadata.steps
        : input.content.split('\n').map((s) => s.trim()).filter(Boolean);
      this.db
        .prepare(
          `INSERT INTO procedural_workflows (id, memory_id, user_id, workflow_name, steps_json, triggers_json, version)
           VALUES (?, ?, ?, ?, ?, ?, 1)`
        )
        .run(
          `PROC_${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
          id,
          input.user_id,
          input.title,
          JSON.stringify(steps),
          JSON.stringify(input.metadata?.triggers ?? [])
        );
    }

    this.writeAuditLog(input.supplier_module, 'module', 'MEMORY_CREATE', 'memory', id, {
      user_id: input.user_id,
      content_type: input.content_type,
      access_level: input.access_level ?? 'private',
    });

    return this.getMemoryRaw(id)!;
  }

  public addMediaAsset(params: {
    memory_id: string;
    user_id: string;
    modality: MediaAssetRecord['modality'];
    filename: string;
    mime_type: string;
    byte_size: number;
    sha256: string;
    object_key: string;
    width?: number | null;
    height?: number | null;
    duration_ms?: number | null;
    frame_rate?: number | null;
    extracted_text?: string | null;
    transcription?: string | null;
    keyframes?: Array<{ timestamp_ms: number; label: string }>;
    metadata?: Record<string, unknown>;
  }): MediaAssetRecord {
    const id = `MED_${Date.now()}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO media_assets (
          id, memory_id, user_id, modality, filename, mime_type, byte_size, sha256,
          storage_provider, object_key, thumbnail_key, width, height, duration_ms, frame_rate,
          extracted_text, transcription, keyframes_json, metadata_json, scan_status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'local_fs', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'clean', ?)`
      )
      .run(
        id,
        params.memory_id,
        params.user_id,
        params.modality,
        params.filename,
        params.mime_type,
        params.byte_size,
        params.sha256,
        params.object_key,
        params.width ?? null,
        params.height ?? null,
        params.duration_ms ?? null,
        params.frame_rate ?? null,
        params.extracted_text ?? null,
        params.transcription ?? null,
        JSON.stringify(params.keyframes ?? []),
        JSON.stringify(params.metadata ?? {}),
        now
      );

    // Update user used_bytes
    this.db.prepare('UPDATE users SET used_bytes = used_bytes + ?, updated_at = ? WHERE id = ?').run(params.byte_size, now, params.user_id);

    // Update FTS extracted_text if present
    const extraSearchable = [params.extracted_text ?? '', params.transcription ?? '', params.filename].filter(Boolean).join(' ');
    if (extraSearchable) {
      const existingFts = this.db
        .prepare('SELECT extracted_text FROM memories_fts WHERE memory_id = ?')
        .get(params.memory_id) as { extracted_text?: string } | undefined;
      const merged = [existingFts?.extracted_text ?? '', extraSearchable].filter(Boolean).join(' ').trim();
      this.db.prepare('UPDATE memories_fts SET extracted_text = ? WHERE memory_id = ?').run(merged, params.memory_id);
    }

    return this.getMediaAsset(id)!;
  }

  public upsertEmbedding(memoryId: string, model: string, vector: number[]): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO memory_embeddings (memory_id, model, dimensions, vector_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(memory_id) DO UPDATE SET model = excluded.model, dimensions = excluded.dimensions, vector_json = excluded.vector_json, updated_at = excluded.updated_at`
      )
      .run(memoryId, model, vector.length, JSON.stringify(vector), now);
  }

  public attachEntities(
    memoryId: string,
    userId: string,
    entities: Array<{ name: string; entity_type: string; role?: string }>
  ): EntityRecord[] {
    const now = new Date().toISOString();
    const attached: EntityRecord[] = [];

    for (const ent of entities) {
      const canonical = ent.name.trim();
      if (!canonical) continue;
      const existing = this.db
        .prepare('SELECT id, user_id, canonical_name, entity_type, attributes_json FROM entities WHERE user_id = ? AND canonical_name = ? COLLATE NOCASE AND entity_type = ?')
        .get(userId, canonical, ent.entity_type) as { id: string; user_id: string; canonical_name: string; entity_type: string; attributes_json: string } | undefined;

      let entityId: string;
      if (existing) {
        entityId = existing.id;
      } else {
        entityId = `ENT_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
        this.db
          .prepare('INSERT INTO entities (id, user_id, canonical_name, entity_type, attributes_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(entityId, userId, canonical, ent.entity_type, '{}', now, now);
      }

      this.db
        .prepare('INSERT OR IGNORE INTO memory_entities (memory_id, entity_id, role, salience) VALUES (?, ?, ?, 1.0)')
        .run(memoryId, entityId, ent.role ?? 'mentioned');

      attached.push({
        id: entityId,
        user_id: userId,
        canonical_name: canonical,
        entity_type: ent.entity_type,
        attributes: {},
        role: ent.role ?? 'mentioned',
      });
    }
    return attached;
  }

  public linkMemories(params: {
    source_memory_id: string;
    target_memory_id: string;
    relationship_type: RelationshipType;
    weight?: number;
    evidence?: string | null;
    created_by: string;
  }): MemoryLinkRecord {
    if (params.source_memory_id === params.target_memory_id) {
      throw new Error('Cannot link a memory to itself.');
    }
    const existing = this.db
      .prepare('SELECT * FROM memory_links WHERE source_memory_id = ? AND target_memory_id = ? AND relationship_type = ?')
      .get(params.source_memory_id, params.target_memory_id, params.relationship_type) as MemoryLinkRecord | undefined;
    if (existing) return existing;

    const id = `LNK_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO memory_links (id, source_memory_id, target_memory_id, relationship_type, weight, evidence, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        params.source_memory_id,
        params.target_memory_id,
        params.relationship_type,
        params.weight ?? 1.0,
        params.evidence ?? null,
        params.created_by,
        now
      );

    return {
      id,
      source_memory_id: params.source_memory_id,
      target_memory_id: params.target_memory_id,
      relationship_type: params.relationship_type,
      weight: params.weight ?? 1.0,
      evidence: params.evidence ?? null,
      created_by: params.created_by,
      created_at: now,
    };
  }

  public unlinkMemories(linkId: string): boolean {
    const res = this.db.prepare('DELETE FROM memory_links WHERE id = ?').run(linkId);
    return Number(res.changes) > 0;
  }

  public updateMemory(params: {
    memory_id: string;
    title?: string;
    content?: string;
    tags?: string[];
    categories?: string[];
    metadata?: Record<string, unknown>;
    access_level?: AccessLevel;
    changed_by: string;
    change_reason?: string;
  }): MemoryRecord | null {
    const current = this.getMemoryRaw(params.memory_id);
    if (!current || current.deleted_at) return null;

    const now = new Date().toISOString();
    const nextVersion = current.version + 1;
    const nextTitle = params.title ?? current.title;
    const nextContent = params.content ?? current.content;
    const nextTags = params.tags ?? current.tags;
    const nextCategories = params.categories ?? current.categories;
    const nextMetadata = params.metadata ? { ...current.metadata, ...params.metadata } : current.metadata;
    const nextAccess = params.access_level ?? current.access_level;
    const nextHash = crypto
      .createHash('sha256')
      .update(`${current.content_type}|${nextTitle.trim().toLowerCase()}|${nextContent.trim()}`)
      .digest('hex');

    this.db
      .prepare(
        `UPDATE memories SET
          title = ?, content = ?, tags_json = ?, categories_json = ?,
          metadata_json = ?, access_level = ?, version = ?, content_hash = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        nextTitle,
        nextContent,
        JSON.stringify(nextTags),
        JSON.stringify(nextCategories),
        JSON.stringify(nextMetadata),
        nextAccess,
        nextVersion,
        nextHash,
        now,
        params.memory_id
      );

    this.db
      .prepare('UPDATE memories_fts SET title = ?, content = ?, tags = ?, categories = ? WHERE memory_id = ?')
      .run(nextTitle, nextContent, nextTags.join(' '), nextCategories.join(' '), params.memory_id);

    this.db
      .prepare(
        `INSERT INTO memory_versions (id, memory_id, version, title, content, metadata_json, tags_json, categories_json, changed_by, change_reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        `VER_${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
        params.memory_id,
        nextVersion,
        nextTitle,
        nextContent,
        JSON.stringify(nextMetadata),
        JSON.stringify(nextTags),
        JSON.stringify(nextCategories),
        params.changed_by,
        params.change_reason ?? 'Explicit update',
        now
      );

    this.writeAuditLog(params.changed_by, 'module', 'MEMORY_UPDATE', 'memory', params.memory_id, {
      version: nextVersion,
      reason: params.change_reason ?? 'Explicit update',
    });

    return this.getMemoryRaw(params.memory_id);
  }

  public verifyMemory(memoryId: string, status: VerificationStatus, confidenceScore: number, verifiedBy: string): MemoryRecord | null {
    const now = new Date().toISOString();
    const res = this.db
      .prepare('UPDATE memories SET verification_status = ?, confidence_score = ?, last_verified_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL')
      .run(status, confidenceScore, now, now, memoryId);
    if (Number(res.changes) === 0) return null;

    this.writeAuditLog(verifiedBy, 'module', 'MEMORY_VERIFY', 'memory', memoryId, { status, confidenceScore });
    return this.getMemoryRaw(memoryId);
  }

  public setArchiveStatus(memoryId: string, archived: boolean, actor: string): MemoryRecord | null {
    const now = new Date().toISOString();
    const res = this.db.prepare('UPDATE memories SET archived = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL').run(archived ? 1 : 0, now, memoryId);
    if (Number(res.changes) === 0) return null;
    this.writeAuditLog(actor, 'module', archived ? 'MEMORY_ARCHIVE' : 'MEMORY_RESTORE', 'memory', memoryId, {});
    return this.getMemoryRaw(memoryId);
  }

  public deleteMemoryVerifiably(memoryId: string, deletedBy: string): { deleted: boolean; receiptId: string | null; cleanedLayers: string[] } {
    const existing = this.getMemoryRaw(memoryId);
    if (!existing) {
      return { deleted: false, receiptId: null, cleanedLayers: [] };
    }

    const cleanedLayers: string[] = [];

    // 1. Clean STM cache
    const stmRemoved = this.stm.deleteByMemoryId(memoryId);
    if (stmRemoved > 0) cleanedLayers.push(`stm_cache(${stmRemoved})`);

    // 2. Clean media assets & physical object storage if unreferenced
    const assets = this.getMediaByMemory(memoryId);
    let physicalDeleted = 0;
    for (const asset of assets) {
      const refCountRow = this.db
        .prepare('SELECT COUNT(*) as cnt FROM media_assets WHERE object_key = ? AND id != ?')
        .get(asset.object_key, asset.id) as { cnt: number };
      const removed = this.objectStorage.deleteObjectIfUnreferenced(asset.object_key, refCountRow.cnt);
      if (removed) physicalDeleted += 1;
      this.db.prepare('UPDATE users SET used_bytes = MAX(0, used_bytes - ?) WHERE id = ?').run(asset.byte_size, asset.user_id);
    }
    if (assets.length > 0) cleanedLayers.push(`media_assets(${assets.length},blobs_purged:${physicalDeleted})`);

    // 3. Clean FTS, embeddings, links, memory record
    this.db.prepare('DELETE FROM memories_fts WHERE memory_id = ?').run(memoryId);
    cleanedLayers.push('fts5_index');
    this.db.prepare('DELETE FROM memory_embeddings WHERE memory_id = ?').run(memoryId);
    cleanedLayers.push('vector_embeddings');
    this.db.prepare('DELETE FROM memory_links WHERE source_memory_id = ? OR target_memory_id = ?').run(memoryId, memoryId);
    cleanedLayers.push('knowledge_graph_links');
    this.db.prepare('DELETE FROM memories WHERE id = ?').run(memoryId);
    cleanedLayers.push('ltm_record_and_versions');

    const receiptId = `DEL_${Date.now()}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO deletion_receipts (id, target_type, target_id, user_id, deleted_by, cleaned_layers_json, verified_at)
         VALUES (?, 'memory', ?, ?, ?, ?, ?)`
      )
      .run(receiptId, memoryId, existing.user_id, deletedBy, JSON.stringify(cleanedLayers), now);

    this.writeAuditLog(deletedBy, 'module', 'MEMORY_DELETE_VERIFIED', 'memory', memoryId, {
      receiptId,
      cleanedLayers,
    });

    return { deleted: true, receiptId, cleanedLayers };
  }

  public canAccess(memory: MemoryRecord, requesterUserId: string, requesterRole: string): boolean {
    if (requesterRole === 'admin') return true;
    if (memory.owner_id === requesterUserId || memory.user_id === requesterUserId) return true;
    if (memory.access_level === 'public' || memory.access_level === 'system' || memory.access_level === 'organization') {
      return true;
    }
    if (memory.access_level === 'shared' && memory.shared_with.includes(requesterUserId)) {
      return true;
    }
    return false;
  }

  public getMemoryRaw(id: string): MemoryRecord | null {
    const row = this.db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.mapMemoryRow(row);
  }

  public getMemoryDetail(id: string, requesterUserId: string, requesterRole: string) {
    const memory = this.getMemoryRaw(id);
    if (!memory || !this.canAccess(memory, requesterUserId, requesterRole)) return null;

    const media_assets = this.getMediaByMemory(id);
    const versions = this.db
      .prepare('SELECT * FROM memory_versions WHERE memory_id = ? ORDER BY version DESC')
      .all(id)
      .map((r) => this.mapVersionRow(r as Record<string, unknown>));

    const entities = this.db
      .prepare(
        `SELECT e.*, me.role, me.salience FROM entities e
         JOIN memory_entities me ON me.entity_id = e.id
         WHERE me.memory_id = ?`
      )
      .all(id)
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

    const links = this.db
      .prepare(
        `SELECT ml.*, m1.title as source_title, m2.title as target_title
         FROM memory_links ml
         LEFT JOIN memories m1 ON m1.id = ml.source_memory_id
         LEFT JOIN memories m2 ON m2.id = ml.target_memory_id
         WHERE ml.source_memory_id = ? OR ml.target_memory_id = ?`
      )
      .all(id, id) as unknown as Array<MemoryLinkRecord & { source_title?: string; target_title?: string }>;

    const conflicts = this.db
      .prepare('SELECT * FROM conflict_records WHERE memory_a_id = ? OR memory_b_id = ?')
      .all(id, id);

    return { memory, media_assets, versions, entities, links, conflicts };
  }

  public getMediaAsset(id: string): MediaAssetRecord | null {
    const row = this.db.prepare('SELECT * FROM media_assets WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.mapMediaRow(row) : null;
  }

  public getMediaByMemory(memoryId: string): MediaAssetRecord[] {
    return this.db
      .prepare('SELECT * FROM media_assets WHERE memory_id = ? ORDER BY created_at DESC')
      .all(memoryId)
      .map((r) => this.mapMediaRow(r as Record<string, unknown>));
  }

  public writeAuditLog(actorId: string, actorType: string, action: string, targetType: string, targetId: string, details: Record<string, unknown>): void {
    this.db
      .prepare('INSERT INTO audit_logs (id, actor_id, actor_type, action, target_type, target_id, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(
        `AUD_${Date.now()}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        actorId,
        actorType,
        action,
        targetType,
        targetId,
        JSON.stringify(details),
        new Date().toISOString()
      );
  }

  public mapMemoryRow(row: Record<string, unknown>): MemoryRecord {
    return {
      id: String(row.id),
      user_id: String(row.user_id),
      owner_id: String(row.owner_id),
      supplier_module: String(row.supplier_module),
      title: String(row.title),
      content: String(row.content),
      content_type: String(row.content_type) as ContentType,
      memory_types: JSON.parse(String(row.memory_types_json || '["semantic"]')),
      categories: JSON.parse(String(row.categories_json || '["general"]')),
      source_system: String(row.source_system),
      source_ref: row.source_ref ? String(row.source_ref) : null,
      provenance: JSON.parse(String(row.provenance_json || '{}')),
      claim_type: String(row.claim_type) as ClaimType,
      verification_status: String(row.verification_status) as VerificationStatus,
      confidence_score: Number(row.confidence_score),
      claim_frequency: Number(row.claim_frequency),
      access_level: String(row.access_level) as AccessLevel,
      shared_with: JSON.parse(String(row.shared_with_json || '[]')),
      retention_policy: String(row.retention_policy) as MemoryRecord['retention_policy'],
      expires_at: row.expires_at ? String(row.expires_at) : null,
      archived: Boolean(row.archived),
      deleted_at: row.deleted_at ? String(row.deleted_at) : null,
      version: Number(row.version),
      parent_version_id: row.parent_version_id ? String(row.parent_version_id) : null,
      content_hash: String(row.content_hash),
      metadata: JSON.parse(String(row.metadata_json || '{}')),
      tags: JSON.parse(String(row.tags_json || '[]')),
      location: row.location_json ? JSON.parse(String(row.location_json)) : null,
      lat: row.lat !== null && row.lat !== undefined ? Number(row.lat) : null,
      lng: row.lng !== null && row.lng !== undefined ? Number(row.lng) : null,
      extraction_status: String(row.extraction_status),
      last_verified_at: row.last_verified_at ? String(row.last_verified_at) : null,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  private mapMediaRow(row: Record<string, unknown>): MediaAssetRecord {
    return {
      id: String(row.id),
      memory_id: String(row.memory_id),
      user_id: String(row.user_id),
      modality: String(row.modality) as MediaAssetRecord['modality'],
      filename: String(row.filename),
      mime_type: String(row.mime_type),
      byte_size: Number(row.byte_size),
      sha256: String(row.sha256),
      storage_provider: String(row.storage_provider),
      object_key: String(row.object_key),
      thumbnail_key: row.thumbnail_key ? String(row.thumbnail_key) : null,
      width: row.width !== null ? Number(row.width) : null,
      height: row.height !== null ? Number(row.height) : null,
      duration_ms: row.duration_ms !== null ? Number(row.duration_ms) : null,
      frame_rate: row.frame_rate !== null ? Number(row.frame_rate) : null,
      extracted_text: row.extracted_text ? String(row.extracted_text) : null,
      transcription: row.transcription ? String(row.transcription) : null,
      keyframes: JSON.parse(String(row.keyframes_json || '[]')),
      metadata: JSON.parse(String(row.metadata_json || '{}')),
      scan_status: String(row.scan_status) as MediaAssetRecord['scan_status'],
      created_at: String(row.created_at),
    };
  }

  private mapVersionRow(row: Record<string, unknown>): MemoryVersionRecord {
    return {
      id: String(row.id),
      memory_id: String(row.memory_id),
      version: Number(row.version),
      title: String(row.title),
      content: String(row.content),
      metadata: JSON.parse(String(row.metadata_json || '{}')),
      tags: JSON.parse(String(row.tags_json || '[]')),
      categories: JSON.parse(String(row.categories_json || '[]')),
      changed_by: String(row.changed_by),
      change_reason: row.change_reason ? String(row.change_reason) : null,
      created_at: String(row.created_at),
    };
  }
}
