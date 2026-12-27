# Sealed product support build, part 1 (backend)

Spec: [[sealed-product-support-spec]]. Back to [[index]]. Part 2 (frontend) is not
built. Nothing is committed or deployed, and migration `0008` has not been applied
to the development database.

## What changed

Under `backend/`:

- `alembic/versions/0008_add_sealed_products.py`: five `sealed_*` tables, and
  `transactions` gains `sealed_product_id`, `opened_from`, type `OPEN` and an
  optional `card_id`.
- `app/sealed/`: the `SealedProvider` interface, type and accessory rules, the
  TCGCSV adapter and the registry.
- `app/services/sealed_sync.py`: the daily update. `app/services/sealed.py`:
  search, detail and one sealed holding.
- `app/api/routes/sealed.py`, `app/schemas/sealed.py`, `app/models/sealed.py`.
- Changed: portfolio, transaction and analytics services, routes and schemas,
  `main.py`, and `cards/gateway.py` (per-instance size limit, `get_text`).
- Tests: `tests/sealed_fixtures.py` and `tests/test_sealed_*.py` (36 tests).
- `scripts/e2e_sealed.py`: synthetic data for the browser tests.

## Endpoints

See `backend/README.md`. All need a signed-in user; money is a decimal string.

- Search returns `products` (`id, name, type, set_id, set_name, image_url,
  market_price, price_updated_at`), `page`, `page_size`, `total` and
  `first_download_complete`.
- Detail adds `currency, source, low_price, mid_price, high_price, checked_at`.
- Holding rows, ranked holdings, sales and history rows carry `kind`,
  `sealed_product_id` and `product_type`. For sealed rows `card_id` is null,
  `card_name` is the product name and `card_number` is empty.
- Breakdown adds `by_kind` and `opened_cost`, and `kind` on groups of the split by
  item.

## Daily update

Runs in its own thread under `POKEFOLIO_DAILY_PRICES=true`, 30 seconds after the
start and then hourly. Nothing is requested within 24 hours of the update already
saved. Otherwise: the update time, the group list, then per group the prices, and
the products when the group's modification time changed. About 446 requests the
first time and 224 plus changed groups later. At least 250 ms apart, at most 1,000
a UTC day, counted in `sealed_sync` with a 5-minute lease so only one process
downloads. Three failed groups in a row end the round.

## Run

From `backend/`:

```sh
.venv/bin/python -m unittest discover -s tests -p 'test_sealed_*.py'
```

To use it locally, back up the database, get the user's approval, then
`.venv/bin/python -m alembic upgrade head` and `npm run app:start`.

## Replace the provider

1. Add a module in `app/sealed/providers/` implementing `SealedProvider`
   (`app/sealed/provider.py`), one request per method, through the gateway.
2. Register it in `app/sealed/registry.py`.
3. Add its module to `ALLOWED` and its terms to the pattern in
   `tests/test_cards_swap.py`.
4. Before switching, insert `sealed_external_ids` rows that point its product IDs
   at the existing app IDs, with its group ID. Otherwise it creates duplicates.
   The matching tool is not built.
5. Set `SEALED_API_PROVIDER` and restart.

## Decisions

- Added beyond the spec's columns: `released_on` for "newest set first", `group_id`
  on the external IDs, and request count and lease on `sealed_sync`.
- Supplemental groups have no release date, so they list last; one of them
  otherwise carries today's date.
- Service functions and routes default to everything. `/holdings`,
  `GET /transactions`, a card's holding, the daily card check and the price refresh
  ask for cards explicitly.
- The foreign key on `sealed_product_id` is left out only when SQLite builds tables
  from the models (tests). Migrated databases have it.
- Sales list realized profit excludes openings; `opened_cost` accounts for them.

## Limitations

- New products in a group are found when its modification time changes. It is not
  verified that the source always changes it.
- `first_download_complete` is true once every group has been tried, even if some
  failed and are still being retried.
