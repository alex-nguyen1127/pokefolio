# Portfolio dashboard spec

Status: **approved by the user on 2026-12-25**, including the existing test
changes listed below and stopping the app. Applying migration `0006` to the development
database is not yet approved.
Related: [[index]], [[project-notes]], [[test-baseline]], [[api-integration-spec]],
[[card-provider-guide]].
Branch: `feature/portfolio-dashboard`.

## Goal

A signed-in user can record buying and selling cards, see what they own and what
it is worth, open one holding for its details, and review or correct their
transaction history.

## User decisions

- Each printing (normal, holofoil, reverse holofoil and so on) is tracked
  separately.
- Profit and loss use average cost.
- The dashboard shows saved prices with their date. A "Refresh prices" button
  updates only owned cards last checked over 24 hours ago. Nothing else refreshes
  prices in bulk.
- Mistakes are fixed by deleting a transaction and entering it again. A delete is
  refused if it would mean more copies sold than owned at any point.
- Past dates are allowed, today is the default, and future dates are not.
- New tests for the feature, plus regression testing of everything before it.

## Rules for the numbers

- A **holding** is one card in one printing. Its transactions are applied in date
  order, then in the order they were entered.
- A buy adds `quantity x price` to cost. A sale removes `quantity x average cost`
  and adds `quantity x (sale price - average cost)` to realized profit. Selling
  every copy resets the average.
- Current value is `quantity x saved market price` for that printing. Unrealized
  profit is value minus remaining cost.
- Totals add up the rounded amounts shown for each holding, so the page always
  adds up exactly.
- A holding with no market price shows "Unavailable", never $0. It is left out of
  total value and unrealized profit, and the page says how many were left out.
  Its cost is shown separately, so totals always compare like with like.
- Decimal arithmetic on the server only, rounded to cents only for output. The
  browser never calculates money. All amounts are USD; fees and taxes are not
  tracked.
- Worked example, also a test: buy 2 at 75.00, buy 1 at 85.00, sell 1 at 100.00
  leaves 2 copies, average 78.33, cost 156.67 and realized profit 21.67.

## Design: part 1, backend

### Database: migration `0006`, additive

- `transactions.printing`: nullable text. Empty means "not specified".
- `transactions.traded_on`: the date, without a time or time zone. Existing rows
  get the UTC date of `transacted_at`. New rows default to today.
- An index for a user's transactions by card and date.
- Tests use disposable databases only. Applying it to the development database
  needs a separate yes, after a backup.
- The user's existing 3 Charizard V transactions are then set to `holofoil`, the
  only printing TCGdex prices for that card. The user confirmed they are holofoil.

### Printings

Printing names belong to the app, and each provider adapter translates its own
names into them, so a change of card API does not affect saved transactions. The
form offers the printings known for the card plus "Not specified", which has no
market value.

### Endpoints

All keep the existing owner check, CSRF check and generic errors. Existing
endpoints keep working for requests that do not use the new fields.

- `POST /users/{id}/transactions`: also accepts optional `printing` and
  `traded_on`. An unknown printing for the card, or a future date, returns 422.
  One day of leeway allows for time zones ahead of the server.
- `DELETE /users/{id}/transactions/{transaction_id}`: 204, 404 if it is not the
  user's, or 409 if later sales depend on it.
- `GET /users/{id}/transactions`: unchanged apart from the added `printing` and
  `traded_on`. Two existing tests require it not to change when card details are
  refreshed, so it carries no card details.
- `GET /users/{id}/portfolio/history`: used by the history page. The same
  transactions with card name, set, number and image, newest date first, with
  paging and optional filters for text, type, card, and from and to dates.
- `GET /users/{id}/portfolio?q=&set=&sort=&order=&page=`: totals, 24 holdings per
  page, count, and the sets owned. Sort by value, profit, name, quantity or date
  last traded; default is value, highest first. Unpriced holdings sort last.
  Totals always cover the whole portfolio, not only the filtered rows.
- `GET /users/{id}/portfolio/{card_id}`: every printing owned of one card, with
  its numbers, price date and transactions. Also works after all copies are sold.
- `POST /users/{id}/portfolio/refresh-prices`: refreshes up to 20 owned cards,
  oldest check first, through the existing card service and its request limits.
  Returns how many were updated, failed and remain.

### Safety

- Buys, sales and deletes all lock the user row first, as buys and sales do now.
  Under that lock, the running quantity for the card and printing is checked
  across all dates, so a backdated sale or a delete cannot take it below zero.
- No database transaction is held during a provider call.
- The list uses a fixed number of queries, however many holdings there are.

## Design: part 2, frontend

Read the relevant guides in `node_modules/next/dist/docs/` first (see AGENTS.md).
All pages use the existing protected shell, so its session protection applies.

- **Dashboard `/dashboard`**: keeps the "Welcome to your dashboard" heading and
  replaces the placeholder. Totals for value, cost, unrealized and realized
  profit, "Refresh prices" with progress, then holdings with search, set filter,
  sort and pages. A table on wide screens and cards on phones.
