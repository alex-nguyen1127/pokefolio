PASS: sealed product support, Change 4, sorting search results (one low defect, one older scroll fault). Details below.

## Change 4: sorting search results

PASS. Uncommitted on 9a16d6a, checked 2026-12-26 against [[sealed-product-support-spec]] and [[sealed-product-support-build]].

Required runs, all exit 0: lint, tsc, backend discovery 365, test:cards 34, test:sealed 28, test:search-sort 9, cards/sealed/session/sorting browser specs 32 on development and 32 on production. The builder's full-suite logs all show exit 0 and nothing had changed after that run.

Evidence
- Prices (real samples, own matcher): Prismatic Evolutions 180/180 and Brilliant Stars 186/186 priced, Base Set 100/102 (Machamp absent, "Impostor"/"Imposter Professor Oak" spelled differently: both unavailable). The 5 places my matcher differed (Prismatic 122-125, Nidoran male) the app was right. No card took another card's, set's or pattern's price. 178 of 206 sets link by name, no group shared by two sets. Only three sets' cards could be checked card by card.
- Order: own reference, 3,600 walks (6,400 pages) plus 720 with a cursor provider and 360 partial failures: no differences.
- Without a sort: 4,800 card searches equal to 9a16d6a apart from price fields, same provider requests.
- Download, fault by fault: saved sealed prices and list state kept, re-read once, resumes after failure and after the daily cap, empty answers not believed, provider without card prices settles.
- Migration 0009: SQLite and PostgreSQL, existing schema and rows unchanged, matches models, down and up twice.
- PostgreSQL, 2,000 cards and 3,000 products: sorted search 48-142 ms, no provider request for a sort. Signed out and ended session 401; invalid values 422.
- Browser at 360 and 1280: sorts by mouse and keyboard, paging, filters, reload, open card and product and back, source failures and Try again, session recheck, sign-in return, view switching. Card number chosen then Sealed shows Best match and offers no number sort.
- Existing tests: only the head revision and the migration round trip changed; no check lost.

Defects
- Low: when no plain product exists, a lone "(Prerelease)", "(Staff)" or "(Jumbo)" product prices the card (backend/app/services/card_prices.py, _choose; reproduced by calling it). Not seen in the three sampled sets.
- Low, older: at 360 px, Back from a sealed product scrolls 248 px lower than left; same without a sort and at 9a16d6a.

## Change 3: three fixes to set name search

FAIL against "nothing worse than `ab5a8d3`" (two Low cases); the rewritten spec
is met. Final recheck after fix round 2, 2026-12-26 22:45-22:51 EST,
uncommitted. [[sealed-product-support-spec]], [[sealed-product-support-build]].
Probes: `/tmp/pf-part2-test.8gZTjJ/c7/`. Both cases follow from asking a slow
set last (`backend/app/cards/service.py`, `_set_parts`), so the user may choose
to accept them.

- **Low: some mixed speeds need more searches.** Seven sets taking 0.1, 9.5,
  0.1, 1, 0.1, 6 and 6 s (oldest first): 4 searches, `ab5a8d3` 3. Of 353 random
  cases with the default limit and a fast name search, 17 need one more search
  and 11 one fewer. With a limit of 6 or 12 calls a minute the worst was 8 more.
  All still load.
- **Low: a set filter can fail where it worked.** Set A hung once; now A takes
  8 s and B 4 s. A search asks B, then A; a filter for A sent 4.5 s in gets 503
  after 5.5 s. At `ab5a8d3` it succeeds after 3.5 s.

Checks:
- Builder's run: every step exited 0; checksums match. `types.py`, `flight.py`
  and `gateway.py` are identical to `ab5a8d3`.
- Sets of one speed (1, 2, 4, 10 sets at 3, 5, 6, 8 s): identical search for
  search. One hanging set of ten: never worse, often far better.
- 726 simulated cases (fake clock): order of results never varied, nothing
  partial marked complete, no search over 10 s. A first pause came one search
  sooner in 4.
- Behind a hanging set, a working set can still never show (5 s and 8 s sets:
  the 8 s one never loads). `ab5a8d3` shows neither.
- No matching set: 4800 identical. Reference: 2400 and 960 cursor searches agree
  (2 differences are the existing pause). Sealed search: 315 texts pass. Its
  code, name rules and wording are unchanged since they passed.
- No committed test changed. Eight uncommitted time-share tests were replaced by
  seven; no other test name is missing.
- lint, tsc pass; `test_cards_*.py` 103, `test_sealed_*.py` 51. PostgreSQL: one
  call per key, no schema left.

Not verified: real provider timings; bodies of uncommitted tests edited in place.

## Change 3, after fix round 1

