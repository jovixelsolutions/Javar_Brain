from __future__ import annotations

import time
from collections import OrderedDict
from dataclasses import dataclass, field
from typing import Any


@dataclass
class ShortTermEntry:
    key: str
    user_id: str
    supplier_module: str
    title: str
    content: str
    content_type: str
    importance: float
    pinned: bool
    access_count: int = 1
    ttl_seconds: int = 1800
    created_at_epoch: float = field(default_factory=time.time)
    last_accessed_epoch: float = field(default_factory=time.time)
    metadata: dict[str, Any] = field(default_factory=dict)

    @property
    def is_expired(self) -> bool:
        if self.pinned:
            return False
        return (time.time() - self.created_at_epoch) > self.ttl_seconds


class ShortTermMemoryCache:
    """In-memory TTL + LRU Short-Term Memory working buffer with pin protection."""

    def __init__(self, max_entries: int = 2000, default_ttl_seconds: int = 1800) -> None:
        self.max_entries = max_entries
        self.default_ttl_seconds = default_ttl_seconds
        self._entries: OrderedDict[str, ShortTermEntry] = OrderedDict()
        self.hits = 0
        self.misses = 0

    def put(self, entry: ShortTermEntry) -> ShortTermEntry:
        self.purge_expired()
        if entry.key in self._entries:
            self._entries.move_to_end(entry.key)
        elif len(self._entries) >= self.max_entries:
            self._evict_lowest_priority()
        self._entries[entry.key] = entry
        return entry

    def get(self, key: str) -> ShortTermEntry | None:
        self.purge_expired()
        entry = self._entries.get(key)
        if entry is None:
            self.misses += 1
            return None
        entry.access_count += 1
        entry.last_accessed_epoch = time.time()
        self._entries.move_to_end(key)
        self.hits += 1
        return entry

    def pin(self, key: str, pinned: bool = True) -> ShortTermEntry | None:
        entry = self._entries.get(key)
        if entry is None:
            return None
        entry.pinned = pinned
        return entry

    def remove(self, key: str) -> bool:
        return self._entries.pop(key, None) is not None

    def promotion_candidates(self) -> list[ShortTermEntry]:
        self.purge_expired()
        return [
            e
            for e in self._entries.values()
            if e.pinned or e.importance >= 0.7 or e.access_count >= 3
        ]

    def purge_expired(self) -> int:
        expired_keys = [k for k, v in self._entries.items() if v.is_expired]
        for k in expired_keys:
            del self._entries[k]
        return len(expired_keys)

    def _evict_lowest_priority(self) -> None:
        for k, v in list(self._entries.items()):
            if not v.pinned and v.importance < 0.85:
                del self._entries[k]
                return
        if self._entries:
            self._entries.popitem(last=False)

    def list_entries(self, user_id: str | None = None) -> list[ShortTermEntry]:
        self.purge_expired()
        items = list(self._entries.values())
        if user_id:
            items = [e for e in items if e.user_id == user_id]
        return sorted(items, key=lambda e: e.last_accessed_epoch, reverse=True)

    def metrics(self) -> dict[str, Any]:
        self.purge_expired()
        total_req = self.hits + self.misses
        est_bytes = sum(len(e.title.encode("utf-8")) + len(e.content.encode("utf-8")) + 256 for e in self._entries.values())
        return {
            "entry_count": len(self._entries),
            "max_entries": self.max_entries,
            "pinned_count": sum(1 for e in self._entries.values() if e.pinned),
            "hit_rate": round(self.hits / total_req, 3) if total_req else 0.0,
            "estimated_ram_bytes": est_bytes,
        }
