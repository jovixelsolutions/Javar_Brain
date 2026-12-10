from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any


EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")


@dataclass(frozen=True)
class AuthContext:
    client_id: str
    module_type: str
    role: str
    scopes: list[str]
    principal_user_id: str
    email: str | None = None
    display_name: str | None = None


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=16384,
        r=8,
        p=1,
        dklen=64,
    )
    return f"{salt.hex()}:{derived.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    parts = stored_hash.split(":")
    if len(parts) != 2:
        return False
    salt_hex, expected_hex = parts
    try:
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(expected_hex)
    except ValueError:
        return False
    actual = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=16384,
        r=8,
        p=1,
        dklen=64,
    )
    if len(actual) != len(expected):
        return False
    return hmac.compare_digest(actual, expected)


def sha256_hex(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


class SingleUserAuthService:
    """Enforces single-user Sign Up & Sign In plus module API key authentication on PostgreSQL."""

    def __init__(self, db: Any) -> None:
        self.db = db

    async def has_account(self) -> bool:
        row = await self.db.fetch_one("SELECT COUNT(*)::int AS cnt FROM auth_accounts")
        return bool(row and row["cnt"] > 0)

    async def get_single_account_summary(self) -> dict[str, Any] | None:
        return await self.db.fetch_one(
            "SELECT id, user_id, email, display_name, role, created_at FROM auth_accounts LIMIT 1"
        )

    async def sign_up_single_user(
        self, *, email: str, display_name: str, password: str
    ) -> dict[str, Any]:
        normalized_email = email.strip().lower()
        clean_name = display_name.strip()

        if not EMAIL_RE.match(normalized_email):
            raise ValueError("A valid email address is required.")
        if len(clean_name) < 2:
            raise ValueError("Display name must be at least 2 characters.")
        if len(password) < 8:
            raise ValueError("Password must be at least 8 characters long.")

        account_id = f"ACC_{secrets.token_hex(6).upper()}"
        user_id = "USER_001"
        pw_hash = hash_password(password)

        async with self.db.connection() as conn:
            async with conn.transaction():
                existing = await (
                    await conn.execute("SELECT COUNT(*)::int AS cnt FROM auth_accounts")
                ).fetchone()
                if existing and existing["cnt"] > 0:
                    raise PermissionError(
                        "Single-user mode: an account is already registered. Please sign in."
                    )

                await conn.execute(
                    """
                    INSERT INTO users (id, display_name, role, organization_id, quota_bytes, used_bytes, retention_policy, preferences_json)
                    VALUES (%s, %s, 'admin', 'ORG_JAVAR', 1073741824, 0, 'indefinite', '{}'::jsonb)
                    ON CONFLICT (id) DO UPDATE
                    SET display_name = EXCLUDED.display_name, role = 'admin', updated_at = NOW()
                    """,
                    (user_id, clean_name),
                )

                await conn.execute(
                    """
                    INSERT INTO auth_accounts (id, singleton_lock, user_id, email, display_name, password_hash, role)
                    VALUES (%s, 1, %s, %s, %s, %s, 'admin')
                    """,
                    (account_id, user_id, normalized_email, clean_name, pw_hash),
                )

        session = await self._issue_session(account_id, user_id, "admin")
        return {
            **session,
            "user": {
                "id": account_id,
                "user_id": user_id,
                "email": normalized_email,
                "display_name": clean_name,
                "role": "admin",
            },
        }

    async def sign_in_single_user(self, *, email: str, password: str) -> dict[str, Any]:
        normalized_email = email.strip().lower()
        if not normalized_email or not password:
            raise ValueError("Email and password are required.")

        row = await self.db.fetch_one(
            """
            SELECT id, user_id, email, display_name, password_hash, role, created_at
            FROM auth_accounts
            WHERE email = %s
            """,
            (normalized_email,),
        )
        if not row or not verify_password(password, row["password_hash"]):
            raise PermissionError("Invalid email or password.")

        session = await self._issue_session(row["id"], row["user_id"], row["role"])
        return {
            **session,
            "user": {
                "id": row["id"],
                "user_id": row["user_id"],
                "email": row["email"],
                "display_name": row["display_name"],
                "role": row["role"],
                "created_at": str(row["created_at"]),
            },
        }

    async def _issue_session(self, account_id: str, user_id: str, role: str) -> dict[str, str]:
        token = f"jvb_usr_{secrets.token_hex(24)}"
        token_hash = sha256_hex(token)
        session_id = f"SES_{secrets.token_hex(6).upper()}"
        expires_at = datetime.now(timezone.utc) + timedelta(hours=24)

        await self.db.execute(
            """
            INSERT INTO auth_sessions (id, account_id, user_id, token_hash, role, expires_at, revoked)
            VALUES (%s, %s, %s, %s, %s, %s, FALSE)
            """,
            (session_id, account_id, user_id, token_hash, role, expires_at),
        )
        return {"token": token, "expires_at": expires_at.isoformat()}

    async def sign_out_token(self, raw_token: str) -> None:
        if not raw_token:
            return
        await self.db.execute(
            "UPDATE auth_sessions SET revoked = TRUE WHERE token_hash = %s",
            (sha256_hex(raw_token),),
        )

    async def create_api_key(
        self, *, name: str, module_type: str, role: str = "module", scopes: list[str] | None = None
    ) -> dict[str, Any]:
        client_id = f"CLI_{secrets.token_hex(6).upper()}"
        api_key = f"jvb_{secrets.token_hex(20)}"
        key_hash = sha256_hex(api_key)
        effective_scopes = scopes or ["read", "write", "consolidate"]

        await self.db.execute(
            """
            INSERT INTO api_clients (id, name, module_type, key_prefix, key_hash, role, scopes_json, allowed_users_json, active)
            VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, '["*"]'::jsonb, TRUE)
            """,
            (
                client_id,
                name,
                module_type,
                api_key[:12],
                key_hash,
                role,
                json.dumps(effective_scopes),
            ),
        )
        return {
            "id": client_id,
            "key_prefix": api_key[:12],
            "api_key": api_key,
            "module_type": module_type,
            "role": role,
        }

    async def authenticate_token(
        self, raw_token: str, requested_user_id: str | None = None
    ) -> AuthContext | None:
        if not raw_token:
            return None

        token_hash = sha256_hex(raw_token)
        if raw_token.startswith("jvb_usr_"):
            sess = await self.db.fetch_one(
                """
                SELECT s.user_id, s.role, s.expires_at, s.revoked, a.email, a.display_name
                FROM auth_sessions s
                JOIN auth_accounts a ON a.id = s.account_id
                WHERE s.token_hash = %s
                """,
                (token_hash,),
            )
            if not sess or sess["revoked"]:
                return None
            expires_at = sess["expires_at"]
            if isinstance(expires_at, str):
                expires_dt = datetime.fromisoformat(expires_at.replace("Z", "+00:00"))
            else:
                expires_dt = expires_at
            if expires_dt < datetime.now(timezone.utc):
                return None
            return AuthContext(
                client_id="CLI_ADMIN",
                module_type="JAVAR_UI",
                role=sess["role"],
                scopes=["read", "write", "consolidate", "admin"],
                principal_user_id=requested_user_id or sess["user_id"],
                email=sess["email"],
                display_name=sess["display_name"],
            )

        client = await self.db.fetch_one(
            """
            SELECT id, module_type, role, scopes_json, active
            FROM api_clients
            WHERE key_hash = %s
            """,
            (token_hash,),
        )
        if not client or not client["active"]:
            return None

        await self.db.execute(
            "UPDATE api_clients SET last_used_at = NOW() WHERE id = %s",
            (client["id"],),
        )
        scopes = client["scopes_json"] if isinstance(client["scopes_json"], list) else ["read"]
        return AuthContext(
            client_id=client["id"],
            module_type=client["module_type"],
            role=client["role"],
            scopes=scopes,
            principal_user_id=requested_user_id or "USER_001",
        )
