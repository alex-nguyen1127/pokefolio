"""Live Next/FastAPI tests; isolated SQLite only, no browser hydration coverage.

A temporary ASGI wrapper counts /auth/me requests and injects service failures.
Production app/backend files are never modified. SQLite timestamps are seeded
with UTC offsets to mirror PostgreSQL timestamptz, as in the live login test.
"""
from datetime import datetime, timezone
from hashlib import sha256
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
from test_login_page import Page


def main():
    frontend_port, backend_port = unused_port(), unused_port()
    origin = f"http://127.0.0.1:{frontend_port}"
    (ROOT / ".next").mkdir(exist_ok=True)
    with preserve_next_config(), tempfile.TemporaryDirectory(prefix="pokefolio-proxy-") as temporary, \
         tempfile.TemporaryDirectory(prefix="dashboard-test-", dir=ROOT / ".next") as dist:
        test_directory = Path(temporary)
        database = test_directory / "dashboard.sqlite"
        counter = test_directory / "reads.txt"
        unavailable = test_directory / "unavailable"
        # Instrument test-only transport, never cookies or raw request/response data.
        (test_directory / "dashboard_backend.py").write_text('''
import os
from pathlib import Path
from starlette.responses import JSONResponse
from tests.proxy_backend import app as backend
async def app(scope, receive, send):
    if scope["type"] == "http" and scope["path"] == "/auth/me":
        with Path(os.environ["DASHBOARD_TEST_COUNTER"]).open("a") as counter:
            counter.write("1\\n")
        if Path(os.environ["DASHBOARD_TEST_UNAVAILABLE"]).exists():
            await JSONResponse({"detail": "Service unavailable"}, status_code=503)(scope, receive, send)
            return
    await backend(scope, receive, send)
''')
        environment = os.environ | {
            "DATABASE_URL": "", "POKEFOLIO_TEST_DATABASE_URL": "", "POKEFOLIO_TRUSTED_ORIGINS": origin,
            "POKEFOLIO_BACKEND_ORIGIN": f"http://127.0.0.1:{backend_port}",
            "POKEFOLIO_NEXT_DIST_DIR": str(Path(dist).relative_to(ROOT)),
            "POKEFOLIO_PROXY_TEST_DATABASE": str(database), "POKEFOLIO_ENV": "development",
            "POKEFOLIO_SESSION_COOKIE_SECURE": "false", "NEXT_TELEMETRY_DISABLED": "1",
            "PYTHONPATH": str(test_directory), "DASHBOARD_TEST_COUNTER": str(counter),
            "DASHBOARD_TEST_UNAVAILABLE": str(unavailable),
        }
        backend_command = [sys.executable, "-m", "uvicorn", "dashboard_backend:app", "--host", "127.0.0.1",
                           "--port", str(backend_port), "--no-proxy-headers", "--no-access-log", "--log-level", "warning"]
        frontend_command = ["node", "node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", str(frontend_port)]
        def reads():
            return len(counter.read_text().splitlines()) if counter.exists() else 0

        with server(backend_command, ROOT / "backend", environment) as backend, server(frontend_command, ROOT, environment) as frontend:
            wait_ready(f"http://127.0.0.1:{backend_port}/health", backend)
            wait_ready(origin + "/api/health", frontend)
            options = dict(base_url=origin, trust_env=False, timeout=60, follow_redirects=False,
                           headers={"Origin": origin, "Sec-Fetch-Site": "same-origin"})
            with httpx.Client(**options) as first, httpx.Client(**options) as second, httpx.Client(**options) as anonymous:
                identities = []
                for client in (first, second):
                    credentials = {"email": f"dashboard-{secrets.token_hex(6)}@example.com", "password": secrets.token_urlsafe(24)}
                    check(client.get("/register").status_code == 200, "Registration page unavailable")
                    registration = client.post("/api/auth/register", json=credentials)
                    check(registration.status_code == 201, "Isolated registration failed")
                    with sqlite3.connect(database) as connection:
                        connection.execute("UPDATE users SET created_at = ? WHERE id = ?", (
                            datetime.now(timezone.utc).isoformat(), registration.json()["id"].replace("-", "")))
                    check(client.get("/login?registered=1").status_code == 200, "Login page unavailable")
                    check(client.post("/api/auth/login", json=credentials).status_code == 200, "Isolated login failed")
                    identities.append(credentials)

                def assert_private_absent(response):
                    check(all(item["email"] not in response.text for item in identities), "Private identity leaked into anonymous/error HTML or RSC")
                    check("Your portfolio starts here" not in response.text, "Protected dashboard content leaked")

                def dashboard_response(client, headers=None):
                    response = client.get("/dashboard", headers=headers or {})
                    # Next normalizes raw RSC probes to its internal _rsc URL.
                    # Follow only this same-route normalization, never auth redirects.
                    location = response.headers.get("location", "")
                    if response.status_code == 307 and location.startswith("/dashboard?") and "_rsc" in location:
                        response = client.get(location, headers=headers or {})
                    return response

                def expect_login(client, rsc=False):
                    response = dashboard_response(client, {"RSC": "1"} if rsc else {})
                    assert_private_absent(response)
                    expected = "/login?next=%2Fdashboard"
                    page = Page(response.text)
                    check(response.headers.get("location") == expected or any(
                        entry in {f"0;url={expected}", f"1;url={expected}"} for entry in page.refreshes) or
                        (rsc and expected in response.text), f"Unauthenticated redirect mismatch: RSC={rsc}, status={response.status_code}, refresh={page.refreshes}, location={response.headers.get('location')}")

                before = reads()
                expect_login(anonymous)
                check(reads() == before, "Missing cookie unnecessarily contacted backend")
                expect_login(anonymous, rsc=True)
                anonymous.cookies.set("pokefolio_session", "invalid-test-token")
                expect_login(anonymous)
                expect_login(anonymous, rsc=True)

                # Warm the route and verify that every subsequent render still
                # performs fresh validation; independent guards are not memoized.
                warm = first.get("/dashboard")
                check(identities[0]["email"] in warm.text and identities[1]["email"] not in warm.text,
                      "First authenticated dashboard render was not isolated")
                for client, own, other in [(first, 0, 1), (second, 1, 0), (first, 0, 1)]:
                    before = reads()
                    response = client.get("/dashboard")
                    check(response.status_code == 200, "Authenticated dashboard unavailable")
                    text = "".join(Page(response.text).text)
                    check(identities[own]["email"] in text and identities[other]["email"] not in response.text, "Cross-user dashboard content")
                    check("Welcome to your dashboard" in text and "Your portfolio starts here" in text, "Dashboard content missing")
                    check(reads() > before, "Dashboard reused a session result across requests")
                # Warm the route and verify that every subsequent render still
                # performs fresh validation; independent guards are not memoized.
                warm = first.get("/dashboard")
                check(identities[0]["email"] in warm.text and identities[1]["email"] not in warm.text,
                      "First authenticated dashboard render was not isolated")
                for client, own, other in [(first, 0, 1), (second, 1, 0)]:
                    response = dashboard_response(client, {"RSC": "1"})
                    check(identities[own]["email"] in response.text and identities[other]["email"] not in response.text, "Cross-user RSC content")

                # Exercise real logout, replay denial and independent sessions.
                with httpx.Client(**options) as independent:
                    check(independent.post("/api/auth/login", json=identities[0]).status_code == 200,
                          "Independent same-account login failed")
                    original_token = first.cookies.get("pokefolio_session")
                    check(first.post("/api/auth/logout").status_code == 204, "Confirmed logout failed")
                    expect_login(first)
                    anonymous.cookies.set("pokefolio_session", original_token)
                    expect_login(anonymous)
                    expect_login(anonymous, rsc=True)
                    check(identities[0]["email"] in independent.get("/dashboard").text,
                          "Logout revoked an independent session for the same user")
                    check(identities[1]["email"] in second.get("/dashboard").text,
                          "Logout affected another user")
                    landing = first.get("/")
                    check('href="/login"' in landing.text and 'href="/register"' in landing.text,
                          "Anonymous landing auth links missing")
                    assert_private_absent(landing)
                    landing = independent.get("/")
                    check('href="/dashboard"' in landing.text and 'href="/login"' not in landing.text,
                          "Authenticated landing navigation incorrect")
                    check(all(item["email"] not in landing.text for item in identities),
                          "Public landing exposed private identity")
                check(first.post("/api/auth/login", json=identities[0]).status_code == 200,
                      "Post-logout login failed")

                for client, column, value in [(first, "expires_at", "2000-01-01 00:00:00"),
                                              (second, "revoked_at", datetime.now(timezone.utc).isoformat())]:
                    digest = sha256(client.cookies.get("pokefolio_session").encode()).hexdigest()
                    with sqlite3.connect(database) as connection:
                        connection.execute(f"UPDATE sessions SET {column} = ? WHERE token_hash = ?", (value, digest))
                    expect_login(client)
                    expect_login(client, rsc=True)

                check(first.post("/api/auth/login", json=identities[0]).status_code == 200, "Retry fixture login failed")
                unavailable.touch()
                landing = first.get("/")
                check("does not mean you have been signed out" in "".join(Page(landing.text).text),
                      "Landing outage was presented as signed out")
                check('href="/login"' not in landing.text and 'href="/dashboard"' not in landing.text,
                      "Landing outage claimed a confirmed authentication state")
                for headers in ({}, {"RSC": "1"}):
                    response = dashboard_response(first, headers)
                    assert_private_absent(response)
                    if headers.get("RSC"):
                        # Flight references the Client Component instead of
                        # including the text rendered by its browser function.
                        check("SessionError" in response.text, "RSC omitted service-error boundary")
                    else:
                        check("couldn’t verify your session" in "".join(Page(response.text).text), "Service failure treated as logout")
                    check(not Page(response.text).refreshes and "location" not in response.headers, "Outage redirected to login")
                unavailable.unlink()
                before = reads()
                response = first.get("/dashboard")
                check(identities[0]["email"] in response.text and reads() > before, "Retry failed to revalidate session")
                os.killpg(backend.pid, signal.SIGTERM)
                backend.wait(timeout=10)
                response = first.get("/dashboard")
                assert_private_absent(response)
                check("couldn’t verify your session" in response.text, "Network outage failed closed UI check")
    print("PASS: live protected dashboard, HTML/RSC privacy, user isolation, fresh validation, session expiry/revocation, outage/retry, landing navigation, logout/replay and independent sessions")


if __name__ == "__main__":
    try:
        main()
    except (AssertionError, httpx.HTTPError, OSError, sqlite3.Error) as error:
        message = str(error) if isinstance(error, AssertionError) else type(error).__name__
        print(f"FAIL: {message}", file=sys.stderr)
        sys.exit(1)
