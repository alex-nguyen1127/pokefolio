PASS

# API integration test, part 1 (backend)

Spec: [[api-integration-spec]]. Build: [[api-integration-build]]. Related:
[[card-provider-guide]], [[test-baseline]], [[index]].

Date: 2026-12-25. Branch `feature/api-integration`, uncommitted tree on `7ebb5d0`.
Criteria 12-14 are part 2 and were not tested.

All in-scope criteria pass and nothing in the baseline fails. Two low-severity
defects were found (below). Nothing was committed or pushed.

## Criteria

| # | Result | Evidence |
| --- | --- | --- |
| 1 | PASS | Every card endpoint depends on `get_card_service`, which authenticates first. Anonymous and bad-cookie requests, including invalid input, give 401 with no provider call. `/sets` and `/filters` are declared before `/{card_id}`. |
| 2 | PASS | API tests for each filter alone and combined, ordering, paging, totals and 422. Live combined search gave total 3 over two pages. |
| 3 | PASS | Added test sends `&`, `#`, `%`, `+`, `\|`, `,`, `*`, `not:`, `eq:`, apostrophe and decomposed accent through the endpoint; the provider query holds one `name` filter with the expected value. Server treatment of `like:not:` was not rechecked live. |
| 4 | PASS | Pocket and unlisted sets are dropped from search, sets and series; Pocket rarities are hidden; search fails if the Pocket list is missing. |
| 5 | PASS | Only viewed cards saved, once; details survive later searches; transactions unchanged. SQLite and PostgreSQL concurrent first saves give one card. |
| 6 | PASS | No new search call for equivalent queries or page 2, including at 23h59. A new call just after 24h. Live page 2 made 0 calls. |
| 7 | PASS | No call at 23h59, exactly one after 24h, also with no price. Live second open made 0 calls. |
| 8 | PASS | Per-minute limit and 4-call cap under threads; 429 and 3-failure pauses; one call for 5 simultaneous requests, on SQLite and on PostgreSQL with production session settings. |
| 9 | PASS | 429, 500, timeout and 404 give saved data with `stale` or `incomplete`; nothing saved gives a generic 503. A lone caller holds no database connection during the provider call. See D1 and D2. |
| 10 | PASS | See "Replaceability". |
| 11 | PASS | Real Alembic commands on a disposable `pokefolio_test` schema: `0004` to `head`, no difference from the models (types and server defaults compared), downgrade to `0004` and `base`, rows kept, including a card added after the upgrade. |
| 15 | PASS | See "Regression". A run of the whole backend suite with external name lookups blocked made none (174 tests). |
| 16 | PASS | Builder records 35 of 40 requests (not independently verifiable). My check used 14 of 15. |

## Replaceability

- The swap test drives all four endpoints through a second provider with other
  IDs, cursor paging and no total, and compares holdings and history.
- Temporary copies of the code were broken on purpose. The builder's tests caught:
  setting ignored, hardcoded card link, shared cache, cursor ignored, total
  assumed, existing link ignored, provider name in a service, adapter import.
- They missed two: a hardcoded **set** link lookup, and TCGdex price field names
  in a service. Added tests now catch both.
- A search of `backend/app`, `backend/alembic`, `src` and `next.config.ts` found
  TCGdex specifics only in the adapter and `registry.py`.
- Added test: a card linked to both providers refreshes from the second after 24h
  with the same app ID and unchanged transactions.

## Defects

### D1, low: two simultaneous cache refreshes can give a 500

`write_cache` (`backend/app/cards/storage.py`, about line 55) uses
`session.merge`, while another writer's `_trim_cache` deletes expired `search:`
and `missing:` rows. If the row is deleted between the merge's read and its
update, SQLAlchemy raises `StaleDataError`. `_write` retries only
`IntegrityError`.

Reproduced on PostgreSQL: create `search:a` and `search:b`; 25h later refresh
`search:a`, and in its `before_flush` refresh `search:b` from a second session.
The first write raises `StaleDataError`. Through the API this needs two different
expired searches refreshed at almost the same instant, so it should be rare. A
retry of the request succeeds in principle (not tested).

