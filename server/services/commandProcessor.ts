import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  AccessLevel,
  CommandEnvelope,
  CommandResponse,
  RelationshipType,
  RetrievalQuery,
  VerificationStatus,
} from '../../shared/types.ts';
import type { BrainEventBus } from '../events/eventBus.ts';
import type { MemoryRepository } from '../repositories/memoryRepository.ts';
import type { ConsolidationService } from './consolidationService.ts';
import type { IngestionService } from './ingestionService.ts';
import type { RetrievalService } from './retrievalService.ts';

export class CommandProcessor {
  private readonly db: DatabaseSync;
  private readonly repo: MemoryRepository;
  private readonly ingestion: IngestionService;
  private readonly retrieval: RetrievalService;
  private readonly consolidation: ConsolidationService;
  private readonly eventBus: BrainEventBus;
  private readonly processedCommands = new Map<string, CommandResponse>();

  constructor(params: {
    db: DatabaseSync;
    repo: MemoryRepository;
    ingestion: IngestionService;
    retrieval: RetrievalService;
    consolidation: ConsolidationService;
    eventBus: BrainEventBus;
  }) {
    this.db = params.db;
    this.repo = params.repo;
    this.ingestion = params.ingestion;
    this.retrieval = params.retrieval;
    this.consolidation = params.consolidation;
    this.eventBus = params.eventBus;
  }

