"""Start, stop and check the local development app.

Run with backend/.venv/bin/python scripts/app_runner.py {start,stop,status}
(or npm run app:start, app:stop, app:status). Migrations are only compared,
never applied. Output never includes .env values, subprocess output or logs.
State and logs are private files in .app-runner/. Each start removes the
frontend's development cache (.next/dev), which Next.js builds again.
"""

import argparse
from contextlib import contextmanager
from dataclasses import dataclass, field
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = Path(__file__).resolve().parent
LINK = "http://localhost:3000"
MIGRATION_APPROVAL_NEEDED = 3
# The supervisor imports this module again so its command line carries the token.
SUPERVISOR = ("import sys; sys.path.insert(0, sys.argv[1]); import app_runner; "
              "app_runner.supervise(sys.argv[3:])")


class Failure(Exception):
    """A fixed, safe-to-print message."""


@dataclass
class Config:
    """Everything the runner touches; tests substitute stand-ins."""
    root: str
    state_dir: str
    prerequisites: list  # [path, message]
    programs: list  # [name, message]
    docker_check: list
    db_up: list
    db_status: list
    alembic_cwd: str
    alembic_current: list
    alembic_heads: list
    services: dict  # name -> {command, cwd, env, port, urls}
    link: str = LINK
    db_timeout: float = 120
    start_timeout: float = 120
    stop_timeout: float = 15
    caches: list = field(default_factory=list)  # Generated directories removed before each start.


def default_config():
    backend = ROOT / "backend"
    python = str(backend / ".venv/bin/python")
    next_bin = "node_modules/next/dist/bin/next"
    return Config(
        root=str(ROOT),
        state_dir=str(ROOT / ".app-runner"),
        prerequisites=[
            [str(ROOT / next_bin), "node_modules is missing or incomplete (run: npm ci)"],
            [python, "backend/.venv is missing (see brain/project-notes.md, Install)"],
            [str(ROOT / ".env"), "the root .env file is missing"],
        ],
        programs=[["node", "node is not installed or not on PATH"],
                  ["docker", "docker is not installed or not on PATH"]],
        docker_check=["docker", "info"],
        db_up=["docker", "compose", "up", "-d", "--wait", "--wait-timeout", "90", "db"],
        db_status=["docker", "compose", "ps", "--all", "--format", "json", "db"],
        alembic_cwd=str(backend),
        alembic_current=[python, "-m", "alembic", "current"],
        alembic_heads=[python, "-m", "alembic", "heads"],
        services={
            "backend": {
                "command": [python, "-m", "uvicorn", "app.main:app", "--reload", "--host", "127.0.0.1",
                            "--port", "8000", "--no-proxy-headers"],
                "cwd": str(backend),
                "env": {"POKEFOLIO_TRUSTED_ORIGINS": LINK, "POKEFOLIO_ENV": "development",
                        "POKEFOLIO_SESSION_COOKIE_SECURE": "false",
                        "POKEFOLIO_DAILY_PRICES": "true"},
                "port": 8000,
                "urls": ["http://127.0.0.1:8000/health/db"],
            },
            "frontend": {
                "command": ["node", next_bin, "dev", "--port", "3000"],
                "cwd": str(ROOT),
                "env": {},
                "port": 3000,
                "urls": [LINK + "/api/health", LINK + "/"],
            },
        },
        # A damaged one made every page reload forever.
        caches=[str(ROOT / ".next/dev")],
    )


# --- processes -------------------------------------------------------------

def ps(*arguments):
    # A fixed locale and time zone keep start times comparable between callers.
    # Its own session keeps ps out of the process group being inspected.
    environment = os.environ | {"LC_ALL": "C", "TZ": "UTC"}
    result = subprocess.run(["ps", *arguments], env=environment, stdin=subprocess.DEVNULL,
                            capture_output=True, text=True, errors="replace",
                            start_new_session=True, timeout=10)
    return result.stdout


def started_at(pid):
    return ps("-o", "lstart=", "-p", str(pid)).strip()


def group_members(group):
    members = []
    for line in ps("-A", "-o", "pid=,pgid=,stat=").splitlines():
        fields = line.split()
        if len(fields) >= 3 and fields[1] == str(group) and not fields[2].startswith("Z"):
            members.append(int(fields[0]))
    return members