### D2, low: a slow series lookup pauses all card calls for 60 seconds

Calls cut off by the app's own 10-second budget count as provider failures
(`backend/app/cards/gateway.py`, `get_json`). `list_series`
(`providers/tcgdex.py`, about line 216) needs about 22 calls under that one
budget. If they do not finish, the cut-off calls trip the 3-failure pause.

Reproduced with a scaled budget (0.5s, 20 series at 0.15s each): `/cards/sets`
returns `incomplete`, then an uncached search and `/cards/filters` both return 503
with no provider call. No partial series result is saved, so a consistently slow
network would repeat this after each 5-minute retry wait. At real speed it needs
calls averaging somewhat under 2 seconds or slower. Real `/cards/sets` timing was
not measured.

## Deviations and limitations

| Item | Assessment |
| --- | --- |
| No foreign key on `cards.set_id` | Acceptable. The spec asks for an app set ID; sets are never deleted. |
| `image_large_url` instead of image base | Acceptable. Keeps URL rules in the adapter. |
| `checked_provider` column | Acceptable, additive. |
| Separate `list_series`, 5-minute retry wait | Acceptable; see D2. |
| Cards from unsaved sets hidden | Acceptable. Protects criterion 4. |
| New sets missing for up to 7 days | Acceptable: follows the spec's 7-day set cache. Tell the user. |
| Existing unlinked card gains a second app card | Needs the user's decision. The spec says not to guess, but a holding on the old ID will not match the searched card. The development database has 1 card and 3 transactions. |
| Fallback filters rarity and type only for opened cards | Acceptable. Search results lack those fields; the response is `incomplete`. |
| One TCGplayer price per printing | Acceptable against the spec; labelling needs the user's decision (below). |

### First edition and unlimited

Checked live through the real endpoints:

- Neo Genesis Lugia and Jungle Scyther show `1st-edition-holofoil` and
  `unlimited-holofoil` separately and correctly.
- Base Set Charizard and Charmander show only `holofoil` / `normal`. These are the
  unlimited product's prices. TCGdex lists the 1st Edition and shadowless
  variants with no TCGplayer price, so they are omitted, not mixed in.
- The label does not say "unlimited", so an owner of a 1st Edition Base Set card
  could read it as theirs. Decide whether part 2 should say so.
- The build note's statement that first-edition prices are not shown separately
  is only true for some sets.

## Other observations

- Expired search entries are removed when any other search is cached, so the
  later fallback is `incomplete` from saved cards rather than the `stale` list.
  Both are allowed by the spec.
- From reading the code: a card never opened, then viewed after a provider switch
  without a link, has `data_source` null.
- [[project-notes]] counts 166 backend tests and 5 PostgreSQL tests; there are
  now 174 and 7.

## Regression

Each suite ran once, one at a time, `NEXT_TELEMETRY_DISABLED=1`. No flakes. All
exit codes 0.

| Check | Result |
| --- | --- |
| Lint, type check, build | no errors |
| Backend | 166 passed; rerun with added tests 174 passed, 0 skipped. All 107 baseline names present |
| `test:api`, `auth`, `session`, `register`, `login`, `dashboard`, `navigation` | 10, 15, 16, 17, 21, 12, 19; no baseline name missing |
| `test:runner`, `proxy`, `login:integration`, `dashboard:integration` | PASS |
| `test:e2e`, dev and `--production` | 17 and 17 |

Only changed existing assertion: the head `0004` to `0005` in
`test_revision_chain`. No existing test was weakened, skipped or removed.
`proxy_backend.py` only adds a provider block, which the proxy, login, dashboard
and E2E runners import. Backend card tests block through their own fixtures;
there is no suite-wide block.

Added: `backend/tests/test_cards_acceptance.py` (8 tests, 2 on PostgreSQL). D1
and D2 have no test in the suite; the steps above reproduce them.

## Live check

14 GET requests to `api.tcgdex.net`, at least 1 second apart, through the real
endpoints with in-memory SQLite and a synthetic user, in two runs of 7:

