"""Checks for scripts/app_runner.py using stand-in servers and commands.

Run with backend/.venv/bin/python scripts/test_app_runner.py (or npm run test:runner).
No Docker, Alembic, database or real server is used, and only processes started
here are signalled. State lives in temporary directories.
"""

from contextlib import contextmanager
from dataclasses import asdict
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time

sys.dont_write_bytecode = True
import app_runner
from test_api_proxy import ROOT, check, unused_port

SECRET = "synthetic-secret-value"

# Arguments: port, mode, pid file. Every process records its PID for inspection.
STAND_IN = f"""
import http.server, os, subprocess, sys, time
port, mode, pids = int(sys.argv[1]), sys.argv[2], sys.argv[3]
print("{SECRET}", flush=True)
with open(pids, "a") as handle:
    handle.write(f"{{os.getpid()}}\\n")
if mode == "fail":
    sys.exit(1)
if mode == "hang":
    time.sleep(120)
if mode in ("parent", "orphan"):
    subprocess.Popen([sys.executable, "-B", __file__, str(port), "ok", pids])
    if mode == "parent":
        time.sleep(120)
    sys.exit(0)
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(503 if mode == "unhealthy" else 200)
        self.end_headers()
    def log_message(self, *arguments):
        pass
http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
"""

# Runs the real command-line entry point against a stand-in configuration, then exits.
DRIVER = ("import json, sys; sys.dont_write_bytecode = True; sys.path.insert(0, sys.argv[1]); "
          "import app_runner; config = app_runner.Config(**json.load(open(sys.argv[2]))); "
          "sys.exit(app_runner.main(sys.argv[3:], config))")


def python(code):
    return [sys.executable, "-B", "-c", code]


class Sandbox:
    def __init__(self, directory):
        self.directory = Path(directory)
        self.pids = self.directory / "pids"
        self.marker = self.directory / "db-up-ran"
        self.script = self.directory / "stand_in.py"
        self.script.write_text(STAND_IN)
        self.ports = {"backend": unused_port(), "frontend": unused_port()}
        while self.ports["frontend"] == self.ports["backend"]:
            self.ports["frontend"] = unused_port()
        rows = json.dumps([{"State": "running", "Health": "healthy"}])
        self.config = app_runner.Config(
            root=str(self.directory), state_dir=str(self.directory / "state"),
            prerequisites=[], programs=[], docker_check=python("pass"),
            db_up=python(f"open({str(self.marker)!r}, 'w').close()"),
            db_status=python(f"print({rows!r})"), alembic_cwd=str(self.directory),
            alembic_current=python("print('0004 (head)')"), alembic_heads=python("print('0004 (head)')"),
            services={name: self.service(name, "ok") for name in ("backend", "frontend")},
            link="http://localhost:3000", db_timeout=20, start_timeout=15, stop_timeout=3,
        )

    def service(self, name, mode):
        port = self.ports[name]
        return {"command": [sys.executable, "-B", str(self.script), str(port), mode, str(self.pids)],
                "cwd": str(self.directory), "env": {"STAND_IN_SECRET": SECRET}, "port": port,
                "urls": [f"http://127.0.0.1:{port}/"]}

    def command_line(self, name):
        path = self.directory / "config.json"
        path.write_text(json.dumps(asdict(self.config)))
        return [sys.executable, "-B", "-c", DRIVER, str(app_runner.SCRIPTS), str(path), name]

    def run(self, name):
        # Captured pipes reach end-of-file only if no server inherited them.
        result = subprocess.run(self.command_line(name), capture_output=True, text=True,
                                timeout=60, start_new_session=True)
        output = result.stdout + result.stderr
        check(SECRET not in output, f"{name} printed a secret or log content")
        return result.returncode, output

    def state(self):
        path = Path(self.config.state_dir) / "state.json"
        return json.loads(path.read_text()) if path.exists() else {}

    def recorded(self):
        return [int(line) for line in self.pids.read_text().split()] if self.pids.exists() else []

    def clean(self):
        return (not any(alive(pid) for pid in self.recorded())
                and not any(app_runner.port_in_use(port) for port in self.ports.values()))