def supervise(command):
    """Lead the process group and stay until every other member has gone.

    While this leader lives, the group can be identified by its PID, start time
    and command-line token, even if the server's own parent process has died.
    """
    # Handlers, unlike SIG_IGN, are reset in the server processes by exec.
    for number in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(number, lambda *_: None)
    child = subprocess.Popen(command)
    child.wait()
    while any(pid != os.getpid() for pid in group_members(os.getpid())):
        time.sleep(0.2)
    sys.exit(0 if child.returncode == 0 else 1)


def is_ours(record):
    """True only for the exact supervisor this runner started."""
    try:
        pid, token, started = int(record["pid"]), str(record["token"]), str(record["started"])
    except (KeyError, TypeError, ValueError):
        return False
    if pid <= 1 or not token or not started or started_at(pid) != started:
        return False
    return token in ps("-ww", "-o", "command=", "-p", str(pid))


def wait_group_empty(group, timeout, process=None):
    deadline = time.monotonic() + timeout
    while True:
        if process is not None:
            process.poll()  # Reap our own child.
        if not group_members(group):
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.1)


def stop_group(pid, timeout, process=None):
    """Signal a group already verified as ours. Returns True once it is gone."""
    for number, limit in ((signal.SIGTERM, timeout), (signal.SIGKILL, 5)):
        try:
            os.killpg(pid, number)
        except ProcessLookupError:
            pass
        except PermissionError:
            pass  # macOS reports this for a group that holds only zombies.
        if wait_group_empty(pid, limit, process):
            if process is not None:
                process.wait(timeout=5)
            return True
    return False


def port_in_use(port):
    """Detect a listener on either loopback address, including wildcard binds."""
    for family, host in ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1")):
        try:
            with socket.socket(family) as probe:
                probe.settimeout(1)
                probe.connect((host, port))
                return True
        except TimeoutError:
            return True
        except OSError:
            pass
    return False


# --- state -----------------------------------------------------------------

def private_directory(config):
    directory = Path(config.state_dir)
    directory.mkdir(mode=0o700, exist_ok=True)
    directory.chmod(0o700)
    return directory


def private_file(path, flags):
    descriptor = os.open(path, flags | os.O_CREAT, 0o600)
    os.fchmod(descriptor, 0o600)
    return descriptor


def load_state(config):
    try:
        state = json.loads((Path(config.state_dir) / "state.json").read_text())
    except FileNotFoundError:
        return {}
    except (ValueError, OSError):
        raise Failure("The state file in .app-runner/ cannot be read; nothing was signalled") from None
    return state if isinstance(state, dict) else {}


def save_state(config, state):
    directory = private_directory(config)
    temporary = directory / "state.json.tmp"
    with os.fdopen(private_file(temporary, os.O_WRONLY | os.O_TRUNC), "w") as handle:
        json.dump(state, handle)
    temporary.replace(directory / "state.json")


@contextmanager
def locked(config):
    descriptor = private_file(private_directory(config) / "lock", os.O_RDWR)
    try:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Failure("Another app:start or app:stop is still running") from None
        yield
    finally:
        os.close(descriptor)


class Interrupts:
    """Turn signals into KeyboardInterrupt, but never halfway through a spawn."""

    def __init__(self):
        self.deferred = False
        self.pending = False

    def handle(self, *_):
        if self.deferred:
            self.pending = True
        else:
            self.deferred = True  # Further signals must not interrupt cleanup.
            raise KeyboardInterrupt

    @contextmanager
    def held(self):
        self.deferred = True
        yield
        self.deferred = False
        if self.pending:
            self.deferred = True
            raise KeyboardInterrupt

    @contextmanager
    def installed(self):
        numbers = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)
        previous = {number: signal.signal(number, self.handle) for number in numbers}
        try:
            yield self
        finally:
            for number, handler in previous.items():
                signal.signal(number, handler)


# --- checks ----------------------------------------------------------------

def run(command, cwd, timeout, label):
    """Run a helper command without ever echoing its output."""
    try:
        return subprocess.run(command, cwd=cwd, stdin=subprocess.DEVNULL, capture_output=True,
                              text=True, errors="replace", timeout=timeout)
    except FileNotFoundError:
        raise Failure(f"{label}: command not found") from None
    except subprocess.TimeoutExpired:
        raise Failure(f"{label}: timed out") from None


