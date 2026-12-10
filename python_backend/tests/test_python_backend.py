from __future__ import annotations

import asyncio
import compileall
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.auth.security import SingleUserAuthService, hash_password, sha256_hex, verify_password  # noqa: E402
from app.services.stm import ShortTermEntry, ShortTermMemoryCache  # noqa: E402
from app.services.storage import LocalObjectStorage  # noqa: E402


class _FakeTx:
    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False


class _FakeCursor:
    def __init__(self, rows):
        self._rows = rows

    async def fetchone(self):
        return self._rows[0] if self._rows else None

    async def fetchall(self):
        return list(self._rows)


class _FakeConn:
    def __init__(self, db: "_InMemoryPostgresStub") -> None:
        self.db = db

    def transaction(self) -> _FakeTx:
        return _FakeTx()

    async def execute(self, sql: str, params=()):
        return _FakeCursor(self.db._dispatch(sql, params))


class _FakeConnCtx:
    def __init__(self, db: "_InMemoryPostgresStub") -> None:
        self.db = db

    async def __aenter__(self):
        return _FakeConn(self.db)

    async def __aexit__(self, exc_type, exc, tb):
        return False


class _InMemoryPostgresStub:
    """Minimal parameterized async stub verifying SingleUserAuthService PostgreSQL queries."""

    def __init__(self) -> None:
        self.users: dict[str, dict] = {}
        self.accounts: list[dict] = []
        self.sessions: list[dict] = []

    def connection(self) -> _FakeConnCtx:
        return _FakeConnCtx(self)

    def _dispatch(self, sql: str, params=()):
        norm = " ".join(sql.split())
        if "SELECT COUNT(*)::int AS cnt FROM auth_accounts" in norm:
            return [{"cnt": len(self.accounts)}]
        if "INSERT INTO users" in norm:
            uid, name = params[0], params[1]
            self.users[uid] = {"id": uid, "display_name": name}
            return []
        if "INSERT INTO auth_accounts" in norm:
            if len(self.accounts) >= 1:
                raise RuntimeError("duplicate singleton_lock")
            acc = {
                "id": params[0],
                "user_id": params[1],
                "email": params[2],
                "display_name": params[3],
                "password_hash": params[4],
                "role": "admin",
                "created_at": "2026-12-10T00:00:00Z",
            }
            self.accounts.append(acc)
            return []
        if "SELECT id, user_id, email, display_name, password_hash, role, created_at FROM auth_accounts WHERE email = %s" in norm:
            return [a for a in self.accounts if a["email"] == params[0]]
        if "SELECT id, user_id, email, display_name, role, created_at FROM auth_accounts LIMIT 1" in norm:
            return self.accounts[:1]
        if "INSERT INTO auth_sessions" in norm:
            self.sessions.append(
                {
                    "id": params[0],
                    "account_id": params[1],
                    "user_id": params[2],
                    "token_hash": params[3],
                    "role": params[4],
                    "expires_at": params[5],
                    "revoked": False,
                }
            )
            return []
        if "UPDATE auth_sessions SET revoked = TRUE WHERE token_hash = %s" in norm:
            for s in self.sessions:
                if s["token_hash"] == params[0]:
                    s["revoked"] = True
            return []
        if "FROM auth_sessions s JOIN auth_accounts a" in norm:
            th = params[0]
            out = []
            for s in self.sessions:
                if s["token_hash"] == th:
                    acc = next(a for a in self.accounts if a["id"] == s["account_id"])
                    out.append(
                        {
                            "user_id": s["user_id"],
                            "role": s["role"],
                            "expires_at": s["expires_at"],
                            "revoked": s["revoked"],
                            "email": acc["email"],
                            "display_name": acc["display_name"],
                        }
                    )
            return out
        return []

    async def fetch_one(self, query: str, params=()):
        rows = self._dispatch(query, params)
        return rows[0] if rows else None

    async def execute(self, query: str, params=()):
        self._dispatch(query, params)
        return 1


