# Portfolio analytics build: part 1 (backend)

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

Migration `0007` is **not** applied to the development database. Until it is,
`npm run app:start` stops with exit code 3. Applying it needs the user's approval
and a backup first; then, from `backend/`:

```sh
.venv/bin/python -m alembic upgrade head
```

After that, `npm run app:start` runs the app with the daily check on. Endpoint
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
