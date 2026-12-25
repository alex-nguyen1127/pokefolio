# App runner spec

Status: approved by the user on 2026-12-25.
Related: [[index]], [[project-notes]], [[test-baseline]].

## Goal

The user says "start the app" and gets a working http://localhost:3000 link for
user testing, without typing setup commands. "Stop the app" shuts it down.

## Design

### Script: `scripts/app_runner.py`

Python standard library only, run with `backend/.venv/bin/python`. Commands:
`start`, `stop`, `status`. Added to `package.json`:

- `app:start`, `app:stop`, `app:status`

**start**, in order, stopping at the first failure:

1. Check prerequisites: `node_modules`, `backend/.venv`, root `.env`, Docker
   running. Report what is missing; install nothing.
2. If the runner's own servers are already up and healthy, print the link and
   exit 0. If only one is up, say so and suggest `app:stop`.
3. Check that ports 3000 and 8000 are free. If not, name the port and exit
   without touching the process using it.
4. Run `docker compose up -d db` and wait for the database to be healthy.
5. Compare `alembic current` with `alembic heads`. Both are read-only. If they
   differ, start no servers, list the current and expected revisions, and exit
   with code 3, reserved for "migration approval needed".
6. Start the backend and frontend in the background, with the arguments and
   environment settings documented in [[project-notes]].
7. Wait, with a time limit, for `http://127.0.0.1:8000/health/db`,
   `http://localhost:3000/api/health` and `http://localhost:3000/` to return 200.
8. Print `READY: http://localhost:3000`. If startup fails, stop whatever this
   run started, except the database, and name the failed step and log file.

**stop** shuts down only the backend and frontend that the runner started,
including their child processes. The database keeps running. It succeeds if
nothing is running.

**status** reports the state of the database, backend and frontend.

**State and logs** go in `.app-runner/`, added to `.gitignore`. Before stopping
a process, the script verifies that it is the one it started, so a reused
process ID is never killed. Logs are replaced on each start. The script never
prints `.env` values or raw log contents.

### Migrations: always ask first

No runner command applies migrations, and there is no flag to do so. On exit
code 3 the runner agent reports back and the user is asked. Only after a clear
yes for that migration may the agent run `alembic upgrade head`, then start
again. It never runs a downgrade.

### Agent: `.claude/agents/runner.md`

- Tools: Read, Grep, Glob, Bash. Model: sonnet.
- Runs the npm commands above and reports the link, or a plain explanation of
  the failure without pasting raw logs.
- Does not edit files, install packages, reset data, stop other programs,
  commit or deploy.

### Coordination

- `planner.md`: add `runner` to its `Agent(...)` list, and one line: when the
  user asks to start, stop or check the app, delegate to runner. No spec needed.
- [[project-notes]]: add the new commands to "Run locally". Note that the app
  must be stopped before `npm run test:proxy`, which needs port 3000.

## Out of scope

Application code, deployment, automatic installs, creating accounts or cards,
and starting Docker Desktop.

## Tests

Add `scripts/test_app_runner.py` and `npm run test:runner`, in the style of the
existing Python runners: `main()`, `check(...)`, and `PASS:` / `FAIL:` lines.
Use temporary state and stand-in processes and commands for failure cases.
Never apply or roll back migrations on the development database.

## Acceptance criteria

1. With the database current and ports free, `npm run app:start` prints
   `READY: http://localhost:3000` only after all three checks return 200. The
   servers keep running after the command exits.
2. Running start again reports the same link and starts no duplicates.
3. If port 3000 or 8000 is in use by something else, start names the port,
   exits nonzero and leaves that process running.
4. If migrations are pending, start exits with code 3, starts no servers and
   changes no tables.
5. A missing prerequisite or stopped Docker gives a clear message and a nonzero
   exit.
6. If either server fails to start, the other is stopped too.
7. `npm run app:stop` frees both ports, leaves the database running, and is safe
   to run twice. A stale or reused process ID is not killed.
8. `npm run app:status` is correct when running and when stopped.
9. State and logs are ignored by Git, and output contains no secrets.
10. The runner agent and planner changes match this spec.
11. `npm run test:runner` passes, and the full suite, lint and type checks show
    no regressions against [[test-baseline]].

A live start check uses the development database but creates no accounts or
other records.
