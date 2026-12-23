import json
import sys
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .api.routes import router
from .db import SessionLocal, init_db
from .errors import AppError
from .ingest.seed import seed
from .mcp.server import CURRENT_USER_ID, mcp
from .services.auth import user_from_token

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from agent.api import cors_origins, router as agent_router  # noqa: E402


class MCPAuthMiddleware:
    """Validates the bearer token on /mcp and sets the user id in a ContextVar."""

    def __init__(self, inner):
        self.inner = inner

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.inner(scope, receive, send)
        headers = {k.lower(): v for k, v in scope.get("headers", [])}
        raw = headers.get(b"authorization", b"").decode("latin-1")
        error = None
        uid = None
        db = SessionLocal()
        try:
            if not raw:
                error = ("AUTH_REQUIRED", "Authorization header required")
            else:
                parts = raw.split(" ", 1)
                if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1].strip():
                    error = ("AUTH_INVALID", "Use Authorization: Bearer <token>")
                else:
                    try:
                        user = user_from_token(db, parts[1].strip())
                        uid = user.id
                    except AppError as e:
                        error = (e.code, e.message)
        finally:
            db.close()
        if error:
            body = json.dumps({"error": {"code": error[0], "message": error[1],
                                         "hint": "Get a token via POST /api/eval/token"}}).encode()
            await send({"type": "http.response.start", "status": 401,
                        "headers": [(b"content-type", b"application/json"),
                                    (b"www-authenticate", b"Bearer")]})
            await send({"type": "http.response.body", "body": body})
            return
        token = CURRENT_USER_ID.set(uid)
        try:
            await self.inner(scope, receive, send)
        finally:
            CURRENT_USER_ID.reset(token)


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    db = SessionLocal()
    try:
        from .models import Restaurant
        if db.query(Restaurant).count() == 0:
            seed(db)
    finally:
        db.close()
    async with mcp.session_manager.run():
        yield


app = FastAPI(title="Twiggy Commerce API", version="1.0.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=cors_origins(), allow_methods=["*"], allow_headers=["*"])
app.include_router(router)
app.include_router(agent_router)


@app.exception_handler(AppError)
async def app_error_handler(request: Request, exc: AppError):
    return JSONResponse({"error": exc.to_dict()}, status_code=exc.http_status)


mcp_app = mcp.streamable_http_app()
app.mount("/", MCPAuthMiddleware(mcp_app))