- `series/tcgp` and `sets` (once per run).
- Search `charizard` (total 113); Base Set + Pokemon + Fire + `char` (total 3,
  page 2 made no call).
- Base Set Charizard and Charmander; reopening Charizard made no call.
- `lugia` with `Rare Holo`; `lugia`, then in Neo Genesis; `scyther` in Jungle.
- Neo Genesis Lugia and Jungle Scyther with both printings.

No mismatch with the adapter was seen. `/cards/sets` series and `/cards/filters`
were not called live.

## Safety

- The development database was only read, in a read-only session. It is at
  `0004`, and its schema, row counts and row hashes are the same before and
  after. The app was not started against it.
- Disposable PostgreSQL schemas were removed. One of my probe scripts hung on its
  own lock; I stopped that process and dropped its schema.
- `npm run build` rewrote two import paths in the ignored `next-env.d.ts`; they
  were restored.

## Recheck: 2026-12-25, after the D1 and D2 fixes

Overall: **PASS**. D1 and D2 are fixed. The findings above are kept as first
written. Fixes are described in [[api-integration-build]]; the criteria are in
[[api-integration-spec]]. PostgreSQL probes used disposable `pokefolio_test`
schemas. "Old" means the previous behavior emulated in memory by a probe.

### D1: fixed (PostgreSQL and SQLite)

- The original `before_flush` hook no longer fires, because the write is now one
  statement. I therefore started the second writer at every `card_api_cache`
  statement of the first, before and after each.
- Current code, both databases: nothing raised, no warning, both entries saved.
- Old: `StaleDataError` on the original steps and most interleavings, and
  `OperationalError` on PostgreSQL.
- 480 writes from 8 threads: current 0 errors and 0 warnings. Old on PostgreSQL:
  119 `StaleDataError`, 62 `OperationalError`.
- API, PostgreSQL, two expired searches at once, 25 rounds: current 50 of 50 were
  200. Old: 37 were 200 and 13 raised.

### D2: fixed (PostgreSQL and SQLite)

- Original scaled steps: `/cards/sets` is `incomplete`, then search and filters
  give 200 (old: both 503).
- Real 10s budget, 20 series at 2s per call: `incomplete`, no pause, 0 failures.
- Real 10s budget, provider never answers: search and card detail each pause
  after the third request, and the next request makes no call.
- 4s catalog calls with a hanging search: the first request is not counted, and
  the pause starts after the fourth (three counted failures).
- By design, if only `/series/{id}` hangs, one `/cards/sets` request still pauses
  all card calls, because four calls with over half the budget go unanswered.

### Code review

- Card data survives a cache failure. With PostgreSQL triggers rejecting cache
  inserts, updates or deletes, all four endpoints answered and cards, links, sets
  and prices were saved. Card saves commit separately from cache writes.
- Read errors are not swallowed (a missing cache table still raises). Errors in
  `save_*` are unchanged.
- `write_cache` swallows every `SQLAlchemyError`, including `ProgrammingError`
  and a non-idle session (`InvalidRequestError`). A persistent fault shows only as
  a warning naming the error type (`cards/storage.py`, lines 76-77). This also
  silently drops the series retry wait and the missing-card memory.
- A cleanup failure rolls back only the cleanup.

### New observation

**N1, low:** if cache writes keep failing, single-flight no longer joins
successful requests, since followers re-read the cache
(`cards/service.py` `_cached` and `_load_matches`; swallow at `cards/storage.py`
lines 76-77). Five simultaneous searches made 5 search calls and 15 calls in all.
The per-minute and 4-at-once limits still apply. Before the fix these requests
would have failed, so this does not block.

Not new: the app engine sets no lock or statement timeout, so a locked cache
table could hold a request beyond 10s (16s in a probe with an 8s lock timeout).

### Tests

- The only tracked test changes are the approved `0004` to `0005` assertion and
  the provider block in `proxy_backend.py`. No skips were added beyond the
  PostgreSQL opt-in guard. The other card test files are untracked, so Git cannot
  compare them; names and counts are consistent with 174 plus 9 new tests.
