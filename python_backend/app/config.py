from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class BrainSettings:
    port: int
    pg_host: str
    pg_port: int
    pg_database: str
    pg_user: str
    pg_password: str
    gemini_api_key: str
    data_dir: Path
    object_storage_dir: Path
    quarantine_dir: Path
    stm_default_ttl_seconds: int
    stm_max_entries: int
    max_upload_bytes: int


def load_settings() -> BrainSettings:
    data_dir = Path(os.environ.get("BRAIN_DATA_DIR", "./data")).resolve()
    return BrainSettings(
        port=int(os.environ.get("PORT", "8000")),
        pg_host=os.environ.get("PGHOST", "127.0.0.1"),
        pg_port=int(os.environ.get("PGPORT", "5432")),
        pg_database=os.environ.get("PGDATABASE", "javar_brain"),
        pg_user=os.environ.get("PGUSER", "javar"),
        pg_password=os.environ.get("PGPASSWORD", ""),
        gemini_api_key=os.environ.get("GEMINI_API_KEY", ""),
        data_dir=data_dir,
        object_storage_dir=Path(
            os.environ.get("BRAIN_OBJECT_STORAGE_DIR", str(data_dir / "objects"))
        ).resolve(),
        quarantine_dir=Path(
            os.environ.get("BRAIN_QUARANTINE_DIR", str(data_dir / "quarantine"))
        ).resolve(),
        stm_default_ttl_seconds=int(os.environ.get("BRAIN_STM_DEFAULT_TTL_SECONDS", "1800")),
        stm_max_entries=int(os.environ.get("BRAIN_STM_MAX_ENTRIES", "2000")),
        max_upload_bytes=int(os.environ.get("BRAIN_MAX_UPLOAD_MB", "50")) * 1024 * 1024,
    )
