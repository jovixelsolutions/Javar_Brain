import path from 'node:path';

export interface BrainConfig {
  port: number;
  dataDir: string;
  sqlitePath: string;
  objectStorageDir: string;
  quarantineDir: string;
  stmDefaultTtlSeconds: number;
  stmMaxEntries: number;
  consolidationIntervalMs: number;
  maxUploadBytes: number;
  defaultUserQuotaBytes: number;
}

export function loadConfig(overrides: Partial<BrainConfig> = {}): BrainConfig {
  const dataDir = path.resolve(overrides.dataDir ?? process.env.BRAIN_DATA_DIR ?? './data');
  return {
    port: Number(overrides.port ?? process.env.PORT ?? 3000),
    dataDir,
    sqlitePath: path.resolve(
      overrides.sqlitePath ?? process.env.BRAIN_SQLITE_PATH ?? path.join(dataDir, 'javar_brain.sqlite')
    ),
    objectStorageDir: path.resolve(
      overrides.objectStorageDir ?? process.env.BRAIN_OBJECT_STORAGE_DIR ?? path.join(dataDir, 'objects')
    ),
    quarantineDir: path.resolve(
      overrides.quarantineDir ?? process.env.BRAIN_QUARANTINE_DIR ?? path.join(dataDir, 'quarantine')
    ),
    stmDefaultTtlSeconds: Number(overrides.stmDefaultTtlSeconds ?? process.env.BRAIN_STM_DEFAULT_TTL_SECONDS ?? 1800),
    stmMaxEntries: Number(overrides.stmMaxEntries ?? process.env.BRAIN_STM_MAX_ENTRIES ?? 2000),
    consolidationIntervalMs: Number(
      overrides.consolidationIntervalMs ?? process.env.BRAIN_CONSOLIDATION_INTERVAL_MS ?? 60000
    ),
    maxUploadBytes: Number(overrides.maxUploadBytes ?? process.env.BRAIN_MAX_UPLOAD_MB ?? 50) * 1024 * 1024,
    defaultUserQuotaBytes:
      Number(overrides.defaultUserQuotaBytes ?? process.env.BRAIN_DEFAULT_USER_QUOTA_MB ?? 1024) * 1024 * 1024,
  };
}