def alive(pid):
    output = app_runner.ps("-o", "stat=", "-p", str(pid)).strip()
    return bool(output) and not output.startswith("Z")


def wait_for(condition, message, timeout=15):
    deadline = time.monotonic() + timeout
    while not condition():
        check(time.monotonic() < deadline, message)
        time.sleep(0.1)


@contextmanager
def sandbox():
    with tempfile.TemporaryDirectory(prefix="pokefolio-runner-") as directory:
        box = Sandbox(directory)
        try:
            yield box
        finally:
            # Only groups verified as started by this test's runner are signalled.
            for record in box.state().values():
                if app_runner.is_ours(record):
                    app_runner.stop_group(record["pid"], 3)


@contextmanager
def bystander():
    process = subprocess.Popen(python("import time; time.sleep(120)"), start_new_session=True)
    try:
        yield process
    finally:
        process.kill()
        process.wait(timeout=5)


def test_start_status_stop():
    with sandbox() as box:
        box.config.services["backend"] = box.service("backend", "parent")
        code, output = box.run("status")
        check(code == 0 and "backend: stopped" in output and "frontend: stopped" in output
              and "database: healthy" in output and "READY" not in output, "Wrong stopped status")
        code, output = box.run("start")
        check(code == 0 and output.rstrip().endswith("READY: http://localhost:3000"), "Start did not report ready")
        servers, state = box.recorded(), box.state()
        check(len(servers) == 3 and all(alive(pid) for pid in servers), "Servers did not outlive the start command")
        check(all(os.getsid(record["pid"]) == record["pid"] for record in state.values()), "Not in a new session")
        directory = Path(box.config.state_dir)
        check(stat.S_IMODE(directory.stat().st_mode) == 0o700, "State directory is not private")
        check(all(stat.S_IMODE(path.stat().st_mode) == 0o600 for path in directory.iterdir()), "State or log file is not private")
        print("PASS: start reports ready only when healthy; servers survive it; state and logs are private")

        code, output = box.run("status")
        check(code == 0 and "backend: running (healthy)" in output and "frontend: running (healthy)" in output
              and "READY" in output, "Wrong running status")
        code, output = box.run("start")
        check(code == 0 and "READY: http://localhost:3000" in output, "Second start failed")
        check(box.recorded() == servers and box.state() == state, "Second start created duplicates")
        print("PASS: status is correct when stopped and running; second start starts no duplicates")

        code, output = box.run("stop")
        check(code == 0 and "database was left running" in output, "Stop failed")
        check(box.clean() and box.state() == {}, "Stop left processes, child processes or ports behind")
        code, output = box.run("stop")
        check(code == 0 and "Nothing started by the runner is running." in output, "Second stop failed")
        print("PASS: stop ends the whole process group, frees both ports and is safe to repeat")


def test_one_server_and_orphan():
    with sandbox() as box:
        box.config.services["backend"] = box.service("backend", "orphan")
        check(box.run("start")[0] == 0, "Orphaning server did not start")
        frontend = box.state()["frontend"]
        app_runner.stop_group(frontend["pid"], 3)  # Ours: simulate a crashed frontend.
        code, output = box.run("start")
        check(code == 1 and "Only the backend is running" in output and "app:stop" in output, "Partial run not reported")
        check(box.run("stop")[0] == 0 and box.clean(), "Orphaned server child survived stop")
        print("PASS: a partly running app is reported; stop reaches children whose parent exited")


def test_reused_process_id():
    with sandbox() as box, bystander() as other:
        started = app_runner.started_at(other.pid)
        for label, record in (("token", {"pid": other.pid, "token": "app-runner-absent", "started": started}),
                              ("start time", {"pid": other.pid, "token": "time", "started": "Thu Jan  1 00:00:00 1970"})):
            app_runner.save_state(box.config, {"backend": record})
            code, output = box.run("stop")
            check(code == 0 and "stale record removed" in output, f"Wrong {label} record not reported stale")
            check(other.poll() is None and box.state() == {}, f"Process with wrong {label} was signalled")
        print("PASS: a stale or reused process ID is not signalled")