- The accessory rules matched nothing in the four sampled groups, so they are
  tested only on made-up names.
- The current frontend does not expect sealed rows; do not record sealed
  transactions on the development database before part 2.
- No live request has been made to the source. Review its terms before any public
  launch.

## Sample check

The four sampled groups give 749 sealed products, 537 with a price: Tin 263,
Collection 171, Deck 79, Blister 68, Other 59, Case 54, Bundle 23, Elite Trainer
Box 22, Booster Pack 8, Booster Box 2. None were excluded as accessories.

## Verification

The full suite, lint, type check and build are run on the final code, in parallel
and then one at a time. Each suite's exit code is in `/tmp/pf-sealed-verify.ZzVmeS/exit.txt`, with its log
beside it.

# Part 2 (frontend) and download fixes

Spec: [[sealed-product-support-spec]]. Built 2026-12-26 on top of `9f803b7`, not
committed or deployed.

## What changed

- New: `src/components/sealed/` (search views, product, holding, trading and
  pulls), `src/lib/api/sealed.ts`, `src/lib/sealed/search.ts`, pages
  `/dashboard/sealed/[id]` and `/dashboard/holdings/sealed/[id]`.
- Changed: the All, Cards and Sealed switch and sealed rows on the search,
  dashboard, history and analytics pages. `CardSearch` only gained a slot and keeps
  its view on Clear. The server's empty-dashboard check now asks the combined
  history, so a sealed-only portfolio is not shown as empty.
- `next.config.ts`: `NEXT_PUBLIC_SEALED_IMAGE_HOST`, default the source's image
  host (not verified against a live answer).
- Tests: `scripts/test_sealed.mjs` (`npm run test:sealed`),
  `tests/e2e/sealed.spec.ts` (portfolio-24 to 27 and 29 to 31; 28 is in `sealed-session.spec.ts`),
  `backend/tests/test_sealed_download.py`.
- Existing tests: `scripts/test_cards.mjs` compiles six more files, and
  `tests/e2e/cards.spec.ts` waits for the sealed section before ending a session.

## Daily download fixes (`backend/app/services/sealed_sync.py`)

- Three failures in a row still end a round, but failed groups then go last and
  back off (next round, then 2, 4, 8, 16, at most 24 hours). The first download is
  finished once every group has been tried. A group's row reuses `request_count`
  for failures in a row and `lease_until` for when it is due; no migration.
- A group dated within a day of the update time keeps its saved release date, or
  none. A set really released that day is affected only until the next update.
- An update time before 2000 or over a day ahead counts as today's.
- When another process holds the lease, the next round is when it ends.

## Run

```sh
npm run test:sealed
npm run test:e2e -- --grep "portfolio-(2[4-9]|3[01])"
cd backend && .venv/bin/python -m unittest discover -s tests -p 'test_sealed_*.py'
```

The app needs migration `0008` and `npm run app:start`. Do not deploy from this note.

## Decisions and limits

- The switch is a set of radio buttons, so its "All" is not confused with the
  analytics range button "All".
- History names a pull's opening by reading the openings list; the backend is
  unchanged apart from `has_history` below.
- A pull's date starts at the opening's date and can be changed.
- Allocation by set shows a card set and a sealed set separately when their names
  were not matched by the backend.
- Right after Back the page is rendered again from the server (existing session
  gate behaviour), which can empty a box typed in within that moment.
  portfolio-24 failed intermittently on this and now waits for the new page.

Test counts after fix round 1: backend 320, sealed pages 16, browser 64 on `next dev` and on a
production build.

## Fix round 1 (tester defects 1 to 8)

See [[sealed-product-support-test]] and [[sealed-product-support-spec]].

1. Pull search has Previous and Next paging and a set filter.
2. The breakdown answer has a new `has_history` field, so analytics keeps the
   numbers when everything was opened. The start message alone means no
   transactions in that view.
3. The sealed preview returns to the whole card search after a lost session.
4. Failed printings show a message and Retry; saving without a printing must be
   chosen.
