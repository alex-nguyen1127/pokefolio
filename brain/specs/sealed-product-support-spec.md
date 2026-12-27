# Sealed product support spec

Status: **approved by the user on 2026-12-26**, including the TCGCSV downloads, the
test changes listed below and stopping the app. Applying migration `0008` to the
development database is not yet approved.
Related: [[index]], [[project-notes]], [[api-integration-spec]],
[[card-provider-guide]], [[portfolio-dashboard-spec]],
[[portfolio-analytics-spec]], [[test-baseline]].
Branch: `feature/sealed-product-support`.

## Goal

A signed-in user can find sealed products next to cards, record buying, selling
and opening them, and see cards and sealed products as one portfolio.

## User decisions

- Source: TCGCSV, a free daily copy of TCGplayer data. No key or account.
- The whole sealed list is saved in the app's database and updated once a day
  while the app runs.
- One search page with All, Cards and Sealed. All shows both in separate sections.
- Included: packs, bundles, booster boxes, Elite Trainer Boxes, tins, blisters,
  collections, decks and cases, with a type filter. Accessories are left out.
- **Opened**: takes a product out of the holdings and counts its cost as spent.
  Pulled cards are added at $0 and linked to the product they came from.
- One combined total everywhere, with an All, Cards and Sealed switch on the
  dashboard, history and analytics, and a cards versus sealed split.
- Tests for the feature, plus regression testing of everything before it.

## What was checked, 2026-12-26

- TCGdex documents no sealed products.
- TCGCSV: 222 Pokémon groups. In four sampled groups, 749 products had no card
  number or rarity, and 537 of those had a market price. Price rows are USD, one
  per product. Files are refreshed around 20:00 UTC.
- Its rules: sync at most once a day, pause between requests, name the client, stay
  under 10,000 requests a day, no calls from browsers.
- It is one person's project with no written license. Review before any public
  launch, together with TCGdex's terms.

## Rules for the numbers

- A sealed holding is one product. It has no printing, and the price is for an
  unopened one.
- Buying and selling follow the existing average-cost rules, using the same
  functions as cards.
- **Opening** removes `quantity x average cost` from cost and subtracts it from
  realized profit. It is labelled "Opened", never shown as a sale.
- **A pull** is an ordinary purchase of a card, at $0 unless changed, that names
  the opening it came from. It cannot be dated before that opening.
- **Result of an opening** is what its pulls are worth at today's prices, minus the
  cost of what was opened. It counts every pull, even if sold since, and says how
  many have no price. It is information only and never enters the totals.
- No sequence of buys, sales, openings or deletes may take a quantity below zero on
  any date. An opening with linked pulls cannot be deleted until they are.
- Missing prices stay "Unavailable", never $0. Today's point still equals the
  dashboard, for each of All, Cards and Sealed.
- The switch changes totals as well as lists. Search and set filters do not.
- Decimal arithmetic on the server only. USD only.

Worked example, also a test: buy 1 box at 50.00, open it, add a pull at 0.00 whose
market price is 30.00. Value 30.00, cost 0.00, unrealized 30.00, realized -50.00,
total profit -20.00, and the opening's result is -20.00.

## Design: part 1, backend

### Database: migration `0008`

New tables, following the card tables:

- `sealed_products`: app-owned ID, name, type, set name, set (when matched),
  image, and when it was last seen.
- `sealed_external_ids`: provider's ID to app ID, so the source can be replaced.
- `sealed_prices`: latest low, mid, high and market price per source and currency.
- `sealed_price_history`: one row per successful daily check, for products any user
  has ever traded. Rows are only added.
- `sealed_sync`: when each provider group was last updated.

Changes to `transactions`:

- `card_id` may be empty, `sealed_product_id` is added, and exactly one is set.
- `type` also allows `OPEN`, only for sealed products.
- `opened_from`: optional link from a card purchase to an opening.

Existing rows are unchanged. The downgrade refuses to run while sealed
transactions exist, rather than deleting them. Tests use disposable databases
only. Applying it to the development database needs a separate yes, after a
backup.

### Provider

- A `SealedProvider` interface in `backend/app/sealed/`, one adapter for TCGCSV, and
  a `SEALED_API_PROVIDER` setting, as for cards. No provider name, URL or field
  leaves the adapter.
