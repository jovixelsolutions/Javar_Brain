import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  AccessLevel,
  ClaimType,
  ContentType,
  GeoLocationData,
  MediaAssetRecord,
  MemoryRecord,
} from '../../shared/types.ts';
import type { BrainConfig } from '../config.ts';
import type { BrainEventBus } from '../events/eventBus.ts';
import { ShortTermMemoryStore } from '../memory/shortTermMemory.ts';
import type { MemoryRepository } from '../repositories/memoryRepository.ts';
import type { LocalFilesystemObjectStorage } from '../storage/objectStorage.ts';
import { ExtractionService } from './extractionService.ts';

export interface IngestTextInput {
  user_id: string;
  supplier_module: string;
  source_system: string;
  source_ref?: string;
  title?: string;
  content: string;
  content_type?: ContentType;
  memory_type?: string;
  memory_types?: string[];
  categories?: string[];
  tags?: string[];
  claim_type?: ClaimType;
  access_level?: AccessLevel;
  shared_with?: string[];
  retention_policy?: 'transient' | 'short_term' | 'permanent' | 'scheduled_purge';
  ttl_seconds?: number;
  importance?: number;
  pinned?: boolean;
  location?: GeoLocationData | null;
  metadata?: Record<string, unknown>;
}

export interface IngestMediaInput {
  user_id: string;
  supplier_module: string;
  source_system: string;
  filename: string;
  mime_type: string;
  buffer: Buffer;
  title?: string;
  description?: string;
  memory_type?: string;
  categories?: string[];
  tags?: string[];
  access_level?: AccessLevel;
  shared_with?: string[];
  retention_policy?: 'transient' | 'short_term' | 'permanent' | 'scheduled_purge';
  location?: GeoLocationData | null;
  metadata?: Record<string, unknown>;
}

export interface IngestResult {
  sensory_id: string;
  quarantined: boolean;
  quarantine_reason?: string;
  memory?: MemoryRecord;
  media_asset?: MediaAssetRecord;
  stm_key?: string;
  duplicate_of?: string[];
  conflicts_detected?: string[];
}

export class IngestionService {
  private readonly db: DatabaseSync;
  private readonly config: BrainConfig;
  private readonly repo: MemoryRepository;
  private readonly storage: LocalFilesystemObjectStorage;
  private readonly stm: ShortTermMemoryStore;
  private readonly extraction: ExtractionService;
  private readonly eventBus: BrainEventBus;

  constructor(params: {
    db: DatabaseSync;
    config: BrainConfig;
    repo: MemoryRepository;
    storage: LocalFilesystemObjectStorage;
    stm: ShortTermMemoryStore;
    extraction: ExtractionService;
    eventBus: BrainEventBus;
  }) {
    this.db = params.db;
    this.config = params.config;
    this.repo = params.repo;
    this.storage = params.storage;
    this.stm = params.stm;
    this.extraction = params.extraction;
    this.eventBus = params.eventBus;
  }