- The new tests fail when broken on purpose: old cache write, errors not
  swallowed, cleanup in the write transaction, every timeout counted, and no
  timeout counted.

| Check (run by me, one at a time) | Result |
| --- | --- |
| `npm run lint` | exit 0 |
| `npx --no-install tsc --noEmit` | exit 0 |
| Backend unittest discovery `-v` | exit 0, 183 passed, 0 skipped, all 107 baseline names present |
| `npm run test:proxy` | exit 0, PASS |

The build, other Node suites, other integration runners and E2E were not rerun
here; [[api-integration-build]] reports them passing.

Safety: the development database is still at `0004`, with the same schema hash,
row counts and row hashes before and after (read-only). No provider request was
made. Temporary files and schemas were removed.

## Part 2 (frontend): 2026-12-25

Overall: **FAIL**. The card pages behave as specified, but one new browser test,
`cards-02`, fails intermittently on the production build (7 of 11 runs), so the
new tests do not reliably pass. Nothing in [[test-baseline]] fails. Spec:
[[api-integration-spec]]. Build: [[api-integration-build]]. Tree: uncommitted on
`b6b7b67`. No application code was changed.

### Criteria

| # | Result | Evidence |
| --- | --- | --- |
| 12 | PASS | Real browser: submit-only search, filters reset the page, reload and Back/Forward restore search and form, page past the end explained, repeated or malformed parameters handled, text cut to 100 characters, no search below 2 characters without a filter. Unknown set, type or category give the 422 message. Older responses are aborted and ignored. |
| 13 | PASS | Details, prices, source, date, 1st Edition and non-affiliation notes; missing price "Unavailable", never $0; absent, failed and other-host images get a placeholder; unknown or malformed ID shows "Card not found". The back link always stays on the search page. |
| 14 | PASS | Anonymous and bad-cookie requests for both pages (HTML, RSC, full-segment RSC) give a redirect to login with the query and no page content or email. A tree prefetch returns only route structure; a plain prefetch is 404, as on `/dashboard`. Revoked sessions redirect on click, focus, Back and API 401. After sign-out (same or other tab), Back shows nothing private. |
| 15 | **FAIL** | No provider or image host is contacted by tests and no baseline name fails, but `cards-02` is flaky (T1). |

Design: route protection is as strong as `(protected)` for content. `(protected)`
checks in layout and page; `(cards)` checks in the page only, so a future page in
that group must remember the check. No card data is fetched on the server.
No `next/image` requests. Only `next.config.ts` names TCGdex in `src/` and config.
No sideways scrolling at 360 or 1280px, also with very long values.

### Defects

**T1, medium (test): `cards-02` is flaky.** `npm run test:e2e -- --production
--grep cards-02` fails about two runs in three at the set selection
(`tests/e2e/cards.spec.ts`, after the Clear click). Dev mode passed 4 of 4.
The address and name box clear at once, but the selects follow 4-16 ms later
(`go` in `src/components/cards/card-search.tsx`). The test picks a set inside
that window, so the old `type=Water` is sent and there are no matches. A
temporary copy of the steps passed 1 of 8 runs; waiting for the Pokémon type
select to be empty after Clear made it 8 of 8. A person cannot act that fast.
The test was not changed.

**D3, medium: returning to the tab wipes the form.** On a card page or search,
switch away and back (or fire a window `focus` event). "Loading your dashboard…"
replaces the page, unsent text and "Find a set" are lost, the scroll position
moves (1200 to 273px in the probe) and search, sets and filters are each
requested twice (the card twice on a card page). Cause: `useProtectedSession`
calls `refreshSession` (status `loading` unmounts the children in
`dashboard-shell.tsx`) and then `router.refresh`, which gives a new provider key
(`authenticated-cards.tsx`). The hook is older; the card pages are the first
with state to lose. Applied search and page survive, so no criterion fails.
Fix before release is recommended.

**Low:**

