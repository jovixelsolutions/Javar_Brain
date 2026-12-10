import { BrainAuthManager } from './auth/authMiddleware.ts';
import { type BrainConfig, loadConfig } from './config.ts';
import { BrainDatabase } from './db/database.ts';
import { BrainEventBus } from './events/eventBus.ts';
import { ShortTermMemoryStore } from './memory/shortTermMemory.ts';
import { MemoryRepository } from './repositories/memoryRepository.ts';
import { CommandProcessor } from './services/commandProcessor.ts';
import { ConsolidationService } from './services/consolidationService.ts';
import { ExtractionService } from './services/extractionService.ts';
import { IngestionService } from './services/ingestionService.ts';
import { RetrievalService } from './services/retrievalService.ts';
import { LocalFilesystemObjectStorage } from './storage/objectStorage.ts';

export interface BrainEngine {
  config: BrainConfig;
  database: BrainDatabase;
  objectStorage: LocalFilesystemObjectStorage;
  stm: ShortTermMemoryStore;
  extraction: ExtractionService;
  repository: MemoryRepository;
  ingestion: IngestionService;
  consolidation: ConsolidationService;
  retrieval: RetrievalService;
  commandProcessor: CommandProcessor;
  auth: BrainAuthManager;
  eventBus: BrainEventBus;
  shutdown: () => void;
}

export function createBrainEngine(configOverrides: Partial<BrainConfig> = {}): BrainEngine {
  const config = loadConfig(configOverrides);
  const database = new BrainDatabase(config);
  const objectStorage = new LocalFilesystemObjectStorage(config);
  const stm = new ShortTermMemoryStore(config.stmMaxEntries, config.stmDefaultTtlSeconds);
  const extraction = new ExtractionService();
  const eventBus = new BrainEventBus();
  const repository = new MemoryRepository(database.db, objectStorage, stm);
  const ingestion = new IngestionService({
    db: database.db,
    config,
    repo: repository,
    storage: objectStorage,
    stm,
    extraction,
    eventBus,
  });
  const consolidation = new ConsolidationService({
    db: database.db,
    repo: repository,
    stm,
    eventBus,
  });
  const retrieval = new RetrievalService({
    db: database.db,
    repo: repository,
    stm,
    extraction,
  });
  const commandProcessor = new CommandProcessor({
    db: database.db,
    repo: repository,
    ingestion,
    retrieval,
    consolidation,
    eventBus,
  });
  const auth = new BrainAuthManager(database.db);

  // Hydrate up to 50 most recent permanent memories into RAM STM hot cache on startup
  const recentRows = database.db
    .prepare('SELECT * FROM memories WHERE deleted_at IS NULL AND archived = 0 ORDER BY updated_at DESC LIMIT 50')
    .all() as Array<Record<string, unknown>>;
  for (const r of recentRows) {
    const mem = repository.mapMemoryRow(r);
    stm.set({
      key: ShortTermMemoryStore.buildKey(mem.user_id, 'ltm_cache', mem.id),
      memory_id: mem.id,
      user_id: mem.user_id,
      session_id: 'boot_hydration',
      content: mem.content,
      content_type: mem.content_type,
      memory_type: mem.memory_types[0] ?? 'semantic',
      importance: 0.75,
      pinned: false,
      ttl_seconds: config.stmDefaultTtlSeconds,
      promoted_to_ltm: true,
      metadata: { title: mem.title },
    });
  }

  return {
    config,
    database,
    objectStorage,
    stm,
    extraction,
    repository,
    ingestion,
    consolidation,
    retrieval,
    commandProcessor,
    auth,
    eventBus,
    shutdown: () => {
      consolidation.stopScheduler();
      database.close();
    },
  };
}
