# Javar AI Brain — API & Command Envelope Specification

Base URL: `/api/v1`  
WebSocket Endpoint: `/ws/brain`

## Authentication

All `/api/v1/*` endpoints (except `/api/v1/brain/health` and `/api/v1/auth/bootstrap`) require an API key via either:
- `Authorization: Bearer <API_KEY>`
- `X-API-Key: <API_KEY>`

Optional principal headers for module-delegated user requests:
- `X-User-Id: <USER_ID>` (must be authorized for the module scope)

---

## Standardized Command Envelope

Endpoint: `POST /api/v1/command`

```json
{
  "command_id": "CMD_000001",
  "source": "JAVAR_THINKING_ENGINE",
  "operation": "STORE",
  "timestamp": "2026-12-10T08:30:00Z",
  "user_id": "USER_001",
  "payload": {
    "title": "Python Language Definition",
    "content_type": "text",
    "memory_type": "semantic",
    "categories": ["technical", "educational"],
    "content": "Python is a high-level, general-purpose programming language.",
    "tags": ["python", "programming"],
    "claim_type": "fact"
  },
  "permissions": {
    "access": "private",
    "shared_with": []
  }
}
```

Supported `operation` values:
`STORE`, `RETRIEVE`, `UPDATE`, `DELETE`, `SEARCH`, `LINK`, `UNLINK`, `CONSOLIDATE`, `VERIFY`, `ARCHIVE`, `RESTORE`, `MERGE`, `EXPORT`, `IMPORT`.

Standardized Response:
```json
{
  "command_id": "CMD_000001",
  "status": "SUCCESS",
  "memory_id": "MEM_...",
  "message": "Information stored successfully.",
  "data": {}
}
```

---

## REST Endpoints

### Memory Lifecycle & Retrieval
- `POST /api/v1/memory/store` — Ingest text, structured data, episodic events, procedures, or geo records via Sensory -> STM/LTM.
- `POST /api/v1/memory/retrieve` — Structured retrieval by `query`, `mode` (`hybrid|exact|fulltext|semantic|graph|spatial|chronological`), `memory_type`, `content_type`, `categories`, `date_range`, `location`, `include_related`, `limit`.
- `POST /api/v1/memory/search` — Alias/extended search supporting multi-filter facet queries.
- `GET /api/v1/memory/:id` — Fetch full memory record, provenance, version history, linked entities, graph edges, conflicts, and media metadata.
- `PUT /api/v1/memory/update` — Version-preserving update (snapshots prior version in `memory_versions`).
- `DELETE /api/v1/memory/delete` — Verifiable deletion with cleanup across FTS, embeddings, links, STM, media refcounts, and issuance of a `deletion_receipt`.
- `POST /api/v1/memory/link` — Create typed associative edge between two memories.
- `POST /api/v1/memory/unlink` — Remove associative edge.
- `POST /api/v1/memory/verify` — Record explicit verification status (`verified|disputed|unverified`) and verifier provenance.
- `POST /api/v1/memory/archive` & `POST /api/v1/memory/restore` — Lifecycle archiving and restoration.
- `POST /api/v1/memory/merge` — Non-destructive merge linking source memories into a consolidated record while preserving originals.
- `POST /api/v1/memory/consolidate` — Run memory consolidation (STM promotion, duplicate/conflict detection, entity linking).
- `POST /api/v1/memory/export` & `POST /api/v1/memory/import` — Portable JSON archive export/import.

### Multimodal Media
- `POST /api/v1/media/upload` — `multipart/form-data` file upload (`file`, `user_id`, `memory_type`, `categories`, `title`, `description`, `tags`, `access`, `source`).
- `GET /api/v1/media/:id` — Media asset metadata (`?raw=1` streams original binary with original MIME type).
- `DELETE /api/v1/media/:id` — Verifiable media asset deletion.

### Users, Administration & Telemetry
- `GET /api/v1/users` & `POST /api/v1/users` — List or create isolated user spaces and retention policies.
- `GET /api/v1/users/:id/memories` — List user-scoped memories.
- `GET /api/v1/brain/status` — Counts across STM, LTM, modalities, entities, links, and active modules.
- `GET /api/v1/brain/storage` — Database size, object storage usage, deduplication savings, RAM/STM utilization.
- `GET /api/v1/brain/health` — Liveness & adapter readiness check.
- `GET /api/v1/brain/stm` & `POST /api/v1/brain/stm/promote` — Inspect/manage Fast Memory cache.
- `GET /api/v1/brain/activity` — Consolidation runs, duplicates, conflicts, and sensory ingestion queue.
- `GET /api/v1/brain/logs` — API request logs, command history, security audit logs, and deletion receipts.
- `GET /api/v1/brain/keys`, `POST /api/v1/brain/keys`, `DELETE /api/v1/brain/keys/:id` — Manage external module API keys.

---

## WebSocket Protocol (`/ws/brain`)

Connect with `?apiKey=<API_KEY>`.
- **Server -> Client Events**:
  - `brain:connected`
  - `memory:created`, `memory:updated`, `memory:deleted`, `memory:linked`
  - `stm:updated`, `consolidation:completed`, `sensory:quarantined`
- **Client -> Server Commands**:
  Send any JSON Command Envelope (`{ command_id, source, operation, user_id, payload }`); server responds with `{ type: "command:response", ...result }`.
