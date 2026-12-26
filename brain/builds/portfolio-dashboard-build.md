# Portfolio dashboard build

Spec: [[portfolio-dashboard-spec]]. Related: [[project-notes]],
[[test-baseline]], [[card-provider-guide]], [[index]].

**Part 1 (backend) only.** Part 2 (frontend) is not built. Not committed, not
deployed, and migration `0006` is not applied to the development database.

## What changed (`backend/`)

- Migration `0006`: `transactions.printing`, `transactions.traded_on` (existing
  rows get the UTC date of `transacted_at`) and an index on user, card and date.
- New: delete a transaction, portfolio list, portfolio history, one card's
  holding, and price refresh. Fields are listed in `backend/README.md`.
- `POST /transactions` accepts `printing` and `traded_on`; transaction responses
  include both.
- The TCGdex adapter turns printing names into app names (lowercase,
  hyphenated). Spellings already saved, such as `holofoil`, are unchanged.
- New tests: `tests/test_portfolio_{calculations,endpoints,migration,postgres}.py`.
- Existing tests changed, both approved: the head in `test_sessions.py`, and
  `check_round_trip` in `test_cards_migration.py` compares models at `0006`.

## How to run

The app needs migration `0006` before this code works against a database.
Applying it to the development database needs the user's yes, after a backup;
then follow [[project-notes]]. Tests use disposable databases:

```sh
cd backend && .venv/bin/python -m unittest discover -s tests -v
```

After approval, the spec also sets the 3 existing Charizard V transactions to
`holofoil`. That has not been done.

## Decisions

- `GET /transactions` keeps its old order and filters, so card details and
  filters live on `GET /portfolio/history`. Returning current card names on the
  old list would have broken two existing tests.
- Holdings are rounded first and totals add the rounded amounts. Unrealized
  profit is rounded value minus rounded cost.
- `created_at` is set by the service after the user lock, so entry order matches
  the order writes are applied.
- `traded_on` defaults to the date of `transacted_at` when one is given.
- Recent refresh failures are kept in `app.state`, not in the database.

## Limitations

- A sale without a printing cannot sell copies recorded as `holofoil`, and the
  other way round.
- `GET /holdings` still combines printings.
- Printings come from saved prices, so a card never opened offers only "Not
  specified".
- Refresh skips cards not linked to the current provider.
- Recent failures are forgotten on restart and are not shared between workers.
- Filtering, sorting and paging of holdings happen in Python after loading all of one
  user's transactions.
- A total can differ by a few cents from rounding the unrounded sum.

## Verification of part 1 (2026-12-25)

One full run on the final code, one suite at a time.

- Lint, type check and `npm run build`: passed.
- Backend: 215 passed, none skipped (PostgreSQL tests included).
- `test:*` scripts: all 13 exited 0. Component suites: 156 passed.
- E2E, production build: 33 passed.
- E2E, dev server: 32 passed, `cards-10` failed once. Repeated alone three times
  on the dev server, it passed each time. **The cause is not known**: the runner
  discards raw logs. Its stage lines put the failure in the third of four
  return-to-tab passes (the first at 360 px). Part 1 changes no frontend code or
  card search code.