- "Loading your dashboard…", "Your dashboard is temporarily unavailable" and
  "Dashboard content is hidden" also appear on card pages.
- "Card not found" and the loaded card are not announced to screen readers (the
  loading status is just removed). List warnings are live regions inserted with
  their text, which some readers skip. Retry buttons drop focus when they vanish.
- `README.md` and [[card-provider-guide]] say the image host is read at start, or
  "rebuild or restart". The value is inlined into the built files, so
  `next start` needs a rebuild. Only `next dev` needs just a restart. A value
  with `https://` or a slash would silently show only placeholders.
- "1 matching sets".

Observations: submitting an unchanged search requests it again; type-ahead on the
closed set select searches at once; `%`, `#`, `\` disappear from the box after
submit.

### Deviations

| Item | Assessment |
| --- | --- |
| Separate `(cards)` route group | Acceptable. Needed to return with the query. |
| Removing `%`, `#`, `\`, control characters | Acceptable. Required by the unchanged `safeReturnPath`; no effect on normal card names. |
| Search page note names no data source | Needs the user's decision. The spec's note is not limited to one page; the card page names the source, the search page says "external service". Naming it there needs an API field. |
| "Loading your dashboard…" wording | Acceptable, low cosmetic defect. |

### Regression

One suite at a time, `NEXT_TELEMETRY_DISABLED=1`.

| Check | Result |
| --- | --- |
| Lint, type check, `npm run build` | exit 0 |
| Backend | 183 passed, 0 skipped; all 107 baseline names present |
| `test:api`, `auth`, `session`, `register`, `login`, `dashboard`, `navigation`, `cards` | 10, 15, 16, 17, 21, 12, 19, 24 passed; all 110 baseline names present |
| `test:runner`, `proxy`, `login:integration`, `dashboard:integration` | PASS |
| `test:e2e` (dev) | 26 passed |
| `test:e2e -- --production` | **25 passed, 1 failed (`cards-02`)** |

Added (appended; no existing test changed): `cards-08` (sign-out and Back),
`cards-09` (signed-out HTML and RSC), one `test:cards` case (hostile card
addresses), and two rows in `tests/e2e/README.md`. [[project-notes]] still gives
the earlier counts (23 card tests, 24 scenarios).

The E2E harness changes only register a synthetic provider, set a synthetic image
host and let the reporter name `cards-NN`. Nothing was skipped or weakened.

### Live check

Real frontend (production build) and backend, disposable SQLite, synthetic user.
37 GET requests to TCGdex: 28 API, 8 images from the browser, 1 image by `curl`.
Further images were blocked. API calls were not paced (the app makes them).

- First `/cards/filters` 0.41s, `/cards/sets` 1.91s. Meanwhile the page is usable,
  shows "Loading sets…" and the set select holds only "All sets".
- 206 sets in 20 series, 33 rarities, no Pocket series. "base" narrowed to 8 sets
  and selecting Base Set gave 102 cards.
- `charizard` + Fire: 98 cards, 5 pages; page 2 made no provider call.
- Charizard V (Brilliant Stars 154): details, holofoil prices, source and date;
  the large image loaded (600x825). A thumbnail URL returned `image/webp`.
- No budget timeout, pause or mismatch.

Not verified: a full grid of real thumbnails (mostly blocked for the request
limit), a real screen reader, native select keyboard behavior outside headless
Chromium, other browsers, physical phones, HTTPS. The development database was
not connected to by the app or these probes.

## Part 2 recheck: 2026-12-25 (evening)

Overall: **FAIL**. The T1 and D3 symptoms are fixed and the listed suites passed in
the final regression, but the D3 fix opens a way to see a protected page without
a session check (D4), and `cards-01` is flaky (T2). Spec: [[api-integration-spec]].
Build: [[api-integration-build]]. Tree: uncommitted on `b6b7b67`. No application
code and no existing test was changed. Browser probes used disposable SQLite
stacks, synthetic users and no provider requests.

### 1. T1: fixed

