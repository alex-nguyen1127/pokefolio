# Project notes

Back to [[index]]. Deployment: [[deploy-guide]].

Every test suite and static check below has been run; results are in
[[test-baseline]]. The install and run-locally steps come from the READMEs and
have not been run.

## What the app does

PokéFolio tracks a Pokémon card portfolio.

- **Frontend:** Next.js 16 App Router, React 19, Tailwind 4 (`src/`). It has a
  landing page, register, login, logout, a protected dashboard shell, a card
  search page (`/dashboard/cards`) and a card page (`/dashboard/cards/[id]`).
  `/dashboard/analytics`, also in the `(portfolio)` group, draws its line charts
  with Recharts, loaded only there. See [[portfolio-analytics-build]].
  The dashboard shows the portfolio; `/dashboard/holdings/[cardId]` and
  `/dashboard/transactions` (history) are in the `(portfolio)` route group, and
  the card page has Buy and Sell. `src/proxy.ts` passes the dashboard's query to
  its session gate so sign-in returns to the same view. See
  [[portfolio-dashboard-build]].
  Sealed products share `/dashboard/cards` (All, Cards, Sealed; `?kind=`), and have
  `/dashboard/sealed/[id]` in `(cards)` and `/dashboard/holdings/sealed/[id]` in
  `(portfolio)`. Their code is in `src/components/sealed`, `src/lib/sealed` and
  `src/lib/api/sealed.ts`.
  The card pages are in the `(cards)` route group; each page checks the session
  itself so sign-in returns to the same address.
- **Proxy:** the browser calls only same-origin `/api/*`.
  `src/app/api/[[...path]]/route.ts` forwards to FastAPI and forces `no-store`.
- **Backend:** FastAPI, SQLAlchemy 2, psycopg 3 (`backend/app/`).
  - `/health`, `/health/db`
  - `/auth/register`, `/auth/login`, `/auth/me`, `/auth/logout`
  - `/users/{id}/holdings` (GET), `/users/{id}/transactions` (GET, POST, DELETE
    by ID), owner only
  - `/users/{id}/portfolio`, `/portfolio/history`, `/portfolio/{card_id}` (GET),
    `/portfolio/refresh-prices` (POST), owner only. See
    [[portfolio-dashboard-build]]
  - `/cards`, `/cards/sets`, `/cards/filters`, `/cards/{id}` (GET), signed in only.
    Search text matches card names and set names (see [[sealed-product-support-build]])
  - `/search?sort=price_desc|price_asc|name|number` (GET), signed in only: one
    sorted list of cards and sealed products, `kind=all|card|sealed`
  - `/users/{id}/analytics/performance` and `/analytics/breakdown` (GET), owner
    only. See [[portfolio-analytics-build]]
- **Sealed products:** backend and pages are built. Endpoints:
  `/sealed`, `/sealed/filters`, `/sealed/{id}`, `POST
  /users/{id}/portfolio/transactions`, `/users/{id}/portfolio/sealed/{id}` and
  `kind=card|sealed`. A daily copy of the sealed list runs under the same setting
  as the card check. See [[sealed-product-support-build]].
- **Price history:** every successful price check adds to `card_price_history`.
  A daily check of owned cards runs only with `POKEFOLIO_DAILY_PRICES=true`,
  which `npm run app:start` sets.
- **Card data:** an external API behind a replaceable adapter (TCGdex by
  default), cached and saved on demand. See [[card-provider-guide]].
- **Database:** PostgreSQL 17 from `compose.yaml`, on `127.0.0.1:5432`. Alembic
  migrations 0001-0004 create cards, users, transactions and sessions; 0005 adds
  card details, sets, external IDs, prices and the card cache; 0006 adds each
  transaction's printing and trade date, 0007 adds price history and 0008 adds
  sealed products and 0009 adds card list prices (for search only).
- **Security rules:** hashed session tokens in an HttpOnly cookie, a trusted
  Origin required on unsafe methods, 5 logins and 3 registrations per minute.

Cards are added when a signed-in user views search results.

## Install

From the repository root:

```sh
npm ci
python3 -m venv backend/.venv    # only if it is missing
backend/.venv/bin/python -m pip install -r backend/requirements-dev.txt
npx playwright install chromium
```