def test_busy_ports():
    for family, host in ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1"), (socket.AF_INET6, "::")):
        for name in ("backend", "frontend"):
            with sandbox() as box, socket.socket(family) as listener:
                listener.bind((host, box.ports[name]))
                listener.listen(8)
                code, output = box.run("start")
                check(code == 1 and str(box.ports[name]) in output, f"Busy {name} port on {host} not named")
                check(not box.marker.exists() and not box.recorded() and not box.state(), "Started despite busy port")
                check(box.run("stop")[0] == 0 and listener.fileno() >= 0, "Stop failed beside a foreign listener")
                check(app_runner.port_in_use(box.ports[name]), "Foreign listener was stopped")
    print("PASS: busy IPv4, IPv6 and wildcard ports are named and left alone")


def test_migrations():
    for current in ("print('0003')", "pass"):
        with sandbox() as box:
            box.config.alembic_current = python(current)
            code, output = box.run("start")
            check(code == 3 and "MIGRATION APPROVAL NEEDED" in output and "expected revision: 0004" in output,
                  "Pending migration not reported with exit code 3")
            check(("0003" if "0003" in current else "none") in output, "Current revision not listed")
            check(not box.recorded() and not box.state(), "Servers started with a pending migration")
    for attribute in ("alembic_current", "alembic_heads"):
        with sandbox() as box:
            setattr(box.config, attribute, python(f"import sys; print('{SECRET}', file=sys.stderr); sys.exit(1)"))
            code, output = box.run("start")
            check(code == 1 and "details withheld" in output and not box.recorded(), "Alembic failure mishandled")
    config = app_runner.default_config()
    commands = [config.alembic_current, config.alembic_heads, config.db_up,
                *(service["command"] for service in config.services.values())]
    check(not {"upgrade", "downgrade", "stamp", "down"} & {part for command in commands for part in command},
          "A real command can change the database schema or remove it")
    for arguments in (["upgrade"], ["start", "--migrate"]):
        result = subprocess.run([sys.executable, "-B", str(app_runner.SCRIPTS / "app_runner.py"), *arguments],
                                capture_output=True, timeout=30)
        check(result.returncode == 2, "Unexpected migration option accepted")
    print("PASS: pending migrations exit 3 without servers; alembic errors are withheld; nothing can migrate")


def test_prerequisites():
    cases = (
        ("prerequisites", [["/nonexistent/node_modules", "node_modules is missing"]], "node_modules is missing"),
        ("programs", [["pokefolio-absent-program", "docker is not installed"]], "docker is not installed"),
        ("docker_check", python(f"import sys; print('{SECRET}'); sys.exit(1)"), "Docker is not running"),
        ("db_up", python(f"import sys; print('{SECRET}'); sys.exit(1)"), "did not start or become healthy"),
    )
    for attribute, value, message in cases:
        with sandbox() as box:
            setattr(box.config, attribute, value)
            code, output = box.run("start")
            check(code == 1 and message in output, f"Unclear failure for {attribute}")
            check(not box.recorded() and not box.state(), f"Servers started despite {attribute}")
    print("PASS: missing prerequisites, stopped Docker and a failed database give clear nonzero exits")


