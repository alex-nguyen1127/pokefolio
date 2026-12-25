# API integration build

Related: [[api-integration-spec]], [[api-integration-test]],
[[card-provider-guide]], [[index]].

## Status: part 1 (backend) tested; D1 and D2 fixed, not yet re-tested (2026-12-25)

Part 2 (frontend) is not built. Nothing is committed or deployed. Migration
`0005` has **not** been applied to the development database, which is still at
`0004`.

**Until `0005` is approved and applied:** `npm run app:start` exits with code 3
(pending migrations), and this backend must not be run by hand against the
development database. Recording a transaction and every card endpoint read the
new `cards` columns and would fail.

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