  public async execute(envelope: CommandEnvelope, requesterRole: string): Promise<CommandResponse> {
    if (!envelope || !envelope.command_id || !envelope.operation || !envelope.user_id) {
      return {
        command_id: envelope?.command_id ?? 'UNKNOWN',
        status: 'ERROR',
        message: 'Invalid command envelope: command_id, operation, and user_id are required.',
      };
    }

    // Idempotency guard for mutating commands
    if (envelope.operation !== 'RETRIEVE' && envelope.operation !== 'SEARCH') {
      const cached = this.processedCommands.get(envelope.command_id);
      if (cached) return cached;
    }

    const p = (envelope.payload ?? {}) as Record<string, unknown>;
    let response: CommandResponse;

    try {
      switch (envelope.operation) {
        case 'STORE': {
          const result = await this.ingestion.ingestTextOrEvent({
            user_id: envelope.user_id,
            supplier_module: envelope.source || 'EXTERNAL_MODULE',
            source_system: envelope.source || 'EXTERNAL_MODULE',
            source_ref: typeof p.source_ref === 'string' ? p.source_ref : undefined,
            title: typeof p.title === 'string' ? p.title : undefined,
            content: String(p.content ?? ''),
            content_type: (p.content_type as never) ?? 'text',
            memory_type: typeof p.memory_type === 'string' ? p.memory_type : undefined,
            memory_types: Array.isArray(p.memory_types) ? (p.memory_types as string[]) : undefined,
            categories: Array.isArray(p.categories) ? (p.categories as string[]) : undefined,
            tags: Array.isArray(p.tags) ? (p.tags as string[]) : undefined,
            claim_type: (p.claim_type as never) ?? undefined,
            access_level: (envelope.permissions?.access as AccessLevel) ?? (p.access_level as AccessLevel) ?? 'private',
            shared_with: envelope.permissions?.shared_with ?? (Array.isArray(p.shared_with) ? (p.shared_with as string[]) : []),
            retention_policy: (p.retention_policy as never) ?? 'permanent',
            ttl_seconds: typeof p.ttl_seconds === 'number' ? p.ttl_seconds : undefined,
            importance: typeof p.importance === 'number' ? p.importance : undefined,
            pinned: Boolean(p.pinned),
            location: (p.location as never) ?? null,
            metadata: (p.metadata as Record<string, unknown>) ?? {},
          });
          response = {
            command_id: envelope.command_id,
            status: result.quarantined ? 'QUARANTINED' : 'SUCCESS',
            memory_id: result.memory?.id,
            message: result.memory
              ? 'Information stored successfully.'
              : 'Information staged in Short-Term Memory.',
            data: result,
          };
          break;
        }

        case 'RETRIEVE':
        case 'SEARCH': {
          const query: RetrievalQuery = {
            user_id: envelope.user_id,
            query: typeof p.query === 'string' ? p.query : undefined,
            mode: (p.mode as RetrievalQuery['mode']) ?? undefined,
            memory_type: typeof p.memory_type === 'string' ? p.memory_type : undefined,
            content_type: (p.content_type as RetrievalQuery['content_type']) ?? undefined,
            categories: Array.isArray(p.categories) ? (p.categories as string[]) : undefined,
            tags: Array.isArray(p.tags) ? (p.tags as string[]) : undefined,
            date_range: (p.date_range as RetrievalQuery['date_range']) ?? undefined,
            location: (p.location as RetrievalQuery['location']) ?? undefined,
            entity_name: typeof p.entity_name === 'string' ? p.entity_name : undefined,
            include_related: Boolean(p.include_related),
            include_archived: Boolean(p.include_archived),
            limit: typeof p.limit === 'number' ? p.limit : 20,
          };
          const res = await this.retrieval.retrieve(query, requesterRole);
          response = {
            command_id: envelope.command_id,
            status: 'SUCCESS',
            message: `Retrieved ${res.hits.length} memory record(s).`,
            data: res,
          };
          break;
        }

        case 'UPDATE': {
          const memoryId = String(p.memory_id ?? '');
          const existing = this.repo.getMemoryRaw(memoryId);
          if (!existing || !this.repo.canAccess(existing, envelope.user_id, requesterRole)) {
            response = { command_id: envelope.command_id, status: 'ERROR', message: 'Memory not found or access denied.' };
            break;
          }
          const updated = this.repo.updateMemory({
            memory_id: memoryId,
            title: typeof p.title === 'string' ? p.title : undefined,
            content: typeof p.content === 'string' ? p.content : undefined,
            tags: Array.isArray(p.tags) ? (p.tags as string[]) : undefined,
            categories: Array.isArray(p.categories) ? (p.categories as string[]) : undefined,
            metadata: (p.metadata as Record<string, unknown>) ?? undefined,
            access_level: (p.access_level as AccessLevel) ?? undefined,
            changed_by: envelope.source || envelope.user_id,
            change_reason: typeof p.change_reason === 'string' ? p.change_reason : 'Command update',
          });
          if (updated) {
            this.eventBus.emitBrainEvent({
              type: 'memory:updated',
              userId: updated.user_id,
              source: envelope.source,
              payload: { memory_id: updated.id, version: updated.version },
            });
          }
          response = {
            command_id: envelope.command_id,
            status: updated ? 'SUCCESS' : 'ERROR',
            memory_id: memoryId,
            message: updated ? `Memory updated to version ${updated.version}.` : 'Update failed.',
            data: updated,
          };
          break;
        }

        case 'DELETE': {
          const memoryId = String(p.memory_id ?? '');
          const existing = this.repo.getMemoryRaw(memoryId);
          if (!existing || !this.repo.canAccess(existing, envelope.user_id, requesterRole)) {
            response = { command_id: envelope.command_id, status: 'ERROR', message: 'Memory not found or access denied.' };
            break;
          }
          const del = this.repo.deleteMemoryVerifiably(memoryId, envelope.source || envelope.user_id);
          if (del.deleted) {
            this.eventBus.emitBrainEvent({
              type: 'memory:deleted',
              userId: existing.user_id,
              source: envelope.source,
              payload: { memory_id: memoryId, receipt_id: del.receiptId },
            });
          }
          response = {
            command_id: envelope.command_id,
            status: del.deleted ? 'SUCCESS' : 'ERROR',
            memory_id: memoryId,
            message: del.deleted ? 'Memory verifiably deleted across all layers.' : 'Memory not found.',
            data: del,
          };
          break;
        }

        case 'LINK': {
          const srcId = String(p.source_memory_id ?? '');
          const tgtId = String(p.target_memory_id ?? '');
          const src = this.repo.getMemoryRaw(srcId);
          const tgt = this.repo.getMemoryRaw(tgtId);
          if (!src || !tgt || !this.repo.canAccess(src, envelope.user_id, requesterRole) || !this.repo.canAccess(tgt, envelope.user_id, requesterRole)) {
            response = { command_id: envelope.command_id, status: 'ERROR', message: 'Source or target memory inaccessible.' };
            break;
          }
          const link = this.repo.linkMemories({
            source_memory_id: srcId,
            target_memory_id: tgtId,
            relationship_type: (p.relationship_type as RelationshipType) ?? 'related_to',
            weight: typeof p.weight === 'number' ? p.weight : 1.0,
            evidence: typeof p.evidence === 'string' ? p.evidence : null,
            created_by: envelope.source || envelope.user_id,
          });
          this.eventBus.emitBrainEvent({
            type: 'memory:linked',
            userId: envelope.user_id,
            source: envelope.source,
            payload: link as unknown as Record<string, unknown>,
          });
          response = {
            command_id: envelope.command_id,
            status: 'SUCCESS',
            memory_id: srcId,
            message: 'Associative link created.',
            data: link,
          };
          break;
        }

        case 'UNLINK': {
          const removed = this.repo.unlinkMemories(String(p.link_id ?? ''));
          response = {
            command_id: envelope.command_id,
            status: removed ? 'SUCCESS' : 'ERROR',
            message: removed ? 'Link removed.' : 'Link not found.',
          };
          break;
        }

        case 'CONSOLIDATE': {
          const summary = this.consolidation.runConsolidation('manual');
          response = {
            command_id: envelope.command_id,
            status: 'SUCCESS',
            message: 'Memory consolidation cycle completed.',
            data: summary,
          };
          break;
        }

        case 'VERIFY': {
          const memoryId = String(p.memory_id ?? '');
          const status = (p.verification_status as VerificationStatus) ?? 'verified';
          const score = typeof p.confidence_score === 'number' ? p.confidence_score : 0.95;
          const verified = this.repo.verifyMemory(memoryId, status, score, envelope.source || envelope.user_id);
          if (verified) {
            this.eventBus.emitBrainEvent({
              type: 'memory:verified',
              userId: verified.user_id,
              source: envelope.source,
              payload: { memory_id: memoryId, verification_status: status },
            });
          }
          response = {
            command_id: envelope.command_id,
            status: verified ? 'SUCCESS' : 'ERROR',
            memory_id: memoryId,
            message: verified ? `Memory marked as ${status}.` : 'Memory not found.',
            data: verified,
          };
          break;
        }

        case 'ARCHIVE':
        case 'RESTORE': {
          const memoryId = String(p.memory_id ?? '');
          const archived = envelope.operation === 'ARCHIVE';
          const updated = this.repo.setArchiveStatus(memoryId, archived, envelope.source || envelope.user_id);
          response = {
            command_id: envelope.command_id,
            status: updated ? 'SUCCESS' : 'ERROR',
            memory_id: memoryId,
            message: updated ? (archived ? 'Memory archived.' : 'Memory restored.') : 'Memory not found.',
            data: updated,
          };
          break;
        }

        case 'MERGE': {
          const sourceIds = Array.isArray(p.source_memory_ids) ? (p.source_memory_ids as string[]) : [];
          if (sourceIds.length < 2) {
            response = { command_id: envelope.command_id, status: 'ERROR', message: 'Provide at least 2 source_memory_ids to merge.' };
            break;
          }
          const records = sourceIds.map((id) => this.repo.getMemoryRaw(id)).filter(Boolean);
          const mergedContent = records.map((r) => `[${r!.id} · ${r!.source_system}]: ${r!.content}`).join('\n\n');
          const merged = await this.ingestion.ingestTextOrEvent({
            user_id: envelope.user_id,
            supplier_module: envelope.source || 'BRAIN_MERGE',
            source_system: 'CONSOLIDATED_MERGE',
            title: typeof p.title === 'string' ? p.title : `Consolidated View: ${records[0]!.title}`,
            content: mergedContent,
            memory_types: ['semantic', 'consolidated'],
            categories: Array.from(new Set(records.flatMap((r) => r!.categories))),
            tags: Array.from(new Set(records.flatMap((r) => r!.tags))),
          });
          if (merged.memory) {
            for (const r of records) {
              this.repo.linkMemories({
                source_memory_id: merged.memory.id,
                target_memory_id: r!.id,
                relationship_type: 'derived_from',
                weight: 1.0,
                evidence: 'Non-destructive merge preserving source records',
                created_by: envelope.source || envelope.user_id,
              });
            }
          }
          response = {
            command_id: envelope.command_id,
            status: 'SUCCESS',
            memory_id: merged.memory?.id,
            message: 'Source records linked into consolidated memory while preserving originals.',
            data: merged.memory,
          };
          break;
        }

        case 'EXPORT': {
          const res = await this.retrieval.retrieve({ user_id: envelope.user_id, include_archived: true, limit: 100 }, requesterRole);
          response = {
            command_id: envelope.command_id,
            status: 'SUCCESS',
            message: `Exported ${res.hits.length} memories for ${envelope.user_id}.`,
            data: {
              exported_at: new Date().toISOString(),
              user_id: envelope.user_id,
              records: res.hits.map((h) => h.memory),
            },
          };
          break;
        }

        case 'IMPORT': {
          const items = Array.isArray(p.records) ? (p.records as Array<Record<string, unknown>>) : [];
          const importedIds: string[] = [];
          for (const item of items.slice(0, 50)) {
            const res = await this.ingestion.ingestTextOrEvent({
              user_id: envelope.user_id,
              supplier_module: envelope.source || 'IMPORT_CONNECTOR',
              source_system: String(item.source_system ?? envelope.source ?? 'EXTERNAL_IMPORT'),
              title: typeof item.title === 'string' ? item.title : undefined,
              content: String(item.content ?? ''),
              content_type: (item.content_type as never) ?? 'text',
              memory_types: Array.isArray(item.memory_types) ? (item.memory_types as string[]) : ['semantic'],
              categories: Array.isArray(item.categories) ? (item.categories as string[]) : ['general'],
              tags: Array.isArray(item.tags) ? (item.tags as string[]) : [],
            });
            if (res.memory) importedIds.push(res.memory.id);
          }
          response = {
            command_id: envelope.command_id,
            status: 'SUCCESS',
            message: `Imported ${importedIds.length} record(s).`,
            data: { imported_ids: importedIds },
          };
          break;
        }

        default:
          response = {
            command_id: envelope.command_id,
            status: 'ERROR',
            message: `Unsupported operation: ${String(envelope.operation)}`,
          };
      }
    } catch (err) {
      response = {
        command_id: envelope.command_id,
        status: 'ERROR',
        message: err instanceof Error ? err.message : 'Command execution failed.',
      };
    }

    if (envelope.operation !== 'RETRIEVE' && envelope.operation !== 'SEARCH') {
      this.processedCommands.set(envelope.command_id, response);
    }
    return response;
  }

