PASS (part 1, backend). Two defects recorded, neither breaks a listed criterion.

# Portfolio analytics test: part 1

Spec: [[portfolio-analytics-spec]]. Build: [[portfolio-analytics-build]].
Tested 2026-12-25 on the uncommitted tree of `feature/portfolio-analytics`.

## Regression

- `npm run lint` exit 0; `npx --no-install tsc --noEmit` exit 0.
- Backend discovery: 267 ran, 267 ok, none skipped.
- `npm run test:runner` exit 0.
- The other `test:*`, browser suites and build were not repeated (builder ran them).

## Criteria

| # | Result | Evidence |
| --- | --- | --- |
| 1 | PASS | Only `save_detail` writes history; nothing updates or deletes it. Rows unchanged after refreshes with 500, 429 and success. A database error saved neither price nor history. |
| 2 | PASS | Off unless exactly `true`; once a UTC day; half the minute left for people; pause, failure, DB error, no open transaction, start/stop with app. Shutdown with a hung call took 2.01 s. See defect 2. |
| 3 | PASS | Worked example (existing new test); today equals `GET /portfolio` in 400 histories and over HTTP with a trade dated tomorrow. |
| 4 | PASS | Separate Fraction-based calculation, 400 histories, 7,077 points, ten zones incl. +14, -11, clock changes. No difference. |
| 5 | PASS | Same comparison: 4,101 estimated points, 2,477 unavailable, vanished prices. |
| 6 | PASS | Backdated and same-day entries in the comparison; delete covered by the new tests. |
| 7 | PASS | Exactly 100.0, group values add to priced value, more than 8 groups. |
| 8 | PASS | Both rankings, zero cost, ties, no overlap, sales. |
| 11 | PASS | Other user 403 (also with bad range/tz), signed out 401, ended session (new test). 20 bad range/tz values 422; all 597 zone names load. |
| 12 | PASS | SQLite and disposable PostgreSQL schema tests ran: backfill, twice up and down, rows kept. |

Refactoring: old (`HEAD`) and new `services/portfolio.py` gave identical output
in 5,183 comparisons. `app/cards` changes leave `card()` behavior unchanged.

## Defects

1. **Medium: an ancient trade date makes `range=all` expensive.** `POST
   .../transactions` with `traded_on: "0001-01-01"`, then `GET
   .../analytics/performance?range=all&tz=UTC`: 105,712 points, 17 MB.

   | Holdings | Time |
   | --- | --- |
   | 1 | 0.49 s |
   | 100 | 1.85 s |
   | 500 | 7.54 s |

   One holding, concurrent calls (service and serialization): 4 took 1.8 s;
   10 took 5.7 s, peak RSS 776 MB (about 160 MB idle), other-thread stalls to
   0.43 s. No rate limit. `range=1y` stays at 0.05 s.
   `backend/app/services/analytics.py` `_sample_dates` (l.57) and
   `_past_points` (l.95); no lower bound in `app/schemas/transaction.py` l.22.
2. **Low: two processes saving one card can deadlock on PostgreSQL.** Two
   threads with their own sessions calling `storage.save_detail` 20 times each:
   14 of 40 "deadlock detected" (12 on another run); 0 with `_record_history`
   stubbed out. The extra statements widen a delete-then-insert race on
   `card_prices`. `_write` retries only `IntegrityError`
   (`app/cards/storage.py` l.41). The loser rolls back whole, so data stays
   correct; a daily check retries later, a person's card request would fail.
   One process is protected by `SingleFlight`.

Minor: with `CARD_API_CALLS_PER_MINUTE=1` no room is left for people. Test
servers inherit the shell environment, so an exported
`POKEFOLIO_DAILY_PRICES=true` would switch the check on there (`.env` lacks it).

## Existing tests

Only the three approved changes. `test_sessions.py`: `0006` to `0007`. Both
`check_round_trip`: apply later migrations, same exact comparison, undo. The
import line in `test_portfolio_migration.py` only brings in the shared
`later_migrations` helper: setup. No assertion removed or loosened.

## Speed, PostgreSQL, 500 holdings, 5,000 transactions, 182,500 prices

`1m` 0.47-0.56 s, `1y` 0.94-0.98 s, `all` 0.92-0.98 s, breakdown 0.06-0.09 s.

## Not verified

A real provider check; a real hot reload or two full app processes; the
development database; criteria 9 and 10 (part 2); the other suites listed above.

No permanent tests added: existing new tests cover the criteria.
