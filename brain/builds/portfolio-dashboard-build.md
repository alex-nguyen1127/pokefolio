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

## Part 2 (frontend), 2026-12-25

Built on branch `feature/portfolio-dashboard`. Not committed, not deployed, and
`0006` is still not applied to the development database. See
[[portfolio-dashboard-spec]].

### What changed

- `/dashboard` shows totals, price refresh and holdings. New pages
  `/dashboard/holdings/[cardId]` and `/dashboard/transactions` in the
  `(portfolio)` group. Navigation gains "History".
- Buy and Sell on the card page (supplied by `cards/[id]/layout.tsx` through a
  context, so `test:cards` needs no change) and on the holding page.
- `src/proxy.ts` and `lib/auth/protected.ts`: sign-in returns to the dashboard's
  search, set, sort and page.
- `lib/api/portfolio.ts`, `lib/portfolio/`, `components/portfolio/`;
  `lib/api/errors.ts` gives fixed messages for the transaction fields.
- `cards-10`: one line is reserved for "Loading sets…" and "Loading filters…".
- Test note defect 3: a paused or rate-limited gateway raises `ProviderBusy`;
  refresh stops there without marking cards as failed. One new backend test.
- New tests: `scripts/test_portfolio.mjs`, `tests/e2e/portfolio.spec.ts`.

### How to run

As for part 1: apply `0006` (needs the user's yes, after a backup), then
`npm run app:start`. Tests: `npm run test:portfolio` and
`npm run test:e2e -- --grep portfolio-`. See [[project-notes]].

### Existing test files touched

- `test_dashboard.mjs` (approved item 2): new text; only the portfolio request is
  allowed, with an empty answer. To load the new component it also needed the new
  source files in its compile list and `useSearchParams` in its navigation mock.
- `test_dashboard_page.py` (approved item 3): new text.
- `test_protected_pages.mjs`: `(portfolio)` added to the structural guard.
- `tests/e2e/safe-reporter.ts`: recognizes `portfolio-NN` names.

### Decisions and limits

- The dashboard asks on the server only whether there are any transactions, so
  the empty state is in the first HTML.
- Delete is on the history page only.
- Returning to the tab asks for the numbers again once the session is verified.
- The card page offers "Buy" and "Sell" without asking what is owned until the
  form opens.

### Verification of part 2

Final code, one suite at a time: lint, type check and build passed; backend 220
passed; every `test:*` script exited 0 (component suites 179 passed, including
`test:portfolio` 23); E2E 44 passed on the dev server and 44 on the production
build. Pages were viewed in Chromium at 360 and 1280 px with synthetic data.

An earlier full run had 4 E2E failures on each server, all then fixed:

- `cards-12`, `cards-13`, `cards-14` (both): a kept dashboard asked for the
  portfolio before the session recheck and logged a 401. Portfolio requests now
  wait for a verified session.
- `portfolio-09` (dev): the test searched for `1,234`, which also matched
  development debug data. It now searches for the amount itself.
- `portfolio-01` (production): the test did not wait for the holding page.

Not verified: a real provider, the development database, other browsers, a
screen reader, and large portfolios.

### Fix after testing: saving twice

The tester's defect (see [[portfolio-dashboard-test]]): Cancel, or Buy/Sell,
during a save gave a fresh form that could send the same transaction again.

- While a save is unanswered, Cancel, Buy and Sell do nothing
  (`aria-disabled`, so focus stays). The form has no Escape handling. The request
  timeout still ends the wait with "may have been saved".
- A kept page left during a save shows the same form when shown again.
- After an unconfirmed save the holding page reloads its numbers, sends nothing
  again, and keeps the message, also if the reload fails.
- Three tests in `test_portfolio.mjs`; browser scenario `portfolio-12`.

A full page reload, or opening the same card on another page, during a save still
gives a new form.

Verification of this fix, final code: lint, `tsc`, build and every `test:*`
script passed; backend 220; `test:portfolio` 26. E2E production 45 of 45. E2E dev
44 of 45: `cards-12` failed once. The cause is **not known** (its output was not
kept in enough detail); the card scenarios then passed 16 of 16 three times on
the dev server.

`tsc` was run with `.next/dev/types` set aside: those generated files predate
the new pages and fail the type check until `npm run dev` regenerates them.

### cards-12 timing fix (approved by the user)

The test ended the session while the page's own requests were in flight (see
[[portfolio-dashboard-test]]). Only `tests/e2e/cards.spec.ts` changed: it now
waits for the portfolio, set list and filter responses before each revocation or
outage. No assertion or allowed response changed, and no application code.

- Dev server, requests delayed: the old test failed on both races, the new one
  passed both.
- `cards-12` under CPU load: 8 of 8 passed.
- Full run: lint, `tsc`, build and every `test:*` script passed; backend 220; E2E
  45 of 45 on dev and on production. `tsc` again ran with the stale
  `.next/dev/types` set aside.