Every action now reads the address when it happens (`latest()` in
`card-search.tsx`). `npm run test:e2e -- --production --grep cards-02` passed
15 of 15 (before: failed 7 of 11).

### 2. D3 and session protection

Passed on `/dashboard`, card search and card page, in Chromium:

- During a held recheck the content is invisible, out of the accessibility tree
  and not reachable with Tab.
- Revocation, expiry, sign-out here and in another tab (also during an in-flight
  check, with the old 200 delivered late), account switch (notified, unnotified
  and in flight) removed the content and never showed it again, including on
  Back, Forward and a persisted `pageshow`.
- `/auth/me` 503, network failure, invalid body (and timeout on search) removed
  the content from the DOM. Recovery fetches a fresh page.
- Same-user re-login works (after a reload where D5 applies). A later recheck
  hides and restores without a server refresh.
- Unsent text, set search, scroll (1280 and 360px; card page) survive repeated
  `focus`, `visibilitychange` and `pageshow`, with no card or RSC request.
- Real back/forward cache was reached only while signed in (`/dashboard`). After
  sign-out, revocation or outage Chromium did not restore the page.

Keeping hidden data in the DOM during a check: no weakening found. The spec and
READMEs promise hiding, not removal; the data stays readable to developer tools
and extensions.

Skipping the refresh for the same user: **yes, it weakens protection** (D4). It
also makes two documentation statements inaccurate (L1).

### 3. cards-01: test defect

The `signIn` helper (`tests/e2e/cards.spec.ts`, line 37) clicks as soon as the
server-rendered form is visible. If React has not hydrated, the browser submits
natively (`POST /login`), the page reloads with an empty form, and
`toHaveURL` times out. In all 8 traced failures the second sign-in click was
before hydration; in the 2 traced passes both clicks were after it. Delaying the
scripts reproduces it at will, and signing in after hydration then works. The
password goes in the POST body, never the address. It is hydration time, not a
first compile: `/login` was already compiled. Fix: make the helper wait until the
form is interactive. I did not change it.

Every run used a new, cold Next build directory.

| Dev runs (awake unless noted) | Passed | Failed |
| --- | --- | --- |
| Full suite, plain | 7 | 3 (two while the laptop was sleeping) |
| Full suite, traced | 6 | 0 |
| `cards-01` alone | 8 | 2 |
| `cards-01` alone, 20 busy processes on 10 cores | 1 | 9 |
| Same, traced | 2 | 8 |
| `cards-11` alone, idle / loaded | 10 / 6 | 0 / 0 |

Plain full-suite failures: run 1 `auth-03` (a baseline test) and `cards-06`;
run 2 `cards-01` and `cards-11`; run 5 `cards-01`. Runs 1 and 2 overlapped
system sleep in `pmset -g log` (17:19-17:30). `auth-03`, `cards-06` and
`cards-11` did not fail again in 14 later full runs, so I attribute them to
sleep; that is from timing, not a trace. Later runs used `caffeinate`.

### 4. Other fixes

| Fix | Result |
| --- | --- |
| `data_source` | PASS: "an external service" before a search, then the provider's name |
| Card wording | PASS: loading, unavailable and hidden states; dashboard wording unchanged |
| Announcements and focus | PASS in the DOM: loading, loaded, not found; focus kept after each retry |
| Image host validation | PASS: scheme, slash, uppercase, `:443`, space and `user@` rejected; `next build` fails |
| "1 matching sets" | Unchanged, waiting for the user |

### Defects

**D4, medium, new with the D3 fix: after a tab return, Back shows an earlier
protected page without a check.** The old `router.refresh()` after each check
also discarded pages kept from earlier client navigation; the same-user path now
keeps them (`use-protected-session.ts`, line 42).

1. Sign in, open `/dashboard`, click "Browse cards".
2. Return to the tab (fire `focus`), then revoke the session, or make
   `/auth/me` fail and return to the tab again so the page is hidden.
3. Press Back.