def test_development_cache():
    with sandbox() as box:
        cache, build = box.directory / ".next/dev", box.directory / ".next/server"
        box.config.caches = [str(cache)]

        def fill():
            for directory in (cache, build):
                directory.mkdir(parents=True, exist_ok=True)
                (directory / "old").write_text("old")

        check(box.run("start")[0] == 0 and box.run("stop")[0] == 0, "Start failed without a cache")
        fill()
        check(box.run("start")[0] == 0 and not cache.exists(), "Start kept the development cache")
        check((build / "old").exists(), "Start removed more than the development cache")
        fill()
        check(box.run("start")[0] == 0 and (cache / "old").exists(), "A running app lost its cache")
        check(box.run("stop")[0] == 0 and (cache / "old").exists(), "Stop removed the cache")
    with sandbox() as box:
        cache = box.directory / ".next/dev"
        box.config.caches = [str(cache)]
        cache.mkdir(parents=True)
        box.config.alembic_current = python("print('0003')")
        check(box.run("start")[0] == 3 and cache.exists(), "Cache removed although nothing was started")
    for linked in (".next/dev", ".next"):
        with sandbox() as box, tempfile.TemporaryDirectory(prefix="pokefolio-elsewhere-") as elsewhere:
            (Path(elsewhere) / "dev").mkdir()
            (Path(elsewhere) / "dev/keep").write_text("keep")
            link = box.directory / linked
            link.parent.mkdir(exist_ok=True)
            link.symlink_to(Path(elsewhere) / "dev" if linked == ".next/dev" else elsewhere)
            box.config.caches = [str(box.directory / ".next/dev")]
            code, output = box.run("start")
            check(code == 1 and "left alone" in output and not box.recorded(), "Linked cache was not refused")
            check((Path(elsewhere) / "dev/keep").exists(), "Files outside the project were removed")
    check(app_runner.default_config().caches == [str(ROOT / ".next/dev")], "Unexpected directory would be removed")
    print("PASS: each start removes only the development cache; links and running apps are left alone")


def test_failed_startup():
    for failing in ("backend", "frontend"):
        for mode, message in (("fail", "exited during startup"), ("hang", "timed out"), ("unhealthy", "timed out")):
            with sandbox() as box:
                box.config.services[failing] = box.service(failing, mode)
                box.config.start_timeout = 4
                code, output = box.run("start")
                check(code == 1 and message in output and f"{failing}.log" in output and "READY" not in output,
                      f"{failing} {mode}: failed step and log not named")
                check(box.clean() and box.state() == {}, f"{failing} {mode}: processes left behind")
    print("PASS: an exit, hang or unhealthy response stops both servers and names the step and log")


def test_interrupted_startup():
    for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        with sandbox() as box:
            box.config.services["frontend"] = box.service("frontend", "hang")
            box.config.start_timeout = 40
            process = subprocess.Popen(box.command_line("start"), stdout=subprocess.PIPE,
                                       stderr=subprocess.PIPE, text=True, start_new_session=True)
            try:
                wait_for(lambda: len(box.recorded()) == 2, "Stand-ins did not start")
                code, output = box.run("stop")
                check(code == 1 and "still running" in output, "Concurrent command was not refused")
                process.send_signal(number)
                stdout, stderr = process.communicate(timeout=30)
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait(timeout=5)
            check(process.returncode == 130 and SECRET not in stdout + stderr, "Wrong interrupted result")
            check(box.clean() and box.state() == {}, "Interrupted start left processes behind")
    print("PASS: Ctrl+C, termination and hangup during startup clean up; concurrent commands are refused")


def test_project_settings():
    scripts = json.loads((ROOT / "package.json").read_text())["scripts"]
    for name in ("start", "stop", "status"):
        check(scripts.get(f"app:{name}") == f"backend/.venv/bin/python scripts/app_runner.py {name}",
              f"package.json is missing app:{name}")
    if shutil.which("git"):
        ignored = subprocess.run(["git", "check-ignore", "-q", ".app-runner/state.json"], cwd=ROOT, timeout=30)
        check(ignored.returncode == 0, ".app-runner/ is not ignored by Git")
    print("PASS: npm scripts exist and runner state is ignored by Git")


def main():
    test_project_settings()
    test_start_status_stop()
    test_one_server_and_orphan()
    test_reused_process_id()
    test_busy_ports()
    test_migrations()
    test_prerequisites()
    test_development_cache()
    test_failed_startup()
    test_interrupted_startup()
    print("PASS: app runner checks complete; stand-in processes and temporary state removed")


if __name__ == "__main__":
    try:
        main()
    except (AssertionError, OSError, subprocess.TimeoutExpired) as error:
        message = str(error) if isinstance(error, AssertionError) else type(error).__name__
        print(f"FAIL: {message}", file=sys.stderr)
        sys.exit(1)
