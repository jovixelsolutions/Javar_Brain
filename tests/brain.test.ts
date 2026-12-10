import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createBrainEngine } from '../server/brainEngine.ts';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'javar-brain-test-'));
}

test('Stage 8.1 & 8.2: Multimodal ingestion, SHA-256 deduplication, quarantine, and original file preservation', async () => {
  const dir = makeTempDir();
  const brain = createBrainEngine({
    dataDir: dir,
    sqlitePath: path.join(dir, 'brain.sqlite'),
    objectStorageDir: path.join(dir, 'objects'),
    quarantineDir: path.join(dir, 'quarantine'),
  });

  try {
    // 1. Store original SVG illustration
    const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>');
    const res1 = await brain.ingestion.ingestMedia({
      user_id: 'USER_001',
      supplier_module: 'JAVAR_CHARACTER_ENGINE',
      source_system: 'ASSET_SYNC',
      filename: 'robot_icon.svg',
      mime_type: 'image/svg+xml',
      buffer: svgBuf,
      title: 'Robot Vector Icon',
      tags: ['robot', 'svg'],
    });
    assert.equal(res1.quarantined, false);
    assert.ok(res1.memory);
    assert.ok(res1.media_asset);
    assert.equal(res1.media_asset.width, 100);
    assert.equal(res1.media_asset.height, 100);

    // Verify physical original file can be read verbatim
    const storedBytes = brain.objectStorage.getObject(res1.media_asset.object_key);
    assert.deepEqual(storedBytes, svgBuf);

    // 2. Upload identical bytes again -> physical blob deduplicated
    const res2 = await brain.ingestion.ingestMedia({
      user_id: 'USER_002',
      supplier_module: 'JAVAR_UI',
      source_system: 'UPLOAD',
      filename: 'robot_copy.svg',
      mime_type: 'image/svg+xml',
      buffer: svgBuf,
    });
    assert.equal(res2.media_asset?.metadata.deduplicated, true);

    // 3. Malicious script inside SVG -> quarantined
    const badSvg = Buffer.from('<svg><script>alert(1)</script></svg>');
    const resBad = await brain.ingestion.ingestMedia({
      user_id: 'USER_001',
      supplier_module: 'EXTERNAL_APP',
      source_system: 'UNTRUSTED',
      filename: 'evil.svg',
      mime_type: 'image/svg+xml',
      buffer: badSvg,
    });
    assert.equal(resBad.quarantined, true);
    assert.equal(brain.objectStorage.getStorageStats().quarantinedFiles, 1);
  } finally {
    brain.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Stage 8.3 & 8.4: STM importance protection, consolidation promotion, conflict preservation, and version history', async () => {
  const dir = makeTempDir();
  const brain = createBrainEngine({
    dataDir: dir,
    sqlitePath: path.join(dir, 'brain.sqlite'),
    objectStorageDir: path.join(dir, 'objects'),
    quarantineDir: path.join(dir, 'quarantine'),
  });

  try {
    // 1. Transient STM pinned entry survives purge and promotes to LTM
    const transient = await brain.ingestion.ingestTextOrEvent({
      user_id: 'USER_001',
      supplier_module: 'JAVAR_THINKING_ENGINE',
      source_system: 'SESSION',
      title: 'Pinned Working Note',
      content: 'Important architectural decision context.',
      retention_policy: 'transient',
      pinned: true,
      importance: 0.95,
      ttl_seconds: 1,
    });
    assert.ok(transient.stm_key);
    const consolidation = brain.consolidation.runConsolidation('manual');
    assert.equal(consolidation.promoted_count, 1);

    // 2. Conflicting claims on same subject_key are both preserved
    const c1 = await brain.ingestion.ingestTextOrEvent({
      user_id: 'USER_001',
      supplier_module: 'EXT_A',
      source_system: 'REGISTRY',
      title: 'School Student Count',
      content: 'Horizon Academy has 640 students.',
      metadata: { subject_key: 'horizon_count' },
    });
    const c2 = await brain.ingestion.ingestTextOrEvent({
      user_id: 'USER_001',
      supplier_module: 'EXT_B',
      source_system: 'BLOG',
      title: 'School Student Count',
      content: 'Horizon Academy has 790 students.',
      claim_type: 'unverified_claim',
      metadata: { subject_key: 'horizon_count' },
    });
    assert.ok(c1.memory && c2.memory);
    assert.ok((c2.conflicts_detected ?? []).includes(c1.memory.id));

    // 3. Explicit update preserves historical version
    const updated = brain.repository.updateMemory({
      memory_id: c1.memory.id,
      content: 'Horizon Academy has 645 verified students.',
      changed_by: 'ADMIN',
      change_reason: 'Annual census update',
    });
    assert.equal(updated?.version, 2);
    const detail = brain.repository.getMemoryDetail(c1.memory.id, 'USER_001', 'admin');
    assert.equal(detail?.versions.length, 2);
  } finally {
    brain.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Stage 8.5, 8.6 & 8.7: Retrieval accuracy, multi-user isolation, verifiable deletion, and recovery', async () => {
  const dir = makeTempDir();
  const dbPath = path.join(dir, 'brain.sqlite');
  let brain = createBrainEngine({
    dataDir: dir,
    sqlitePath: dbPath,
    objectStorageDir: path.join(dir, 'objects'),
    quarantineDir: path.join(dir, 'quarantine'),
  });

  let privateMemId = '';
  try {
    const priv = await brain.ingestion.ingestTextOrEvent({
      user_id: 'USER_001',
      supplier_module: 'JAVAR_UI',
      source_system: 'USER_NOTE',
      title: 'Private Medical Preference',
      content: 'USER_001 prefers morning appointments in Zurich.',
      access_level: 'private',
      location: { lat: 47.3769, lng: 8.5417, place_name: 'Zurich' },
    });
    privateMemId = priv.memory!.id;

    // 1. Multi-user isolation: USER_002 with module role must NOT see USER_001 private memory
    const isolatedSearch = await brain.retrieval.retrieve(
      { user_id: 'USER_002', query: 'Zurich' },
      'module'
    );
    assert.equal(isolatedSearch.hits.length, 0);

    // 2. Spatial + Full-text retrieval works for USER_001
    const spatialHit = await brain.retrieval.retrieve(
      { user_id: 'USER_001', mode: 'spatial', location: { lat: 47.38, lng: 8.54, radius_km: 10 } },
      'module'
    );
    assert.equal(spatialHit.hits.length, 1);
    assert.equal(spatialHit.hits[0].memory.id, privateMemId);

    // 3. API Key creation & authentication check
    const keyInfo = brain.auth.createApiKey({ name: 'Test Thinking Node', module_type: 'JAVAR_THINKING_ENGINE', role: 'module' });
    const ctx = brain.auth.authenticateToken(keyInfo.api_key, 'USER_001');
    assert.equal(ctx?.moduleType, 'JAVAR_THINKING_ENGINE');
    assert.equal(brain.auth.authenticateToken('jvb_invalid_key'), null);

    // 4. Recovery test: shutdown and reopen DB from disk
    brain.shutdown();
    brain = createBrainEngine({
      dataDir: dir,
      sqlitePath: dbPath,
      objectStorageDir: path.join(dir, 'objects'),
      quarantineDir: path.join(dir, 'quarantine'),
    });
    const recovered = brain.repository.getMemoryRaw(privateMemId);
    assert.ok(recovered);
    assert.equal(recovered.title, 'Private Medical Preference');

    // 5. Verifiable deletion cleans all indexes & records receipt
    const del = brain.repository.deleteMemoryVerifiably(privateMemId, 'USER_001');
    assert.equal(del.deleted, true);
    assert.ok(del.receiptId?.startsWith('DEL_'));
    assert.equal(brain.repository.getMemoryRaw(privateMemId), null);
  } finally {
    brain.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Stage 8.8: Single-user Sign Up / Sign In, singleton lock, signout revocation, and Postgres schema parity', async () => {
  const dir = makeTempDir();
  const brain = createBrainEngine({
    dataDir: dir,
    sqlitePath: path.join(dir, 'brain.sqlite'),
    objectStorageDir: path.join(dir, 'objects'),
    quarantineDir: path.join(dir, 'quarantine'),
  });

  try {
    assert.equal(brain.auth.hasAccount(), false);

    // 1. Single-user signup succeeds and issues session token
    const signup = brain.auth.signUpSingleUser({
      email: 'Owner@Javar.ai',
      display_name: 'Primary Owner',
      password: 'Password123!',
    });
    assert.ok(signup.token.startsWith('jvb_usr_'));
    assert.equal(signup.user.email, 'owner@javar.ai');
    assert.equal(brain.auth.hasAccount(), true);

    // 2. Second user signup is rejected by single-user constraint
    assert.throws(
      () =>
        brain.auth.signUpSingleUser({
          email: 'second@javar.ai',
          display_name: 'Second User',
          password: 'Password123!',
        }),
      /already registered/
    );

    // 3. Invalid password rejected
    assert.throws(
      () =>
        brain.auth.signInSingleUser({
          email: 'owner@javar.ai',
          password: 'WrongPassword!',
        }),
      /Invalid email or password/
    );

    // 4. Valid signin succeeds and authenticates token
    const signin = brain.auth.signInSingleUser({
      email: 'owner@javar.ai',
      password: 'Password123!',
    });
    const ctx = brain.auth.authenticateToken(signin.token);
    assert.equal(ctx?.principalUserId, 'USER_001');
    assert.equal(ctx?.email, 'owner@javar.ai');

    // 5. Sign out revokes session token
    brain.auth.signOutToken(signin.token);
    assert.equal(brain.auth.authenticateToken(signin.token), null);

    // 6. Verify PostgreSQL 16 + pgvector schema parity
    const pgSql = fs.readFileSync(path.resolve('server/db/migrations/001_postgres_pgvector.sql'), 'utf8');
    assert.ok(pgSql.includes('CREATE EXTENSION IF NOT EXISTS vector;'));
    assert.ok(pgSql.includes('singleton_lock INTEGER NOT NULL UNIQUE DEFAULT 1 CHECK (singleton_lock = 1)'));
    assert.ok(pgSql.includes('vector_vec vector(768)'));
  } finally {
    brain.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
