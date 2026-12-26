# API integration build

Related: [[api-integration-spec]], [[api-integration-test]],
[[card-provider-guide]], [[index]].

## Status (2026-12-25)

- Part 1 (backend) is tested and committed as `b6b7b67`. Migration `0005` has
  since been applied to the development database by the coordinator.
- Part 2 (frontend) failed its first test (see [[api-integration-test]]). The
  findings are fixed, except "1 matching sets", as are D4, D5, D6, T2 and L1
  from the recheck. Not yet retested, committed or deployed. See "Part 2: fixes
  after the recheck" at the end.

The sections up to "History" describe part 1 as it was built.

## What changed

- Endpoints, all signed-in only: `GET /cards`, `GET /cards/sets`,
  `GET /cards/filters`, `GET /cards/{card_id}`.
- `backend/app/cards/`: the neutral types and `CardProvider` interface, the
  gateway (only outbound HTTP, shared limits), single-flight, cache and card
  storage, the service, the registry and the TCGdex adapter.
- `backend/app/api/routes/cards.py`, `schemas/card.py`, `models/card_data.py`,
  new columns in `models/card.py`, migration `0005`.
- `httpx` moved from `requirements-dev.txt` to `requirements.txt`.
- Tests: `tests/test_cards_*.py` and `tests/card_fixtures.py`.
  `tests/proxy_backend.py` now blocks provider network access, which also covers
  the login, dashboard and E2E runners that import it.
- The one approved existing assertion: expected head `0004` to `0005`.

## Fixes for the test note's defects

### D1: simultaneous cache refreshes gave a 500

- **Cause:** `write_cache` read the row, then updated it (`session.merge`), and
  another writer's cleanup could delete it in between (`StaleDataError`).
  A new test also showed a second failure on PostgreSQL: two writers each held
  their own row while removing the other's expired one (`DeadlockDetected`).
- **Fix** (`cards/storage.py`): the write is one insert-or-update statement
  (PostgreSQL and SQLite). Cleanup runs afterwards in its own transaction. A
  database error from either is logged as a warning, with the error type only,
  and the request still returns the fetched data.
- **Rest of the module:** `save_card`, `save_detail`, `save_sets` and
  `save_series` also read before writing, but the rows they update (cards and
  sets) are never deleted, and price rows are removed without a row count check.
  They are unchanged. A failure in them still fails the request, since the
  response needs the saved app IDs and details.

### D2: the app's own time budget paused all card calls

- **Cause:** `get_json` counted every timeout as a provider failure, including a
  call that started with almost none of the 10-second budget left.
- **Fix** (`cards/gateway.py`, `Deadline.seconds` in `cards/types.py`): a call
  cut off by the budget counts only if it had at least half of the whole budget
  (5 seconds) to answer. Connection errors and 5xx always count. No call is cut
  off any sooner or later than before.
- **Trade-off:** a hanging call that starts with under 5 seconds left is not
  counted. The next request gives it a full budget, so an unresponsive provider
  still trips the pause after 3 counted failures.
- **Not changed:** a consistently slow series lookup still returns
  `incomplete`, saves no partial result and is retried after 5 minutes.

New tests: `tests/test_cards_cache.py` (5, two on PostgreSQL), 2 in
`test_cards_gateway.py` and 2 in `test_cards_api.py`. No existing test changed.

## Configuration

None are secret and none are required.

| Setting | Default | Allowed |
| --- | --- | --- |
| `CARD_API_PROVIDER` | `tcgdex` | a registered provider |
| `CARD_API_CALLS_PER_MINUTE` | 60 | 1-600 |
| `CARD_API_PAGE_SIZE` | 24 | 1-100 |

An invalid value gives 503 `Card provider is not configured` on card endpoints
only. A limit below about 24 is too low to load set series.

## How to run

Tests, from `backend/` (no provider is contacted):

```sh
.venv/bin/python -m unittest discover -s tests -v
```

The app, only after the migration is approved. From `backend/`:
`.venv/bin/python -m alembic upgrade head` (changes the development database),
then from the root `npm run app:start`. Card endpoints are at `/api/cards` and
need a session cookie.

## Test results

Full regression after the D1 and D2 fixes, one suite at a time,
`NEXT_TELEMETRY_DISABLED=1`, all exit codes 0.

