PASS: sealed product support, part 2, after fix round 1 (two new low defects)

Spec: [[sealed-product-support-spec]]. Build: [[sealed-product-support-build]].
Back to [[index]]. Rechecked 2026-12-26, uncommitted. Probes and logs:
`/tmp/pf-part2-test.8gZTjJ/r2/`; builder's full run: `/tmp/pf-fix1.6ftJIE/logs/`
(all exit 0; checksums still match). All 13 criteria now pass.

## The eight defects

All fixed: (1) pull search reaches page 2 and filters by set; (2) analytics
equals the dashboard after openings for All, Cards and Sealed; (3) card filters
survive sign-in; (4) failed printings are explained, with Retry; (5) no overflow
with long names at 360 and 1280 px; (6) wording; (7) openings numbered and focus
returns to the button used; (8) short preview row, no shift at 360, 800, 1280 px.

## New defects

1. **Low.** After a failed load, pressing Save shows "Choose a printing..."; a
   successful Retry selects a printing but the message and `aria-invalid` stay
   (`src/components/sealed/trade.tsx`, `unchosen` in `PullFields`).
2. **Low.** Tabbing along the preview row does not scroll a partly visible tile:
   the focused one shows 17% and 6% at 360 px, 72% at 800 px
   (`src/components/sealed/catalog.tsx`, `Row`).

## Checked for regressions

Several pulls from page 2, double click, Back, and expired session on paging and
set filter: nothing lost or repeated. Slow printings for a left card are ignored.
`has_history` is per kind, 403 for another user, tolerated when missing, false
for a new user. Existing tests: only the compile-list lines and `sealedShown`.

## Runs

test:sealed 16, test:analytics 20, test:cards 34, backend `test_sealed_*` 49,
`sealed.spec.ts` with `sealed-session.spec.ts` 8 on `next dev` and 8 on a
production build. No failures. Other suites rely on the builder's run. Screen
reader, real devices, live source and image host not tried.

## Part 2, first test: FAIL

Spec: [[sealed-product-support-spec]]. Build: [[sealed-product-support-build]].
Back to [[index]]. Tested 2026-12-26, uncommitted on `9f803b7`. All existing and
new tests pass; it fails on defects 1 to 3. Probes and logs:
`/tmp/pf-part2-test.8gZTjJ/`.

### Criteria

| # | Result | Evidence |
| --- | --- | --- |
| 1 | Pass | Name, set and type, alone and beside cards |
| 2 | Pass | Reproductions rerun: three fixes hold; killed process resumes after 330 s; cap holds over restarts; no failure changed saved prices |
| 3, 4 | Pass | Worked example exact in UI and API (30, 0, +30, -50, -20, result -20); early pull date and oversell refused |
| 5 | Fail | Links and results right, but see defect 1 |
| 6 | Fail | API and pages agree where numbers are shown; see defect 2 |
| 7 | Pass | Card requests identical to `9f803b7`, plus one sealed request in All |
| 8 | Pass | Unpriced shows Unavailable; see defect 4 |
| 9 | Fail | Defects 3 and 5. Reload, sign-in, invalid values, keyboard and contrast pass |
| 10 | Pass | Hidden and no request during recheck on 7 states; revoke and other user show nothing |
| 11, 12 | Pass | Unchanged since part 1; backend suite |
| 13 | Pass | Counts below |

### Defects

1. **High.** A pulled card beyond the first 24 name matches cannot be added: no
   next page, set or number filter (`src/components/sealed/trade.tsx:266`, result
   list below it). Search "Testmon" (30 cards): Testmon 25-30 are unreachable.
   Real names such as Pikachu cannot be narrowed further.
2. **Medium.** With nothing owned and no sales, Analytics shows only "You don't
   own any cards yet", while the dashboard and API show the loss
   (`src/components/portfolio/analytics-view.tsx:281,290`). Buy a pack, open it,
   add no pulls: dashboard -$4.00, analytics nothing (All and Sealed). The Sealed
   view does this even with pulls (worked example: -$50 missing).
3. **Medium.** In All, a session that ends during a search signs back in without
   the card filters (`src/components/sealed/catalog.tsx:51-52`, redirect path has
   only `q`). `?q=testmon&type=Water`, revoke, search "oddmon": returns to
   `?q=oddmon`, 5 of 5. Filters, page and kind are at risk.
4. **Medium-low.** If the card's printings fail to load (503), the pull form says
   nothing, offers "Not specified" and saves a pull that never gets a price
   (`trade.tsx:204`).
5. **Low.** A long unbroken name makes the trade form 1928 px too wide at 360 px
   (`trade.tsx:176`, no `break-words`).
6. **Low.** After openings only, All says "Realized profit from past sales" and
   "You don't own any cards yet" (`dashboard-portfolio.tsx:225`).
7. **Low.** Two openings on one day give two identically named "Add pulled cards"
   buttons; after Done focus goes to Buy, not the button used.
8. **Low.** With no sealed match, All keeps about 500 px of blank space above the
   card results at 360 px (`catalog.tsx:69`); the error state shifts 4 px.

