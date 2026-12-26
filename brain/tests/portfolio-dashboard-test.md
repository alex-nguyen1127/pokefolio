PASS

# Portfolio dashboard test, part 1 (backend)

Spec: [[portfolio-dashboard-spec]]. Build: [[portfolio-dashboard-build]].
Related: [[index]], [[test-baseline]]. Tested 2026-12-25 on
`feature/portfolio-dashboard`, uncommitted tree. Part 2 is not tested.

## Checks

- Lint and `tsc --noEmit`: exit 0.
- Backend unittest discovery: 219 passed, 0 failed, 0 skipped (builder's 215 plus
  4 new in `backend/tests/test_portfolio_safety.py`). E2E, `test:*` scripts and
  build were not repeated, except `cards-10` below.
- `git diff backend/tests`: only the `test_revision_chain` head and
  `check_round_trip` changed. The latter upgrades to 0006, compares, downgrades
  0006 and continues; nothing removed or loosened.
- Independent reference (exact fractions): 400 random sequences on SQLite and 60
  on PostgreSQL, with mixed printings, backdated and same-day entries, sell-all,
  rebuy and deletes, plus the worked example. Quantity, cost, average, realized
  and unrealized profit, totals and accept/refuse decisions all matched.
- PostgreSQL stress: 60 rounds of 8 simultaneous sales and deletes; no holding
  went below zero on any date.

## Criteria

| # | Result | Evidence |
| - | ------ | -------- |
| 1 (backend) | PASS | printing and date saved, future and unknown refused |
| 2 | PASS | reference, stress, existing sale/sale and delete/sale lock tests |
| 3 | PASS | reference and worked example |
| 4 | PASS | unpriced left out of value and profit, never 0 |
| 5 (backend) | PASS | ties and unpriced page without repeats; `%` and `_` literal |
| 6 (backend) | PASS | per-printing numbers and transactions |
| 7 (API) | PASS | filters, inclusive dates, delete 204/404/409 |
| 8 | PASS | owned and at least 24 h old only, 20 maximum, failure keeps prices, no open transaction during HTTP |
| 9 | PASS | other user 403/404, signed out 401, missing or bad Origin 403 |
| 11 | PASS | SQLite and disposable PostgreSQL schema: backfill, rows kept, downgrade |

Criteria 10 and 12 as a whole belong to part 2 or the full regression.

## Defects (all low, none blocks)

1. The default trade date is the UTC date (`services/transactions.py:128`). West
   of UTC in the evening that is tomorrow, so an undated buy followed by a sale
   dated the user's today is refused. Part 2 should always send `traded_on`.
2. An insert that omits `traded_on` outside the ORM, or from pre-0006 code, gets
   the database session's `CURRENT_DATE`, not the date of `transacted_at`
   (`models/transaction.py:61`). Observed: `transacted_at` 2020-01-02 stored with
   today's date in the session's time zone. Sensible for new rows only.
3. From reading the code: refresh counts a card as failed, and ranks it behind
   others for 24 h, even when the gateway was paused or rate limited and never
   asked for it (`services/portfolio.py:322`).

A card with ID `history` would be hidden by the history route, but new IDs are
random hex, so this is not reachable.

## cards-10

**Test timing**, not dev-server compile. The test never waits for
`/api/cards/filters`. If it answers after `before` is measured
(`tests/e2e/cards.spec.ts:332-353`), "Loading filters…"
(`card-search.tsx:145`) disappears, 36 px of content goes, and the browser's
scroll anchoring moves `scrollY`, so `toBe(before)` fails.

- Reproduced with a delayed response: 1280 px at both positions and 360 px at the
  bottom (700 to 664, 1607 to 1571, 4176 to 4140). A 100 ms delay also failed the
  otherwise unchanged test flow.
- Not reproduced: 360 px at 700, the pass the builder's failure points to
  (content moved 36 px, `scrollY` did not). Six unchanged runs under CPU load all
  passed. So that exact failure is **not proven** to have this cause.
- Suggested fix (not applied): before measuring, add
  `await expect(main(page).getByText("Loading filters…")).toHaveCount(0);`
  and keep the reporter's assertion line if it fails again.

## Not verified

- Migration on the development database (read only query: still at `0005`).
- Real provider behaviour, multiple workers, large portfolios.
- Frontend, reload/Back/sign-in, and E2E other than `cards-10`.