| Check | Result |
| --- | --- |
| Backend unittest | 183 passed, 0 skipped, PostgreSQL included |
| Lint, type check, `npm run build` | no errors |
| `test:api`, `auth`, `session`, `register`, `login`, `dashboard`, `navigation` | 10, 15, 16, 17, 21, 12, 19 passed |
| `test:runner`, `proxy`, `login:integration`, `dashboard:integration` | PASS |
| `test:e2e`, dev and `--production` | 17 and 17 passed |

The build rewrote two import paths in the ignored `next-env.d.ts`; they were
restored.

## Live check

35 GET requests to TCGdex (limit 40), about one per second, no key: 30 API
calls and 1 image by hand, then 4 through the built gateway and adapter. Saved
responses were also replayed through the adapter. Temporary files were removed.

Confirmed: search shape (ID, number, name, sometimes image) and no paging
needed; each `eq:` filter and a combination; `,` and `|` act as OR; `not:` after
`like:` is literal; `Type: Null` works; both apostrophes and `Poke`/`Poké` work
with `|`; `/sets` is oldest first without series; `/series/tcgp` lists 15 Pocket
sets; TCGplayer USD by printing under `pricing.tcgplayer`; unknown card is 404;
a name in place of an ID returns some other card; `/low.webp` serves an image.

Nothing the design relies on differed. Details worth knowing:

- Some old cards have the rarity text `None`. It is treated as no rarity.
- Some IDs contain a literal `%` or `!` (`exu-%3F`), so IDs are fully encoded.
- A rarity list holding every Pocket rarity returned only Pocket cards, so those
  names are hidden from the filter choices.
- The largest filter-only match list was about 2 MB, under the 5 MB limit.

## Decisions

- **No foreign key on `cards.set_id`.** With one, the existing
  `test_portfolio.py`, which creates only three tables, failed. The column is
  still the app set ID; sets are never deleted.
- `image_large_url` replaces the spec's "image base": adding `/low.webp` is
  TCGdex knowledge, so the adapter returns both full URLs.
- Added `cards.checked_provider` so the named data source stays correct after a
  provider switch.
- `list_series` is separate from `list_sets`. Series take about 22 calls and only
  `/cards/sets` needs them; search needs 2. A failed lookup waits 5 minutes.
- Cards from a set missing from the saved set list are hidden, so a new Pocket
  set cannot slip through.
- An upstream 404 for a saved card is remembered for 24 hours; the card is
  shown stale.
- Connection errors count toward the 3-failure pause, like timeouts and 5xx.
- Search cache: at most 200 entries and 50 million characters.

## Limitations

- **After a provider outage, rarity, card type and Pokémon type searches of saved
  cards find only cards whose details were opened.** Search results do not carry
  those fields. Name and set searches cover all saved cards.
- A brand new set is missing from search for up to 7 days.
- Existing (unlinked) cards stay as they are, so searching the same card creates
  a second app card. A matching tool is out of scope.
- One TCGplayer price is shown per printing name TCGdex gives. Some sets have
  separate first-edition and unlimited printings (the tester saw Neo Genesis
  Lugia and Jungle Scyther). Base Set Charizard and Charmander have only the
  unlimited product's price, labelled `holofoil` or `normal`; their 1st Edition
  and shadowless variants have no TCGplayer price and are omitted. Whether part 2
  should label this needs the user's decision.
- Limits, pauses and single-flight hold within one worker and reset on restart.
- The 10-second budget covers provider calls; a stalled DNS lookup could overrun.
- Commercial use of TCGdex data and images is unreviewed.

## History: the blocked attempt

An earlier attempt on 2026-12-25 targeted `pokemontcgapi.com`. Its live check
found the account's trial had expired on 2026-11-22 (`403 TRIAL_EXPIRED` on card
requests), so nothing was built. The spec was rewritten for TCGdex.
`POKEMONTCGAPI_KEY` is unused.

## Part 2: frontend

Spec: [[api-integration-spec]].

### What changed

- `/dashboard/cards` (search) and `/dashboard/cards/[id]` (card), in
  `src/app/(cards)/`. Components in `src/components/cards/`, address state and
  image rule in `src/lib/cards/`, validated API calls in `src/lib/api/cards.ts`.
- "Browse cards" link in the signed-in navigation.
- `next.config.ts`: image host setting `NEXT_PUBLIC_CARD_IMAGE_HOST`.
- Tests: `scripts/test_cards.mjs` (`npm run test:cards`, 23),
  `tests/e2e/cards.spec.ts` (cards-01 to cards-07) and the synthetic provider
  `scripts/e2e_cards.py`.