  public async ingestTextOrEvent(input: IngestTextInput): Promise<IngestResult> {
    const contentType = input.content_type ?? 'text';
    const title = input.title?.trim() || input.content.slice(0, 72).replace(/\s+/g, ' ').trim() || 'Untitled Memory';
    const memoryTypes = input.memory_types?.length
      ? input.memory_types
      : input.memory_type
        ? [input.memory_type]
        : ['semantic'];

    const sensoryId = this.repo.recordSensoryInput({
      source_system: input.source_system,
      input_format: contentType,
      validation_status: 'valid',
      processing_pathway: input.retention_policy === 'short_term' || input.retention_policy === 'transient' ? 'stm_working' : 'ltm_extraction',
      processing_status: 'processing',
      user_id: input.user_id,
      payload_summary: `${title} (${input.content.length} chars)`,
    });

    // If purely transient STM working entry, stage in STM immediately
    if (input.retention_policy === 'transient') {
      const stmKey = ShortTermMemoryStore.buildKey(input.user_id, 'working', sensoryId);
      this.stm.set({
        key: stmKey,
        memory_id: null,
        user_id: input.user_id,
        session_id: String(input.metadata?.session_id ?? 'default'),
        content: input.content,
        content_type: contentType,
        memory_type: memoryTypes[0],
        importance: input.importance ?? 0.5,
        pinned: Boolean(input.pinned),
        ttl_seconds: input.ttl_seconds ?? this.config.stmDefaultTtlSeconds,
        promoted_to_ltm: false,
        metadata: { title, tags: input.tags ?? [], ...(input.metadata ?? {}) },
      });
      this.db.prepare('UPDATE sensory_queue SET processing_status = ?, completed_at = ? WHERE id = ?').run('completed', new Date().toISOString(), sensoryId);
      this.eventBus.emitBrainEvent({
        type: 'stm:updated',
        userId: input.user_id,
        source: input.supplier_module,
        payload: { stm_key: stmKey, title },
      });
      return { sensory_id: sensoryId, quarantined: false, stm_key: stmKey };
    }

    const extracted = await this.extraction.extractMetadataAndEntities({
      title,
      content: input.content,
      contentType,
    });

    const categories = Array.from(
      new Set([...(input.categories ?? []), ...extracted.suggested_categories, ...memoryTypes].filter(Boolean))
    );
    const tags = Array.from(new Set([...(input.tags ?? []), ...extracted.suggested_tags].filter(Boolean)));

    const resolvedSubjectKey =
      typeof input.metadata?.subject_key === 'string' && input.metadata.subject_key.trim()
        ? input.metadata.subject_key.trim()
        : extracted.subject_key;

    const memory = this.repo.createMemory({
      user_id: input.user_id,
      owner_id: input.user_id,
      supplier_module: input.supplier_module,
      title,
      content: input.content,
      content_type: contentType,
      memory_types: memoryTypes,
      categories,
      source_system: input.source_system,
      source_ref: input.source_ref ?? null,
      provenance: {
        sensory_id: sensoryId,
        subject_key: resolvedSubjectKey,
        extraction_error: extracted.extraction_error,
      },
      claim_type: input.claim_type ?? extracted.claim_type,
      access_level: input.access_level ?? 'private',
      shared_with: input.shared_with ?? [],
      retention_policy: input.retention_policy ?? 'permanent',
      metadata: {
        ...(input.metadata ?? {}),
        subject_key: resolvedSubjectKey,
      },
      tags,
      location: input.location ?? extracted.geo_parsed,
      extraction_status: extracted.extraction_status,
    });

    // Attach entities & create immediate entity links
    if (extracted.entities.length > 0) {
      this.repo.attachEntities(memory.id, input.user_id, extracted.entities);
      this.linkBySharedEntities(memory.id, input.user_id, input.supplier_module);
    }

    // Generate vector embedding if Gemini API key is configured
    const embeddingResult = await this.extraction.embedText(`${title}\n${input.content}\n${tags.join(' ')}`);
    if (embeddingResult) {
      this.repo.upsertEmbedding(memory.id, embeddingResult.model, embeddingResult.vector);
    }

    // Check duplicates & conflicts without overwriting originals
    const duplicateIds = this.detectImmediateDuplicates(memory);
    const conflictIds = this.detectImmediateConflicts(memory, resolvedSubjectKey);

    // Cache hot copy in STM
    const stmKey = ShortTermMemoryStore.buildKey(input.user_id, 'ltm_cache', memory.id);
    this.stm.set({
      key: stmKey,
      memory_id: memory.id,
      user_id: input.user_id,
      session_id: String(input.metadata?.session_id ?? 'default'),
      content: memory.content,
      content_type: memory.content_type,
      memory_type: memory.memory_types[0] ?? 'semantic',
      importance: input.importance ?? (input.retention_policy === 'short_term' ? 0.5 : 0.8),
      pinned: Boolean(input.pinned),
      ttl_seconds: input.ttl_seconds ?? this.config.stmDefaultTtlSeconds,
      promoted_to_ltm: true,
      metadata: { title: memory.title },
    });

    this.db.prepare('UPDATE sensory_queue SET processing_status = ?, completed_at = ? WHERE id = ?').run('completed', new Date().toISOString(), sensoryId);

    this.eventBus.emitBrainEvent({
      type: 'memory:created',
      userId: input.user_id,
      source: input.supplier_module,
      payload: { memory_id: memory.id, title: memory.title, content_type: memory.content_type },
    });

    return {
      sensory_id: sensoryId,
      quarantined: false,
      memory,
      stm_key: stmKey,
      duplicate_of: duplicateIds,
      conflicts_detected: conflictIds,
    };
  }

