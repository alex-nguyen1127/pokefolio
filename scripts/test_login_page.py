"""Live Next.js/FastAPI login-route checks; no browser or development database.

Uses the existing disposable backend fixture. Unlike test_login_form.mjs, these
checks exercise actual Next.js routing, request cookies, streaming and redirects.
They do not exercise browser hydration or client router navigation.
"""

from html.parser import HTMLParser
from datetime import datetime, timezone
import os
from pathlib import Path
import secrets
import signal
import sqlite3
import sys
import tempfile

import httpx

sys.dont_write_bytecode = True

from test_api_proxy import ROOT, check, preserve_next_config, server, unused_port, wait_ready


class Page(HTMLParser):
    def __init__(self, text):
        super().__init__()
        self.forms = 0
        self.refreshes = []
        self.text = []
        self.hidden = 0
        self.feed(text)

    def handle_starttag(self, tag, attributes):
        values = dict(attributes)
        if tag == "form":
            self.forms += 1
        if tag == "meta" and values.get("http-equiv", "").lower() == "refresh":
            self.refreshes.append(values.get("content", ""))
        if tag in {"script", "style"}:
            self.hidden += 1

    def handle_endtag(self, tag):
        if tag in {"script", "style"}:
            self.hidden = max(0, self.hidden - 1)

    def handle_data(self, text):
        if not self.hidden:
            self.text.append(text)


def main():
    frontend_port, backend_port = unused_port(), unused_port()
    origin = f"http://127.0.0.1:{frontend_port}"
    (ROOT / ".next").mkdir(exist_ok=True)
    with preserve_next_config(), tempfile.TemporaryDirectory(prefix="pokefolio-proxy-") as temporary, \
         tempfile.TemporaryDirectory(prefix="login-test-", dir=ROOT / ".next") as dist:
        environment = os.environ | {
            "DATABASE_URL": "", "POKEFOLIO_TEST_DATABASE_URL": "",
            "POKEFOLIO_TRUSTED_ORIGINS": origin,
            "POKEFOLIO_BACKEND_ORIGIN": f"http://127.0.0.1:{backend_port}",
            "POKEFOLIO_NEXT_DIST_DIR": str(Path(dist).relative_to(ROOT)),
            "POKEFOLIO_PROXY_TEST_DATABASE": str(Path(temporary) / "login.sqlite"),
            "POKEFOLIO_ENV": "development", "POKEFOLIO_SESSION_COOKIE_SECURE": "false",
            "NEXT_TELEMETRY_DISABLED": "1",
        }
        backend_command = [sys.executable, "-m", "uvicorn", "tests.proxy_backend:app", "--host", "127.0.0.1",
                           "--port", str(backend_port), "--no-proxy-headers", "--no-access-log", "--log-level", "warning"]
        frontend_command = ["node", "node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", str(frontend_port)]
        with server(backend_command, ROOT / "backend", environment) as backend, \
             server(frontend_command, ROOT, environment) as frontend:
            wait_ready(f"http://127.0.0.1:{backend_port}/health", backend)
            wait_ready(origin + "/api/health", frontend)
            with httpx.Client(base_url=origin, trust_env=False, timeout=60, follow_redirects=False,
                              headers={"Origin": origin, "Sec-Fetch-Site": "same-origin"}) as client:
                response = client.get("/login?registered=1")
                check(response.status_code == 200, "Live /login rendering failed; inspect local Next.js build restrictions")
                page = Page(response.text)
                check(page.forms == 1, "Login form missing from live server render")
                check("Account created. Sign in to continue." in "".join(page.text), "Registration indicator missing")
                response = client.get("/login?registered=0")
                check("Account created. Sign in to continue." not in "".join(Page(response.text).text), "Incorrect registration indicator")
                credentials = {"email": f"login-{secrets.token_hex(6)}@example.com", "password": secrets.token_urlsafe(24)}
                registration = client.post("/api/auth/register", json=credentials)
                check(registration.status_code == 201, "Fixture registration failed")
                # SQLite drops timezone offsets by default. Seed the test user's
                # timestamp to match PostgreSQL timestamptz serialization, so the
                # production User validator is exercised without weakening it.
                with sqlite3.connect(environment["POKEFOLIO_PROXY_TEST_DATABASE"]) as database:
                    database.execute("UPDATE users SET created_at = ? WHERE id = ?", (
                        datetime.now(timezone.utc).isoformat(), registration.json()["id"].replace("-", "")))
                check(client.post("/api/auth/login", json=credentials).status_code == 200, "Fixture login failed")
                for requested, expected in [("/dashboard/holdings?page=2", "/dashboard/holdings?page=2"),
                                            ("https://untrusted.example", "/dashboard")]:
                    response = client.get("/login", params={"next": requested})
                    page = Page(response.text)
                    redirected = response.headers.get("location") == expected or any(
                        entry in {f"0;url={expected}", f"1;url={expected}"} for entry in page.refreshes)
                    check(redirected, "Authenticated redirect was missing or unsafe")
                    check(page.forms == 0, "Authenticated server render exposed login form")
                os.killpg(backend.pid, signal.SIGTERM)
                backend.wait(timeout=10)
                response = client.get("/login")
                page = Page(response.text)
                check(page.forms == 0 and "couldn’t verify your session" in "".join(page.text), "Backend outage did not show verification error")
    print("PASS: live Next.js login render, query indicators, session redirects and outage handling")


if __name__ == "__main__":
    try:
        main()
    except (AssertionError, httpx.HTTPError, OSError) as error:
        # Never print response bodies, cookie values, credentials, or server logs.
        message = str(error) if isinstance(error, AssertionError) else type(error).__name__
        print(f"FAIL: {message}", file=sys.stderr)
        sys.exit(1)
