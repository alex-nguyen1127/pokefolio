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