  public async ingestMedia(input: IngestMediaInput): Promise<IngestResult> {
    const validation = this.storage.validateFile(input.buffer, input.filename, input.mime_type, this.config.maxUploadBytes);

    if (!validation.valid) {
      if (validation.quarantined) {
        const qPath = this.storage.quarantineObject(input.buffer, input.filename, validation.reason ?? 'Policy violation');
        const sensoryId = this.repo.recordSensoryInput({
          source_system: input.source_system,
          input_format: validation.detectedModality,
          validation_status: 'quarantined',
          processing_pathway: 'quarantine_isolation',
          processing_status: 'failed',
          user_id: input.user_id,
          payload_summary: `${input.filename} (${input.buffer.length} bytes)`,
          error_message: `${validation.reason} Path: ${qPath}`,
        });
        this.repo.writeAuditLog(input.supplier_module, 'module', 'SENSORY_QUARANTINE', 'file', input.filename, {
          reason: validation.reason,
          quarantine_path: qPath,
        });
        this.eventBus.emitBrainEvent({
          type: 'sensory:quarantined',
          userId: input.user_id,
          source: input.supplier_module,
          payload: { filename: input.filename, reason: validation.reason },
        });
        return { sensory_id: sensoryId, quarantined: true, quarantine_reason: validation.reason };
      }

      throw new Error(validation.reason ?? 'File validation failed.');
    }

    const sensoryId = this.repo.recordSensoryInput({
      source_system: input.source_system,
      input_format: validation.detectedModality,
      validation_status: 'valid',
      processing_pathway: `multimodal_${validation.detectedModality}`,
      processing_status: 'processing',
      user_id: input.user_id,
      payload_summary: `${input.filename} (${input.mime_type}, ${input.buffer.length} bytes)`,
    });

    // Store immutable original file in object storage (content-addressed SHA-256)
    const stored = this.storage.putObject(input.buffer, input.mime_type, input.filename);

    const title = input.title?.trim() || input.filename;
    const baseDescription = input.description?.trim() || `${validation.detectedModality} asset: ${input.filename}`;

    const extracted = await this.extraction.extractMetadataAndEntities({
      title,
      content: baseDescription,
      contentType: validation.detectedModality,
      fileBuffer: input.buffer,
      mimeType: input.mime_type,
      filename: input.filename,
    });

    const memoryTypes = input.memory_type
      ? [input.memory_type]
      : validation.detectedModality === 'image' || validation.detectedModality === 'illustration'
        ? ['visual', 'media']
        : validation.detectedModality === 'map'
          ? ['geographical']
          : ['media'];

    const categories = Array.from(
      new Set([
        ...(input.categories ?? []),
        ...extracted.suggested_categories,
        ...memoryTypes,
        validation.detectedModality,
      ])
    );
    const tags = Array.from(new Set([...(input.tags ?? []), ...extracted.suggested_tags, validation.detectedModality]));

    const searchableExtracted = [extracted.extracted_text ?? '', extracted.transcription ?? ''].filter(Boolean).join('\n');

    const memory = this.repo.createMemory(
      {
        user_id: input.user_id,
        owner_id: input.user_id,
        supplier_module: input.supplier_module,
        title,
        content: baseDescription,
        content_type: validation.detectedModality,
        memory_types: memoryTypes,
        categories,
        source_system: input.source_system,
        source_ref: input.filename,
        provenance: {
          sensory_id: sensoryId,
          sha256: stored.sha256,
          deduplicated_blob: stored.deduplicated,
          extraction_error: extracted.extraction_error,
        },
        claim_type: 'asset',
        access_level: input.access_level ?? 'private',
        shared_with: input.shared_with ?? [],
        retention_policy: input.retention_policy ?? 'permanent',
        metadata: {
          ...(input.metadata ?? {}),
          filename: input.filename,
          mime_type: input.mime_type,
          byte_size: stored.byteSize,
          sha256: stored.sha256,
        },
        tags,
        location: input.location ?? extracted.geo_parsed,
        extraction_status: extracted.extraction_status,
      },
      searchableExtracted
    );

    const mediaAsset = this.repo.addMediaAsset({
      memory_id: memory.id,
      user_id: input.user_id,
      modality: validation.detectedModality,
      filename: input.filename,
      mime_type: input.mime_type,
      byte_size: stored.byteSize,
      sha256: stored.sha256,
      object_key: stored.objectKey,
      width: extracted.dimensions.width,
      height: extracted.dimensions.height,
      extracted_text: extracted.extracted_text,
      transcription: extracted.transcription,
      metadata: {
        deduplicated: stored.deduplicated,
      },
    });

    if (extracted.entities.length > 0) {
      this.repo.attachEntities(memory.id, input.user_id, extracted.entities);
      this.linkBySharedEntities(memory.id, input.user_id, input.supplier_module);
    }

    const embedSource = [title, baseDescription, searchableExtracted, tags.join(' ')].filter(Boolean).join('\n');
    const embeddingResult = await this.extraction.embedText(embedSource);
    if (embeddingResult) {
      this.repo.upsertEmbedding(memory.id, embeddingResult.model, embeddingResult.vector);
    }

    this.db.prepare('UPDATE sensory_queue SET processing_status = ?, completed_at = ? WHERE id = ?').run('completed', new Date().toISOString(), sensoryId);

    this.eventBus.emitBrainEvent({
      type: 'memory:created',
      userId: input.user_id,
      source: input.supplier_module,
      payload: { memory_id: memory.id, media_id: mediaAsset.id, filename: input.filename, modality: validation.detectedModality },
    });

    return {
      sensory_id: sensoryId,
      quarantined: false,
      memory,
      media_asset: mediaAsset,
    };
  }

