"""Own disposable E2E services, browser subprocess and all temporary resources."""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import signal
import secrets
import time
import socket
import sqlite3
import subprocess
import sys
import tempfile

import httpx

sys.dont_write_bytecode = True
from test_api_proxy import ROOT, check, preserve_next_config, server


@contextmanager
def reserved_ports():
    # Hold both reservations together to prevent accidentally choosing one twice.
    with socket.socket() as frontend, socket.socket() as backend:
        frontend.bind(("127.0.0.1", 0))
        backend.bind(("127.0.0.1", 0))
        yield frontend.getsockname()[1], backend.getsockname()[1]


def wait_owned(url, process, run_id):
    """A different process winning a port race must never be accepted as ready."""
    deadline = time.monotonic() + 50
    with httpx.Client(trust_env=False, timeout=1) as client:
        while time.monotonic() < deadline:
            check(process.poll() is None, "Owned E2E service exited before readiness")
            try:
                response = client.get(url)
                if response.status_code == 200 and response.headers.get("x-pokefolio-e2e-run") == run_id:
                    check(process.poll() is None, "Owned E2E service exited during readiness")
                    return
            except httpx.HTTPError:
                pass
            time.sleep(0.1)
    raise AssertionError("Owned E2E service did not become ready within 50 seconds")


def run_bounded(command, environment, timeout, label):
    # Subprocess logs can include DOM snapshots/credentials in future tests.
    # Keep them private, classify failures, then delete; never dump raw logs.
    with tempfile.TemporaryFile() as log:
        process = subprocess.Popen(command, cwd=ROOT, env=environment, stdout=log, stderr=log, start_new_session=True)
        try:
            code = process.wait(timeout=timeout)
        except BaseException:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGTERM)
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait(timeout=5)
            raise
        log.seek(0)
        output = log.read().decode("utf8", errors="replace")
        if label == "Playwright":
            # Only our reporter's fixed-status/stage lines are safe to publish.
            for line in output.splitlines():
                if line.startswith(("E2E passed:", "E2E failed:", "E2E timedOut:", "E2E skipped:", "E2E diagnostic:", "E2E stage:", "E2E run:", "E2E runner error", "E2E summary:", "E2E observation:")):
                    print(line, flush=True)
        if code:
            if "Operation not permitted" in output or "os error 1" in output:
                print(f"BLOCKED: {label}: Operation not permitted (OS/sandbox process or port permissions)")
            elif "Failed to fetch" in output and "font" in output:
                print(f"BLOCKED: {label}: existing next/font Google font download failed")
            raise AssertionError(f"{label} exited with status {code}; raw logs discarded")


def interrupted(_number, _frame):
    raise KeyboardInterrupt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--production", action="store_true", help="build and test isolated production Next instead of next dev")
    parser.add_argument("--grep", help="Run matching static scenario names")
    arguments = parser.parse_args()
    signal.signal(signal.SIGTERM, interrupted)
    with reserved_ports() as ports:
        frontend_port, backend_port = ports
    origin = f"http://127.0.0.1:{frontend_port}"
    (ROOT / ".next").mkdir(exist_ok=True)
    with preserve_next_config(), tempfile.TemporaryDirectory(prefix="pokefolio-proxy-e2e-") as temporary, \
         tempfile.TemporaryDirectory(prefix="e2e-", dir=ROOT / ".next") as dist:
        directory = Path(temporary).resolve()
        run_id = secrets.token_hex(16)  # Public ownership marker, not an auth token.
        database = directory / "e2e.sqlite"
        (directory / "control.json").write_text(json.dumps({"version": "initial", "clockOffset": 0}))
        check(not database.exists(), "E2E requires a new disposable database")
        environment = os.environ | {
            "DATABASE_URL": "", "POKEFOLIO_TEST_DATABASE_URL": "",
            "POKEFOLIO_PROXY_TEST_DATABASE": str(database),
            "POKEFOLIO_TRUSTED_ORIGINS": origin, "POKEFOLIO_ENV": "development",
            "POKEFOLIO_SESSION_COOKIE_SECURE": "false",
            "POKEFOLIO_BACKEND_ORIGIN": f"http://127.0.0.1:{backend_port}",
            "POKEFOLIO_NEXT_DIST_DIR": str(Path(dist).relative_to(ROOT)),
            "POKEFOLIO_E2E_RUN_DIR": str(directory),
            "POKEFOLIO_E2E_RUN_ID": run_id, "PYTHONPATH": str(ROOT / "scripts"),
            "NEXT_TELEMETRY_DISABLED": "1", "PYTHONDONTWRITEBYTECODE": "1",
            # Synthetic image host; the browser tests answer it without any network.
            "NEXT_PUBLIC_CARD_IMAGE_HOST": "images.example.test",
            "PLAYWRIGHT_NO_COPY_PROMPT": "1",
        }
        # Prevent inherited debug/reporting options from enabling sensitive artifacts.
        for name in ("DEBUG", "PWDEBUG", "PW_TEST_HTML_REPORT_OPEN", "PLAYWRIGHT_HTML_REPORT", "PLAYWRIGHT_JSON_OUTPUT_FILE", "PLAYWRIGHT_JUNIT_OUTPUT_FILE", "PW_TEST_REUSE_CONTEXT", "PW_TEST_CONNECT_WS_ENDPOINT", "PW_TEST_CONNECT_HEADERS", "PW_TEST_CONNECT_EXPOSE_NETWORK"):
            environment.pop(name, None)
        (directory / "manifest.json").write_text(json.dumps({"origin": origin}))
        (directory / "manifest.json").chmod(0o600)
        cli = ROOT / "node_modules/@playwright/test/cli.js"
        check(cli.exists(), "Install frontend dependencies with npm ci first")
        print("E2E mode: " + ("production build/start" if arguments.production else "development server"), flush=True)
        if arguments.production:
            run_bounded(["node", "node_modules/next/dist/bin/next", "build"], environment, 180, "Production build")
        frontend_command = ["node", "node_modules/next/dist/bin/next", "start" if arguments.production else "dev",
                            "--hostname", "127.0.0.1", "--port", str(frontend_port)]
        backend_command = [sys.executable, "-m", "uvicorn", "e2e_backend:app", "--host", "127.0.0.1",
                           "--port", str(backend_port), "--no-proxy-headers", "--no-access-log", "--log-level", "warning"]
        with server(backend_command, ROOT / "backend", environment) as backend:
            wait_owned(f"http://127.0.0.1:{backend_port}/health", backend, run_id)
            # Read-only check: never create a fallback database if startup failed.
            check(database.is_file(), "Isolated backend did not create the E2E database")
            with sqlite3.connect(f"file:{database}?mode=ro", uri=True) as connection:
                tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                check({"users", "sessions"}.issubset(tables), "Isolated database schema is incomplete")
            with server(frontend_command, ROOT, environment) as frontend:
                wait_owned(origin + "/api/health", frontend, run_id)
                run_bounded(["node", str(cli), "test"] + (["--grep", arguments.grep] if arguments.grep else []), environment, 900, "Playwright")
    print("PASS: E2E browser run complete; owned services, database and artifacts removed")


if __name__ == "__main__":
    try:
        main()
    except (AssertionError, OSError, subprocess.TimeoutExpired, sqlite3.Error) as error:
        message = str(error) if isinstance(error, AssertionError) else (f"PermissionError: {os.strerror(error.errno or 1)} (errno {error.errno or 1})" if isinstance(error, PermissionError) else type(error).__name__)
        print(f"FAIL: {message}", file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        print("E2E interrupted; owned resources cleaned up", file=sys.stderr)
        sys.exit(130)
