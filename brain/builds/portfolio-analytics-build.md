# Portfolio analytics build

Spec: [[portfolio-analytics-spec]]. Related: [[project-notes]], [[card-provider-guide]].
Branch `feature/portfolio-analytics`. Not committed, not deployed. Part 2 (the
page, Recharts) is not built.

## What changed

Paths are under `backend/` unless noted.

| File | Change |
| --- | --- |
| `alembic/versions/0007_add_card_price_history.py` | New table and index; copies saved prices |
| `app/models/card_data.py`, `app/models/__init__.py` | `CardPriceHistory` |
| `app/cards/storage.py` | `save_detail` also writes history, in the same transaction |
| `app/cards/service.py` | New `refresh_due(card_id, external_id, since)`; `card()` unchanged |
| `app/cards/gateway.py` | `paused()` and `background_room()` |
| `app/services/portfolio.py` | Split into reusable steps; results unchanged |
| `app/services/analytics.py`, `app/schemas/analytics.py` | New |
| `app/services/daily_prices.py` | New daily check |
| `app/api/routes/portfolio.py` | Two new `GET` routes |
| `app/main.py` | Lifespan that starts and stops the daily check |
| `scripts/app_runner.py` (repository root) | Sets `POKEFOLIO_DAILY_PRICES=true` for the backend |
| `tests/analytics_fixtures.py`, `tests/test_analytics_*.py` | New tests |
| `README.md`, `brain/project-notes.md`, `brain/index.md` | Notes |

Approved edits to existing tests: the head revision in `test_sessions.py`, and
`check_round_trip` in `test_cards_migration.py` and `test_portfolio_migration.py`.
Both use a new `later_migrations()` helper in `test_cards_migration.py`, so the
portfolio test's import line changed too.

## How to run

The development database is at migration `0007`, applied after part 1 was built.
`npm run app:start` runs the app with the daily check on. On another database,
from `backend/`:

```sh
.venv/bin/python -m alembic upgrade head
```

Endpoint
fields are listed in `backend/README.md`.

Tests, from `backend/`:

```sh
.venv/bin/python -m unittest discover -s tests -p 'test_analytics_*.py' -v
```

## Verification

Full run on 2026-12-25, all passing: lint, type check, 267 backend tests (none
skipped), every `test:*` script, 45 browser scenarios each on `next dev` and on
the production build, and `npm run build`. Afterwards one line was added to a new
test in `test_analytics_daily.py`, and only that file was rerun.

With 500 holdings, 5,000 transactions and 182,500 price rows: performance 0.94 s
(`1y` and `all`), breakdown 0.06 s.

## Decisions

- Today's point uses the dashboard's own totals from current prices. Earlier
  days use history, walking each holding through the dates once.
- Points start at the first trade, or at the range start if later. With no
  trades there is one point, today, at zero.
- `1m`, `3m` and `1y` are calendar months back, both ends included. Weekly `all`
  steps back from today and also keeps the first day.
- A holding for ranking and sales is one card and printing. The allocation by
  card adds its printings together.
- A holding that cost $0 appears only in the dollar lists. A portfolio whose
  priced value is $0 has an empty allocation.
- The daily check is one thread. It waits 10 seconds after starting, then runs
  hourly. Each card is a separate short session. Failed cards are remembered
  with those of "Refresh prices" and go last, so they cannot block the others.
- The breakdown adds `owned_count`, `total_cost` and `total_profit`, so the page
  needs no arithmetic.

## Limitations

- Nothing is saved for days when the backend is not running.
- The daily check covers cards linked to the current provider. The limit and the
  pause are per process; a second copy of the app has its own.
- On shutdown it waits up to 2 seconds. A call still in flight is abandoned with
  its thread; the database rolls back anything uncommitted.
- A card the provider said was missing is not asked for again for 24 hours.
- Trade dates have no lower limit, so a very old date makes `range=all` large.
- `card_price_history` grows by one row per printing per check and is never
  trimmed. Both performance queries and memory grow with it.
- Speed was measured on in-memory SQLite, not PostgreSQL.
- A real daily check against the provider has not been run.

# Part 2 (frontend)

