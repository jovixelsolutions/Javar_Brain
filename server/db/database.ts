import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { BrainConfig } from '../config.ts';

export class BrainDatabase {
  public readonly db: DatabaseSync;
  public readonly sqlitePath: string;

  constructor(config: BrainConfig) {
    this.sqlitePath = config.sqlitePath;
    if (this.sqlitePath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.sqlitePath), { recursive: true });
    }
    this.db = new DatabaseSync(this.sqlitePath);
    this.runMigrations(config);
    this.seedCorePrincipals(config);
  }

  private runMigrations(config: BrainConfig): void {
    const migrationsDir = path.resolve(process.cwd(), 'server/db/migrations');

    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);

    const migrationFiles = ['001_initial_schema.sql', '002_single_user_auth.sql'];
    for (const filename of migrationFiles) {
      const version = filename.replace(/\.sql$/, '');
      const existing = this.db
        .prepare('SELECT version FROM schema_migrations WHERE version = ?')
        .get(version) as { version: string } | undefined;

      if (!existing) {
        const sql = fs.readFileSync(path.join(migrationsDir, filename), 'utf8');
        this.db.exec(sql);
        this.db
          .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
          .run(version, new Date().toISOString());
      }
    }
    void config;
  }

  private seedCorePrincipals(config: BrainConfig): void {
    const now = new Date().toISOString();
    const insertUser = this.db.prepare(`
      INSERT OR IGNORE INTO users (id, display_name, role, organization_id, quota_bytes, used_bytes, retention_policy, preferences_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
    `);

    insertUser.run(
      'SYSTEM',
      'Javar System Core',
      'admin',
      'ORG_JAVAR',
      config.defaultUserQuotaBytes * 10,
      'indefinite',
      JSON.stringify({ locale: 'en-US', consolidation_auto_promote: true }),
      now,
      now
    );
    insertUser.run(
      'USER_001',
      'Primary Architect',
      'user',
      'ORG_JAVAR',
      config.defaultUserQuotaBytes,
      'indefinite',
      JSON.stringify({ preferred_language: 'TypeScript', theme: 'studio-light' }),
      now,
      now
    );
    insertUser.run(
      'USER_002',
      'Research Analyst',
      'user',
      'ORG_JAVAR',
      config.defaultUserQuotaBytes,
      '365d',
      JSON.stringify({ preferred_language: 'Python', citation_strictness: 'high' }),
      now,
      now
    );

    const clientCount = (this.db.prepare('SELECT COUNT(*) as cnt FROM api_clients').get() as { cnt: number }).cnt;
    if (clientCount === 0) {
      const modules = [
        { id: 'CLI_ADMIN', name: 'Brain Administration Console', module_type: 'JAVAR_UI', role: 'admin' },
        { id: 'CLI_THINKING', name: 'Javar Thinking Engine', module_type: 'JAVAR_THINKING_ENGINE', role: 'module' },
        { id: 'CLI_VOICE', name: 'Javar Voice Engine', module_type: 'JAVAR_VOICE_ENGINE', role: 'module' },
        { id: 'CLI_CHAR', name: 'Javar Character Engine', module_type: 'JAVAR_CHARACTER_ENGINE', role: 'module' },
      ];
      const insertClient = this.db.prepare(`
        INSERT INTO api_clients (id, name, module_type, key_prefix, key_hash, role, scopes_json, allowed_users_json, active, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      `);
      for (const m of modules) {
        const rawKey = `jvb_${crypto.randomBytes(20).toString('hex')}`;
        const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');
        insertClient.run(
          m.id,
          m.name,
          m.module_type,
          rawKey.slice(0, 12),
          keyHash,
          m.role,
          JSON.stringify(['read', 'write', 'consolidate', 'admin']),
          JSON.stringify(['*']),
          now
        );
      }
    }
  }

  public getDatabaseFileBytes(): number {
    if (this.sqlitePath === ':memory:') return 0;
    try {
      const mainSize = fs.statSync(this.sqlitePath).size;
      const walPath = `${this.sqlitePath}-wal`;
      const walSize = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
      return mainSize + walSize;
    } catch {
      return 0;
    }
  }

  public close(): void {
    this.db.close();
  }
}