  private linkBySharedEntities(memoryId: string, userId: string, actor: string): void {
    const related = this.db
      .prepare(
        `SELECT DISTINCT me2.memory_id, e.canonical_name
         FROM memory_entities me1
         JOIN memory_entities me2 ON me1.entity_id = me2.entity_id AND me2.memory_id != me1.memory_id
         JOIN entities e ON e.id = me1.entity_id
         JOIN memories m ON m.id = me2.memory_id
         WHERE me1.memory_id = ? AND m.user_id = ? AND m.deleted_at IS NULL
         LIMIT 10`
      )
      .all(memoryId, userId) as Array<{ memory_id: string; canonical_name: string }>;

    for (const r of related) {
      this.repo.linkMemories({
        source_memory_id: memoryId,
        target_memory_id: r.memory_id,
        relationship_type: 'entity_link',
        weight: 0.85,
        evidence: `Shared canonical entity: ${r.canonical_name}`,
        created_by: actor,
      });
    }
  }

  private detectImmediateDuplicates(memory: MemoryRecord): string[] {
    const rows = this.db
      .prepare('SELECT id FROM memories WHERE user_id = ? AND content_hash = ? AND id != ? AND deleted_at IS NULL')
      .all(memory.user_id, memory.content_hash, memory.id) as Array<{ id: string }>;

    for (const r of rows) {
      this.repo.linkMemories({
        source_memory_id: memory.id,
        target_memory_id: r.id,
        relationship_type: 'duplicate_of',
        weight: 1.0,
        evidence: 'Exact content hash match',
        created_by: 'BRAIN_CONSOLIDATION',
      });
      this.db.prepare('UPDATE memories SET claim_frequency = claim_frequency + 1 WHERE id = ?').run(r.id);
    }
    return rows.map((r) => r.id);
  }

  private detectImmediateConflicts(memory: MemoryRecord, subjectKey: string | null): string[] {
    if (!subjectKey || memory.claim_type === 'asset' || memory.claim_type === 'episode') return [];
    const candidates = this.db
      .prepare(
        `SELECT id, content, content_hash, metadata_json FROM memories
         WHERE user_id = ? AND id != ? AND deleted_at IS NULL AND claim_type IN ('fact', 'unverified_claim', 'opinion')
         ORDER BY created_at DESC LIMIT 30`
      )
      .all(memory.user_id, memory.id) as Array<{ id: string; content: string; content_hash: string; metadata_json: string }>;

    const conflictIds: string[] = [];
    for (const c of candidates) {
      if (c.content_hash === memory.content_hash) continue;
      let candSubject: string | null = null;
      try {
        candSubject = (JSON.parse(c.metadata_json) as { subject_key?: string }).subject_key ?? null;
      } catch {
        candSubject = null;
      }
      if (candSubject && candSubject === subjectKey && c.content.trim().toLowerCase() !== memory.content.trim().toLowerCase()) {
        const existingConflict = this.db
          .prepare('SELECT id FROM conflict_records WHERE (memory_a_id = ? AND memory_b_id = ?) OR (memory_a_id = ? AND memory_b_id = ?)')
          .get(memory.id, c.id, c.id, memory.id);
        if (!existingConflict) {
          this.db
            .prepare(
              `INSERT INTO conflict_records (id, memory_a_id, memory_b_id, subject_key, reason, resolution_status, detected_at)
               VALUES (?, ?, ?, ?, ?, 'preserved_open', ?)`
            )
            .run(
              `CONF_${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
              c.id,
              memory.id,
              subjectKey,
              `Differing assertions recorded for subject "${subjectKey}" from ${memory.source_system}. Both preserved with provenance.`,
              new Date().toISOString()
            );
          this.repo.linkMemories({
            source_memory_id: memory.id,
            target_memory_id: c.id,
            relationship_type: 'contradicts',
            weight: 0.9,
            evidence: `Subject key conflict: ${subjectKey}`,
            created_by: 'BRAIN_CONSOLIDATION',
          });
          conflictIds.push(c.id);
        }
      }
    }
    return conflictIds;
  }
}
