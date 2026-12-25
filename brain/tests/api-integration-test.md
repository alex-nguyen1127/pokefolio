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
