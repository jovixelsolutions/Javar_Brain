# Javar AI Brain — System & Memory Architecture

## 1. Complete System Architecture

The **Javar AI Brain** is an independent, multimodal memory, knowledge storage, association, consolidation, and retrieval infrastructure. It strictly separates **memory** from **reasoning**:

- **The Brain** remembers, organizes, indexes, associates, versions, and retrieves information.
- **The Thinking Engine** (external) performs reasoning, planning, decision-making, and response generation.
- **The Voice Engine** (external) performs ASR/TTS and streams audio/transcripts to/from the Brain.
- **The Character Engine** (external) stores/retrieves expression configs, gestures, and avatar assets in the Brain.
- **The Administration UI** monitors storage, explores graphs, manages permissions, and dispatches commands.

### Architecture Layers & Replaceable Adapters

| Layer | Active Implementation | Replaceable Adapter Interface | Production Scale-Out Target |
|---|---|---|---|
| **API & Event Gateway** | Express REST (`/api/v1/*`) + `ws` WebSocket (`/ws/brain`) | `CommandProcessor` + `EventBroadcaster` | API Gateway + Redis Pub/Sub / RabbitMQ |
| **Sensory & Input Memory** | `SensoryIngestionService` + `multer` + Quarantine Sandbox | `InputValidator` + `MalwareScanner` | ClamAV / Cloud DLP + Queue Workers |
| **Short-Term Memory (RAM)** | `ShortTermMemoryStore` (TTL + LRU + Pinning + Hit/Miss Metrics) | `FastMemoryAdapter` | Redis Cluster |
| **Long-Term Memory (LTM)** | SQLite (`node:sqlite` WAL mode) + FTS5 Full-Text Index | `StructuredMemoryAdapter` | PostgreSQL 16+ |
| **Vector Semantic Index** | Float32 Cosine Index (`gemini-embedding-2`) | `VectorIndexAdapter` | PostgreSQL `pgvector` / Qdrant |
| **Associative Knowledge Graph** | Relational Graph (`entities`, `memory_entities`, `memory_links`) | `KnowledgeGraphAdapter` | Neo4j or PostgreSQL Recursive CTEs |
| **Object & Media Storage** | Content-Addressed Local Store (`./data/objects`, SHA-256) | `ObjectStorageAdapter` | S3-compatible / GCS Object Storage |
| **Extraction & Classification** | `@google/genai` (`gemini-4-hydrogen`, `gemini-3.5-transcribe`) + deterministic parsers | `ExtractionAdapter` | Apache Tika + FFmpeg + Dedicated Workers |

### Trade-Off Analysis
Instead of requiring multiple external daemons (PostgreSQL, Redis, Neo4j, RabbitMQ, OpenSearch) inside a single-node container, the Brain uses **SQLite (WAL + FTS5) + In-Memory TTL/LRU Store + Content-Addressed Local Object Storage** behind clean TypeScript adapter interfaces. This provides full ACID transactions, BM25 full-text search, Float32 vector similarity, multi-hop graph traversal, and zero-duplication binary storage with zero operational fragility, while preserving drop-in SQL migrations (`/server/db/migrations/001_postgres_pgvector.sql`) for future cluster deployment.

---

## 2. Detailed Memory Architecture

1. **Sensory & Input Memory (`sensory_queue`)**: Captures raw incoming text, files, events, and API payloads; assigns `SENS_*` ID, validates MIME/magic bytes, checks size/quotas, quarantines suspicious payloads, routes to processing pathway.
2. **Short-Term Memory (`ShortTermMemoryStore`)**: Low-latency RAM working store with configurable TTL (`BRAIN_STM_DEFAULT_TTL_SECONDS`), LRU eviction protection for `pinned` or high-importance entries, automatic promotion candidates to LTM, and hydration from LTM on restart.
3. **Long-Term Memory (`memories` + `memory_versions`)**: Durable, immutable-history permanent knowledge store. Updates never overwrite history silently; they increment `version`, link `parent_version_id`, and snapshot prior state into `memory_versions`.
4. **Episodic Memory (`episodic_events`)**: Chronological experience records capturing `event_type`, `participants`, `context`, `occurred_at`, `source`, and linked media/memories.
5. **Semantic Memory (`memories` + `entities`)**: Structured facts, definitions, concepts, and entity attributes linked into the knowledge graph.
6. **Procedural Memory (`procedural_workflows`)**: Step-by-step operational workflows, triggers, and documented processes—stored for retrieval without autonomous execution.
7. **Associative Memory (`memory_links` + `memory_entities`)**: Typed weighted edges (`entity_link`, `related_to`, `derived_from`, `updates`, `contradicts`, `duplicate_of`, `part_of`, `located_at`, `temporal_next`, `triggered_by`) supporting multi-hop graph traversal during retrieval.

---

## 3. Database & Storage Schema

See `/server/db/migrations/001_initial_schema.sql` (SQLite + FTS5) and `/server/db/migrations/001_postgres_pgvector.sql` (PostgreSQL + pgvector).
Metadata is strictly separated from large binary payloads: `media_assets` stores cryptographic `sha256` hashes, dimensions/durations, extracted text/transcriptions, and `object_key` pointers into `ObjectStorageAdapter`.

---

## 4. Multimodal Ingestion Pipeline