- Calls go through the existing gateway code, in a separate instance with its own
  limits, so trouble with one source never pauses the other. The client name stays
  generic, with no personal or project details.
- A product is sealed if it has neither a card number nor a rarity and is not an
  accessory. Its type comes from its name. When unclear, the type is "Other".
- Sets are linked to the app's card sets only on an exact name match, ignoring the
  provider's prefix such as "SWSH09: ". Otherwise the provider's name is kept.

### Daily update

- Runs in the background like the daily card check, under the same
  `POKEFOLIO_DAILY_PRICES=true` setting. It is off in every test.
- Once per published update: one request to see if there is a new one, the group
  list, prices for each group, and product lists only when new or changed. About
  450 requests the first time. At least 250 ms between requests, never more than
  1,000 a day.
- Each group is saved in its own transaction, so a restart continues where it
  stopped. No transaction is open during a request.
- A failure keeps the saved data and is retried the next hour. A product or price
  missing from a good answer is kept, but its price becomes unavailable.
- Buying a product saves its current price as the first point of its history.

### Endpoints

All need a signed-in user. Portfolio ones are owner only, with the existing CSRF
check, errors and no-store headers.

- `GET /sealed?q=&set=&type=&page=` and `GET /sealed/filters`: search the saved list,
  24 per page, newest set first. They never call the provider, and say if the first
  download has not finished.
- `GET /sealed/{id}`: details, prices and price date.
- `POST /users/{id}/portfolio/transactions`: buy, sell or open a sealed product, or
  buy a pulled card.
- `GET /users/{id}/portfolio/sealed/{product_id}`: one sealed holding, its
  transactions, and each opening with its pulls and result.
- `kind=card|sealed` on the existing portfolio, history and analytics endpoints.
  Without it they cover everything. Sealed rows are marked as sealed. The cards
  versus sealed split is a new field beside the existing splits.
- `GET /holdings`, and `GET` and `POST /users/{id}/transactions`, stay as they are,
  for cards only.
- Deleting works as now for every kind.

List and analytics endpoints keep a fixed number of queries.

## Design: part 2, frontend

Read the relevant guides in `node_modules/next/dist/docs/` first (see AGENTS.md).
New pages use the existing route groups and protected shell.

- **Search `/dashboard/cards`**: All, Cards and Sealed. All shows up to four
  matching sealed products with "See all", then the card results as today. Space is
  reserved so nothing jumps. Sealed has its own set and type filters. If one source
  fails, the other still works.
- **Sealed product `/dashboard/sealed/[id]`**: image, type, set, prices with their
  date, and Buy, Sell and Opened.
- **Sealed holding `/dashboard/holdings/sealed/[id]`**: the numbers, transactions and
  openings.
- **Opened**: asks for quantity and date, explains that the cost counts as spent,
  then offers to add pulled cards. Pulls can also be added later. Each is found with
  the card search and has a printing, quantity and price, starting at $0.
- **Dashboard, history and analytics**: the switch, a "Sealed" label on rows,
  "Opened" in history and its filter, and the new split.
- "Refresh prices" stays for cards. Sealed prices show their own date, with a note
  that they update daily.
- Everything is in the URL, so reload, Back and signing in return to the same view.
- Loading, empty, no-match, error, not-found and first-download states. Keyboard and
  screen-reader accessible, and usable at 360 px.
- Sealed images load from one more allowed host, set in `next.config.ts`. Anything
  else shows a placeholder.

## Out of scope

Condition or damaged boxes, expected value of unopened packs, barcode scanning,
past prices from TCGCSV's archive, alerts, other currencies and deployment. No new
packages.

## Tests

Follow the patterns in [[project-notes]]. No automated test contacts a provider.

- Backend: `backend/tests/test_sealed_*.py`: the worked example, a comparison with
  a separate reference calculation over random mixed histories, adapter and type
  rules, the daily update (limits, resume, failure, off by default), swapping the
  provider, search, ownership, simultaneous opening and selling on PostgreSQL,
  speed, and migration `0008`.
- Frontend: `scripts/test_sealed.mjs` with `npm run test:sealed`.
- Browser: `tests/e2e/sealed.spec.ts`, scenarios `portfolio-24` onward. Synthetic
  sealed data in a new `scripts/e2e_sealed.py`.