- Test harness only: `e2e_backend.py` registers that provider, `test_e2e.py` sets
  a synthetic image host, and `safe-reporter.ts` also names `cards-NN`. No
  existing test or assertion changed. No backend application change.

### Decisions and deviations

- **Separate `(cards)` route group.** The `(protected)` layout cannot see a
  page's address and redirects to `next=/dashboard`, which would lose the search.
  Each card page runs the same `requireProtectedSession` check with its full
  address before rendering. FastAPI still checks every request. The existing
  layout, auth code, proxy and `safeReturnPath` are unchanged.
- The card address carries the search as ordinary query fields. The back link is
  rebuilt from them, so it can only point at the search page.
- `%`, `#`, `\` and control characters are removed from search fields, because
  `safeReturnPath` refuses them and the sign-in return would be lost.
- Search changes use `history.pushState`, so they need no server round trip.
- The set list is searchable through a "Find a set" box beside a grouped select.
- The search page names the data source once a search has answered (see the
  fixes below).

### How to run

```sh
npm run test:cards
npm run test:e2e -- --grep cards-
npm run app:start    # then sign in and use "Browse cards"
```

The last command uses the development database and the real provider.

### Test results

One suite at a time, `NEXT_TELEMETRY_DISABLED=1`, all exit codes 0.

| Check | Result |
| --- | --- |
| Lint, type check, `npm run build` | no errors |
| Backend unittest | 183 passed, 0 skipped |
| `test:api`, `auth`, `session`, `register`, `login`, `dashboard`, `navigation`, `cards` | 10, 15, 16, 17, 21, 12, 19, 23 passed |
| `test:runner`, `proxy`, `login:integration`, `dashboard:integration` | PASS |
| `test:e2e`, dev and `--production` | 24 and 24 passed |

Both pages were viewed in Chromium at 360px and 1280px with synthetic data; the
filter grid was adjusted. Screenshots and temporary scripts were deleted. No
provider was contacted and the development database was not touched.

### Not verified

- The pages against real provider data and images, including first `/cards/sets`
  timing and a long real set list.
- A real screen reader, other browsers, physical phones and HTTPS.

## Part 2: fixes after testing

Findings are in [[api-integration-test]]; requirements in
[[api-integration-spec]].

### T1: a filter change right after Clear sent the old filters

- **Cause:** actions built on the rendered search state, which trails the address
  by a moment after `pushState`.
- **Fix** (`cards/card-search.tsx`): every action reads the address at the time of
  the action. Text typed in that moment is no longer overwritten when the render
  arrives. `cards-02` is unchanged.

### D3: returning to the tab wiped the page

- **Cause:** the recheck unmounted the page while loading, then `router.refresh()`
  gave the session provider a new key, which rebuilt everything.
- **Fix:** while rechecking, `dashboard-shell.tsx` keeps the page mounted but
  `invisible`, `inert` and `aria-hidden`, then restores focus.
  `use-protected-session.ts` skips the server refresh only when the same user ID
  and email were on screen before the check and are verified after it.
  `refreshSession` now resolves with that user.
- **Unchanged protection:** sign-out, revocation, a verification error or another
  user removes the page. Signing in again after any of those still asks the
  server for a new keyed subtree. `authenticated-cards.tsx` keeps its new key per
  server validation.
- A change announced by another tab while a check is in flight now starts a second
  check, keeping the page hidden. The unconditional refresh used to cover this.
- **Differences:** during a recheck the page's data is now in the DOM (hidden),
  and a same-user return no longer refreshes server content or card data.

### Other findings

- The card search response has a new `data_source` field, the adapter's
  `display_name`. The search page shows it after the first search answers; before
  that it says "an external service", since the set and filter responses have no
  such field.
- Card pages use card wording for loading, unavailable and hidden states.
- The card page announces loading, the loaded card and "Card not found". Focus
  moves to a stable element when a retry button is used.
- `next.config.ts` rejects a malformed `NEXT_PUBLIC_CARD_IMAGE_HOST`. `README.md`
  and [[card-provider-guide]] say to rebuild production after changing it.
- **Not fixed: "1 matching sets".** The existing `test:cards` case asserts that
  exact text, and existing tests may not change without the user's approval.

### Tests and results

Added: 10 `test:cards` cases, `cards-10` and one swap test. In `test_cards.mjs`
the mock can now hold back a render, and it compiles two more files. No existing
test body changed. Before the fixes, 8 of the first 9 new cases failed (the ninth
guards removal, which already worked), as did the swap test. The in-flight case
failed before its fix, and `cards-10` failed with the old hook.

| Check | Result |
| --- | --- |
| Lint, type check, `npm run build` | exit 0 |
| Backend unittest | 184 passed, 0 skipped |
| `test:api`, `auth`, `session`, `register`, `login`, `dashboard`, `navigation`, `cards` | 10, 15, 16, 17, 21, 12, 19, 34 passed |
| `test:runner`, `proxy`, `login:integration`, `dashboard:integration` | PASS |
| `test:e2e -- --production` | 27 passed |
| `test:e2e` (dev) | first run 26 passed, 1 failed (`cards-01`); next four runs 27 passed |
| `test:e2e -- --production --grep cards-02`, 10 times | 10 of 10 passed |

The one `cards-01` failure was a URL check in its sign-in return steps. It did not
recur in four full runs or six runs of that scenario, and its cause is unknown.

Run as before: `npm run test:cards`, `npm run test:e2e -- --grep cards-`.

Not verified: a real screen reader, a real tab switch (tests fire `focus`), other
browsers and phones.

## Part 2: fixes after the recheck

Spec: [[api-integration-spec]]. Findings: [[api-integration-test]].

### What changed

- **D4, D6** (kept pages shown without a check). Cause: Next keeps left pages
  mounted but hidden and shows them again without asking the server; only tab
  events triggered a check. Fix, in `use-protected-session.ts`, which every
  `DashboardShell` runs: a server validation is good for one showing. When a page
  is hidden it is covered in the DOM; when shown again, rebuilt from an already
  used payload, or the tab or document is left, it stays hidden until a new
  `/auth/me` succeeds for the same user. It is removed on failure or a new
  identity. `AuthProvider` gained `suspend()` and `snapshot`.
- **D5** (stuck "Signing in…"). Cause: the form stayed locked after success and
  the page was kept. Sign-in, registration and sign-out unlock when such a page is
  hidden, or if it was left while waiting. A visible pending request stays locked.
- **T2** (click before hydration). The sign-in and registration submit buttons are
  disabled in server HTML and until hydration. Inputs stay usable. No test helper
  changed.
- **L1:** both READMEs and the scenario count in [[project-notes]] updated.

### Behaviour to know

- Every Back to a kept protected page, and every tab return, shows the loading
  text until `/auth/me` answers. Same-user tab returns still keep unsent text, set
  search and scroll without extra card requests.
- Back to the search page keeps "Find a set" but not unsubmitted card-name text:
  the name box follows the address (`card-search.tsx`, unchanged).
- A kept card page re-requests its data when shown; FastAPI refuses an ended
  session.
- A new protected page must render inside `AuthProvider` and `DashboardShell`. A
  new route group must be added to the guard in `test_protected_pages.mjs`.

### Tests and results

New: `scripts/test_protected_pages.mjs` (`npm run test:protected`, 12) and
`cards-12` to `cards-16`. No existing test changed. Before the fix, 9 of the first
10 jsdom tests failed (the tenth is a structural guard) and all 5 scenarios
failed; card-page variants and the sign-in half of `cards-15` were confirmed
separately. Two jsdom tests added later (hide during a check, cover before
render) were added with the fix.

One run each on the final code, `NEXT_TELEMETRY_DISABLED=1`, all exit 0:

| Check | Result |
| --- | --- |
| Lint, type check, `npm run build` | no errors |
| Backend unittest | 184 passed |
| `test:api`, `auth`, `session`, `register`, `login`, `dashboard`, `navigation`, `cards`, `protected` | 10, 15, 16, 17, 21, 12, 19, 34, 12 passed |
| `test:runner`, `proxy`, `login:integration`, `dashboard:integration` | PASS |
| `test:e2e`, dev and `--production` | 33 and 33 passed |
| `cards-12` to `cards-16`, production | 3 of 3 runs passed |
| `cards-01` with 20 busy processes | 5 of 5 passed |

Run: `npm run test:protected`, `npm run test:e2e -- --grep cards-`.

Not verified: a real tab switch or back/forward cache restore (events were
dispatched), a browser replaying an old payload (only the jsdom test depends on
that detection), other browsers, phones, HTTPS and a screen reader.
