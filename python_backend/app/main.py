from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Query, Request, UploadFile, WebSocket, WebSocketDisconnect
from pydantic import BaseModel

from app.auth.security import AuthContext
from app.config import load_settings
from app.services.brain_service import PostgresBrainService


settings = load_settings()
brain = PostgresBrainService(settings)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await brain.startup()
    try:
        yield
    finally:
        await brain.shutdown()


app = FastAPI(
    title="Javar AI Brain API (Python + PostgreSQL)",
    version="1.0.0",
    lifespan=lifespan,
)


class SignUpRequest(BaseModel):
    email: str
    display_name: str
    password: str


class SignInRequest(BaseModel):
    email: str
    password: str


def _extract_bearer(authorization: str | None, x_api_key: str | None, token: str | None = None) -> str:
    if authorization and authorization.startswith("Bearer "):
        return authorization[7:].strip()
    if x_api_key:
        return x_api_key.strip()
    if token:
        return token.strip()
    return ""


async def require_auth(
    authorization: str | None = Header(default=None),
    x_api_key: str | None = Header(default=None),
    x_user_id: str | None = Header(default=None),
    token: str | None = Query(default=None),
) -> AuthContext:
    raw = _extract_bearer(authorization, x_api_key, token)
    ctx = await brain.auth.authenticate_token(raw, x_user_id)
    if ctx is None:
        raise HTTPException(status_code=401, detail="Unauthorized: Sign in or provide a valid API key.")
    return ctx


@app.get("/api/v1/brain/health")
async def health() -> dict[str, Any]:
    return {
        "status": "HEALTHY",
        "service": "JAVAR_AI_BRAIN_PYTHON",
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "storage_adapter": "postgresql_16_pgvector",
        "extraction_ai_configured": brain.extraction.has_api_key(),
    }