class PythonBackendTests(unittest.TestCase):
    def test_all_python_modules_compile(self) -> None:
        ok = compileall.compile_dir(str(ROOT / "app"), quiet=1)
        self.assertTrue(ok)

    def test_postgres_schema_contains_pgvector_tsvector_and_singleton_lock(self) -> None:
        sql = (ROOT / "app" / "db" / "001_postgres_pgvector.sql").read_text(encoding="utf-8")
        self.assertIn("CREATE EXTENSION IF NOT EXISTS vector;", sql)
        self.assertIn("singleton_lock INTEGER NOT NULL UNIQUE DEFAULT 1 CHECK (singleton_lock = 1)", sql)
        self.assertIn("vector_vec vector(768)", sql)
        self.assertIn("search_tsv tsvector GENERATED ALWAYS AS", sql)
        self.assertIn("TIMESTAMPTZ", sql)

    def test_scrypt_password_hashing_and_timing_safe_verification(self) -> None:
        h = hash_password("StrongBrainPass!99")
        self.assertTrue(verify_password("StrongBrainPass!99", h))
        self.assertFalse(verify_password("WrongPassword!99", h))
        self.assertFalse(verify_password("StrongBrainPass!99", "malformed"))

    def test_single_user_signup_signin_duplicate_block_and_signout(self) -> None:
        async def run() -> None:
            db = _InMemoryPostgresStub()
            auth = SingleUserAuthService(db)
            self.assertFalse(await auth.has_account())

            signup = await auth.sign_up_single_user(
                email="architect@javar.ai",
                display_name="Javar Owner",
                password="SecretPassword123",
            )
            self.assertTrue(signup["token"].startswith("jvb_usr_"))
            self.assertTrue(await auth.has_account())

            # Second user signup MUST fail in single-user mode
            with self.assertRaises(PermissionError):
                await auth.sign_up_single_user(
                    email="second@javar.ai",
                    display_name="Second User",
                    password="SecretPassword123",
                )

            # Wrong password fails
            with self.assertRaises(PermissionError):
                await auth.sign_in_single_user(email="architect@javar.ai", password="WrongPassword")

            # Valid signin succeeds and authenticates token
            signin = await auth.sign_in_single_user(
                email="architect@javar.ai", password="SecretPassword123"
            )
            ctx = await auth.authenticate_token(signin["token"])
            self.assertIsNotNone(ctx)
            self.assertEqual(ctx.email, "architect@javar.ai")

            # Signout revokes token
            await auth.sign_out_token(signin["token"])
            self.assertIsNone(await auth.authenticate_token(signin["token"]))
            self.assertEqual(len(sha256_hex("abc")), 64)

        asyncio.run(run())

    def test_object_storage_dedup_quarantine_and_path_confinement(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            storage = LocalObjectStorage(base / "obj", base / "quarantine", 1024 * 1024)

            ok, reason = storage.validate_upload("evil.svg", "image/svg+xml", b"<svg><script>alert(1)</script></svg>")
            self.assertFalse(ok)
            self.assertIn("Quarantined", reason or "")

            q_key = storage.quarantine("evil.svg", b"<svg><script>alert(1)</script></svg>")
            self.assertTrue((base / "quarantine" / q_key).exists())

            first = storage.put_bytes(b"hello brain")
            second = storage.put_bytes(b"hello brain")
            self.assertFalse(first.deduplicated)
            self.assertTrue(second.deduplicated)
            self.assertEqual(storage.get_bytes(first.object_key), b"hello brain")

            with self.assertRaises(PermissionError):
                storage.get_bytes("../../etc/passwd")

    def test_stm_cache_pin_and_promotion(self) -> None:
        stm = ShortTermMemoryCache(max_entries=10, default_ttl_seconds=1)
        stm.put(
            ShortTermEntry(
                key="STM_1",
                user_id="USER_001",
                supplier_module="VOICE",
                title="Pinned Fact",
                content="Keep me",
                content_type="text",
                importance=0.95,
                pinned=True,
                ttl_seconds=0,
            )
        )
        candidates = stm.promotion_candidates()
        self.assertEqual(len(candidates), 1)
        self.assertEqual(candidates[0].key, "STM_1")


if __name__ == "__main__":
    unittest.main()