- **Regression:** the full existing suite, lint, type check and build once on each
  part's final code. Independent suites run at the same time. Only failures are
  repeated, and each is explained. Logs are kept until the part is committed.

### Existing tests that must change

Approved by the user on 2026-12-26. No assertion may be removed or loosened.

1. `test_revision_chain` in `backend/tests/test_sessions.py`: newest migration
   `0007` becomes `0008`.
2. `check_round_trip` in `backend/tests/test_analytics_migration.py`: its exact
   comparison with the models moves to the newest migration, using the existing
   `later_migrations` helper.
3. `ProviderBoundaryTests` in `backend/tests/test_cards_swap.py`: the new adapter and
   its registration join the files allowed to name a provider, and the new
   provider's name joins the words banned everywhere else.
4. `scripts/e2e_backend.py`, a test helper: loads the synthetic sealed data.

Approved separately by the user the same day, after part 1 was first built:

- `test_provider_price_fields_stay_in_the_adapter` in
  `backend/tests/test_cards_acceptance.py`: also allows the new adapter,
  `tcgcsv.py`. The field names stay banned everywhere else.
- `test_history_analytics_and_due_cards_on_postgresql` in
  `backend/tests/test_analytics_migration.py`: its setup also applies the later
  migrations, so portfolio calculations can cover cards and sealed products by
  default. No check changes.

Allowed only if no tidy design avoids them, and reported afterwards:

5. Setup lines in `scripts/test_cards.mjs`, `test_portfolio.mjs`,
   `test_analytics.mjs` and `test_dashboard.mjs`: new source files in the list each
   one compiles.
6. `tests/e2e/cards.spec.ts`: waiting for the page's new sealed request before
   ending a session, as already done for its other requests. No newly allowed
   error responses.

Anything else: find a design that avoids it, or stop and ask before editing.

## Delivery

1. Stop the app. Builder makes part 1. Tester checks it, mainly the numbers, the
   changed transactions table, ownership and the daily update.
2. The user approves or declines migration `0008` on the development database.
3. Builder makes part 2. Tester focuses on search, opening and pulls, the combined
   totals and session protection.
4. Commit each part locally after it passes. Start the app, watch the first real
   download, and open a signed-in page in the normal setup before calling it ready.
5. Ask before pushing. If a part still fails after two rounds of fixes, stop and
   ask the user.

Notes: [[sealed-product-support-build]] and [[sealed-product-support-test]].

## Change 1: one combined search

Status: **approved by the user on 2026-12-26**, including the `sealedShown` change and
stopping the app. Requested the same day, after using the pages: cards and sealed products belong in one list, not
two areas. This replaces the separate sealed section described in part 2.

- **All** shows one "Results" list. Cards and products alternate from the top, each
  in its present order, until one runs out. Every tile is the same size. Sealed
  tiles carry a "Sealed" label, their type and price.
- One search box, one status line and one set of page buttons. Page N holds page N
  of both, so up to 24 cards and 24 products. The page count is the longer of the
  two. Example: "Page 1 of 3 · 60 cards and 12 sealed products". With no sealed
  match, the status line reads exactly as it does today.
- Text is matched against card names, and against product and set names. It needs 2
  characters or a filter, as cards do now.
- The set filter applies to both. A set not linked to sealed products shows only its
  cards. Rarity, card type and Pokémon type describe cards only, so choosing one
  shows only cards and says so.
- The list appears when both sources have answered, so nothing jumps. If one fails,
  the other is shown with a short message and Try again.
- The All, Cards and Sealed switch stays, as a way to narrow the list. Cards and
  Sealed work as they do now.
- Opening a result and going Back, reloading and signing in return to the same list.
- No change to the endpoints, the database or the number of calls to the card
  provider for a given page.
- Also fixed: the "Choose a printing" message that stays after a retry. The other
  open defect, in the sideways row, goes away with the row.

Tests: new ones in `scripts/test_sealed.mjs` and `tests/e2e/sealed.spec.ts`, and the
sealed scenarios that describe the old section are rewritten to describe the list.
One existing test file changes, with the user's approval: the `sealedShown` helper in
`tests/e2e/cards.spec.ts` waits for the combined list instead of the removed section.
No check changes. Then the full regression suite once, and a tester check.

