PASS (updated by the planner after the fix below)

The tester's last result was FAIL on criterion 12 only, because `cards-12` was
intermittent. The user approved a timing fix to that test. The builder then
reproduced both races, passed 8 of 8 runs under load, and passed the full suite
once: backend 220, E2E 45/45 dev and 45/45 production. The planner reviewed the
change and the logs; the tester did not run it again.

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

## Part 2 (frontend), 2026-12-25

**PASS**, with one low-severity defect. Spec: [[portfolio-dashboard-spec]].
Build: [[portfolio-dashboard-build]]. Uncommitted tree on top of `d0a49d8`.

### Runs

- Lint, `tsc --noEmit`: exit 0.
- `test:portfolio` 23, `test:dashboard` 12, `test:protected` 12, `test:cards` 34,
  `test:auth` 15: all passed.
- E2E production build, `portfolio-|cards-1|auth-1`: 25 existing scenarios
  passed. Two temporary tester scenarios (360 and 1280 px) passed after fixes to
  the tester's own script, then were removed. No permanent tests added.
- The full regression was not repeated (builder's run stands).

### Browser checks, both widths

Totals and rows matched an independent exact-fraction calculation (28 holdings,
two pages). Also: sort, search, reload, Back, past-date buy, sale, oversell,
delete refused and accepted by keyboard, failed refresh (intercepted 503), lost
save response, no sideways scrolling, sign-in returning to filtered views,
signed out then Back, revoked session (HTML, RSC, Back), `private, no-store` on
the three pages, forged `x-pokefolio-return` header.

### Criteria

| # | Result |
| - | ------ |
| 1 | PASS (see defect) |
| 5, 6, 7, 9, 10 | PASS |
| 8 | PASS (UI and code review; backend rules rest on part 1 and the builder's run) |
| 12 | PASS for the suites above; the rest rests on the builder's run |

### Defect (low): Cancel during a save allows a second purchase

Card or holding page: Buy, enter a price, Save, and while it says "Saving..."
press Cancel, then Buy, enter the same, Save. Two POSTs are sent and two
transactions saved (reproduced at both widths). Cancel stays enabled while
pending, and reopening gives a fresh lock: `src/components/portfolio/trade-form.tsx`
line with `onClick={close}`, and `TradeControls` `key={open}` (Sell then Buy does
the same, from code). If a cancelled save fails, nothing says so. It needs a
deliberate Cancel; a double click saves once.

### Notes (not failures)

- After an unconfirmed save the holding page keeps its old numbers until reload.
- `x-pokefolio-return` is taken from the client on `/dashboard/holdings/<invalid id>`,
  which the proxy does not match. `safeReturnPath` keeps it inside `/dashboard`,
  and another site cannot set the header on a visitor's navigation.

### Existing tests changed

- `test_dashboard.mjs`: compile-list entries and the `useSearchParams` mock are
  setup only and needed because the dashboard now imports the portfolio
  component; no reasonable design with the approved text avoids them. No check
  weakened: an injected `/api/auth/me` request made the test fail.
- `test_dashboard_page.py`: approved text only.
- `test_protected_pages.mjs`: **not in the spec's approved list.** It only adds
  `(portfolio)` to the structural guard (stricter). The user should be told.
- `safe-reporter.ts` name pattern and one added backend test: additions only.

### Unverified

Real provider failures, development database, other browsers, screen reader,
large portfolios, dev server, midnight in a real browser clock (code review
only).

### Part 2, second check (after the save fix), 2026-12-25

Overall **FAIL** on criterion 12 only: `cards-12` fails intermittently. No
application defect found. See [[portfolio-dashboard-spec]] and
[[portfolio-dashboard-build]].

**`cards-12`: test timing.** Instrumented temporary copies, dev server, 8 runs
(full card file once, `cards-12` alone 7 times, some with CPU load or delayed
portfolio responses): 2 failures. Private content was never seen after
revocation (every `exposures` result reached was empty).

1. Full file, first run: unexpected 401 for `/portfolio`, which the fixture
   counts as a fault. In the card-destination, returned-to-tab case the test
   waits for `/auth/me` but not for the portfolio request that follows it, then
   revokes. That request was in flight. A temporary test holding the request
   until after revocation produced the same 401, then login, nothing private.
2. `cards-12` alone, run with delayed portfolio responses: the last "by a link"
   step revokes while the card page's sets and filters requests are in flight.
   Their 401 redirects to login and the Dashboard link disappears, so the click
   times out. This race does not involve portfolio code.

Which one failed in the builder's run cannot be proven (output lost). Not the
cause in these runs: server-side transaction check, 503, login rate limit,
clock offset.

Suggested fix, **needs the user's approval** (existing test): in `cards-12`,
wait for the portfolio response, and for sets and filters, before revoking. Do
not allow the portfolio 401 in the fixture; that would disable the guard that
caught the earlier bug. The fix has not been tried.

**Save defect: fixed.** Production build, card and holding pages: Cancel, Buy,
Sell, Enter and Escape during a delayed save gave one POST and one row, also
after leaving the page and going Back. A 503 and a lost response after saving
were both reported as unconfirmed; the form closed and saved again afterwards;
the holding page reloaded its quantity (1 to 2). A full reload during a save was
not tested.

No existing test file changed beyond those reviewed above. `test_portfolio.mjs`
and `portfolio.spec.ts` (new in part 2) changed with the fix. Full regression not
repeated. Temporary specs removed.