1. **Receive & Stage**: Text/JSON or `multipart/form-data` enters Sensory Memory (`sensory_queue`).
2. **Validate & Scan**: Magic-byte verification, extension allow-list, size quota check, executable/script quarantine check (`./data/quarantine`).
3. **Deduplicate & Store Original**: Compute SHA-256 digest; store immutable original file in `./data/objects/{prefix}/{sha256}`.
4. **Extract & Classify** *(never reasoning)*:
   - Text / Markdown / JSON / CSV / XML / GeoJSON / KML: Direct deterministic structural parsing + coordinate extraction.
   - Images (JPEG, PNG, WebP, SVG, GIF, TIFF): Header dimension parsing + optional Gemini Vision structured caption/OCR extraction.
   - Audio (MP3, WAV, AAC, FLAC, WebM): Optional `gemini-3.5-transcribe` transcription.
   - Video (MP4, MOV, WebM, AVI): Container metadata + keyframe/timestamp markers + optional description/transcript extraction.
   - Documents (PDF, DOCX, XLSX, PPTX, TXT): Text & metadata extraction linked back to original document ID.
5. **Index**: Insert into `memories` + `memories_fts`, generate `gemini-embedding-2` vector in `memory_embeddings`, and insert canonical entities into `entities`/`memory_entities`.

---

## 5. Memory Consolidation Mechanism

Triggered on-demand (`POST /api/v1/memory/consolidate`), by ingestion events, or via scheduled timer:
1. **STM Promotion**: Evaluates STM entries marked `important`, `pinned`, or approaching expiration with high access frequency; promotes to durable LTM.
2. **Duplicate Detection**: Compares `content_hash` (exact) and embedding cosine similarity >= `0.92` (semantic near-duplicate). Records `duplicate_of` links and increments `claim_frequency` without silently deleting originals.
3. **Conflict Detection & Provenance**: Detects differing assertions referencing the same canonical entity/subject; inserts `conflict_records` and `contradicts` links while preserving both records and their sources.
4. **Associative Linking**: Links memories sharing canonical entities, geographic proximity, or project tags.
5. **Metadata Enrichment & Cache Refresh**: Flags incomplete records and warms hot STM entries.

---

## 6. Learning & Association Architecture

The Brain learns strictly according to the 17 Memory Learning Rules:
- Every record preserves `source_system`, `source_ref`, `supplier_module`, `owner_id`, `created_at`, and `last_verified_at`.
- `claim_type` separates `fact`, `opinion`, `unverified_claim`, `procedure`, `episode`, and `asset`.
- Repeated claims increment `claim_frequency` with provenance rather than assuming truth.
- Conflicting records remain preserved side-by-side.
- Multi-category assignment (`categories` JSON array) allows a single memory to belong simultaneously to e.g. `["educational", "geographical", "visual"]`.

---

## 7. Retrieval Architecture

Supports hybrid query execution via `POST /api/v1/memory/retrieve` and `POST /api/v1/memory/search`:
- **Exact**, **Keyword / Full-Text (FTS5 BM25)**, **Semantic Vector (Cosine)**, **Date/Time Range**, **Category / Memory Type**, **User-Scoped**, **Entity / Relationship Graph (1–2 hop BFS)**, **Spatial / Bounding-Box & Radius**, and **Multimodal**.
- Results explicitly label `match_type` (`exact`, `fulltext`, `semantic`, `graph`, `spatial`) and separate `relevance_score` from `verification_status` so similarity is never presented as truth.

---

## 8. External Command & API Specification

See `/docs/API_SPECIFICATION.md` and `/sdk/javarBrainClient.ts`.

---

## 9. Security Architecture

- **Authentication**: Scoped SHA-256 hashed API keys (`jvb_...`) for external modules + admin/user principal context.
- **Authorization & Multi-User Isolation**: Strict RBAC (`admin`, `module`, `user`) and visibility filtering (`private`, `shared`, `organization`, `public`, `system`). A private memory owned by `USER_A` is never returned to `USER_B` unless explicitly listed in `shared_with` or requested by an authorized `admin` audit scope.
- **Provenance Separation**: Tracks `supplier_module` vs `owner_id` vs requester.
- **Verifiable Deletion**: Removing a memory cleans `memories_fts`, `memory_embeddings`, `memory_links`, `stm`, unreferences `media_assets` (deleting physical blob only when refcount is zero), and writes an immutable `deletion_receipts` + `audit_logs` entry.

---

## 10. Phased Implementation Plan

1. **Stage 1 — Core Architecture**: SQL migrations, shared types, config, security middleware.
2. **Stage 2 — Storage & STM/LTM**: `LocalFilesystemObjectStorage`, `ShortTermMemoryStore`, `MemoryRepository`.
3. **Stage 3 — Multimodal Ingestion**: `SensoryIngestionService`, `ExtractionService` (`gemini-4-hydrogen`, `gemini-3.5-transcribe`, `gemini-embedding-2`), quarantine sandbox.
4. **Stage 4 — Consolidation & Graph**: `ConsolidationService`, entity extraction, duplicate/conflict detection, versioning.
5. **Stage 5 — Retrieval Engine**: Hybrid FTS5 + Vector + Graph + Spatial + Temporal retrieval with strict RBAC filtering.
6. **Stage 6 — External API, WebSocket & SDK**: Express REST `/api/v1/*`, `ws` `/ws/brain`, `/sdk/javarBrainClient.ts`, `/docs/INTEGRATION_EXAMPLES.md`.
7. **Stage 7 — Administration Dashboard**: React + Tailwind 6-section console (Overview, Explorer & Graph, Storage & STM, Learning & Consolidation, API & Command Workbench, Security & Users).
8. **Stage 8 — Automated Tests**: Storage, retrieval accuracy, data integrity, multimodal ingestion, security isolation, recovery tests via `npm test`.