def docker_running(config):
    try:
        return run(config.docker_check, config.root, 30, "Docker check").returncode == 0
    except Failure:
        return False


def check_prerequisites(config):
    missing = [message for path, message in config.prerequisites if not Path(path).exists()]
    missing += [message for name, message in config.programs if shutil.which(name) is None]
    if not missing and not docker_running(config):
        missing.append("Docker is not running (start Docker Desktop, then try again)")
    if missing:
        raise Failure("Cannot start:\n" + "\n".join(f"  - {message}" for message in missing))


def revisions(config, command, label):
    result = run(command, config.alembic_cwd, 60, label)
    if result.returncode:
        # Alembic errors can contain the connection URL, so they are discarded.
        raise Failure(f"{label} failed (exit {result.returncode}); details withheld. No servers were started")
    matches = (re.fullmatch(r"([0-9A-Za-z_]+)(?: \([a-z ,]+\))*", line.strip())
               for line in result.stdout.splitlines())
    return {match.group(1) for match in matches if match}


def healthy(url, timeout):
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *_):
            return None

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect)
    try:
        with opener.open(url, timeout=timeout) as response:
            return response.status == 200
    except Exception:  # Any transport or protocol problem means "not ready".
        return False


def database_state(config):
    if not docker_running(config):
        return "unknown (Docker is not running)"
    result = run(config.db_status, config.root, 30, "Database status")
    if result.returncode:
        return "unknown"
    text = result.stdout.strip()
    try:  # Compose prints either one array or one object per line.
        rows = json.loads(text) if text.startswith("[") else [json.loads(line) for line in text.splitlines()]
        if not rows:
            return "stopped"
        state, health = rows[0].get("State"), rows[0].get("Health")
    except (ValueError, AttributeError):
        return "unknown"
    if state != "running":
        return "stopped"
    return health if health in ("healthy", "unhealthy", "starting") else "running"


def clear_caches(config):
    """Remove generated directories, never following a link or leaving the project."""
    root = Path(config.root).resolve()
    for cache in map(Path, config.caches):
        if not os.path.lexists(cache):
            continue
        real = cache.resolve()
        if cache.is_symlink() or not cache.is_dir() or real != root / cache.relative_to(config.root) or real == root:
            raise Failure(f"{cache.name} cache is not an ordinary directory in the project; it was left alone. "
                          "No servers were started")
        try:
            shutil.rmtree(cache)
        except OSError:
            raise Failure(f"The {cache.name} cache could not be removed. No servers were started") from None


# --- commands --------------------------------------------------------------

def log_name(config, name):
    path = Path(config.state_dir) / f"{name}.log"
    return str(path.relative_to(config.root)) if path.is_relative_to(config.root) else str(path)