Optional card settings (sealed images use `NEXT_PUBLIC_SEALED_IMAGE_HOST`): `CARD_API_PROVIDER` (`tcgdex`),
`CARD_API_CALLS_PER_MINUTE` (60), `CARD_API_PAGE_SIZE` (24). No key is needed.
The frontend's card image host is `NEXT_PUBLIC_CARD_IMAGE_HOST` (default in
`next.config.ts`).

The root `.env` needs `POSTGRES_PASSWORD` and `DATABASE_URL`.
`POKEFOLIO_TEST_DATABASE_URL` is optional. Never copy their values into notes.

## Run locally

From the repository root:

```sh
npm run app:start     # database, backend and frontend; prints the link when ready
npm run app:status
npm run app:stop      # stops the backend and frontend; the database keeps running
```

The servers keep running after the command exits. State and private logs are in
`.app-runner/`. Start never applies migrations: exit code 3 means they are
pending and the user must approve step 2 below. Each start deletes `.next/dev`,
the generated development cache, because a damaged one made signed-in pages
reload forever on 2026-12-26 (cause unknown). When running by hand, delete it
yourself if that happens. Stop the app before
`npm run test:proxy`, which needs port 3000. See [[app-runner-spec]].

To run it by hand instead:

1. Database, from the root: `docker compose up -d db`
2. Migrations, on first setup or after a new migration. This changes the
   development database: `cd backend && .venv/bin/python -m alembic upgrade head`
3. Backend, from `backend/`:

   ```sh
   export POKEFOLIO_TRUSTED_ORIGINS=http://localhost:3000
   export POKEFOLIO_ENV=development
   export POKEFOLIO_SESSION_COOKIE_SECURE=false
   .venv/bin/python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000 --no-proxy-headers
   ```

4. Frontend, in another terminal from the root: `npm run dev -- --port 3000`
5. Open http://localhost:3000. Do not use `127.0.0.1:3000`; it is a different
   origin and is not trusted.

## Test suites

Run from the repository root unless noted. Counts are test functions in the source.

| Suite | Command | Covers |
| --- | --- | --- |
| App runner | `npm run test:runner` | Stand-in servers and commands; no database |
| Backend | `cd backend && .venv/bin/python -m unittest discover -s tests -v` | 365 tests |
| API client | `npm run test:api` | 10 tests |
| Auth provider | `npm run test:auth` | 15 tests |
| Server session | `npm run test:session` | 16 tests |
| Register form | `npm run test:register` | 17 tests |
| Login form | `npm run test:login` | 21 tests |
| Dashboard | `npm run test:dashboard` | 12 tests |
| Navigation | `npm run test:navigation` | 19 tests |
| Card pages | `npm run test:cards` | 34 tests |
| Portfolio pages | `npm run test:portfolio` | 26 tests |
| Analytics page | `npm run test:analytics` | 20 tests |
| Protected pages | `npm run test:protected` | 12 tests |
| Sealed pages | `npm run test:sealed` | 28 tests |
| Sorted search | `npm run test:search-sort` | 9 tests |
| Proxy integration | `npm run test:proxy` | Live Next.js and FastAPI; port 3000 must be free |
| Login integration | `npm run test:login:integration` | Live services |
| Dashboard integration | `npm run test:dashboard:integration` | Live services |
| Browser E2E | `npm run test:e2e` | 72 Chromium scenarios on `next dev` |
| Browser E2E, production build | `npm run test:e2e -- --production` | Same scenarios on `next build` and `next start` |

Static checks: `npm run lint`, `npx tsc --noEmit`, `npm run build`.

Run the three integration runners and E2E one at a time. They temporarily modify
`tsconfig.json` and `next-env.d.ts`, then restore them.

### PostgreSQL tests

Nineteen tests use real PostgreSQL: three in `test_sealed_postgres.py`, two in
`test_sealed_migration.py`, `test_transactions_postgres.py`,
`test_registration_postgres.py`, `test_cards_postgres.py`,
`PostgreSQLCardMigrationTests` in `test_cards_migration.py`,
`PostgreSQLCurrentUserTests` in `test_current_user.py`, two in
`PostgreSQLCardEndpointTests` (`test_cards_acceptance.py`) and two in
`PostgreSQLCacheWriteTests` (`test_cards_cache.py`), plus one each in
`test_portfolio_migration.py`, `test_portfolio_postgres.py` and
`test_analytics_postgres.py`, and two in `test_analytics_migration.py`.

