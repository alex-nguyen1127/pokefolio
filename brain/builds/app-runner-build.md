# App runner build

Spec: [[app-runner-spec]]. Related: [[project-notes]], [[test-baseline]].

## What changed

- `scripts/app_runner.py`: `start`, `stop`, `status`, standard library only.
- `scripts/test_app_runner.py`: checks with stand-in servers and commands.
- `package.json`: `app:start`, `app:stop`, `app:status`, `test:runner`.
- `.gitignore`: `/.app-runner/`.
- `.claude/agents/runner.md` (new) and `.claude/agents/planner.md`.
- [[project-notes]]: new commands and the `test:proxy` port warning.

No application code, existing test or dependency was changed. Nothing was
committed or deployed.

## How to run

```sh
npm run app:start
npm run app:status
npm run app:stop
npm run test:runner
```

Exit codes of start: 0 ready, 1 failure, 3 migration approval needed,
130 interrupted.

## Decisions

- Each server runs under a small supervisor that leads its own session and
  process group and lasts until the group is empty. A stop signals the group
  only if the supervisor's PID, start time and random command-line token all
  match. This also reaches children whose parent server has exited.
- If a supervisor itself is force-killed, its servers are left alone and stop
  reports the busy port.
- The frontend runs `next dev` directly with `node`, not through npm, with the
  documented `--port 3000`. As with the manual command, it listens on all
  network interfaces, not only loopback.
- The database step is `docker compose up -d --wait db`.
- Alembic output is discarded on failure; only revision IDs are printed.
- A lock refuses a second start or stop while one is running, so stop cannot
  interrupt a start from another terminal. Use Ctrl+C there.
- Tests substitute commands through the Python `Config` object. There is no
  command-line or environment switch for this, and none for migrations.

## Verified

- `npm run test:runner`, `npm run lint`, `npx tsc --noEmit`: passed.
- Migrations: development database current and expected are both `0004`.
- Default ports: 8000 and 3000 were held by servers started by hand. Start
  refused and named both, status and stop reported correctly, and those servers
  were left running.
- Real uvicorn and `next dev` on spare ports, with temporary state and an
  isolated build directory: start, status, second start, stop and second stop
  worked, and no process or listener remained.

## Not verified

- `npm run app:start` reaching `READY: http://localhost:3000` on the default
  ports. Stop the hand-started servers, then try it.
- A real stopped Docker or a real pending migration (stand-ins only).
- The runner agent and planner delegation in a live session.
- The full regression suite, which the tester runs next.

## Fresh development cache, 2026-12-26

After the analytics page was added, signed-in pages reloaded endlessly
("checking session"). `next dev` was recompiling about 15 times a second with no
file changing. The saved cache in `.next/dev` was the cause: a throwaway signed-in
page made about 160 requests in 6 seconds with it, 1 with a fresh one, and 165 when
it was put back. What damaged it is unknown. The suites use fresh build
directories, so they could not show it.

At the user's request, `start` now removes `.next/dev` just before starting the
servers, never when the app is running or nothing will be started, and refuses
links. Tests: `test_development_cache` in `scripts/test_app_runner.py`, and
`portfolio-23` in `tests/e2e/reload.spec.ts` for a page that reloads itself.