FAIL (several slow sets). Rechecked after fix round 1, 2026-12-26 22:12-22:19
EST, uncommitted on `ab5a8d3`. [[sealed-product-support-spec]],
[[sealed-product-support-build]]. Probes: `/tmp/pf-part2-test.8gZTjJ/c6/`.

Earlier defects: (1) fixed for one set at 3, 5 and 8 s; (2) partly fixed: the
4 s join and three waiters pass, but see below; (3) fixed: ten hanging sets
pause the provider.

### New defect, High: several working sets load nothing and pause the provider

Four or more matching sets each answering in 3 s, or two in 6 s. Each is given
about 2.6 s (5 s for two), times out and counts as a failure. After three, the
provider is paused for 60 s: the search shows nothing, and an unrelated name
search gets 503. It repeats after every pause, so the sets never load.
`ab5a8d3` loads them over one to three searches, without pausing.
`backend/app/cards/service.py` (`_set_parts`, the share and its `fair` time) and
`gateway.py` (`deadline.fair`): a time share cut short by our own division is
counted against the provider.

### Remaining, Medium-low: a joined filter can still fail sooner than alone

Three sets, the first asked takes 8 s; a filter for it sent 0.3 s after the
search gets 503 after 10 s. Alone, and at `ab5a8d3`, it succeeds. It waits out
the search's share, then has too little left to ask again.

### Checks

- Builder's run: every step exited 0; checksums match.
- One hanging set of ten: 9 shown, no pause. One call per key at a time; no
  request over 10 s; nothing partial saved as complete.
- PostgreSQL, 8 simultaneous searches: one call per key, same answers, no pause,
  no schema left.
- A hanging set that is the only unsaved one pauses on repeats, as at `ab5a8d3`
  (by code; my run made two repeats, not three).
- No matching set: 4800 searches identical to `ab5a8d3`. Reference: 2400 and 960
  cursor searches agree (the 2 differences are the three-failure pause).
- Committed tests unchanged. One uncommitted Change 3 test is gone, its ordering
  check covered by new ones; no other test name is missing.
- lint, tsc pass; `test_cards_*.py` 104, `test_sealed_*.py` 51.

Not verified: real provider timings; the text of tests edited since round 0.

## Change 3, first test

FAIL (slow sets). Tested 2026-12-26 21:49-21:57 EST, uncommitted on `ab5a8d3`.
[[sealed-product-support-spec]], [[sealed-product-support-build]]. Probes and
logs: `/tmp/pf-part2-test.8gZTjJ/c5/`.

#### Defects

1. **High: a slow set that works no longer loads.** One matching set answering in
   3, 5 or 8 s: three searches in a row return nothing from it, "incomplete"
   (2.5 s each). `ab5a8d3` loads it on the first search; the set filter still
   does (and after that the search finds it in the cache).
   `backend/app/cards/service.py` 30 and 281 (`SET_SHARE`): the 2.5 s share
   applies even when no other set needs the time, and a repeat gets the same.
2. **Medium: a set filter that joins a search's fetch fails early.** Set takes
   4 s; search starts, filter 0.7 s later: filter gets 503 after 1.8 s (alone:
   200). At `ab5a8d3` both succeed. `service.py` 184-186: the follower shares the
   leader's short deadline and error (`flight.py`).
3. **Medium: hanging set searches no longer pause the provider.** Ten sets hang,
   names answer: five searches take 10 s each and make 7, 4, 4, 4, 4 calls, never
   paused (`ab5a8d3`: paused after three). Only the per-minute limit stops it;
   with the limit set to 9, two searches used it up and an unrelated name search
   got 503. The default 60 is shared by everyone. I do not think the choice is
   right as built: timeouts that are never counted remove the protection.

#### Checks

- Builder's run: every step exited 0; checksums match.
- One of ten sets hanging: fixed, 9 shown after 2.5 s. Recovery on repeat works
  and nothing partial was saved as complete. A fully hanging provider still pauses.
- No matching set: 4800 random searches identical to `ab5a8d3` (responses, calls,
  cache).
- Own reference: 2400 searches (456 series matches, 583 with "and"/"&", 266 over
  10 sets) and 960 cursor ones agree: series rule, order, totals, paging, limit,
  saved fallback. The 2 differences are the existing pause after three failures.
  A series name alone matched nothing extra.
- Sealed: 315 texts, nothing found at `ab5a8d3` is lost, additions match the
  reference, totals and paging stable. 5 queries at most (was 4), 12 ms at 5,000
  products. Because punctuation is ignored, `a%b` also finds "a_b" sets.
  "and"/"&" applies to set names, not product or card names.
- Wording: product and search say "sealed products"; holding keeps "your
  portfolio data" (test in `test_sealed.mjs`; code read).
- Tests: only additions; no existing test changed.
- Runs: lint, tsc, `test_cards_*.py` 98, `test_sealed_*.py` 51, test:cards 34,
  test:sealed 28, sealed and cards specs on dev 29 of 29. No failures.