@app.get("/api/v1/auth/status")
async def auth_status(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    has_acc = await brain.auth.has_account()
    raw = _extract_bearer(authorization, None)
    ctx = await brain.auth.authenticate_token(raw) if raw else None
    account = await brain.auth.get_single_account_summary() if ctx else None
    return {
        "has_account": has_acc,
        "authenticated": ctx is not None,
        "user": account,
    }


@app.post("/api/v1/auth/signup", status_code=201)
async def auth_signup(body: SignUpRequest) -> dict[str, Any]:
    try:
        res = await brain.auth.sign_up_single_user(
            email=body.email,
            display_name=body.display_name,
            password=body.password,
        )
        await brain.write_audit_log(
            res["user"]["user_id"], "user", "SINGLE_USER_SIGNUP", "auth_account", res["user"]["id"], {"email": res["user"]["email"]}
        )
        return {"status": "SUCCESS", **res}
    except PermissionError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/v1/auth/signin")
async def auth_signin(body: SignInRequest) -> dict[str, Any]:
    try:
        res = await brain.auth.sign_in_single_user(email=body.email, password=body.password)
        await brain.write_audit_log(
            res["user"]["user_id"], "user", "SINGLE_USER_SIGNIN", "auth_account", res["user"]["id"], {"email": res["user"]["email"]}
        )
        return {"status": "SUCCESS", **res}
    except (PermissionError, ValueError) as exc:
        raise HTTPException(status_code=401, detail=str(exc)) from exc


@app.post("/api/v1/auth/signout")
async def auth_signout(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    raw = _extract_bearer(authorization, None)
    await brain.auth.sign_out_token(raw)
    return {"status": "SUCCESS", "signed_out": True}


@app.get("/api/v1/auth/me")
async def auth_me(ctx: AuthContext = Depends(require_auth)) -> dict[str, Any]:
    account = await brain.auth.get_single_account_summary()
    return {"status": "SUCCESS", "user": account, "auth": ctx.__dict__}


@app.post("/api/v1/command")
async def run_command(request: Request, ctx: AuthContext = Depends(require_auth)) -> dict[str, Any]:
    envelope = await request.json()
    return await brain.execute_command(envelope, ctx.role)


@app.post("/api/v1/memory/store", status_code=201)
async def store_memory(request: Request, ctx: AuthContext = Depends(require_auth)) -> dict[str, Any]:
    body = await request.json()
    body.setdefault("user_id", ctx.principal_user_id)
    body.setdefault("supplier_module", ctx.module_type)
    res = await brain.ingest_text_or_event(body)
    return {"status": "SUCCESS", **res}


@app.post("/api/v1/memory/retrieve")
async def retrieve_memory(request: Request, ctx: AuthContext = Depends(require_auth)) -> dict[str, Any]:
    body = await request.json()
    body.setdefault("user_id", ctx.principal_user_id)
    res = await brain.retrieve(body, ctx.role)
    return {"status": "SUCCESS", **res}


@app.delete("/api/v1/memory/delete")
async def delete_memory(memory_id: str = Query(...), ctx: AuthContext = Depends(require_auth)) -> dict[str, Any]:
    res = await brain.delete_memory_verifiably(memory_id, ctx.module_type)
    return {"status": "SUCCESS", **res}


@app.post("/api/v1/memory/consolidate")
async def consolidate(ctx: AuthContext = Depends(require_auth)) -> dict[str, Any]:
    summary = await brain.run_consolidation("manual")
    return {"status": "SUCCESS", "summary": summary}


@app.post("/api/v1/media/upload", status_code=201)
async def upload_media(
    file: UploadFile = File(...),
    title: str | None = Form(default=None),
    description: str | None = Form(default=None),
    ctx: AuthContext = Depends(require_auth),
) -> dict[str, Any]:
    raw = await file.read()
    res = await brain.ingest_media(
        user_id=ctx.principal_user_id,
        supplier_module=ctx.module_type,
        source_system=ctx.module_type,
        filename=file.filename or "upload.bin",
        mime_type=file.content_type or "application/octet-stream",
        data=raw,
        title=title,
        description=description,
    )
    if res.get("quarantined"):
        raise HTTPException(status_code=422, detail=res)
    return {"status": "SUCCESS", **res}


@app.get("/api/v1/brain/status")
async def brain_status(_ctx: AuthContext = Depends(require_auth)) -> dict[str, Any]:
    total = await brain.db.fetch_one("SELECT COUNT(*)::int AS c FROM memories WHERE deleted_at IS NULL")
    links = await brain.db.fetch_one("SELECT COUNT(*)::int AS c FROM memory_links")
    entities = await brain.db.fetch_one("SELECT COUNT(*)::int AS c FROM entities")
    conflicts = await brain.db.fetch_one(
        "SELECT COUNT(*)::int AS c FROM conflict_records WHERE resolution_status = 'preserved_open'"
    )
    stm_metrics = brain.stm.metrics()
    return {
        "status": "SUCCESS",
        "overview": {
            "total_memories": total["c"] if total else 0,
            "stm_entries": stm_metrics["entry_count"],
            "stm_hit_rate": stm_metrics["hit_rate"],
            "ltm_records": total["c"] if total else 0,
            "associations": links["c"] if links else 0,
            "entities": entities["c"] if entities else 0,
            "open_conflicts": conflicts["c"] if conflicts else 0,
            "gemini_extraction_enabled": brain.extraction.has_api_key(),
        },
    }


@app.websocket("/ws/brain")
async def brain_websocket(ws: WebSocket, token: str = Query(default="")) -> None:
    ctx = await brain.auth.authenticate_token(token)
    if ctx is None:
        await ws.close(code=4001)
        return
    await ws.accept()
    await ws.send_json({"type": "brain:connected", "module": ctx.module_type, "role": ctx.role})
    try:
        while True:
            envelope = await ws.receive_json()
            result = await brain.execute_command(envelope, ctx.role)
            await ws.send_json({"type": "command:response", **result})
    except WebSocketDisconnect:
        return