The dashboard, with the account email, stays on screen. The same happens from a
card page to the search page in an outage. Current code: 9 of 9 (dashboard
revoked, dashboard outage, card outage, 3 each). A scratch copy with the old
shell and hook: 0 of 9 stayed visible (6 flashed briefly). Without a tab return
both versions show the page. A possible fix is to check the session whenever a
kept page is shown again, which would also cover D6.

**D5, medium, older than part 2: the sign-in form stays on "Signing in…".**
After signing in, any return to `/login` in the same tab (own sign-out, expiry,
revocation, sign-out elsewhere) shows a disabled form until reload. Same on
`b6b7b67`. The form stays locked after success (`login-form.tsx`, lines
106-108) and Next keeps the page. It affects signing back in to card pages
(criterion 14).

**D6, medium, older than part 2: Back after leaving for the landing page.** Sign
in, click the PokéFolio brand link, sign out in another tab (or revoke), press
Back: the dashboard and email stay on screen. Same on `b6b7b67`. Card pages in
this case flash and then redirect.

**T2, medium (test): `cards-01` is flaky** (section 3). `cards-06` uses the same
helper, and `auth.login` in `auth-fixtures.ts` also clicks without waiting.

**L1, low:** `src/lib/auth/README.md` says same-user revalidation replaces stale
client state, and `tests/e2e/README.md` (line 168) says a notification triggers
`/me` and server validation. Neither happens now for the same user.

### Regression

One at a time, `NEXT_TELEMETRY_DISABLED=1`, all exit 0.

| Check | Result |
| --- | --- |
| Lint, `tsc --noEmit`, `npm run build` | no errors |
| Backend | 184 passed, 0 skipped |
| `test:api`, `auth`, `session`, `register`, `login`, `dashboard`, `navigation`, `cards` | 10, 15, 16, 17, 21, 12, 19, 34 passed, 0 skipped |
| `test:runner`, `proxy`, `login:integration`, `dashboard:integration` | PASS |
| `test:e2e -- --production` | 28 passed |
| Baseline names | none missing (107 backend, 110 Node, 17 E2E) |

Tracked test changes are additions only (`test_cards_swap.py`; harness lines).
Git cannot compare the untracked `test_cards.mjs` and `cards.spec.ts`; my
earlier `cards-08`, `cards-09` and hostile-address case are present.

Added: `cards-11` (sign-out in another tab during a check) and its row in
`tests/e2e/README.md`, correcting the card count there to 11. D4-D6 have no test
in the suite. [[project-notes]] still counts 27 browser scenarios; there are 28.

Not verified: a real screen reader, a real tab switch (events were dispatched),
other browsers, phones, HTTPS, real provider data. The development database was
not connected to.

## Part 2 final recheck: 2026-12-25 (focused)

**PASS.** Spec: [[api-integration-spec]]. Build: [[api-integration-build]].
Tree: uncommitted on `b6b7b67`. No application code or test was changed.

- **D4, D6: fixed.** Temporary browser script, isolated E2E runner, production
  mode: dashboard, search and card page; Back from an in-app page (after a tab
  return) and from the home page; revocation, sign-out in another tab and `/me`
  503. All 18 cases ended on sign-in or "unverified", with no protected content
  in any sampled frame or DOM change after Back. Three card cases first failed
  only because my script allowed the wrong path for the expected 401; they
  passed on rerun.
- **D5: fixed.** Sign out and back in within one tab worked; a double click sent
  one login request.
- **T2: fixed** by review (submit disabled until hydration) and `cards-16`.
  `cards-01` was not rerun here.
- Review of the gate, shell, provider, forms and sign-out found no new defect.
- `test:auth`, `dashboard`, `navigation`, `login`, `protected`, `cards`: 15, 12,
  19, 21, 12, 34 passed, 0 skipped. `test:e2e -- --production --grep cards-1`:
  7 passed (`cards-10` to `cards-16`).
- `git diff`: committed tests have additions only; other changes under `scripts/`
  and `tests/` are harness, README and reporter-pattern edits.

Not verified: the full regression (builder's run relied on), a real tab switch or
back/forward cache restore, a browser replaying an old payload, other browsers,
phones, HTTPS, a screen reader.