- Run alone, `test_analytics_postgres.py` is skipped unless the variable is
  already set: it loads `.env` only when another module imports `app.db.session`.
- `backend/README.md` calls them opt-in, but importing `app.db.session` loads the
  root `.env`. `POKEFOLIO_TEST_DATABASE_URL` is set there, so plain test
  discovery should run them.
- To skip them, put `POKEFOLIO_TEST_DATABASE_URL=` (empty) before the command.
  An existing variable, even an empty one, is not overridden by `.env`.
- The configured test database is `pokefolio_test`, on the same server and with
  the same `pokefolio` role as the development database. The backend README
  recommends a separate instance and role.
- They refuse any other database name, work in a randomly named schema, and drop
  only that schema. An interrupted run can leave a schema behind.

## Patterns the tests follow

### Backend: `backend/tests/test_<area>.py`

- Standard `unittest`: `<Area>Tests` classes and descriptive
  `test_<behavior>` methods. Not pytest.
- `setUp` builds in-memory SQLite. API tests override `get_session` and patch
  `get_session_factory` to raise if the development database is touched.
- Cleanup uses `addCleanup`; environment changes use `patch.dict`.
- API tests use `TestClient` with `Origin: http://localhost:3000`.
- Auth tests call `isolate_auth_rate_limit` from `rate_limit_helpers.py`.
- Sealed tests use `sealed_fixtures.py`: a fake source behind the gateway.
- Card tests use `card_fixtures.py`: `CardApiTestCase`, fake providers and
  `block_network`. Automated tests never contact a card provider.
- PostgreSQL tests use `skipUnless`, a database name check and a random schema.

### Frontend: `scripts/test_<area>.mjs`

- `node:test` and `node:assert/strict`, with jsdom and React `act` for components.
- Source is compiled with TypeScript into a temporary directory. `registerHooks`
  replaces `next/*` and `server-only` with small mocks.
- `fetch` is mocked and restored in `afterEach` or `after`.
- Local helpers such as `mount`, `fill`, `submit` and `fieldError`; sentence-style
  test names. Each new suite gets a `test:<area>` script in `package.json`.

### Live integration: `scripts/test_<area>_page.py`, `scripts/test_api_proxy.py`

- Plain Python scripts with `main()`, `check(condition, message)` and a final
  `PASS:` or `FAIL:` line.
- Shared helpers come from `test_api_proxy.py`: `server`, `wait_ready`,
  `unused_port`, `preserve_next_config`.
- `backend/tests/proxy_backend.py` supplies a disposable SQLite backend and
  forbids the PostgreSQL factory. The runners blank both database URLs.

### Browser: `tests/e2e/*.spec.ts`

- Playwright, Chromium only, one worker, no retries. Start it through
  `npm run test:e2e`; direct Playwright runs are refused.
- Auth specs import `test` and `expect` from `auth-fixtures.ts` and use its `auth`
  helpers: `seed`, `login`, `dashboard`, `allow`, `flags`, `stage`.
- Names look like `auth-NN description`, `cards-NN description` or `portfolio-NN description`. New scenarios
  are also listed in `tests/e2e/README.md`.
- `cards.spec.ts` and `portfolio.spec.ts` use the synthetic provider in `scripts/e2e_cards.py` and
  blocks external hosts.
- Visited pages stay in the DOM, hidden. Scope locators to `main:visible` or use
  role queries.
- Expected browser errors must be declared with `auth.allow`; others fail the test.

### Everywhere

- Use synthetic accounts only (`@example.com` or `@example.test`).
- Never print credentials, cookies, tokens, response bodies or raw server logs.

## Environment files and Git

- The root `.gitignore` contains `.env*`, which covers `.env` and `.env.local`.
- The only env file found is the root `.env`. It has no entry in the Git index,
  so it is not tracked. Older commits were not searched.
- `.env*` also ignores `.env.example`; committing one would need an exception.