  public async seedReferenceScenario(userId = 'USER_001'): Promise<{ created_memories: string[] }> {
    const created: string[] = [];

    // 1. School Charter Document (Section 15 scenario)
    const schoolDoc1 = await this.ingestion.ingestMedia({
      user_id: userId,
      supplier_module: 'JAVAR_UI',
      source_system: 'DOCUMENT_UPLOAD',
      filename: 'horizon_academy_charter.md',
      mime_type: 'text/markdown',
      buffer: Buffer.from(
        `# Horizon STEM Academy Charter\nPrincipal: Dr. Elena Vance\nLocation: Zurich Campus, Sector 4\nEstablished: 2018\nEnrollment: 640 students across 32 classrooms.\nCurriculum focuses on robotics, computational mathematics, and environmental science.`,
        'utf8'
      ),
      title: 'Horizon STEM Academy Charter & Leadership',
      description: 'Official school charter document detailing Principal Dr. Elena Vance, faculty structure, and academic calendar.',
      memory_type: 'educational',
      categories: ['educational', 'business'],
      tags: ['horizon-academy', 'school', 'elena-vance', 'charter'],
      access_level: 'private',
      location: { lat: 47.3769, lng: 8.5417, place_name: 'Horizon STEM Academy, Zurich' },
    });
    if (schoolDoc1.memory) created.push(schoolDoc1.memory.id);

    // 2. Second School Document (Academic Calendar & STEM Lab Budget) -> automatically linked!
    const schoolDoc2 = await this.ingestion.ingestMedia({
      user_id: userId,
      supplier_module: 'JAVAR_UI',
      source_system: 'DOCUMENT_UPLOAD',
      filename: 'horizon_academy_academic_calendar_2026.json',
      mime_type: 'application/json',
      buffer: Buffer.from(
        JSON.stringify(
          {
            institution: 'Horizon STEM Academy',
            principal: 'Dr. Elena Vance',
            academic_year: '2026-2027',
            terms: ['Autumn: Sep 1 - Dec 18', 'Spring: Jan 11 - May 28'],
            robotics_lab_budget_usd: 185000,
          },
          null,
          2
        ),
        'utf8'
      ),
      title: 'Horizon STEM Academy 2026 Academic Calendar & Lab Budget',
      description: 'Financial and academic calendar record for Horizon STEM Academy robotics laboratory.',
      memory_type: 'educational',
      categories: ['educational', 'business'],
      tags: ['horizon-academy', 'school', 'calendar', 'budget'],
      access_level: 'private',
    });
    if (schoolDoc2.memory) created.push(schoolDoc2.memory.id);

    if (schoolDoc1.memory && schoolDoc2.memory) {
      this.repo.linkMemories({
        source_memory_id: schoolDoc1.memory.id,
        target_memory_id: schoolDoc2.memory.id,
        relationship_type: 'related_to',
        weight: 0.94,
        evidence: 'Both documents reference Horizon STEM Academy and Principal Dr. Elena Vance.',
        created_by: 'BRAIN_CONSOLIDATOR',
      });
    }

    // 3. Robot Character SVG Illustration (Section 4B / 8 example)
    const svgContent = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240" width="320" height="240">
      <rect width="320" height="240" fill="#f1f5f9"/>
      <rect x="96" y="48" width="128" height="96" rx="16" fill="#1e293b"/>
      <circle cx="136" cy="92" r="12" fill="#38bdf8"/>
      <circle cx="184" cy="92" r="12" fill="#38bdf8"/>
      <rect x="132" y="118" width="56" height="8" rx="4" fill="#94a3b8"/>
      <rect x="112" y="154" width="96" height="58" rx="10" fill="#334155"/>
      <text x="160" y="228" font-family="sans-serif" font-size="12" text-anchor="middle" fill="#475569">Javar Companion Unit MK-IV</text>
    </svg>`;
    const robotSvg = await this.ingestion.ingestMedia({
      user_id: userId,
      supplier_module: 'JAVAR_CHARACTER_ENGINE',
      source_system: 'CHARACTER_ASSET_SYNC',
      filename: 'robot_character_illustration.svg',
      mime_type: 'image/svg+xml',
      buffer: Buffer.from(svgContent, 'utf8'),
      title: 'Robot Character Illustration (MK-IV)',
      description: 'Vector illustration of the Javar companion robot character used by the Character Engine.',
      memory_type: 'visual',
      categories: ['visual', 'media', 'application'],
      tags: ['robot', 'illustration', 'character', 'svg'],
      access_level: 'shared',
    });
    if (robotSvg.memory) created.push(robotSvg.memory.id);

    // 4. Procedural Memory Workflow (Section 3F)
    const proc = await this.ingestion.ingestTextOrEvent({
      user_id: userId,
      supplier_module: 'JAVAR_THINKING_ENGINE',
      source_system: 'WORKFLOW_RECORDER',
      title: 'Quarterly Memory Audit & Export Procedure',
      content:
        '1. Trigger POST /api/v1/memory/consolidate\n2. Inspect open conflict_records for disputed claims\n3. Export user snapshot via POST /api/v1/memory/export\n4. Verify SHA-256 object integrity',
      content_type: 'text',
      memory_types: ['procedural'],
      categories: ['procedural', 'technical'],
      tags: ['procedure', 'audit', 'export'],
      claim_type: 'procedure',
      metadata: {
        steps: [
          'Trigger POST /api/v1/memory/consolidate',
          'Inspect open conflict_records for disputed claims',
          'Export user snapshot via POST /api/v1/memory/export',
          'Verify SHA-256 object integrity',
        ],
      },
    });
    if (proc.memory) created.push(proc.memory.id);

    // 5. Episodic Interaction + Conflicting Enrollment Claim (Section 6 / 14 rule: preserve conflict!)
    const ep = await this.ingestion.ingestTextOrEvent({
      user_id: userId,
      supplier_module: 'JAVAR_VOICE_ENGINE',
      source_system: 'VOICE_TRANSCRIPT_STREAM',
      title: 'Voice Session: Horizon Academy Enrollment Inquiry',
      content: 'User asked for the current Horizon STEM Academy enrollment count during morning briefing.',
      content_type: 'event',
      memory_types: ['episodic', 'conversational'],
      categories: ['episodic', 'conversational'],
      tags: ['voice', 'horizon-academy', 'briefing'],
      claim_type: 'episode',
      pinned: true,
      importance: 0.9,
      metadata: {
        event_type: 'voice_query',
        participants: [userId, 'JAVAR_VOICE_ENGINE'],
        occurred_at: new Date().toISOString(),
      },
    });
    if (ep.memory) created.push(ep.memory.id);

    // 6. Conflicting claim stored with explicit provenance (never overwrites original charter)
    const claimA = await this.ingestion.ingestTextOrEvent({
      user_id: userId,
      supplier_module: 'EXTERNAL_APP',
      source_system: 'DISTRICT_REGISTRY_2025',
      title: 'Horizon STEM Academy Enrollment Count',
      content: 'Horizon STEM Academy reported 640 enrolled students in the certified district registry.',
      memory_types: ['semantic'],
      categories: ['educational'],
      tags: ['horizon-academy', 'enrollment'],
      claim_type: 'fact',
      metadata: { subject_key: 'horizon_academy_enrollment' },
    });
    const claimB = await this.ingestion.ingestTextOrEvent({
      user_id: userId,
      supplier_module: 'EXTERNAL_APP',
      source_system: 'UNVERIFIED_NEWS_BLOG',
      title: 'Horizon STEM Academy Enrollment Count',
      content: 'Horizon STEM Academy expanded to 790 enrolled students according to a local blog post.',
      memory_types: ['semantic'],
      categories: ['educational'],
      tags: ['horizon-academy', 'enrollment'],
      claim_type: 'unverified_claim',
      metadata: { subject_key: 'horizon_academy_enrollment' },
    });
    if (claimA.memory) created.push(claimA.memory.id);
    if (claimB.memory) created.push(claimB.memory.id);

    // Force explicit conflict record check in case Gemini modified subject_key
    if (claimA.memory && claimB.memory) {
      const existingConf = this.db
        .prepare('SELECT id FROM conflict_records WHERE (memory_a_id = ? AND memory_b_id = ?) OR (memory_a_id = ? AND memory_b_id = ?)')
        .get(claimA.memory.id, claimB.memory.id, claimB.memory.id, claimA.memory.id);
      if (!existingConf) {
        this.db
          .prepare(
            `INSERT INTO conflict_records (id, memory_a_id, memory_b_id, subject_key, reason, resolution_status, detected_at)
             VALUES (?, ?, ?, 'horizon_academy_enrollment', 'Conflicting enrollment totals (640 vs 790) preserved with source provenance.', 'preserved_open', ?)`
          )
          .run(`CONF_${crypto.randomBytes(4).toString('hex').toUpperCase()}`, claimA.memory.id, claimB.memory.id, new Date().toISOString());
        this.repo.linkMemories({
          source_memory_id: claimB.memory.id,
          target_memory_id: claimA.memory.id,
          relationship_type: 'contradicts',
          weight: 0.95,
          evidence: 'Enrollment total mismatch (640 vs 790)',
          created_by: 'BRAIN_CONSOLIDATOR',
        });
      }
    }

    // 7. Geographical GeoJSON Map Record
    const mapGeo = await this.ingestion.ingestMedia({
      user_id: userId,
      supplier_module: 'JAVAR_UI',
      source_system: 'GEO_CONNECTOR',
      filename: 'zurich_campus_boundary.geojson',
      mime_type: 'application/geo+json',
      buffer: Buffer.from(
        JSON.stringify({
          type: 'Feature',
          name: 'Horizon STEM Academy Zurich Campus',
          properties: { district: 'Sector 4', elevation_m: 408 },
          geometry: { type: 'Point', coordinates: [8.5417, 47.3769] },
        }),
        'utf8'
      ),
      title: 'Zurich Campus GeoJSON Map Marker',
      description: 'Spatial coordinates and boundary metadata for Horizon STEM Academy.',
      memory_type: 'geographical',
      categories: ['geographical', 'educational'],
      tags: ['zurich', 'campus', 'geojson', 'map'],
      access_level: 'organization',
    });
    if (mapGeo.memory) created.push(mapGeo.memory.id);

    this.consolidation.runConsolidation('event');
    return { created_memories: created };
  }
}