- **Holding `/dashboard/holdings/[cardId]`**: the details above, Buy and Sell
  buttons, its transactions, and a link to the card's page.
- **Buy or sell form**: opened from the card page and the holding page. Fields:
  type, printing, quantity, price per card and date. Selling shows how many are
  owned. The market price is shown as a hint, not filled in. Double submits are
  blocked. If a save times out, the form says it may have been saved and points
  to the history instead of retrying.
- **History `/dashboard/transactions`**: newest first, with filters and pages.
  Delete asks for confirmation and names the transaction.
- Search, filters, sort and page are in the URL, so reload and Back work, and
  signing in returns to the same view.
- Every page has loading, empty, no-match, error with retry, and not-found
  states. With no holdings, the dashboard says "Your portfolio starts here" and
  links to Browse cards.
- Navigation gains "Dashboard" and "History". Profit and loss use words or signs,
  not color alone. Keyboard and screen-reader accessible, and usable at 360 px.

## Out of scope

Editing a transaction in place, card condition, graded cards, fees, other
currencies, CSV import or export, value-over-time charts, automatic price
updates and deployment.

## Tests

Follow the patterns in [[project-notes]]. No automated test contacts a provider.

- Backend: `backend/tests/test_portfolio_*.py`: calculations, printings, dates,
  filters, sorting, paging, deletes, ownership, and PostgreSQL tests for a delete
  racing a sale.
- Frontend: `scripts/test_portfolio.mjs` with `npm run test:portfolio`.
- Browser: `tests/e2e/portfolio.spec.ts`, scenarios named `portfolio-NN`, listed
  in `tests/e2e/README.md`.
- **Regression:** the full existing suite, lint, type check and build run once on
  each part's final code. Compare with [[test-baseline]] and with the card tests
  added since. Only failing tests are repeated, and each failure is explained.

### Existing tests that must change

Approved by the user on 2026-12-25. No other existing assertion may change; if one
seems to need it, stop and ask.

1. `test_revision_chain` in `backend/tests/test_sessions.py`: newest migration
   `0005` becomes `0006`.
2. `scripts/test_dashboard.mjs` line 131 and
3. `scripts/test_dashboard_page.py` line 124: both expect the placeholder text
   "not available yet", which this feature removes. They will expect the new
   empty-portfolio text instead.

4. `check_round_trip` in `backend/tests/test_cards_migration.py` (approved
   separately the same day): it compares the database with the models at `0005`,
   which `0006` makes untrue. The same exact comparison moves to `0006`: after the
   existing `0005` checks, upgrade to `0006`, compare, downgrade `0006`, then
   continue unchanged. No check is removed or loosened.
5. Approved by the user after part 2 was built:
   - `scripts/test_dashboard.mjs`: setup only (new source files in its compile
     list, `useSearchParams` in its navigation mock).
   - `scripts/test_protected_pages.mjs`: the `(portfolio)` group added to the guard.
   - `tests/e2e/safe-reporter.ts`: recognizes `portfolio-NN` names.
   - `cards-12` in `tests/e2e/cards.spec.ts`: waits for the page's own requests to
     finish before ending the session. No assertion or allowed response changes.

   The test in item 2, `test_dashboard.mjs` ("no browser initialization") fails on
   any browser request. It will allow only the new portfolio request, with an
   empty answer, and still fail on `/auth/me` or anything else.

## Delivery

1. Stop the app. Builder makes part 1 and runs the full suite once. Tester checks
   the criteria independently, mainly the money, ownership and locking rules.
2. The user approves or declines the development database migration.
3. The same for part 2. Tester focuses on the new pages and session protection.
4. Commit each part locally after it passes. Ask before pushing. If a part still
   fails after two rounds of fixes, stop and ask the user.

Notes: [[portfolio-dashboard-build]] and [[portfolio-dashboard-test]].

## Acceptance criteria

1. Buying and selling work from the card and holding pages, per printing, with
   past dates and no future ones.
2. No sequence of sales, backdated sales or deletes, including simultaneous ones,
   can make a quantity negative on any date.
3. The worked example and mixed-order, sell-all and rebuy cases give exact
   results. Totals equal the sum of the holdings they cover.
4. Unpriced and "not specified" holdings are never valued at $0 and never distort
   profit.
5. Dashboard search, set filter, sorting and paging are correct, stable, and
   survive reload, Back and signing in again.
6. The holding page shows the right numbers and transactions for each printing.
7. History filters and paging work. Deleting updates every number, and is refused
   with a clear reason when sales depend on the transaction.
8. Refresh updates only owned cards over 24 hours old, respects the request
   limits, and keeps saved prices when the provider fails.
9. A user can never read, change or delete another user's data, and signed-out
   visitors receive no portfolio content.
10. Loading, empty, no-match, error and not-found states appear correctly.
11. Migration `0006` upgrades and downgrades on disposable databases and keeps
    existing rows.
12. All existing tests pass, apart from the approved changes above, and all new
    tests pass.