Not verified: real provider timings; wording in a browser (not rerun).

## Change 2: searching by set name finds the set's cards

PASS, with one low defect. Tested 2026-12-26 21:15-21:27 EST, uncommitted on
`0924c20`. [[sealed-product-support-spec]], [[sealed-product-support-build]].
Probes, logs and screenshots: `/tmp/pf-part2-test.8gZTjJ/c4/`.

- Builder's run (`/tmp/pf-c2.oQK1S4/logs/`): every step exited 0; checksums match.
- No matching set: 6000 random searches, identical to a clean `0924c20` export in
  responses (ignoring random IDs), provider calls and cache entries.
- Set names, against a separate reference: 3000 random searches (1799 with sets,
  375 over the 10-set limit) and 1440 with a cursor provider. Sets, order, each
  card once, totals, has_more, more_sets, filters, chosen set, stale, saved-card
  fallback and recovery after failed sets agree.
- Provider use: a repeat costs no request; entries are shared both ways with the
  set filter. Eight simultaneous searches on `pokefolio_test` gave one answer with
  11 requests and no connection held during a call. Slow sets (1.5 s each) give 6
  of 10 after 10 s, then all 10. Request limit, 429, pause and HTTP 500 are marked
  incomplete and recover.
- Matching: case, accents, apostrophes, numbers, short and punctuation-only text,
  100 characters pass (101 is refused). "sword and shield" does not find "Sword &
  Shield", as the whole-word rule says.
- Browser at 360 and 1280 px: All, Cards, pull search, paging, Back (same as
  Cards), note, hint and Sealed message. Screenshots viewed; no overflow.
- Tests: only portfolio-24, 30, 34 changed, as described; 36 and the
  `test_sealed.mjs` test are additions.
- Runs: lint, tsc, `test_cards_*.py` 91, test:cards 34, test:sealed 27, browser
  specs 29 of 29 on dev and on production. No failures.

### Defect, Low: one hanging set starves the others

Ten sets match, and the request for the first one (newest) never answers. Each
search spends the 10 s on it and asks no other set, so with nothing saved the
result is empty and "incomplete" every time (reproduced three times,
`c4/starve.py`). Three such searches also pause the card provider for 60 s (the
existing rule). The spec says the rest is shown. It works when the set answers
with an error. `backend/app/cards/service.py`, `_add_sets`: sets are asked one
after another on one shared deadline.

Not verified: the real card provider and its timings; a saved-card fallback with
rarity or type filters; more_sets in the browser used a stubbed flag.

## Change 1: one combined search

PASS. Final recheck after fix round 2, 2026-12-26 20:31-20:37 EST (Dec 27 UTC),
uncommitted. [[sealed-product-support-spec]], [[sealed-product-support-build]].
Probes and logs: `/tmp/pf-part2-test.8gZTjJ/c3/`.

- Builder's full run (`/tmp/pf-c1r2.Lk8kfb/logs/`): every step exited 0, browser
  68 of 68 on dev and production, and all checksums still match.
- Back keeps the scroll position in Sealed, All and Cards at 360 and 1280 px.
- Kept Sealed list: never shown for another search, filter or page, during a
  session recheck (no request sent), after sign-out, or to a second user signing
  in in the same tab. After All and back, or a trade and Back, the same search
  shows its old prices until the new answer arrives (as All and Cards do). If
  that request fails, the list is hidden.
- Test edits are the approved date and image wait, plus new tests and the earlier
  approved Change 1 rewrites. The wait ignores no error and hides no application
  problem: images that never settle would time out.
- portfolio-31 and 35: 10 of 10 each on dev and production, local time.
- lint, tsc, test:sealed 26 of 26, sealed and sealed-session specs 12 of 12 on
  dev and production. The one failed run was lint, on my temporary probe file;
  it passed once the file was removed.

Open, **Low**, already at `a6373cf`: when the Sealed search fails (answer 503 to
`/api/sealed`), the message says "We couldn’t load your portfolio data".

Not verified: a copy of the tests from just before round 2 (edits judged from the
diff against `HEAD` and my last reading); real price updates (stubbed). Dev and
production runs overlapped.

## Change 1, earlier rechecks

### After fix round 1

FAIL, on the browser tests only: the application passes. Rechecked after fix
round 1, 2026-12-26 19:26-19:40 local (00:26-00:40 UTC on Dec 27), uncommitted.
[[sealed-product-support-spec]], [[sealed-product-support-build]]. Probes and
logs: `/tmp/pf-part2-test.8gZTjJ/c2/`.

Earlier defects: all three fixed. All keeps its scroll position (as Cards does,
360 and 1280 px); a failed source past the other's end says so and offers page 1;
Try again keeps the visible results. Kept results never showed for another
search, during a session recheck, after sign-out or for another user.