Also approved by the user the same day, changing no check:

- The setup steps in `tests/e2e/sealed.spec.ts` and
  `tests/e2e/sealed-session.spec.ts` send the local date, as the pages do. Without
  it, those tests fail while the local date is behind UTC.
- `portfolio-31` in `tests/e2e/sealed.spec.ts` waits for its images before it
  removes its made-up answers. It does not ignore errors.

## Change 2: searching by set name finds the set's cards

Status: **approved by the user on 2026-12-26**, including the three test changes below
and stopping the app. Requested the same day: typing a set's name shows that set's cards next to its sealed products.

- Card search also matches set names. A set matches when every typed word is a whole
  word in its name, in any order, ignoring case, accents and punctuation. So
  "prismatic" and "prismatic evolutions" find Prismatic Evolutions, "evolutions" finds
  both sets with that word, and "fire" does not find Flashfire.
- Order: cards whose own name matches come first, as today. Then the cards of
  matching sets, by number: a set whose whole name was typed first, then newest first.
  A card appears once. The total counts both.
- It works wherever cards are searched: All, Cards, and adding pulled cards. All keeps
  alternating cards and sealed products.
- Rarity, card type and Pokémon type narrow the set's cards too. With a set chosen in
  the filter, only that set is searched.
- A search with no matching set behaves, and calls the provider, exactly as today.
- Each matching set takes one request to the card provider the first time, saved for
  24 hours in the same place as the set filter's results. At most 10 sets are used,
  and the page says when more matched and suggests the set filter.
- If a set's cards cannot be loaded, the rest is shown and marked as incomplete, as
  today. Saved cards are searched the same way when the provider is unavailable.
- Matching happens in the app, not in the provider's file, so a replaced card source
  works the same. No database change.
- The search box hint says that set names work.
- Also fixed: a failed Sealed search says "sealed products", not "your portfolio data".

Tests: new `backend/tests/test_cards_set_names.py`, additions to
`scripts/test_sealed.mjs` and a new browser scenario. Existing tests that must change,
because they search "synthetic", a word in the made-up card sets' names, and expect no
cards. All are in `tests/e2e/sealed.spec.ts`:

- `portfolio-24`: expects those cards with the 5 sealed products. Its "No cards match"
  check moves to a word that only sealed products have.
- `portfolio-30` and `portfolio-34`: search a word that only sealed products have, with
  the count that goes with it. What they check stays the same.

Then the full regression suite once, and a tester check.

## Change 3: three fixes to set name search

