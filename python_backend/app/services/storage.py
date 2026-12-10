from __future__ import annotations

import hashlib
import os
import re
import shutil
from dataclasses import dataclass
from pathlib import Path


ALLOWED_EXTENSIONS = {
    ".txt", ".md", ".json", ".csv", ".pdf",
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg",
    ".mp3", ".wav", ".ogg", ".m4a", ".webm",
    ".mp4", ".mov",
}

SUSPICIOUS_SVG_PATTERNS = (
    re.compile(r"<script\b", re.IGNORECASE),
    re.compile(r"on\w+\s*=", re.IGNORECASE),
    re.compile(r"javascript:", re.IGNORECASE),
)


@dataclass(frozen=True)
class StoredObject:
    sha256: str
    object_key: str
    byte_size: int
    deduplicated: bool


class LocalObjectStorage:
    """Content-addressed object storage with path-traversal confinement and quarantine."""

    def __init__(self, root_dir: Path, quarantine_dir: Path, max_upload_bytes: int) -> None:
        self.root_dir = root_dir.resolve()
        self.quarantine_dir = quarantine_dir.resolve()
        self.max_upload_bytes = max_upload_bytes
        self.root_dir.mkdir(parents=True, exist_ok=True)
        self.quarantine_dir.mkdir(parents=True, exist_ok=True)

    def _safe_resolve(self, base_dir: Path, relative_key: str) -> Path:
        candidate = (base_dir / relative_key).resolve()
        if not candidate.is_relative_to(base_dir):
            raise PermissionError("Path traversal outside object storage boundary is forbidden.")
        return candidate

    def validate_upload(self, filename: str, mime_type: str, data: bytes) -> tuple[bool, str | None]:
        if len(data) == 0:
            return False, "Empty upload payload."
        if len(data) > self.max_upload_bytes:
            return False, f"File exceeds max upload limit ({self.max_upload_bytes} bytes)."

        ext = Path(filename).suffix.lower()
        if ext and ext not in ALLOWED_EXTENSIONS:
            return False, f"Disallowed file extension: {ext}"

        if ext == ".svg" or "svg" in mime_type.lower():
            text = data.decode("utf-8", errors="ignore")
            for pat in SUSPICIOUS_SVG_PATTERNS:
                if pat.search(text):
                    return False, "Quarantined SVG containing executable script or event handler."

        return True, None

    def quarantine(self, filename: str, data: bytes) -> str:
        digest = hashlib.sha256(data).hexdigest()[:16]
        safe_name = re.sub(r"[^a-zA-Z0-9._-]", "_", Path(filename).name or "quarantined.bin")
        q_key = f"{digest}_{safe_name}"
        dest = self._safe_resolve(self.quarantine_dir, q_key)
        dest.write_bytes(data)
        return q_key

    def put_bytes(self, data: bytes) -> StoredObject:
        digest = hashlib.sha256(data).hexdigest()
        object_key = f"{digest[:2]}/{digest[2:4]}/{digest}"
        dest = self._safe_resolve(self.root_dir, object_key)
        deduplicated = dest.exists()
        if not deduplicated:
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
        return StoredObject(
            sha256=digest,
            object_key=object_key,
            byte_size=len(data),
            deduplicated=deduplicated,
        )

    def get_bytes(self, object_key: str) -> bytes | None:
        target = self._safe_resolve(self.root_dir, object_key)
        if not target.is_file():
            return None
        return target.read_bytes()

    def delete_if_unreferenced(self, object_key: str, remaining_refs: int) -> bool:
        if remaining_refs > 0:
            return False
        target = self._safe_resolve(self.root_dir, object_key)
        if target.is_file():
            target.unlink()
            return True
        return False

    def stats(self) -> dict[str, int]:
        physical_bytes = 0
        total_files = 0
        for p in self.root_dir.rglob("*"):
            if p.is_file():
                total_files += 1
                physical_bytes += p.stat().st_size
        quarantined_files = sum(1 for p in self.quarantine_dir.iterdir() if p.is_file())
        usage = shutil.disk_usage(self.root_dir)
        return {
            "physical_bytes": physical_bytes,
            "total_files": total_files,
            "quarantined_files": quarantined_files,
            "free_disk_bytes": int(usage.free),
            "total_disk_bytes": int(usage.total),
        }
