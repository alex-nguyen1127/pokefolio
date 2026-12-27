"""Test-only ASGI harness. Never import outside the disposable E2E runner."""
import json
import os
from pathlib import Path
import time

from starlette.responses import JSONResponse

_directory = Path(os.environ["POKEFOLIO_E2E_RUN_DIR"]).resolve()
_database = Path(os.environ["POKEFOLIO_PROXY_TEST_DATABASE"]).resolve()
if (not _directory.name.startswith("pokefolio-proxy-e2e-") or _database != _directory / "e2e.sqlite"
        or os.environ.get("DATABASE_URL") != "" or os.environ.get("POKEFOLIO_TEST_DATABASE_URL") != ""):
    raise RuntimeError("E2E database isolation required")

# This existing fixture refuses preexisting databases and forbids PostgreSQL use.
from tests.proxy_backend import app as backend, engine
from app.core.rate_limit import AuthRateLimiter
from app.cards import registry
from e2e_cards import SyntheticProvider
from e2e_sealed import load_sealed

# Card pages use synthetic data; proxy_backend already refuses provider traffic.
registry.PROVIDERS["e2e"] = ("Synthetic Cards", lambda gateway: SyntheticProvider())
os.environ["CARD_API_PROVIDER"] = "e2e"
os.environ["CARD_API_PAGE_SIZE"] = "24"
# Sealed pages read saved data only; the daily download stays off.
os.environ["SEALED_API_PROVIDER"] = "e2e"
load_sealed(engine)

# Match PostgreSQL timestamptz serialization in SQLite test data at insertion,
# before real registration refresh/serialization. No auth response is fabricated.
with engine.begin() as connection:
    connection.exec_driver_sql("""CREATE TRIGGER e2e_user_utc AFTER INSERT ON users
        WHEN instr(NEW.created_at, '+') = 0 AND instr(NEW.created_at, 'Z') = 0
        BEGIN UPDATE users SET created_at = created_at || '+00:00' WHERE id = NEW.id; END""")

_version = None
_control = {}


async def app(scope, receive, send):
    global _version, _control
    if scope["type"] == "http":
        try:
            _control = json.loads((_directory / "control.json").read_text())
        except (OSError, ValueError):
            await JSONResponse({"detail": "Test service unavailable"}, status_code=503)(scope, receive, send)
            return
        if _version != _control.get("version"):
            _version = _control.get("version")
            # Real quotas/algorithm remain intact; only isolate each test's state.
            backend.state.auth_rate_limiter = AuthRateLimiter(
                clock=lambda: time.monotonic() + float(_control.get("clockOffset", 0)))
        path = scope["path"]
        if ((path == "/auth/me" and _control.get("sessionUnavailable")) or
                (path == "/auth/login" and _control.get("loginUnavailable")) or
                (path == "/auth/logout" and _control.get("logoutUnavailable"))):
            await JSONResponse({"detail": "Service unavailable"}, status_code=503,
                               headers={"Cache-Control": "no-store"})(scope, receive, send)
            return

    async def marked(message):
        if scope["type"] == "http" and scope["path"] == "/health" and message["type"] == "http.response.start":
            message = {**message, "headers": [*message.get("headers", []),
                (b"x-pokefolio-e2e-run", os.environ["POKEFOLIO_E2E_RUN_ID"].encode("ascii"))]}
        await send(message)
    await backend(scope, receive, marked)