5. Names wrap (`wrap-anywhere`) on the new and changed pages.
6. Start message and realized profit wording fit each view.
7. Openings are numbered; closing the pull form focuses the button that opened it.
8. The sealed preview is a short row of one fixed height (it scrolls sideways on
   narrow screens), with one box for loading, empty and failed.

## Change 1: one combined search

See "Change 1" in [[sealed-product-support-spec]].

- All is one "Results" list. Cards and products alternate, page N asks both for
  page N, and there is one status line and one pager. The separate sealed section
  is gone. Cards and Sealed views work as before.
- `card-search.tsx` takes an optional `Results` component and exports its tile,
  warnings, error, section and pager. Alone it renders as before.
- The combined results are in `src/components/sealed/catalog.tsx`.
- Products are asked for after the card answer (not at the same time), so an ended
  session is found out once. A card failure other than 401 does not stop it.
- A product opened from All has `?from=all` and leads back to the same list.
- The "Choose a printing" message now leaves on Retry.
- `sealedShown` in `tests/e2e/cards.spec.ts` waits for the list, or for the prompt
  when there is no search (nothing is listed or asked then).

Run: `npm run test:sealed` and
`npm run test:e2e -- --grep "portfolio-(2[4-9]|3[0-2])"`.

Test counts: backend 320, sealed pages 22, browser 65 on `next dev` and on a
production build.

### Change 1, fix round 1

Defects in [[sealed-product-support-test]], all in `src/components/sealed/catalog.tsx`.

1. Back lost the scroll position: the list now shows the last answers for the same
   search until the new one arrives (also in the Sealed view). The portfolio hook
   and its rule are unchanged, and the session gate still hides the page.
2. A failed source with a page past the other's end: no "of N" smaller than the
   page, and "Go to page 1" beside Try again.
3. Try again and Search again keep what is on screen.

Added portfolio-33 and 34 and three page tests. The `sealedShown` comment was
corrected.

Known, not changed: after browser Back at 360 px both All and Cards land 248 px
lower. The signed-in header is briefly shorter while the session is checked, and
the browser adds the difference back.

After fix round 1: backend 320, sealed pages 25, browser 67 on `next dev` and on a
production build with `TZ=UTC`. In local time after 00:00 UTC, portfolio-27, 28,
29 and 31 fail: their setup posts no `traded_on`, so the server dates it with the
UTC day, a day ahead of the browser.

### Change 1, fix round 2

- Setup posts in `sealed.spec.ts` and `sealed-session.spec.ts` send the browser's
  local date, so they no longer fail while local time is behind UTC.
- portfolio-31 race, confirmed on the production build (8 of 40 copies failed):
  the image handler threw "Route is already handled!" after the test had started
  `unrouteAll`. The test now waits for its image requests first.
- Back in the Sealed view lost the scroll position: a product's address has no
  `kind`, so the hidden page read it as All and mounted the Sealed search afresh
  on return. The catalogue now holds the Sealed view's last answer, shown only for
  the same search. Added portfolio-35 and a page test.

Run: `npm run test:e2e -- --grep "portfolio-(2[4-9]|3[0-5])"`.

Test counts after fix round 2: backend 320, sealed pages 26, browser 68 on `next
dev` and on a production build, run while local time was behind UTC; the sealed
browser specs also pass with `TZ=UTC`.

## Change 2: searching by set name finds the set's cards

See "Change 2" in [[sealed-product-support-spec]].

- `backend/app/cards/service.py` appends the cards of matching sets to the name
  matches; `set_names.py` does the word matching; `storage.search_saved` does the
  same for saved cards. No database, adapter or provider text change.
- A first set-name search costs the name search plus one search per matching set
  (at most 10); a repeat within 24 hours costs none. A search matching no set is
  unchanged.
- `more_sets` is in the response only when more than 10 sets matched.
- The hint names set search; the Sealed view's failure says "sealed products".
- Within a set the card source's own order is kept (TCGdex: by number).
- portfolio-24, 30 and 34 now use a sealed-only word where they expected no cards.

