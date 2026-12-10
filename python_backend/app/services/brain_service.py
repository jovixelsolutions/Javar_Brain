from __future__ import annotations

import hashlib
import json
import math
import secrets
from datetime import datetime, timezone
from typing import Any

from app.auth.security import SingleUserAuthService
from app.config import BrainSettings
from app.db.postgres import PostgresDatabase
from app.services.extraction import GeminiExtractionService
from app.services.stm import ShortTermEntry, ShortTermMemoryCache
from app.services.storage import LocalObjectStorage


class PostgresBrainService:
    """PostgreSQL + pgvector + Object Storage Javar AI Brain orchestration layer."""

    def __init__(self, settings: BrainSettings) -> None:
        self.settings = settings
        self.db = PostgresDatabase(settings)
        self.auth = SingleUserAuthService(self.db)
        self.storage = LocalObjectStorage(
            settings.object_storage_dir,
            settings.quarantine_dir,
            settings.max_upload_bytes,
        )
        self.stm = ShortTermMemoryCache(
            max_entries=settings.stm_max_entries,
            default_ttl_seconds=settings.stm_default_ttl_seconds,
        )
        self.extraction = GeminiExtractionService(settings.gemini_api_key)

    async def startup(self) -> None:
        await self.db.open()

    async def shutdown(self) -> None:
        await self.db.close()

    @staticmethod
    def can_access(memory: dict[str, Any], requester_user_id: str, requester_role: str) -> bool:
        if memory.get("deleted_at") is not None:
            return False
        if requester_role == "admin":
            return True
        if memory.get("user_id") == requester_user_id:
            return True
        access = memory.get("access_level", "private")
        if access in ("public", "system"):
            return True
        if access == "shared":
            shared_with = memory.get("shared_with_json") or []
            return requester_user_id in shared_with
        return False

    async def write_audit_log(
        self,
        actor_id: str,
        actor_type: str,
        action: str,
        target_type: str,
        target_id: str,
        details: dict[str, Any],
    ) -> None:
        await self.db.execute(
            """
            INSERT INTO audit_logs (id, actor_id, actor_type, action, target_type, target_id, details_json)
            VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb)
            """,
            (
                f"AUD_{secrets.token_hex(6).upper()}",
                actor_id,
                actor_type,
                action,
                target_type,
                target_id,
                json.dumps(details),
            ),
        )

    async def ingest_text_or_event(self, payload: dict[str, Any]) -> dict[str, Any]:
        user_id = str(payload.get("user_id") or "USER_001")
        title = str(payload.get("title") or str(payload.get("content") or "")[:64] or "Untitled Memory")
        content = str(payload.get("content") or "")
        retention = str(payload.get("retention_policy") or "permanent")
        pinned = bool(payload.get("pinned", False))
        importance = float(payload.get("importance", 0.7))

        if retention == "transient" and not pinned and importance < 0.7:
            stm_key = f"STM_{secrets.token_hex(6).upper()}"
            entry = self.stm.put(
                ShortTermEntry(
                    key=stm_key,
                    user_id=user_id,
                    supplier_module=str(payload.get("supplier_module") or "EXTERNAL"),
                    title=title,
                    content=content,
                    content_type=str(payload.get("content_type") or "text"),
                    importance=importance,
                    pinned=pinned,
                    ttl_seconds=int(payload.get("ttl_seconds") or self.settings.stm_default_ttl_seconds),
                    metadata=dict(payload.get("metadata") or {}),
                )
            )
            return {"quarantined": False, "stm_key": entry.key, "memory": None}

        extracted = self.extraction.extract_text_structure(title, content)
        metadata = dict(payload.get("metadata") or {})
        if not metadata.get("subject_key") and extracted.get("subject_key"):
            metadata["subject_key"] = extracted["subject_key"]

        tags = list(dict.fromkeys([*(payload.get("tags") or []), *(extracted.get("tags") or [])]))
        categories = list(payload.get("categories") or ["general"])
        memory_types = list(
            payload.get("memory_types") or [payload.get("memory_type") or "semantic"]
        )
        location = payload.get("location")
        lat = float(location["lat"]) if isinstance(location, dict) and location.get("lat") is not None else None
        lng = float(location["lng"]) if isinstance(location, dict) and location.get("lng") is not None else None

        memory_id = f"MEM_{secrets.token_hex(6).upper()}"
        content_hash = hashlib.sha256(f"{title}\n{content}".encode("utf-8")).hexdigest()

        async with self.db.connection() as conn:
            async with conn.transaction():
                await conn.execute(
                    """
                    INSERT INTO users (id, display_name, role)
                    VALUES (%s, %s, 'user')
                    ON CONFLICT (id) DO NOTHING
                    """,
                    (user_id, user_id),
                )
                cur = await conn.execute(
                    """
                    INSERT INTO memories (
                        id, user_id, owner_id, supplier_module, title, content, content_type,
                        memory_types_json, categories_json, source_system, source_ref, provenance_json,
                        claim_type, verification_status, confidence_score, access_level, shared_with_json,
                        retention_policy, content_hash, metadata_json, tags_json, location_json, lat, lng
                    )
                    VALUES (
                        %s, %s, %s, %s, %s, %s, %s,
                        %s::jsonb, %s::jsonb, %s, %s, %s::jsonb,
                        %s, %s, %s, %s, %s::jsonb,
                        %s, %s, %s::jsonb, %s::jsonb, %s::jsonb, %s, %s
                    )
                    RETURNING *
                    """,
                    (
                        memory_id,
                        user_id,
                        user_id,
                        str(payload.get("supplier_module") or "EXTERNAL"),
                        title,
                        content,
                        str(payload.get("content_type") or "text"),
                        json.dumps(memory_types),
                        json.dumps(categories),
                        str(payload.get("source_system") or "API"),
                        payload.get("source_ref"),
                        json.dumps({"supplier": payload.get("supplier_module") or "EXTERNAL"}),
                        str(payload.get("claim_type") or "fact"),
                        "unverified" if payload.get("claim_type") == "unverified_claim" else "verified",
                        float(payload.get("confidence_score", 0.85)),
                        str(payload.get("access_level") or "private"),
                        json.dumps(payload.get("shared_with") or []),
                        retention,
                        content_hash,
                        json.dumps(metadata),
                        json.dumps(tags),
                        json.dumps(location) if location else None,
                        lat,
                        lng,
                    ),
                )
                memory_row = await cur.fetchone()

                await conn.execute(
                    """
                    INSERT INTO memory_versions (id, memory_id, version, title, content, metadata_json, tags_json, categories_json, changed_by, change_reason)
                    VALUES (%s, %s, 1, %s, %s, %s::jsonb, %s::jsonb, %s::jsonb, %s, 'Initial ingestion')
                    """,
                    (
                        f"VER_{secrets.token_hex(6).upper()}",
                        memory_id,
                        title,
                        content,
                        json.dumps(metadata),
                        json.dumps(tags),
                        json.dumps(categories),
                        str(payload.get("supplier_module") or "EXTERNAL"),
                    ),
                )

                vec = self.extraction.generate_embedding(f"{title}\n{content}")
                if vec:
                    vec_literal = "[" + ",".join(f"{v:.6f}" for v in vec) + "]"
                    await conn.execute(
                        """
                        INSERT INTO memory_embeddings (memory_id, model, dimensions, vector_vec, vector_json)
                        VALUES (%s, 'gemini-embedding-2', %s, %s::vector, %s::jsonb)
                        """,
                        (memory_id, len(vec), vec_literal, json.dumps(vec)),
                    )

                conflicts: list[str] = []
                subject_key = metadata.get("subject_key")
                if subject_key:
                    peers = await (
                        await conn.execute(
                            """
                            SELECT id, content_hash
                            FROM memories
                            WHERE user_id = %s AND deleted_at IS NULL AND id <> %s
                              AND metadata_json->>'subject_key' = %s
                            """,
                            (user_id, memory_id, str(subject_key)),
                        )
                    ).fetchall()
                    for peer in peers:
                        if peer["content_hash"] != content_hash:
                            conflicts.append(peer["id"])
                            await conn.execute(
                                """
                                INSERT INTO conflict_records (id, memory_a_id, memory_b_id, subject_key, reason)
                                VALUES (%s, %s, %s, %s, %s)
                                """,
                                (
                                    f"CNF_{secrets.token_hex(6).upper()}",
                                    peer["id"],
                                    memory_id,
                                    str(subject_key),
                                    f"Divergent claim detected on subject_key={subject_key}",
                                ),
                            )

        return {
            "quarantined": False,
            "memory": memory_row,
            "conflicts_detected": conflicts,
        }

    async def ingest_media(
        self,
        *,
        user_id: str,
        supplier_module: str,
        source_system: str,
        filename: str,
        mime_type: str,
        data: bytes,
        title: str | None = None,
        description: str | None = None,
        categories: list[str] | None = None,
        tags: list[str] | None = None,
        access_level: str = "private",
        location: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        ok, reason = self.storage.validate_upload(filename, mime_type, data)
        if not ok:
            q_key = self.storage.quarantine(filename, data)
            return {
                "quarantined": True,
                "quarantine_reason": reason,
                "quarantine_key": q_key,
            }

        stored = self.storage.put_bytes(data)
        modality = mime_type.split("/")[0] if "/" in mime_type else "document"
        if modality not in ("image", "audio", "video"):
            modality = "document"

        created = await self.ingest_text_or_event(
            {
                "user_id": user_id,
                "supplier_module": supplier_module,
                "source_system": source_system,
                "title": title or filename,
                "content": description or f"Multimodal asset {filename} ({mime_type})",
                "content_type": modality,
                "categories": categories or [modality],
                "tags": tags or [modality],
                "access_level": access_level,
                "location": location,
            }
        )
        memory_id = created["memory"]["id"]
        asset_id = f"MED_{secrets.token_hex(6).upper()}"
        asset_row = await self.db.fetch_one(
            """
            INSERT INTO media_assets (
                id, memory_id, user_id, modality, filename, mime_type, byte_size, sha256,
                storage_provider, object_key, metadata_json, scan_status
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'local_fs', %s, %s::jsonb, 'clean')
            RETURNING *
            """,
            (
                asset_id,
                memory_id,
                user_id,
                modality,
                filename,
                mime_type,
                stored.byte_size,
                stored.sha256,
                stored.object_key,
                json.dumps({"deduplicated": stored.deduplicated}),
            ),
        )
        return {
            "quarantined": False,
            "memory": created["memory"],
            "media_asset": asset_row,
        }

    async def retrieve(self, query: dict[str, Any], requester_role: str) -> dict[str, Any]:
        user_id = str(query.get("user_id") or "USER_001")
        text_query = (query.get("query") or "").strip()
        mode = str(query.get("mode") or ("hybrid" if text_query else "structured"))
        limit = min(int(query.get("limit") or 25), 100)
        include_archived = bool(query.get("include_archived", False))

        where_clauses = ["m.deleted_at IS NULL"]
        params: list[Any] = []

        if not include_archived:
            where_clauses.append("m.archived = FALSE")

        if requester_role != "admin":
            where_clauses.append(
                "(m.user_id = %s OR m.access_level IN ('public','system') "
                "OR (m.access_level = 'shared' AND m.shared_with_json ? %s))"
            )
            params.extend([user_id, user_id])
        elif query.get("user_id"):
            where_clauses.append("m.user_id = %s")
            params.append(user_id)

        if query.get("content_type"):
            where_clauses.append("m.content_type = %s")
            params.append(str(query["content_type"]))

        score_expr = "0.5"
        if text_query:
            where_clauses.append("m.search_tsv @@ websearch_to_tsquery('english', %s)")
            params.append(text_query)
            score_expr = "ts_rank(m.search_tsv, websearch_to_tsquery('english', %s))"
            select_params: list[Any] = [text_query]
        else:
            select_params = []

        sql = f"""
            SELECT m.*, ({score_expr}) AS rank_score
            FROM memories m
            WHERE {' AND '.join(where_clauses)}
            ORDER BY rank_score DESC, m.updated_at DESC
            LIMIT %s
        """
        rows = await self.db.fetch_all(sql, tuple([*select_params, *params, limit]))

        loc = query.get("location")
        if isinstance(loc, dict) and loc.get("lat") is not None and loc.get("lng") is not None:
            radius_km = float(loc.get("radius_km", 25.0))
            rows = [
                r
                for r in rows
                if r.get("lat") is not None
                and r.get("lng") is not None
                and self._haversine_km(loc["lat"], loc["lng"], r["lat"], r["lng"]) <= radius_km
            ]

        hits = [{"memory": r, "score": float(r.get("rank_score") or 0.5)} for r in rows]
        return {
            "hits": hits,
            "total_candidates": len(hits),
            "mode_used": mode,
            "semantic_available": self.extraction.has_api_key(),
        }

    async def delete_memory_verifiably(self, memory_id: str, actor: str) -> dict[str, Any]:
        mem = await self.db.fetch_one("SELECT * FROM memories WHERE id = %s", (memory_id,))
        if not mem:
            return {"deleted": False, "receiptId": None, "cleanedLayers": []}

        assets = await self.db.fetch_all(
            "SELECT id, object_key FROM media_assets WHERE memory_id = %s", (memory_id,)
        )
        cleaned = ["postgresql_memories", "pgvector_embeddings", "memory_links", "audit_trail"]

        async with self.db.connection() as conn:
            async with conn.transaction():
                await conn.execute("DELETE FROM memories WHERE id = %s", (memory_id,))
                receipt_id = f"DEL_{secrets.token_hex(6).upper()}"
                await conn.execute(
                    """
                    INSERT INTO deletion_receipts (id, target_type, target_id, user_id, deleted_by, cleaned_layers_json)
                    VALUES (%s, 'memory', %s, %s, %s, %s::jsonb)
                    """,
                    (receipt_id, memory_id, mem["user_id"], actor, json.dumps(cleaned)),
                )

        for asset in assets:
            refs = await self.db.fetch_one(
                "SELECT COUNT(*)::int AS cnt FROM media_assets WHERE object_key = %s",
                (asset["object_key"],),
            )
            self.storage.delete_if_unreferenced(asset["object_key"], int(refs["cnt"] if refs else 0))

        return {"deleted": True, "receiptId": receipt_id, "cleanedLayers": cleaned}

    async def run_consolidation(self, trigger_type: str = "manual") -> dict[str, Any]:
        started = datetime.now(timezone.utc)
        candidates = self.stm.promotion_candidates()
        promoted = 0
        for entry in candidates:
            await self.ingest_text_or_event(
                {
                    "user_id": entry.user_id,
                    "supplier_module": entry.supplier_module,
                    "source_system": "STM_CONSOLIDATION",
                    "title": entry.title,
                    "content": entry.content,
                    "content_type": entry.content_type,
                    "retention_policy": "permanent",
                    "metadata": entry.metadata,
                }
            )
            self.stm.remove(entry.key)
            promoted += 1

        completed = datetime.now(timezone.utc)
        run_id = f"CON_{secrets.token_hex(6).upper()}"
        await self.db.execute(
            """
            INSERT INTO consolidation_runs (id, trigger_type, promoted_count, started_at, completed_at)
            VALUES (%s, %s, %s, %s, %s)
            """,
            (run_id, trigger_type, promoted, started, completed),
        )
        return {"run_id": run_id, "promoted_count": promoted, "trigger_type": trigger_type}

    async def execute_command(self, envelope: dict[str, Any], role: str) -> dict[str, Any]:
        op = str(envelope.get("operation") or "").upper()
        payload = dict(envelope.get("payload") or {})
        user_id = str(envelope.get("user_id") or "USER_001")

        if op == "STORE":
            res = await self.ingest_text_or_event({"user_id": user_id, **payload})
            return {"status": "SUCCESS", "operation": op, "data": res}
        if op in ("RETRIEVE", "SEARCH"):
            res = await self.retrieve({"user_id": user_id, **payload}, role)
            return {"status": "SUCCESS", "operation": op, "data": res}
        if op == "DELETE":
            res = await self.delete_memory_verifiably(str(payload.get("memory_id") or ""), str(envelope.get("source") or "API"))
            return {"status": "SUCCESS", "operation": op, "data": res}
        if op == "CONSOLIDATE":
            res = await self.run_consolidation(str(payload.get("trigger_type") or "manual"))
            return {"status": "SUCCESS", "operation": op, "data": res}
        return {"status": "ERROR", "operation": op, "message": f"Unsupported operation: {op}"}

    @staticmethod
    def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
        r = 6371.0
        dlat = math.radians(lat2 - lat1)
        dlon = math.radians(lon2 - lon1)
        a = (
            math.sin(dlat / 2) ** 2
            + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2) ** 2
        )
        return 2 * r * math.asin(math.sqrt(a))