Status: **requested by the user on 2026-12-26** ("fix those three issues first, then
start the app"). No existing test may change; if one must, stop and ask the user.

1. **Longer set names.** Cards and sealed products find the same sets:
   - "and" and "&" count as the same, in both searches. So "Sword and Shield" and
     "Black and White" work either way.
   - A set also matches when its whole name was typed and every other word is in its
     series name. So "XY Evolutions" finds Evolutions, "Scarlet & Violet 151" finds
     151 and "EX Dragon" finds Dragon. A series name alone does not match every set in
     that series. Uses the saved series names and asks the provider for nothing.
   - Sealed search keeps its present matches and also finds products whose set name
     holds every typed word, ignoring case, accents and punctuation. So "mcdonalds"
     finds McDonald's products.
2. **One slow set.** Every set keeps the time it had before this change. A set that
   ran out of time is asked last for the next 5 minutes, so searching again shows the
   other sets' cards. The first such search can still take 10 seconds and is marked
   incomplete. Giving each set a share of the time was tried first and dropped on
   2026-12-26: it made slow but working sets fail and paused the provider.
   Accepted by the user on 2026-12-26, both rare and only with a very slow provider:
   loading everything can take an extra search, and a set filter that joins a search's
   fetch of a lately stuck set can fail once.
3. **Wrong message.** No page about sealed products says "your portfolio data" when it
   was the product that failed to load.

Tests: additions to `backend/tests/test_cards_set_names.py`, a `test_sealed_*.py` file
and `scripts/test_sealed.mjs`. Then the full regression suite once and a tester check.

## Change 4: sorting search results

Status: **approved by the user on 2026-12-26**, including the two test changes, stopping
the app, and applying migration `0009` to the development database after a backup, once
the tester passes. Requested the same day: sort by highest to lowest, lowest to highest, alphabetically and card
number.

**What was checked.** Card search answers carry no prices, and only 4 of the 150 saved
cards have one. The daily price list already downloaded for sealed products also
covers single cards. In three sampled sets, 467 of 468 cards were found in it by
number and had a price. A simple name rule links 148 of the 206 card sets to it. Most
of the rest are promos, McDonald's collections and trainer kits.

**The choices**, in a "Sort by" list on the search page, for All, Cards and Sealed:

- Best match: today's order, and still the default.
- Price: high to low, and Price: low to high.
- Name: A to Z.
- Card number: 1, 2, 10, then lettered numbers such as TG01. Equal numbers: newest set
  first. Sealed products have no number and come after the cards.

**Rules**

- A chosen sort covers every match, not only the page shown. In All, cards and sealed
  products form one sorted list of 24 per page instead of alternating.
- Items without a price come last in both price orders and say "Price unavailable".
  They are never treated as $0.
- A card can have several versions. Its price here is the lowest market price among
  the versions of that exact card, shown as "From $X" when there are several. Special
  pattern versions listed as separate products do not count towards it.
- A price is linked to a card only when set, number and name all agree. Otherwise it is
  unavailable, never guessed.
- These prices are for searching. The card page, portfolio, history and analytics keep
  their own prices, so a small difference is possible, and no saved number changes.
- Card tiles show the price in every view.
- The choice is in the address and survives paging, filters, reload, Back and signing
  in. Changing it returns to page 1. If one source fails, the other is still shown
  sorted, with the present message.

**Design**

- Migration `0009`: one new table of card list prices (set, number, name, lowest market
  price, whether there are several versions, when saved). It changes no existing table
  or row. Applying it to the development database needs a backup and the user's yes.
- The daily download saves these prices from the files it already reads. No request is
  added per day. The first run after the update reads the product lists once more,
  about 450 requests, inside the existing limits.
- A new `GET /search` answers sorted searches for all three views from the card search
  and the saved sealed list. Without a sort, the pages make exactly today's requests.
- The text, set-name and filter rules, the 10-set limit and the saved answers are
  shared with the present search. No extra request to the card provider for a sort.

**Not included:** the dashboard, which already sorts by value, profit, name, quantity
and date, and sorting by profit or release date in search.

**Tests:** `backend/tests/test_search_sort.py`, additions to the sealed sync tests in a
new file, `scripts/test_search_sort.mjs` and `tests/e2e/search-sort.spec.ts`. Existing
tests that must change:

1. `test_revision_chain` in `backend/tests/test_sessions.py`: newest migration `0008`
   becomes `0009`.
2. The round trip in `backend/tests/test_sealed_migration.py`: it applies later
   migrations and then expects only the tables of `0008`. It must undo them first. No
   check changes.

`scripts/e2e_sealed.py`, a helper, also gets made-up card prices. If anything else is
forced, stop and ask the user. Then the full regression suite once, and a tester check.

## Acceptance criteria

1. Sealed products can be found by name, set and type, alone and in one list with
   cards.
   Accessories and single cards do not appear among them.
2. The daily update respects the source's rules, resumes after a stop, never loses
   saved data, and never runs in tests.
3. Buying, selling and opening work with past dates and no future ones, and no
   sequence, including simultaneous ones, takes a quantity below zero.
4. The worked example is exact, and results match a separate calculation.
5. Pulls are linked to their opening, and its result follows the rules above.
6. All, Cards and Sealed totals agree between the dashboard and analytics, and
   Cards plus Sealed equals All.
7. A portfolio without sealed products gives the same numbers as before.
8. Unpriced products are never valued at $0.
9. Every new page and switch survives reload, Back and signing in again, works at
   360 px and by keyboard, and shows its states correctly.
10. No user can read or change another's data, and signed-out or ended sessions
    show no content.
11. Migration `0008` keeps every existing row, upgrades and downgrades on
    disposable databases, and refuses to discard sealed transactions.
12. The sealed source can be replaced without changing saved transactions.
13. All existing tests pass, apart from the approved changes above, and all new
    tests pass.