Run: `cd backend && .venv/bin/python -m unittest discover -s tests -p 'test_cards_set_names.py'`,
`npm run test:sealed`, `npm run test:e2e -- --grep "portfolio-36"`.

Test counts: backend 334, sealed pages 27, browser 69 on `next dev` and on a
production build.

## Change 3: three fixes to set name search

For [[sealed-product-support-spec]].

- Longer names: "and" counts as "&" (`backend/app/cards/set_names.py`). A set also
  matches when its whole name was typed and every other word is in its saved
  series name; such a match ranks with the wholly typed names, then newest.
  Saved-card fallback does the same. Series come from the database only.
- Sealed search also finds every product whose set name holds all typed words.
- Slow sets: see fix round 2 below.
- The product page now says "sealed products" when the product fails to load. A
  failed holding load still says "your portfolio data".

### Change 3, fix round 2 (replaces the time limits of the first build and round 1)

For [[sealed-product-support-spec]]; findings in [[sealed-product-support-test]].

- No set has a time limit of its own. `types.py`, `flight.py` and `gateway.py` are
  as at `ab5a8d3`, and so are timeouts, pause counting and joined calls.
- A set whose request ran out of time is remembered for 5 minutes (a `missing:`
  cache entry) and asked after the other sets; loading it clears this. Only the
  order of asking changes. A set not asked for lack of time is not remembered.
- The time-share tests added earlier in Change 3 (never committed) were replaced.

Behaviour to know:
- The first search that meets a hanging set can take 10 s and show none of the
  sets ranked after it.
- A hanging set that is the only one not saved counts towards the pause on each
  repeat, as at `ab5a8d3`.

Run: `cd backend && .venv/bin/python -m unittest discover -s tests -p 'test_cards_set_names.py'`
(also `-p 'test_sealed_search.py'`), `npm run test:sealed`.

Test counts: backend 348, sealed pages 28, browser 69 on `next dev` and on a
production build.

## Change 4: sorting search results

For [[sealed-product-support-spec]].

- "Sort by" on All, Cards and Sealed (`?sort=`, left out for Best match). Sealed
  has no "Card number", as products have none.
- `GET /search` returns one sorted list (`services/search.py`); the pages without a
  sort ask what they asked before.
- Migration `0009` adds `card_list_prices`, filled from the files the daily
  download already reads. A card links only when set, number and name agree
  (`services/card_prices.py`). Card tiles in search show the price, "From" the
  lowest version, or "Price unavailable".

Request counts: the first run after the update makes about 446 requests (stamp,
groups, two per group for 222 groups), inside the 1,000 a day. Later days are as
before.

Linking on the saved real data: 178 of 206 card sets link to a group. Cards priced:
Prismatic Evolutions 180/180, Brilliant Stars 186/186, Base Set 100/102 (Machamp
is not in the price list; "Impostor"/"Imposter Professor Oak" differ in spelling).
Unlinked sets (28): the 20 trainer kits (one group holds two half decks with
overlapping numbers), Best of game, Poké Card Creator Pack, Unseen Forces Unown
Collection, Pokémon Futsal 2020, Miscellaneous Promos, Sample, W Promotional,
Yellow A Alternate.

Existing tests changed, as the spec allows: the expected head in
`test_sessions.py` is `0009`; the round trip in `test_sealed_migration.py` undoes
and reapplies later migrations. No check changed. `scripts/e2e_sealed.py` also
saves made-up card prices.

Run: `npm run test:search-sort`, `npm run test:e2e -- --grep "portfolio-3[789]"`,
`cd backend && .venv/bin/python -m unittest discover -s tests -p 'test_search_sort.py'`
(also `-p 'test_sealed_card_prices.py'`). The app applies `0009` when next updated.

Test counts: backend 365, sealed pages 28, sorted search 9, browser 72 on
`next dev` and on a production build.