Evening dates, real users: pass. Using the pages only, in a zone behind UTC
(live) and one ahead (browser clock simulated), every form defaulted to the local
date, nothing was refused and history, holding, dashboard and analytics showed
everything. By code only: after moving to a zone a day behind, a pull cannot be
added to an opening until the local date reaches the opening's date.

Test problems, both needing the user's approval to edit:
1. **portfolio-27, 28, 29, 31 fail while the local date is behind UTC** (confirmed
   without `TZ=UTC`; they pass with it). Their API setups omit `traded_on`, so the
   server dates openings a day ahead. Fix: in `tests/e2e/sealed.spec.ts` line 46,
   send `traded_on: <local date>` with `...data` (covers 27, 29, 31: calls at
   265-266, 294-296, 547-550); in `tests/e2e/sealed-session.spec.ts` line 16, add
   `traded_on`. Local date: `new Intl.DateTimeFormat("en-CA").format(new Date())`.
2. **portfolio-31 is flaky: a test race.** In the three failures captured in full,
   no assertion failed: the image handler at `tests/e2e/sealed.spec.ts:13` threw
   "route.fulfill: Route is already handled!". The builder's logs are redacted and
   do not show the cause. Ten copies: dev 2 of 10 failed; production
   runs failed 3, 1, 1, 0 and 1 of 10. It also failed once in the required
   production run. Likely fix (untried): `.catch(() => {})` on that fulfill.

Remaining application defect, **Medium-low**, by the code already there at
`a6373cf`: browser Back in the **Sealed** view loses the scroll position (3041 to
363 px at 360, 1123 to 0 at 1280).

Runs (`TZ=UTC`): lint, tsc, test:sealed, test:cards pass; cards, sealed and
sealed-session browser specs 27 of 27 on dev, 26 of 27 on production
(portfolio-31). Other suites: builder's run. No new permanent test.

## Change 1, first test

FAIL (two medium defects). Tested 2026-12-26, uncommitted on `a6373cf`, against
"Change 1" in [[sealed-product-support-spec]] and [[sealed-product-support-build]].
Probes, logs, screenshots: `/tmp/pf-part2-test.8gZTjJ/c1/`.

| Point | Result |
| --- | --- |
| Changed after the full run | Only `tests/e2e/sealed.spec.ts` in content (`auth-fixtures.ts` newer time, same checksum) |
| Alternating order, equal tiles, 360 and 1280 px | Pass |
| Status for none, one, many, unknown total | Pass, except defect 2 |
| Paging, unequal totals, past the end | Pass, except defect 2 |
| Set filter, card-only filters, under 2 characters | Pass. Real matched set checked only with a made-up answer (e2e sealed data has no linked set) |
| Waiting for both sources | No mixed or stale lists; see defect 3 |
| Return to the same filters and page | Address passes (link, Back, trade, sign-in, hostile `from`); position fails, defect 1 |
| Session protection | Pass: nothing visible or sent while rechecking; 401 from either source and sign-out elsewhere show nothing |
| Cards, Sealed, card calls | Card calls pass; Sealed tiles now look different (large images, "Sealed" label) |
| "Choose a printing" after Retry | Pass |
| Existing tests | Only `sealedShown` changed; it still waits for the sealed answer whenever one is asked |

Defects:

1. **Medium.** Browser Back to All loses the scroll position: 5794 to 780 px at
   360 px, 2360 to 261 at 1280. Cards restores it (3022 to 3270, 1259 to 1273).
   The product answer is forgotten when the page is hidden
   (`src/components/portfolio/use-portfolio-request.ts:39`), so the whole list is
   removed until it returns (`src/components/sealed/catalog.tsx:80`). The in-page
   "Back to search results" link goes to the top in both views.
2. **Medium.** Cards failing on a later page gives "Page 3 of 1 · 5 sealed
   products", an empty list and no "Go to page 1" (`catalog.tsx:87-88`).
3. **Low.** "Try again" for either source (from code, also "Search again")
   removes the other source's visible results until it answers, up to 15 s
   (`catalog.tsx:80`).

Waiting: with the card source unanswering, products appear after 15 s (the
browser timeout; about 10 s if the backend's own deadline answers). A silent
sealed source holds back cards for 15 s too.

Rewritten tests: beyond the old layout (four-item preview, See all, fixed height,
empty-preview text), portfolio-30 no longer drives a sealed 401 in the browser;
`test_sealed.mjs` still does.

Runs: lint, tsc, test:cards 34, test:sealed 22, cards + sealed + sealed-session
browser specs 25 on `next dev` and 25 on a production build; no failures. The
builder's kept failure (portfolio-30, unexpected 401) fits the fixed race: the
session ended with card requests still open. Not verified: other suites (builder's
run), real card or sealed sources, screen reader, real devices.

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
