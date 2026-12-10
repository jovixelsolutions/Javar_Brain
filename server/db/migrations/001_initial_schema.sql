-- Javar AI Brain — SQLite + FTS5 Initial Schema Migration (001)
-- Preserves strict separation between structured metadata, full-text indexes,
-- vector embeddings, associative graph edges, and binary object pointers.

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user', -- 'admin' | 'user' | 'service'
  organization_id TEXT DEFAULT 'ORG_DEFAULT',
  quota_bytes INTEGER NOT NULL DEFAULT 1073741824,
  used_bytes INTEGER NOT NULL DEFAULT 0,
  retention_policy TEXT NOT NULL DEFAULT 'indefinite',
  preferences_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  module_type TEXT NOT NULL, -- 'JAVAR_THINKING_ENGINE' | 'JAVAR_VOICE_ENGINE' | 'JAVAR_CHARACTER_ENGINE' | 'JAVAR_UI' | 'EXTERNAL_APP'
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'module', -- 'admin' | 'module' | 'readonly'
  scopes_json TEXT NOT NULL DEFAULT '["read","write"]',
  allowed_users_json TEXT NOT NULL DEFAULT '["*"]',
  active INTEGER NOT NULL DEFAULT 1,
  last_used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sensory_queue (
  id TEXT PRIMARY KEY,
  source_system TEXT NOT NULL,
  input_format TEXT NOT NULL,
  validation_status TEXT NOT NULL, -- 'valid' | 'quarantined' | 'rejected'
  processing_pathway TEXT NOT NULL,
  processing_status TEXT NOT NULL, -- 'queued' | 'processing' | 'completed' | 'failed'
  user_id TEXT NOT NULL,
  payload_summary TEXT,
  error_message TEXT,
  received_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  supplier_module TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  content_type TEXT NOT NULL, -- 'text' | 'image' | 'audio' | 'video' | 'document' | 'map' | 'illustration' | 'structured' | 'event'
  memory_types_json TEXT NOT NULL DEFAULT '["semantic"]', -- episodic, semantic, procedural, conversational, personal, etc.
  categories_json TEXT NOT NULL DEFAULT '["general"]',
  source_system TEXT NOT NULL,
  source_ref TEXT,
  provenance_json TEXT NOT NULL DEFAULT '{}',
  claim_type TEXT NOT NULL DEFAULT 'fact', -- 'fact' | 'opinion' | 'unverified_claim' | 'procedure' | 'episode' | 'asset'
  verification_status TEXT NOT NULL DEFAULT 'unverified', -- 'unverified' | 'verified' | 'disputed' | 'superseded'
  confidence_score REAL NOT NULL DEFAULT 0.5,
  claim_frequency INTEGER NOT NULL DEFAULT 1,
  access_level TEXT NOT NULL DEFAULT 'private', -- 'private' | 'shared' | 'organization' | 'public' | 'system'
  shared_with_json TEXT NOT NULL DEFAULT '[]',
  retention_policy TEXT NOT NULL DEFAULT 'permanent', -- 'transient' | 'short_term' | 'permanent' | 'scheduled_purge'
  expires_at TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  parent_version_id TEXT,
  content_hash TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  tags_json TEXT NOT NULL DEFAULT '[]',
  location_json TEXT,
  lat REAL,
  lng REAL,
  extraction_status TEXT NOT NULL DEFAULT 'completed',
  last_verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_memories_user ON memories(user_id, deleted_at, archived);
CREATE INDEX IF NOT EXISTS idx_memories_hash ON memories(content_hash);
CREATE INDEX IF NOT EXISTS idx_memories_created ON memories(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_memories_content_type ON memories(content_type);
CREATE INDEX IF NOT EXISTS idx_memories_geo ON memories(lat, lng);

CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
  memory_id UNINDEXED,
  title,
  content,
  tags,
  categories,
  extracted_text
);

CREATE TABLE IF NOT EXISTS memory_versions (
  id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  metadata_json TEXT NOT NULL,
  tags_json TEXT NOT NULL,
  categories_json TEXT NOT NULL,
  changed_by TEXT NOT NULL,
  change_reason TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (memory_id) REFERENCES memories(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS memory_embeddings (
  memory_id TEXT PRIMARY KEY,
  model TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  vector_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (memory_id) REFERENCES memories(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS media_assets (
  id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  modality TEXT NOT NULL, -- 'image' | 'audio' | 'video' | 'document' | 'map' | 'illustration'
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_provider TEXT NOT NULL DEFAULT 'local_fs',
  object_key TEXT NOT NULL,
  thumbnail_key TEXT,
  width INTEGER,
  height INTEGER,
  duration_ms INTEGER,
  frame_rate REAL,
  extracted_text TEXT,
  transcription TEXT,
  keyframes_json TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  scan_status TEXT NOT NULL DEFAULT 'clean', -- 'clean' | 'quarantined' | 'pending'
  created_at TEXT NOT NULL,
  FOREIGN KEY (memory_id) REFERENCES memories(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_media_sha256 ON media_assets(sha256);
CREATE INDEX IF NOT EXISTS idx_media_memory ON media_assets(memory_id);

CREATE TABLE IF NOT EXISTS entities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  canonical_name TEXT NOT NULL,
  entity_type TEXT NOT NULL, -- 'person' | 'organization' | 'school' | 'place' | 'concept' | 'project' | 'document' | 'event' | 'procedure'
  attributes_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_entities_unique ON entities(user_id, canonical_name, entity_type);

CREATE TABLE IF NOT EXISTS memory_entities (
  memory_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'mentioned',
  salience REAL NOT NULL DEFAULT 1.0,
  PRIMARY KEY (memory_id, entity_id),
  FOREIGN KEY (memory_id) REFERENCES memories(id) ON DELETE CASCADE,
  FOREIGN KEY (entity_id) REFERENCES entities(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS memory_links (
  id TEXT PRIMARY KEY,
  source_memory_id TEXT NOT NULL,
  target_memory_id TEXT NOT NULL,
  relationship_type TEXT NOT NULL,
  weight REAL NOT NULL DEFAULT 1.0,
  evidence TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (source_memory_id) REFERENCES memories(id) ON DELETE CASCADE,
  FOREIGN KEY (target_memory_id) REFERENCES memories(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_links_source ON memory_links(source_memory_id);
CREATE INDEX IF NOT EXISTS idx_links_target ON memory_links(target_memory_id);

CREATE TABLE IF NOT EXISTS episodic_events (
  id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  participants_json TEXT NOT NULL DEFAULT '[]',
  context_json TEXT NOT NULL DEFAULT '{}',
  occurred_at TEXT NOT NULL,
  retention_status TEXT NOT NULL DEFAULT 'active',
  FOREIGN KEY (memory_id) REFERENCES memories(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS procedural_workflows (
  id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  workflow_name TEXT NOT NULL,
  steps_json TEXT NOT NULL DEFAULT '[]',
  triggers_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY (memory_id) REFERENCES memories(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS consolidation_runs (
  id TEXT PRIMARY KEY,
  trigger_type TEXT NOT NULL,
  promoted_count INTEGER NOT NULL DEFAULT 0,
  linked_count INTEGER NOT NULL DEFAULT 0,
  duplicates_found INTEGER NOT NULL DEFAULT 0,
  conflicts_flagged INTEGER NOT NULL DEFAULT 0,
  metadata_enriched INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  summary_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS conflict_records (
  id TEXT PRIMARY KEY,
  memory_a_id TEXT NOT NULL,
  memory_b_id TEXT NOT NULL,
  subject_key TEXT NOT NULL,
  reason TEXT NOT NULL,
  resolution_status TEXT NOT NULL DEFAULT 'preserved_open', -- 'preserved_open' | 'user_resolved'
  detected_at TEXT NOT NULL,
  FOREIGN KEY (memory_a_id) REFERENCES memories(id) ON DELETE CASCADE,
  FOREIGN KEY (memory_b_id) REFERENCES memories(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS api_request_logs (
  id TEXT PRIMARY KEY,
  command_id TEXT,
  client_id TEXT,
  source_module TEXT,
  user_id TEXT,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  operation TEXT,
  status_code INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  error_message TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS deletion_receipts (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  deleted_by TEXT NOT NULL,
  cleaned_layers_json TEXT NOT NULL,
  verified_at TEXT NOT NULL
);