Note: Escape does not close the sealed forms (not required by the spec).

### Existing tests

Only the six compile-list files and added waits; nothing removed or loosened. The
waits stop a session being ended while the preview is in flight. A real 401 there
correctly goes to sign-in, but they do not exercise defect 3.

Builder's Back claim is right: after a reload, Back rebuilds the page and empties
a box typed into at once, identically at `9f803b7` (4 of 4). Without a reload it
does not. After the last full run only `tests/e2e/sealed.spec.ts` changed content
(checksums); `auth-fixtures.ts` has a newer time but identical content.

### Runs

Lint and tsc pass; backend 319; cards 34, portfolio 26, analytics 20, dashboard
12, sealed 10; browser 60 on `next dev` and 60 on a production build. No failures.
Dev server as the app runner starts it, disposable database: no reload in 15 s on
three signed-in pages. Added `tests/e2e/sealed-session.spec.ts` (portfolio-28,
passes in both modes, lint and tsc rerun).

### Not verified

Other suites (api, auth, session, login, register, navigation, protected, runner,
proxy, integration) and the plain build rely on the builder's run. No live source
or real image host. Development database untouched. Screen reader and real
mobile devices not tried.

## Part 1: PASS (backend), with three open defects

Spec: [[sealed-product-support-spec]]. Build: [[sealed-product-support-build]].
Back to [[index]]. Tested 2026-12-26, uncommitted, branch
`feature/sealed-product-support`. Part 2 is not tested. Scripts and raw logs:
`/tmp/pf-sealed-tester.tInTAt/`; builder's full run: `/tmp/pf-sealed-verify.ZzVmeS/`
(file checksums still matched).

### Criteria

| # | Result | Evidence |
| --- | --- | --- |
| 1 | Pass | Name, set, type search; literal `%`, `_`, backslash, accents; 5,000 products on PostgreSQL: 5 queries, under 30 ms, 5,000 unique rows over all pages. No card or accessory in 749 real sealed rows |
| 2 | Pass, see defect 1 | Failures on all four requests kept saved prices and released the lease; no transaction open during HTTP; smallest real gap 257 ms; user agent `card-client` |
| 3 | Pass | Random histories; PostgreSQL races open/open, open/sell, delete opening/add pull, delete buy/open |
| 4, 5, 6 | Pass | Own reference: 300 histories, 7,995 operations (3,300 refused), 25,406 history points, 321 openings, 168 pulls, 1,065 deletes, 6 time zones: 0 mismatches |
| 7 | Pass | 60 random portfolios, 7,007 responses, identical to `fc520f7` apart from documented fields; also identical with sealed data for `kind=card`, `/holdings`, `/transactions` |
| 8 | Pass | Covered by the reference; unpriced is null |
| 10 | Pass | Other user 403/404, another's opening 404, no or expired session 401, missing or bad Origin 403, invalid combinations refused, nothing saved |
| 11 | Pass | SQLite (foreign keys on and off) and PostgreSQL, 5,000 transactions: rows and schema kept, matches models, refusal changes nothing, downgrade and re-upgrade exact. Upgrade 14 ms on PostgreSQL, exclusive lock on `transactions` meanwhile |
| 12 | Pass | Builder's swap test and code review |
| 13 | Pass (backend) | Lint, tsc, runner pass; backend 310 tests, 0 skipped |

### Defects

1. **Medium.** Three groups that always fail block every group after them.
   `backend/app/services/sealed_sync.py:111-139` (`FAILURES_IN_A_ROW`). Reproduced:
   seven groups, products of the three newest answer 404; after 30 hourly rounds
   0 products saved, first download never complete, 150 requests. Saved groups
   also do not reset the count, so later retries stop the same way. Whether the
   real source has such groups is unknown.
2. **Low.** `backend/app/sealed/providers/tcgcsv.py`, `list_groups`: 11 old
   groups that are not supplemental (POP Series 1-9, EX Trainer Kit 1-2) carry the
   refresh date as `publishedOn`, so their products would list as newest.
3. **Low.** `sealed_sync.py:97`: a far-future update time is saved and stops
   updates; year 9999 raises `OverflowError` every round.

Note, from reading only: a process killed mid-download leaves a 5-minute lease, so
a quick restart resumes an hour later.

### Classification

No single cards or accessories let in; nothing sealed left out (every row without
number and rarity was kept). Borderline: two "Basic Energy Box", "Double Album
Box", four pencil cases (type Other or Collection). "Mini Tin Display" and "Battle
Deck Display" are multi-packs typed Tin or Deck, while "... Case" is Case.

### Existing tests

Diff holds only the approved changes; nothing removed or loosened. The
SQLite-only foreign key omission hides no real risk: SQLite does not enforce keys
by default, PostgreSQL builds from models and migrated databases both have it.

### Added

`backend/tests/test_sealed_races.py`, 3 PostgreSQL race tests (pass).

### Not verified

No live provider request; development database untouched; only 4 of 222 groups
sampled; browser, frontend and criterion 9 are part 2; other suites and build rely
on the builder's run; two real sync processes were not started.