def start(config, interrupts):
    check_prerequisites(config)
    state = load_state(config)
    running = [name for name in config.services if name in state and is_ours(state[name])]
    if len(running) == len(config.services):
        if all(healthy(url, 30) for service in config.services.values() for url in service["urls"]):
            print(f"Already running.\nREADY: {config.link}")
            return 0
        raise Failure("The app is running but not healthy. Run: npm run app:stop, then start again")
    if running:
        raise Failure(f"Only the {' and '.join(running)} is running. Run: npm run app:stop, then start again")
    busy = [str(service["port"]) for service in config.services.values() if port_in_use(service["port"])]
    if busy:
        raise Failure(f"Port {' and '.join(busy)} already in use by a program the runner did not start. "
                      "It was left running; stop it yourself, then start again")

    print("Starting the database...", flush=True)
    if run(config.db_up, config.root, config.db_timeout, "Database start").returncode:
        raise Failure("The database did not start or become healthy (check: docker compose ps)")
    current = revisions(config, config.alembic_current, "Reading the current migration")
    heads = revisions(config, config.alembic_heads, "Reading the expected migration")
    if not heads:
        raise Failure("No expected migration revision was found. No servers were started")
    if current != heads:
        print("MIGRATION APPROVAL NEEDED: no servers were started.\n"
              f"  current revision: {', '.join(sorted(current)) or 'none'}\n"
              f"  expected revision: {', '.join(sorted(heads))}")
        return MIGRATION_APPROVAL_NEEDED
    clear_caches(config)

    processes = {}
    state = {}
    step = "starting the servers"
    failed_log = None
    try:
        print("Starting the backend and frontend...", flush=True)
        for name, service in config.services.items():
            log = private_file(private_directory(config) / f"{name}.log", os.O_WRONLY | os.O_TRUNC)
            token = "app-runner-" + secrets.token_hex(16)
            with interrupts.held():
                try:
                    processes[name] = subprocess.Popen(
                        [sys.executable, "-B", "-c", SUPERVISOR, str(SCRIPTS), token, *service["command"]],
                        cwd=service["cwd"], env=os.environ | service["env"], stdin=subprocess.DEVNULL,
                        stdout=log, stderr=log, start_new_session=True)
                finally:
                    os.close(log)
                pid = processes[name].pid
                state[name] = {"pid": pid, "token": token, "started": started_at(pid)}
                save_state(config, state)

        deadline = time.monotonic() + config.start_timeout
        waiting = [(name, url) for name, service in config.services.items() for url in service["urls"]]
        while True:
            for name, process in processes.items():
                step, failed_log = f"the {name} exited during startup", name
                if process.poll() is not None:
                    raise Failure(step)
            if not waiting:
                break
            name, url = waiting[0]
            step, failed_log = f"waiting for {url}", name
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise Failure(f"timed out {step}")
            if healthy(url, min(remaining, 30)):
                waiting.pop(0)
            else:
                time.sleep(0.2)
    except BaseException as error:
        with interrupts.held():
            stopped = [stop_group(process.pid, config.stop_timeout, process) for process in processes.values()]
            if all(stopped):
                save_state(config, {})
            interrupts.pending = False
        cleanup = ("Anything this run started was stopped" if all(stopped)
                   else "Some processes could not be stopped; run: npm run app:stop")
        if isinstance(error, KeyboardInterrupt):
            print(f"Interrupted. {cleanup}; the database keeps running.", file=sys.stderr)
            return 130
        reason = str(error) if isinstance(error, Failure) else f"{step} ({type(error).__name__})"
        see = f" See {log_name(config, failed_log)}." if failed_log else ""
        raise Failure(f"Startup failed: {reason}.{see} {cleanup}; the database keeps running") from None
    print(f"READY: {config.link}")
    return 0


def stop(config):
    state = load_state(config)
    failed = False
    stopped_any = False
    for name in reversed(list(config.services)):
        record = state.get(name)
        if record is None:
            continue
        if not is_ours(record):
            print(f"{name}: recorded process is gone; stale record removed, nothing signalled")
        elif stop_group(int(record["pid"]), config.stop_timeout):
            print(f"{name}: stopped")
            stopped_any = True
        else:
            print(f"{name}: could not be stopped", file=sys.stderr)
            failed = True
            continue
        del state[name]
        save_state(config, state)
    if not stopped_any and not failed:
        print("Nothing started by the runner is running.")
    for service in config.services.values():
        if not failed and port_in_use(service["port"]):
            print(f"Note: port {service['port']} is in use by a program the runner did not start; left running.")
    print("The database was left running.")
    return 1 if failed else 0


def status(config):
    print(f"database: {database_state(config)}")
    state = load_state(config)
    ready = True
    for name, service in config.services.items():
        if name in state and is_ours(state[name]):
            good = all(healthy(url, 15) for url in service["urls"])
            print(f"{name}: running ({'healthy' if good else 'not responding'})")
        else:
            good = False
            other = f" (port {service['port']} is in use by another program)" if port_in_use(service["port"]) else ""
            print(f"{name}: stopped{other}")
        ready = ready and good
    if ready:
        print(f"READY: {config.link}")
    return 0


def main(argv=None, config=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("command", choices=("start", "stop", "status"))
    command = parser.parse_args(argv).command
    config = config or default_config()
    try:
        if command == "status":
            return status(config)
        with Interrupts().installed() as interrupts:
            with locked(config):
                return start(config, interrupts) if command == "start" else stop(config)
    except Failure as error:
        print(str(error), file=sys.stderr)
    except KeyboardInterrupt:
        print("Interrupted.", file=sys.stderr)
        return 130
    except Exception as error:  # Never print details that could hold a secret.
        print(f"app runner error: {type(error).__name__}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.exit(main())
