export type MemoryCategory =
  | 'personal'
  | 'conversational'
  | 'historical'
  | 'educational'
  | 'professional'
  | 'business'
  | 'technical'
  | 'procedural'
  | 'episodic'
  | 'semantic'
  | 'visual'
  | 'geographical'
  | 'media'
  | 'application'
  | string;

export type ContentType =
  | 'text'
  | 'image'
  | 'audio'
  | 'video'
  | 'document'
  | 'map'
  | 'illustration'
  | 'structured'
  | 'event';

export type AccessLevel = 'private' | 'shared' | 'organization' | 'public' | 'system';

export type ClaimType =
  | 'fact'
  | 'opinion'
  | 'unverified_claim'
  | 'procedure'
  | 'episode'
  | 'asset';

export type VerificationStatus = 'unverified' | 'verified' | 'disputed' | 'superseded';

export type RelationshipType =
  | 'related_to'
  | 'entity_link'
  | 'derived_from'
  | 'updates'
  | 'contradicts'
  | 'duplicate_of'
  | 'part_of'
  | 'located_at'
  | 'temporal_next'
  | 'triggered_by';

export type BrainOperation =
  | 'STORE'
  | 'RETRIEVE'
  | 'UPDATE'
  | 'DELETE'
  | 'SEARCH'
  | 'LINK'
  | 'UNLINK'
  | 'CONSOLIDATE'
  | 'VERIFY'
  | 'ARCHIVE'
  | 'RESTORE'
  | 'MERGE'
  | 'EXPORT'
  | 'IMPORT';

export interface GeoLocationData {
  lat: number;
  lng: number;
  address?: string;
  place_name?: string;
  geojson?: Record<string, unknown>;
}

export interface MemoryRecord {
  id: string;
  user_id: string;
  owner_id: string;
  supplier_module: string;
  title: string;
  content: string;
  content_type: ContentType;
  memory_types: string[];
  categories: MemoryCategory[];
  source_system: string;
  source_ref: string | null;
  provenance: Record<string, unknown>;
  claim_type: ClaimType;
  verification_status: VerificationStatus;
  confidence_score: number;
  claim_frequency: number;
  access_level: AccessLevel;
  shared_with: string[];
  retention_policy: 'transient' | 'short_term' | 'permanent' | 'scheduled_purge';
  expires_at: string | null;
  archived: boolean;
  deleted_at: string | null;
  version: number;
  parent_version_id: string | null;
  content_hash: string;
  metadata: Record<string, unknown>;
  tags: string[];
  location: GeoLocationData | null;
  lat: number | null;
  lng: number | null;
  extraction_status: string;
  last_verified_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface MediaAssetRecord {
  id: string;
  memory_id: string;
  user_id: string;
  modality: 'image' | 'audio' | 'video' | 'document' | 'map' | 'illustration';
  filename: string;
  mime_type: string;
  byte_size: number;
  sha256: string;
  storage_provider: string;
  object_key: string;
  thumbnail_key: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  frame_rate: number | null;
  extracted_text: string | null;
  transcription: string | null;
  keyframes: Array<{ timestamp_ms: number; label: string }>;
  metadata: Record<string, unknown>;
  scan_status: 'clean' | 'quarantined' | 'pending';
  created_at: string;
}

export interface EntityRecord {
  id: string;
  user_id: string;
  canonical_name: string;
  entity_type: string;
  attributes: Record<string, unknown>;
  role?: string;
  salience?: number;
}

export interface MemoryLinkRecord {
  id: string;
  source_memory_id: string;
  target_memory_id: string;
  relationship_type: RelationshipType;
  weight: number;
  evidence: string | null;
  created_by: string;
  created_at: string;
}

export interface MemoryVersionRecord {
  id: string;
  memory_id: string;
  version: number;
  title: string;
  content: string;
  metadata: Record<string, unknown>;
  tags: string[];
  categories: string[];
  changed_by: string;
  change_reason: string | null;
  created_at: string;
}

export interface ShortTermEntry {
  key: string;
  memory_id: string | null;
  user_id: string;
  session_id: string;
  content: string;
  content_type: ContentType;
  memory_type: string;
  importance: number;
  pinned: boolean;
  access_count: number;
  ttl_seconds: number;
  created_at: string;
  expires_at: string;
  promoted_to_ltm: boolean;
  metadata: Record<string, unknown>;
}

export interface CommandEnvelope<T = Record<string, unknown>> {
  command_id: string;
  source: string;
  operation: BrainOperation;
  timestamp?: string;
  user_id: string;
  payload: T;
  permissions?: {
    access?: AccessLevel;
    shared_with?: string[];
  };
}

export interface CommandResponse<T = unknown> {
  command_id: string;
  status: 'SUCCESS' | 'ERROR' | 'QUARANTINED';
  memory_id?: string;
  message: string;
  data?: T;
}

export interface RetrievalQuery {
  query?: string;
  mode?: 'hybrid' | 'exact' | 'fulltext' | 'semantic' | 'graph' | 'spatial' | 'chronological';
  memory_type?: string;
  content_type?: ContentType;
  categories?: string[];
  tags?: string[];
  user_id: string;
  date_range?: { from?: string; to?: string };
  location?: { lat: number; lng: number; radius_km?: number };
  entity_name?: string;
  include_related?: boolean;
  include_archived?: boolean;
  limit?: number;
}

export interface RetrievalHit {
  memory: MemoryRecord;
  match_type: 'exact' | 'fulltext' | 'semantic' | 'graph' | 'spatial' | 'filter';
  relevance_score: number;
  media_assets: MediaAssetRecord[];
  entities: EntityRecord[];
  related_links: Array<MemoryLinkRecord & { linked_title?: string }>;
  stm_cached: boolean;
}
