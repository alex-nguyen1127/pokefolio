PASS (parts 1 and 2, after fix round 1). The `cards-10` failure is a race in the test itself, also present at `242a602`.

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

# Part 2

FAIL. Spec: [[portfolio-analytics-spec]]. Build: [[portfolio-analytics-build]].
Tested 2026-12-26, uncommitted on top of `242a602`.

## Runs

| Check | Result |
| --- | --- |
| E2E, full, `next dev` | 52/52 |
| E2E, full, production | 52/52 |
| `portfolio-20` (new, added after those runs), production alone | FAIL (defect 1) |
| Backend discovery | 271 OK, PostgreSQL tests ran |
| 11 Node suites | 196/196 |
| Runner, proxy, login and dashboard integration | PASS |
| Lint, type check (repeated after adding the test) | PASS |

Logs, probe scripts and screenshots: `/tmp/pf-test2.b5bXCs`.

## Defect 1 (medium, criterion 11): tooltip survives the session recheck

Tap a chart, then let the page recheck the session (window focus, or hide the
tab). The page is hidden but the tooltip stays painted with date, value and cost,
also when the session has been revoked, until `/auth/me` answers. Then it goes.
Mouse and keyboard tooltips did close. Seen in Chromium touch emulation.
Cause: Recharts sets `visibility: visible` inline on its tooltip wrapper
(`node_modules/recharts/lib/component/TooltipBoundingBox.js:121`), which wins
over the hidden parent set by `dashboard-shell.tsx` (`invisible`) and
`use-protected-session.ts` (`cover`). Chart: `analytics-charts.tsx:142`.
Possible fix: both covers set `inert`, so a rule such as
`[inert] .recharts-tooltip-wrapper { visibility: hidden !important }`.
Screenshot: `shots/recheck-touch-revoked.png`. Test: `portfolio-20`.

## Low

- Code reading only: during the first "Refresh prices", changing the range
  removes the Prices panel and aborts the refresh (`analytics-view.tsx`,
  `unpricedYet` needs `series`).
- With nothing priced, the summary says "Cost of priced holdings: $0.00" while
  the tables say "None priced".
- Back race (older, not part of this change): not reproduced in 6 runs. From
  code, the view and its pressed buttons come from the same router state, so only
  the address could lag. `use-protected-session.ts` `verify` skips the recheck if
  the address is not under `/dashboard`; reaching that was not shown. Sign-out in
  the same tab hides content through context. Low.

## Checked

- Synthetic history (71 days, sale, loss, unpriced holding, vanished price,
  $2B, long names): summary equals dashboard; both chart tables equal a separate
  calculation on every row; line heights, gaps and dashes match the tables;
  allocation bars equal their tables, total 100.0% and the value.
- 360 and 1280 px: no sideways scrolling, tooltips inside the screen, keyboard
  and touch tooltips work, no clipped labels; reduced motion has no animations.
- All-zero, single day, no price, refresh failure and success.
- Sign out or another user, then Back and Forward: nothing of the first user.
  Nothing requested during the recheck.
- Contrast (computed): text at least 4.76:1; lines 5.48, 10.35, 7.09, 7.10; axis
  4.76; bars 4.90 on track; button border 4.76. Gridlines 1.23, decorative.
- `range=all` from 0001-01-01: 1,000 points, today 6.00 / cost 4.00 / total 5.00
  as expected. Sample dates equal to `242a602` for 16,000 ordinary cases.
- Deadlock test passes on a disposable schema and fails with the lock removed.
- Packages: exact `recharts` and `react-is`; other additions are their tree (old
  `react-is` 16 moved under `prop-types`). Only the lazy chart file imports it.
- No existing test file changed; `tests/e2e/README.md` gained the new rows.

## Added

`portfolio-20` in `tests/e2e/analytics.spec.ts` and its README row. It fails until
defect 1 is fixed.

## Not verified

Screen readers, real touch devices, Safari, Firefox, a real provider check, the
development database, dollar ranking by a separate calculation in the browser.

## Recheck of fix round 1 (2026-12-26)

PASS. Defect 1 is fixed. Fix: [[portfolio-analytics-build]]. Spec:
[[portfolio-analytics-spec]]. The FAIL above is the earlier result. No full
regression was repeated; the builder's final run is in `/tmp/pf-part2.YmVeeL/fix1`.

- Touch, mouse and keyboard tooltips; focus recheck, hidden tab, Back to a kept
  page (every frame), 503 and revoked: no chart text painted before confirmation.
- Dashboard, History, holding, card search, card and analytics pages: only the
  loading message while rechecking, Sign out visible, then restored with scroll,
  focus and typed text; no cover or `inert` left. `/` and `/login` unaffected.
  From code, `suspend` always re-renders, which removes the DOM cover; no new
  path leaves the attribute set.
- A running refresh survived range, split, ranking changes. No `GET /portfolio`
  during a recheck. "None priced" and the no-printing message: `portfolio-15`.
- No test file from `242a602` changed (README rows only). `portfolio-15` and
  `20` keep their earlier checks; the no-printing wording changed on purpose.
- Lint, type check, `test:analytics` 20, `test:protected` 12, `test:dashboard`
  12: pass. Selected production E2E: 23 passed, `cards-10` failed once.

`cards-10` (returning to the tab keeps the page): the redacted log shows only
`assertion`, in the fourth 360 px pass or the card-page steps after it. It then
passed once unchanged and 20 times as a line-marked copy. Cause not known, so the
new cover rule is not ruled out. This test was intermittent before
([[portfolio-dashboard-test]]). If it recurs, record the failing line.

Probe scripts and logs: `/tmp/pf-test2.b5bXCs` (`fix-*`, `c10*`).

## Why `cards-10` fails (2026-12-26)

This replaces "cause not known" above. Test timing, not an application defect.
See [[portfolio-analytics-build]] and [[portfolio-analytics-spec]].

`holdSessionCheck` in `tests/e2e/cards.spec.ts` calls `page.unroute` while the
page is loading card images. The test's own image route (line 21) then throws
`route.fulfill: Route is already handled!`, which ends the test. That message
has no matcher name, so the redacted reporter shows `assertion`.

Copies of the current tree and of `242a602`, production build, instrumented
`cards-10`. Failures / runs:

| Condition | Current | `242a602` |
| --- | --- | --- |
| No injected delay (some runs under CPU load) | 5/80 | 3/80 |
| Images delayed | 16/20 | 15/20 |
| Filters and sets, `/auth/me`, or CPU throttle 6x | 0/60 | 0/60 |

- The change does not make it measurably more likely.
- The error text was captured in the last no-delay runs (2 per tree) and in 17 of
  17 delayed-image failures on `242a602`. Earlier runs did not record it.
- With `page.unroute(url)` removed in a throwaway copy: 0/20 with images delayed
  (unchanged `242a602` in the same session: 17/20) and 0/80 without delay.
- No users are affected and there is no privacy effect: the fault is in the
  test's Playwright routing.
- Smallest fix: delete `await page.unroute(url);` from `holdSessionCheck`. It
  changes an existing test, so it needs the user's approval. Not applied.

Scripts and logs: `/tmp/pf-test2.b5bXCs/flake`.

## Final run, 2026-12-26

After the user approved removing `page.unroute` from `holdSessionCheck`, the
planner ran the full suite once on the final code: lint, tsc and build clean,
backend 271, Node suites 202, runner, proxy and integration passed, E2E 55/55 in
dev and in production. No failures.
