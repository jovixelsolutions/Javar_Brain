from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator

from app.config import BrainSettings

try:
    from psycopg.rows import dict_row
    from psycopg_pool import AsyncConnectionPool
except ImportError:  # pragma: no cover - optional in stdlib-only check environments
    dict_row = None
    AsyncConnectionPool = None  # type: ignore[assignment]


SCHEMA_PATH = Path(__file__).resolve().parent / "001_postgres_pgvector.sql"


class PostgresDatabase:
    """Async PostgreSQL + pgvector database pool with parameterized query helpers."""

    def __init__(self, settings: BrainSettings) -> None:
        self.settings = settings
        self.pool: Any = None

    async def open(self) -> None:
        if AsyncConnectionPool is None:
            raise RuntimeError("psycopg[binary,pool] is required to connect to PostgreSQL.")
        self.pool = AsyncConnectionPool(
            kwargs={
                "host": self.settings.pg_host,
                "port": self.settings.pg_port,
                "dbname": self.settings.pg_database,
                "user": self.settings.pg_user,
                "password": self.settings.pg_password,
                "row_factory": dict_row,
            },
            min_size=2,
            max_size=12,
            open=False,
        )
        await self.pool.open()
        await self.run_migrations()

    async def close(self) -> None:
        if self.pool is not None:
            await self.pool.close()
            self.pool = None

    @asynccontextmanager
    async def connection(self) -> AsyncIterator[Any]:
        if self.pool is None:
            raise RuntimeError("Database pool is not open.")
        async with self.pool.connection() as conn:
            yield conn

    async def run_migrations(self) -> None:
        sql = SCHEMA_PATH.read_text(encoding="utf-8")
        async with self.connection() as conn:
            async with conn.transaction():
                await conn.execute(sql)
                await conn.execute(
                    """
                    INSERT INTO users (id, display_name, role, organization_id, quota_bytes, used_bytes, retention_policy, preferences_json)
                    VALUES (%s, %s, %s, %s, %s, 0, %s, %s::jsonb)
                    ON CONFLICT (id) DO NOTHING
                    """,
                    (
                        "USER_001",
                        "Primary Brain Owner",
                        "admin",
                        "ORG_JAVAR",
                        1073741824,
                        "indefinite",
                        "{}",
                    ),
                )

    async def fetch_one(self, query: str, params: tuple[Any, ...] = ()) -> dict[str, Any] | None:
        async with self.connection() as conn:
            cur = await conn.execute(query, params)
            return await cur.fetchone()

    async def fetch_all(self, query: str, params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
        async with self.connection() as conn:
            cur = await conn.execute(query, params)
            return list(await cur.fetchall())

    async def execute(self, query: str, params: tuple[Any, ...] = ()) -> int:
        async with self.connection() as conn:
            cur = await conn.execute(query, params)
            return cur.rowcount or 0