Spec: [[portfolio-analytics-spec]]. Test of part 1: [[portfolio-analytics-test]].
Built 2026-12-26 on top of `242a602`. Not committed, not deployed.

## What changed

| File | Change |
| --- | --- |
| `src/app/(portfolio)/dashboard/analytics/page.tsx` | New page, behind `AuthenticatedPortfolio` |
| `src/components/portfolio/analytics-view.tsx`, `analytics-charts.tsx`, `analytics-table.tsx` | Page, lazily loaded Recharts charts, tables |
| `src/lib/analytics/view.ts` | Range, split, ranking and time zone |
| `src/lib/api/portfolio.ts` | `getPerformance`, `getBreakdown` with response checks |
| Navigation, shell, loading, `authenticated-portfolio.tsx` | "Analytics" entry |
| `dashboard-portfolio.tsx` | `Refresh` exported for reuse |
| `package.json`, `package-lock.json` | `recharts` 3.11.3, `react-is` 19.3.0, `test:analytics` |
| `backend/app/services/analytics.py` | "All" stays within 1,000 points |
| `backend/app/cards/storage.py` | `save_detail` locks the card row first (`FOR NO KEY UPDATE`) |
| `backend/tests/test_analytics_limits.py`, `test_analytics_postgres.py` | New |
| `scripts/test_analytics.mjs`, `tests/e2e/analytics.spec.ts` | New: 14 tests, `portfolio-13` to `19` |

## How to run

The development database is at `0007`, so `npm run app:start`, then open
`/dashboard/analytics`. Run `npm ci` first on another machine.

```sh
npm run test:analytics
npm run test:e2e -- --grep 'portfolio-1[3-9]'
```

## Backend fixes

- Trade dated 0001-01-01, `range=all`, through the API on SQLite: 1,000 points;
  1 holding 0.04 s and 161 kB, 500 holdings 0.15 s and 172 kB (part 1: 105,712
  points, 17 MB, 7.54 s at 500).
- Two threads saving one card 20 times each on a disposable `pokefolio_test`
  schema: without the lock 13 to 15 of 40 failed; with it, none in 10 runs.

## Choices

- Allocation bars are plain HTML, not Recharts: long names wrap at 360 px.
- The default range is 1 year. Charts have no animation.
- On a day with nothing priced, "Cost of priced holdings" is a gap and reads
  "None priced" instead of $0.00.
- With everything sold, the start message is followed by history and sales.
- Days are spaced evenly; in a weekly "all" the first step can be shorter.

## Verification

Full run on 2026-12-26: lint, type check, 271 backend tests, all 15 `test:*`
scripts and the build passed. Browser scenarios: 50 of 52 passed on `next dev`
and on production. `portfolio-13` and `18` still expected the output from before
the last layout changes; their two lines were corrected and both passed in both
modes. One lint warning (unused name in `test_analytics.mjs`) was removed, and
lint and `test:analytics` were repeated. Logs: `/tmp/pf-part2.YmVeeL/final`.

The production build's analytics route is the only one referencing the Recharts
chunk. `npm audit` is unchanged by the two packages.

## Limitations

- A holding without a printing never has a price. When no holding has one and
  there is no saved price, the page says so instead of offering a refresh.
- Next's router can ignore a Back if a link was clicked while the previous Back
  was still restoring (about 40 ms, seen in automated tests). Reproduced on the
  History page of a clean `242a602` export; not changed here.
- Not checked: screen readers, real touch devices, Safari, Firefox.

## Fix round 1 (2026-12-26)

Findings: [[portfolio-analytics-test]].

- **Tooltip stayed visible during a session check.** Both covers now set
  `data-session-covered`, and `globals.css` hides that element and every
  descendant with `!important`. The tooltip is also dismissed until the next
  pointer or arrow-key action. The Recharts measurement span, which is outside
  the page, is never painted and is emptied when the charts go.
- Changing range, split or ranking no longer stops a running price refresh. A
  later range that fails is reported inside Performance.
- With nothing priced the summary says "None priced".
- With no saved price and no printing on any holding, the page says a printing is
  needed. It reads `GET /portfolio`, only in that state.
- New: 6 tests in `test_analytics.mjs`, `portfolio-21` and `22`; `portfolio-15`
  and `20` extended.
