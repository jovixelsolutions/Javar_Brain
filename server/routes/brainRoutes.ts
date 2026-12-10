import crypto from 'node:crypto';
import express, { type Request, type Response, type Router } from 'express';
import multer from 'multer';
import type { BrainEngine } from '../brainEngine.ts';
import type { AccessLevel, CommandEnvelope, RelationshipType, RetrievalQuery, VerificationStatus } from '../../shared/types.ts';

export function createBrainRouter(brain: BrainEngine): Router {
  const router = express.Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: brain.config.maxUploadBytes },
  });

  // Request telemetry logger middleware for /api/v1/*
  router.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      if (req.path === '/brain/health') return;
      try {
        const body = (req.body ?? {}) as Record<string, unknown>;
        brain.database.db
          .prepare(
            `INSERT INTO api_request_logs (id, command_id, client_id, source_module, user_id, method, path, operation, status_code, duration_ms, error_message, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            `REQ_${Date.now()}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
            typeof body.command_id === 'string' ? body.command_id : null,
            req.auth?.clientId ?? null,
            req.auth?.moduleType ?? (typeof body.source === 'string' ? body.source : null),
            req.auth?.principalUserId ?? (typeof body.user_id === 'string' ? body.user_id : null),
            req.method,
            req.originalUrl,
            typeof body.operation === 'string' ? body.operation : null,
            res.statusCode,
            Date.now() - start,
            res.statusCode >= 400 ? res.statusMessage || 'Request error' : null,
            new Date().toISOString()
          );
      } catch {
        // Non-blocking audit log
      }
    });
    next();
  });

  // Public health endpoint
  router.get('/brain/health', (_req: Request, res: Response) => {
    res.json({
      status: 'HEALTHY',
      service: 'JAVAR_AI_BRAIN',
      timestamp: new Date().toISOString(),
      extraction_ai_configured: brain.extraction.hasApiKey(),
      storage_adapter: 'sqlite_wal_fts5_postgres_compliant',
      python_backend_dir: '/python_backend',
    });
  });

  // Single-user authentication endpoints
  router.get('/auth/status', (req: Request, res: Response) => {
    const hasAccount = brain.auth.hasAccount();
    const token = brain.auth.authenticateToken(
      req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7).trim() : ''
    );
    const account = brain.auth.getSingleAccountSummary();
    res.json({
      has_account: hasAccount,
      authenticated: Boolean(token),
      user: token && account ? account : null,
    });
  });

  router.post('/auth/signup', (req: Request, res: Response) => {
    try {
      const { email = '', display_name = '', password = '' } = (req.body ?? {}) as {
        email?: string;
        display_name?: string;
        password?: string;
      };
      const result = brain.auth.signUpSingleUser({ email, display_name, password });
      brain.repository.writeAuditLog(result.user.user_id, 'user', 'SINGLE_USER_SIGNUP', 'auth_account', result.user.id, {
        email: result.user.email,
      });
      res.status(201).json({ status: 'SUCCESS', ...result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign up failed.';
      const code = msg.includes('already registered') ? 409 : 400;
      res.status(code).json({ status: 'ERROR', message: msg });
    }
  });

  router.post('/auth/signin', (req: Request, res: Response) => {
    try {
      const { email = '', password = '' } = (req.body ?? {}) as { email?: string; password?: string };
      const result = brain.auth.signInSingleUser({ email, password });
      brain.repository.writeAuditLog(result.user.user_id, 'user', 'SINGLE_USER_SIGNIN', 'auth_account', result.user.id, {
        email: result.user.email,
      });
      res.json({ status: 'SUCCESS', ...result });
    } catch (err) {
      res.status(401).json({
        status: 'ERROR',
        message: err instanceof Error ? err.message : 'Invalid credentials.',
      });
    }
  });

  router.post('/auth/signout', (req: Request, res: Response) => {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    brain.auth.signOutToken(token);
    res.json({ status: 'SUCCESS', signed_out: true });
  });

  // All routes below require authentication
  router.use(brain.auth.middleware);

  router.get('/auth/me', (req: Request, res: Response) => {
    const account = brain.auth.getSingleAccountSummary();
    res.json({
      status: 'SUCCESS',
      user: account,
      auth: req.auth,
    });
  });

  // Unified Standardized Command Envelope
  router.post('/command', async (req: Request, res: Response) => {
    const envelope = req.body as CommandEnvelope;
    const result = await brain.commandProcessor.execute(envelope, req.auth!.role);
    res.status(result.status === 'ERROR' ? 400 : 200).json(result);
  });

  // ── Memory Operations ────────────────────────────────────────────────────────
  router.post('/memory/store', async (req: Request, res: Response) => {
    const b = req.body ?? {};
    if (b.operation && b.command_id && b.payload) {
      const result = await brain.commandProcessor.execute(b as CommandEnvelope, req.auth!.role);
      res.status(result.status === 'ERROR' ? 400 : 201).json(result);
      return;
    }

    if (!b.content && !b.title) {
      res.status(400).json({ status: 'ERROR', message: 'content or title is required.' });
      return;
    }

    const userId = String(b.user_id || req.auth!.principalUserId);
    const result = await brain.ingestion.ingestTextOrEvent({
      user_id: userId,
      supplier_module: String(b.source || req.auth!.moduleType),
      source_system: String(b.source_system || b.source || req.auth!.moduleType),
      source_ref: b.source_ref ? String(b.source_ref) : undefined,
      title: b.title ? String(b.title) : undefined,
      content: String(b.content ?? ''),
      content_type: b.content_type ?? 'text',
      memory_type: b.memory_type,
      memory_types: Array.isArray(b.memory_types) ? b.memory_types : undefined,
      categories: Array.isArray(b.categories) ? b.categories : undefined,
      tags: Array.isArray(b.tags) ? b.tags : undefined,
      claim_type: b.claim_type,
      access_level: (b.access_level ?? b.permissions?.access ?? 'private') as AccessLevel,
      shared_with: Array.isArray(b.shared_with) ? b.shared_with : [],
      retention_policy: b.retention_policy ?? 'permanent',
      ttl_seconds: typeof b.ttl_seconds === 'number' ? b.ttl_seconds : undefined,
      importance: typeof b.importance === 'number' ? b.importance : undefined,
      pinned: Boolean(b.pinned),
      location: b.location ?? null,
      metadata: b.metadata ?? {},
    });

    res.status(result.quarantined ? 422 : 201).json({
      status: result.quarantined ? 'QUARANTINED' : 'SUCCESS',
      memory_id: result.memory?.id,
      message: result.memory ? 'Information stored successfully.' : 'Staged in Short-Term Memory.',
      ...result,
    });
  });

  router.post('/memory/retrieve', async (req: Request, res: Response) => {
    const b = req.body ?? {};
    const query: RetrievalQuery = {
      user_id: String(b.user_id || req.auth!.principalUserId),
      query: typeof b.query === 'string' ? b.query : undefined,
      mode: b.mode,
      memory_type: b.memory_type,
      content_type: b.content_type,
      categories: Array.isArray(b.categories) ? b.categories : undefined,
      tags: Array.isArray(b.tags) ? b.tags : undefined,
      date_range: b.date_range,
      location: b.location,
      entity_name: b.entity_name,
      include_related: Boolean(b.include_related),
      include_archived: Boolean(b.include_archived),
      limit: typeof b.limit === 'number' ? b.limit : 25,
    };

    const result = await brain.retrieval.retrieve(query, req.auth!.role);
    res.json({
      status: 'SUCCESS',
      ...result,
    });
  });

  router.post('/memory/search', async (req: Request, res: Response) => {
    const b = req.body ?? {};
    const query: RetrievalQuery = {
      user_id: String(b.user_id || req.auth!.principalUserId),
      query: typeof b.query === 'string' ? b.query : undefined,
      mode: b.mode ?? 'hybrid',
      memory_type: b.memory_type,
      content_type: b.content_type,
      categories: Array.isArray(b.categories) ? b.categories : undefined,
      tags: Array.isArray(b.tags) ? b.tags : undefined,
      date_range: b.date_range,
      location: b.location,
      entity_name: b.entity_name,
      include_related: b.include_related ?? true,
      include_archived: Boolean(b.include_archived),
      limit: typeof b.limit === 'number' ? b.limit : 25,
    };
    const result = await brain.retrieval.retrieve(query, req.auth!.role);
    res.json({ status: 'SUCCESS', ...result });
  });

  router.get('/memory/:id', (req: Request, res: Response) => {
    const userId = String(req.query.user_id || req.auth!.principalUserId);
    const detail = brain.repository.getMemoryDetail(String(req.params.id), userId, req.auth!.role);
    if (!detail) {
      res.status(404).json({ status: 'ERROR', message: 'Memory not found or access denied.' });
      return;
    }
    res.json({ status: 'SUCCESS', ...detail });
  });

  router.put('/memory/update', (req: Request, res: Response) => {
    const b = req.body ?? {};
    const memoryId = String(b.memory_id || '');
    const userId = String(b.user_id || req.auth!.principalUserId);
    const existing = brain.repository.getMemoryRaw(memoryId);
    if (!existing || !brain.repository.canAccess(existing, userId, req.auth!.role)) {
      res.status(404).json({ status: 'ERROR', message: 'Memory not found or access denied.' });
      return;
    }
    const updated = brain.repository.updateMemory({
      memory_id: memoryId,
      title: b.title,
      content: b.content,
      tags: b.tags,
      categories: b.categories,
      metadata: b.metadata,
      access_level: b.access_level,
      changed_by: String(b.source || req.auth!.moduleType),
      change_reason: b.change_reason ?? 'Explicit API update',
    });
    if (updated) {
      brain.eventBus.emitBrainEvent({
        type: 'memory:updated',
        userId: updated.user_id,
        source: req.auth!.moduleType,
        payload: { memory_id: updated.id, version: updated.version },
      });
    }
    res.json({ status: 'SUCCESS', memory: updated });
  });

  router.delete('/memory/delete', (req: Request, res: Response) => {
    const memoryId = String(req.body?.memory_id || req.query.memory_id || '');
    const userId = String(req.body?.user_id || req.query.user_id || req.auth!.principalUserId);
    const existing = brain.repository.getMemoryRaw(memoryId);
    if (!existing || !brain.repository.canAccess(existing, userId, req.auth!.role)) {
      res.status(404).json({ status: 'ERROR', message: 'Memory not found or access denied.' });
      return;
    }
    const del = brain.repository.deleteMemoryVerifiably(memoryId, req.auth!.moduleType);
    if (del.deleted) {
      brain.eventBus.emitBrainEvent({
        type: 'memory:deleted',
        userId: existing.user_id,
        source: req.auth!.moduleType,
        payload: { memory_id: memoryId, receipt_id: del.receiptId },
      });
    }
    res.json({ status: 'SUCCESS', ...del });
  });

  router.post('/memory/link', (req: Request, res: Response) => {
    const { source_memory_id, target_memory_id, relationship_type = 'related_to', weight = 1.0, evidence = null } = req.body ?? {};
    const userId = String(req.body?.user_id || req.auth!.principalUserId);
    const src = brain.repository.getMemoryRaw(String(source_memory_id));
    const tgt = brain.repository.getMemoryRaw(String(target_memory_id));
    if (!src || !tgt || !brain.repository.canAccess(src, userId, req.auth!.role) || !brain.repository.canAccess(tgt, userId, req.auth!.role)) {
      res.status(404).json({ status: 'ERROR', message: 'Source or target memory not found or inaccessible.' });
      return;
    }
    const link = brain.repository.linkMemories({
      source_memory_id: String(source_memory_id),
      target_memory_id: String(target_memory_id),
      relationship_type: relationship_type as RelationshipType,
      weight: Number(weight),
      evidence,
      created_by: req.auth!.moduleType,
    });
    brain.eventBus.emitBrainEvent({
      type: 'memory:linked',
      userId,
      source: req.auth!.moduleType,
      payload: link as unknown as Record<string, unknown>,
    });
    res.status(201).json({ status: 'SUCCESS', link });
  });

  router.post('/memory/unlink', (req: Request, res: Response) => {
    const removed = brain.repository.unlinkMemories(String(req.body?.link_id || ''));
    res.json({ status: removed ? 'SUCCESS' : 'ERROR', removed });
  });

  router.post('/memory/verify', (req: Request, res: Response) => {
    const { memory_id, verification_status = 'verified', confidence_score = 0.95 } = req.body ?? {};
    const verified = brain.repository.verifyMemory(
      String(memory_id),
      verification_status as VerificationStatus,
      Number(confidence_score),
      req.auth!.moduleType
    );
    if (!verified) {
      res.status(404).json({ status: 'ERROR', message: 'Memory not found.' });
      return;
    }
    res.json({ status: 'SUCCESS', memory: verified });
  });

  router.post('/memory/archive', (req: Request, res: Response) => {
    const mem = brain.repository.setArchiveStatus(String(req.body?.memory_id || ''), true, req.auth!.moduleType);
    if (!mem) return res.status(404).json({ status: 'ERROR', message: 'Memory not found.' });
    res.json({ status: 'SUCCESS', memory: mem });
  });

  router.post('/memory/restore', (req: Request, res: Response) => {
    const mem = brain.repository.setArchiveStatus(String(req.body?.memory_id || ''), false, req.auth!.moduleType);
    if (!mem) return res.status(404).json({ status: 'ERROR', message: 'Memory not found.' });
    res.json({ status: 'SUCCESS', memory: mem });
  });

  router.post('/memory/merge', async (req: Request, res: Response) => {
    const result = await brain.commandProcessor.execute(
      {
        command_id: `CMD_MERGE_${Date.now()}`,
        source: req.auth!.moduleType,
        operation: 'MERGE',
        user_id: String(req.body?.user_id || req.auth!.principalUserId),
        payload: req.body ?? {},
      },
      req.auth!.role
    );
    res.status(result.status === 'ERROR' ? 400 : 201).json(result);
  });

  router.post('/memory/consolidate', (req: Request, res: Response) => {
    const trigger = (req.body?.trigger_type as 'manual' | 'scheduled' | 'event') ?? 'manual';
    const summary = brain.consolidation.runConsolidation(trigger);
    res.json({ status: 'SUCCESS', summary });
  });

  router.post('/memory/export', async (req: Request, res: Response) => {
    const userId = String(req.body?.user_id || req.auth!.principalUserId);
    const result = await brain.retrieval.retrieve({ user_id: userId, include_archived: true, limit: 100 }, req.auth!.role);
    res.json({
      status: 'SUCCESS',
      exported_at: new Date().toISOString(),
      user_id: userId,
      count: result.hits.length,
      records: result.hits.map((h: { memory: unknown }) => h.memory),
    });
  });

  router.post('/memory/import', async (req: Request, res: Response) => {
    const result = await brain.commandProcessor.execute(
      {
        command_id: `CMD_IMPORT_${Date.now()}`,
        source: req.auth!.moduleType,
        operation: 'IMPORT',
        user_id: String(req.body?.user_id || req.auth!.principalUserId),
        payload: req.body ?? {},
      },
      req.auth!.role
    );
    res.json(result);
  });

  // ── Multimodal Media Upload & Retrieval ──────────────────────────────────────
  router.post('/media/upload', upload.single('file'), async (req: Request, res: Response) => {
    try {
      if (!req.file) {
        res.status(400).json({ status: 'ERROR', message: 'Multipart file field "file" is required.' });
        return;
      }

      const b = req.body ?? {};
      const parseArr = (val: unknown): string[] => {
        if (Array.isArray(val)) return val.map(String);
        if (typeof val === 'string' && val.trim()) {
          if (val.trim().startsWith('[')) {
            try {
              return JSON.parse(val);
            } catch {
              return [];
            }
          }
          return val.split(',').map((s) => s.trim()).filter(Boolean);
        }
        return [];
      };

      const location =
        b.lat && b.lng
          ? {
              lat: Number(b.lat),
              lng: Number(b.lng),
              place_name: b.place_name ? String(b.place_name) : undefined,
              address: b.address ? String(b.address) : undefined,
            }
          : null;

      const result = await brain.ingestion.ingestMedia({
        user_id: String(b.user_id || req.auth!.principalUserId),
        supplier_module: String(b.source || req.auth!.moduleType),
        source_system: String(b.source_system || b.source || req.auth!.moduleType),
        filename: req.file.originalname,
        mime_type: req.file.mimetype || 'application/octet-stream',
        buffer: req.file.buffer,
        title: b.title ? String(b.title) : undefined,
        description: b.description ? String(b.description) : undefined,
        memory_type: b.memory_type ? String(b.memory_type) : undefined,
        categories: parseArr(b.categories),
        tags: parseArr(b.tags),
        access_level: (b.access_level ?? 'private') as AccessLevel,
        retention_policy: b.retention_policy ?? 'permanent',
        location,
      });

      res.status(result.quarantined ? 422 : 201).json({
        status: result.quarantined ? 'QUARANTINED' : 'SUCCESS',
        ...result,
      });
    } catch (err) {
      res.status(400).json({
        status: 'ERROR',
        message: err instanceof Error ? err.message : 'Media upload failed.',
      });
    }
  });

  router.get('/media/:id', (req: Request, res: Response) => {
    const asset = brain.repository.getMediaAsset(String(req.params.id));
    if (!asset) {
      res.status(404).json({ status: 'ERROR', message: 'Media asset not found.' });
      return;
    }
    const mem = brain.repository.getMemoryRaw(asset.memory_id);
    const userId = String(req.query.user_id || req.auth!.principalUserId);
    if (!mem || !brain.repository.canAccess(mem, userId, req.auth!.role)) {
      res.status(403).json({ status: 'ERROR', message: 'Access denied to media asset.' });
      return;
    }

    if (req.query.raw === '1') {
      const buf = brain.objectStorage.getObject(asset.object_key);
      if (!buf) {
        res.status(404).json({ status: 'ERROR', message: 'Object bytes missing from storage.' });
        return;
      }
      res.setHeader('Content-Type', asset.mime_type);
      res.setHeader('Content-Disposition', `inline; filename="${asset.filename.replace(/"/g, '')}"`);
      res.send(buf);
      return;
    }

    res.json({ status: 'SUCCESS', media_asset: asset });
  });

  router.delete('/media/:id', (req: Request, res: Response) => {
    const asset = brain.repository.getMediaAsset(String(req.params.id));
    if (!asset) {
      res.status(404).json({ status: 'ERROR', message: 'Media asset not found.' });
      return;
    }
    const del = brain.repository.deleteMemoryVerifiably(asset.memory_id, req.auth!.moduleType);
    res.json({ status: 'SUCCESS', ...del });
  });

  // ── User Profiles & Isolated Spaces ──────────────────────────────────────────
  router.get('/users', (_req: Request, res: Response) => {
    const users = brain.database.db
      .prepare(
        `SELECT u.*, (SELECT COUNT(*) FROM memories m WHERE m.user_id = u.id AND m.deleted_at IS NULL) as memory_count
         FROM users u ORDER BY u.created_at ASC`
      )
      .all();
    res.json({ status: 'SUCCESS', users });
  });

  router.post('/users', (req: Request, res: Response) => {
    const { id, display_name, role = 'user', organization_id = 'ORG_JAVAR', retention_policy = 'indefinite', preferences = {} } = req.body ?? {};
    if (!id || !display_name) {
      res.status(400).json({ status: 'ERROR', message: 'id and display_name are required.' });
      return;
    }
    const now = new Date().toISOString();
    brain.database.db
      .prepare(
        `INSERT INTO users (id, display_name, role, organization_id, quota_bytes, used_bytes, retention_policy, preferences_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name, retention_policy = excluded.retention_policy, preferences_json = excluded.preferences_json, updated_at = excluded.updated_at`
      )
      .run(
        String(id),
        String(display_name),
        String(role),
        String(organization_id),
        brain.config.defaultUserQuotaBytes,
        String(retention_policy),
        JSON.stringify(preferences),
        now,
        now
      );
    const user = brain.database.db.prepare('SELECT * FROM users WHERE id = ?').get(String(id));
    res.status(201).json({ status: 'SUCCESS', user });
  });

  router.get('/users/:id/memories', async (req: Request, res: Response) => {
    const targetUser = String(req.params.id);
    if (req.auth!.role !== 'admin' && req.auth!.principalUserId !== targetUser) {
      res.status(403).json({ status: 'ERROR', message: 'Cannot inspect another user private memory space without authorization.' });
      return;
    }
    const result = await brain.retrieval.retrieve(
      { user_id: targetUser, include_archived: true, limit: 100 },
      req.auth!.role
    );
    res.json({ status: 'SUCCESS', user_id: targetUser, ...result });
  });

  // ── Brain Telemetry, Storage, Activity & Security Logs ───────────────────────
  router.get('/brain/status', (_req: Request, res: Response) => {
    const db = brain.database.db;
    const totalMemories = (db.prepare('SELECT COUNT(*) as c FROM memories WHERE deleted_at IS NULL').get() as { c: number }).c;
    const byType = db
      .prepare('SELECT content_type, COUNT(*) as c FROM memories WHERE deleted_at IS NULL GROUP BY content_type')
      .all() as Array<{ content_type: string; c: number }>;
    const countMap = Object.fromEntries(byType.map((r) => [r.content_type, r.c]));

    const totalLinks = (db.prepare('SELECT COUNT(*) as c FROM memory_links').get() as { c: number }).c;
    const totalEntities = (db.prepare('SELECT COUNT(*) as c FROM entities').get() as { c: number }).c;
    const openConflicts = (db.prepare("SELECT COUNT(*) as c FROM conflict_records WHERE resolution_status = 'preserved_open'").get() as { c: number }).c;
    const activeModules = (db.prepare('SELECT COUNT(*) as c FROM api_clients WHERE active = 1').get() as { c: number }).c;
    const stmMetrics = brain.stm.getMetrics();

    res.json({
      status: 'SUCCESS',
      overview: {
        total_memories: totalMemories,
        stm_entries: stmMetrics.entryCount,
        stm_hit_rate: stmMetrics.hitRate,
        ltm_records: totalMemories,
        documents: countMap.document ?? 0,
        images: (countMap.image ?? 0) + (countMap.illustration ?? 0),
        videos: countMap.video ?? 0,
        audio_files: countMap.audio ?? 0,
        geographical_records: countMap.map ?? 0,
        associations: totalLinks,
        entities: totalEntities,
        open_conflicts: openConflicts,
        active_modules: activeModules,
        gemini_extraction_enabled: brain.extraction.hasApiKey(),
      },
    });
  });

  router.get('/brain/storage', (_req: Request, res: Response) => {
    const stmMetrics = brain.stm.getMetrics();
    const objStats = brain.objectStorage.getStorageStats();
    const dbBytes = brain.database.getDatabaseFileBytes();
    const logicalAssetBytes = (
      brain.database.db.prepare('SELECT COALESCE(SUM(byte_size), 0) as total FROM media_assets').get() as { total: number }
    ).total;
    const dedupSavedBytes = Math.max(0, logicalAssetBytes - objStats.physicalBytes);

    res.json({
      status: 'SUCCESS',
      storage: {
        stm_ram_bytes: stmMetrics.estimatedRamBytes,
        stm_entries: stmMetrics.entryCount,
        stm_max_entries: stmMetrics.maxEntries,
        stm_pinned: stmMetrics.pinnedCount,
        stm_hit_rate: stmMetrics.hitRate,
        sqlite_db_bytes: dbBytes,
        object_storage_physical_bytes: objStats.physicalBytes,
        object_storage_logical_bytes: logicalAssetBytes,
        deduplication_saved_bytes: dedupSavedBytes,
        object_storage_files: objStats.totalFiles,
        quarantined_files: objStats.quarantinedFiles,
        free_disk_bytes: objStats.freeDiskBytes,
        total_disk_bytes: objStats.totalDiskBytes,
      },
    });
  });

  router.get('/brain/stm', (req: Request, res: Response) => {
    const userId = typeof req.query.user_id === 'string' ? req.query.user_id : undefined;
    res.json({
      status: 'SUCCESS',
      metrics: brain.stm.getMetrics(),
      entries: brain.stm.list(userId),
    });
  });

  router.post('/brain/stm/pin', (req: Request, res: Response) => {
    const { key, pinned } = req.body ?? {};
    const updated = brain.stm.pin(String(key), Boolean(pinned));
    if (!updated) return res.status(404).json({ status: 'ERROR', message: 'STM entry not found.' });
    res.json({ status: 'SUCCESS', entry: updated });
  });

  router.post('/brain/stm/promote', (_req: Request, res: Response) => {
    const summary = brain.consolidation.runConsolidation('manual');
    res.json({ status: 'SUCCESS', summary });
  });

  router.get('/brain/activity', (_req: Request, res: Response) => {
    const db = brain.database.db;
    const sensoryQueue = db.prepare('SELECT * FROM sensory_queue ORDER BY received_at DESC LIMIT 40').all();
    const consolidationRuns = db.prepare('SELECT * FROM consolidation_runs ORDER BY completed_at DESC LIMIT 25').all();
    const conflicts = db
      .prepare(
        `SELECT cr.*, m1.title as memory_a_title, m1.content as memory_a_content, m1.source_system as memory_a_source,
                m2.title as memory_b_title, m2.content as memory_b_content, m2.source_system as memory_b_source
         FROM conflict_records cr
         JOIN memories m1 ON m1.id = cr.memory_a_id
         JOIN memories m2 ON m2.id = cr.memory_b_id
         ORDER BY cr.detected_at DESC LIMIT 30`
      )
      .all();
    const duplicates = db
      .prepare(
        `SELECT ml.*, m1.title as source_title, m2.title as target_title
         FROM memory_links ml
         JOIN memories m1 ON m1.id = ml.source_memory_id
         JOIN memories m2 ON m2.id = ml.target_memory_id
         WHERE ml.relationship_type = 'duplicate_of'
         ORDER BY ml.created_at DESC LIMIT 30`
      )
      .all();

    res.json({
      status: 'SUCCESS',
      sensory_queue: sensoryQueue,
      consolidation_runs: consolidationRuns,
      conflicts,
      duplicates,
    });
  });

  router.get('/brain/logs', (_req: Request, res: Response) => {
    const db = brain.database.db;
    const apiLogs = db.prepare('SELECT * FROM api_request_logs ORDER BY created_at DESC LIMIT 60').all();
    const auditLogs = db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 60').all();
    const deletionReceipts = db.prepare('SELECT * FROM deletion_receipts ORDER BY verified_at DESC LIMIT 30').all();
    res.json({
      status: 'SUCCESS',
      api_logs: apiLogs,
      audit_logs: auditLogs,
      deletion_receipts: deletionReceipts,
    });
  });

  router.get('/brain/keys', (_req: Request, res: Response) => {
    const clients = brain.database.db
      .prepare('SELECT id, name, module_type, key_prefix, role, scopes_json, active, last_used_at, created_at FROM api_clients ORDER BY created_at ASC')
      .all();
    res.json({ status: 'SUCCESS', clients });
  });

  router.post('/brain/keys', (req: Request, res: Response) => {
    if (req.auth!.role !== 'admin') {
      res.status(403).json({ status: 'ERROR', message: 'Admin role required to provision API keys.' });
      return;
    }
    const { name, module_type = 'EXTERNAL_APP', role = 'module', scopes = ['read', 'write'] } = req.body ?? {};
    if (!name) {
      res.status(400).json({ status: 'ERROR', message: 'Client name is required.' });
      return;
    }
    const created = brain.auth.createApiKey({ name: String(name), module_type: String(module_type), role, scopes });
    brain.repository.writeAuditLog(req.auth!.moduleType, 'admin', 'API_KEY_CREATED', 'api_client', created.id, {
      module_type: created.module_type,
      key_prefix: created.key_prefix,
    });
    res.status(201).json({ status: 'SUCCESS', ...created });
  });

  router.delete('/brain/keys/:id', (req: Request, res: Response) => {
    if (req.auth!.role !== 'admin') {
      res.status(403).json({ status: 'ERROR', message: 'Admin role required.' });
      return;
    }
    brain.database.db.prepare('UPDATE api_clients SET active = 0 WHERE id = ?').run(String(req.params.id));
    brain.repository.writeAuditLog(req.auth!.moduleType, 'admin', 'API_KEY_REVOKED', 'api_client', String(req.params.id), {});
    res.json({ status: 'SUCCESS', revoked: true });
  });

  router.post('/brain/seed-reference', async (req: Request, res: Response) => {
    const userId = String(req.body?.user_id || req.auth!.principalUserId || 'USER_001');
    const result = await brain.commandProcessor.seedReferenceScenario(userId);
    res.status(201).json({ status: 'SUCCESS', ...result });
  });

  return router;
}
