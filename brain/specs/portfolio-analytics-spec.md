# Portfolio analytics spec

Status: **approved by the user on 2026-12-25**, including the three existing test
changes, installing `recharts` and `react-is`, and stopping the app. Applying
migration `0007` to the development database is not yet approved.
Related: [[index]], [[project-notes]], [[portfolio-dashboard-spec]],
[[api-integration-spec]], [[card-provider-guide]], [[test-baseline]].
Branch: `feature/portfolio-analytics`.

## Goal

A signed-in user can see how their collection has performed over time, what it is
made of, and which holdings did best and worst. The app starts keeping market
price history to make this possible.

## User decisions

- Prices are saved once a day while the app runs, for owned cards, and whenever a
  price is refreshed. This replaces the earlier rule that prices update only when
  a card is opened or "Refresh prices" is clicked.
- Gaps carry the last known price forward and are marked as estimated. No price is
  invented for days before the first saved one.
- Performance shows value against cost, and total profit, over 1 month, 3 months,
  1 year or all.
- Allocation is by set, card or rarity, with a switch.
- Best and worst: top 5 each by percentage, with a switch to dollars, for cards
  still owned. Sales are listed separately by realized profit.
- Charts use Recharts, a new package (MIT), and each has a table.
- Tests for the feature, plus regression testing of everything before it.

## Already built and reused

Average cost, realized and unrealized profit and total value come from
`backend/app/services/portfolio.py`. Analytics must use the same functions, so
both pages always agree. No second version of the calculations.

## Rules for the numbers

- **A day** is a calendar day in the user's own time zone, sent by the browser.
  A price saved on the evening of October 29 belongs to October 29, not to the
  next day in UTC. Trades use their saved trade date.
- **Holdings on a day** come from replaying the transactions dated up to that day.
  Nothing about past portfolios is stored, so adding, backdating or deleting a
  transaction corrects the whole history.
- **Price on a day** is the last one saved by the end of that day. If none was
  saved that day, the earlier one is used and the day is estimated.
- If a check succeeds but finds no market price for a printing, that is recorded
  too and stops the old price being carried forward.
- **Value** covers holdings that have a price that day. It is compared with the
  cost of those same holdings, never with the cost of unpriced ones. The day says
  how many were left out. With holdings but no prices, value is "Unavailable",
  not $0. With no holdings, value is $0.
- **Total profit** is realized profit to date plus unrealized profit of priced
  holdings. Realized profit and total cost go back to the first purchase.
- **Today's point** equals the dashboard totals exactly.
- **Percentage return** is unrealized profit divided by remaining cost. A holding
  that cost $0 has no percentage and is ranked in dollars only.
- Best lists only holdings in profit, worst only those at a loss, so a holding is
  never in both. Unpriced holdings are counted but not ranked.
- **Allocation** is each group's share of priced value: the 8 largest groups and
  "Other". Shown percentages add up to 100.0. No rarity shows as "Unknown".
- Decimal arithmetic on the server only. The browser converts amounts to numbers
  only to position marks; every amount shown as text is the server's.

Worked example, also a test: buy 2 at 75.00 and 1 at 85.00, sell 1 at 100.00, all
on day 1. No price until day 3 (90.00), none on day 4, 80.00 on day 5.

| Day | Cost | Realized | Value | Total profit | Estimated |
| --- | --- | --- | --- | --- | --- |
| 1, 2 | 156.67 | 21.67 | Unavailable | Unavailable | no |
| 3 | 156.67 | 21.67 | 180.00 | 45.00 | no |
| 4 | 156.67 | 21.67 | 180.00 | 45.00 | yes |
| 5 | 156.67 | 21.67 | 160.00 | 25.00 | no |

## Design: part 1, backend

### Database: migration `0007`, additive

- New table `card_price_history`: card, source, currency, printing, market price
  (nullable), the provider's own price time, and when the app saved it. One row
  per printing per successful check. Rows are only ever added.
- Indexed by card and saved time.
- Prices already saved are copied in, dated when their card was last checked, so
  history starts with what the app already knows. `card_prices` is unchanged.
- Existing tables are untouched. Tests use disposable databases only. Applying it
  to the development database needs a separate yes, after a backup.

### Saving prices

- History is written in the same transaction as the current price, in the one
  place prices are saved, so every refresh is covered whatever started it.
- **Daily check:** a small task inside the backend looks every hour for owned
  cards not checked yet that UTC day and refreshes them, oldest first, through the
  existing card service. It works in small batches with pauses, leaves room in the
  request limit for people using the app, stops when the provider is paused, and
  does not retry a failed card until the next hour.
- It is **off unless `POKEFOLIO_DAILY_PRICES=true`**. The app runner sets this;
  tests and other servers do not, so no test can contact a provider.
- It holds no database transaction during a provider call, survives any error,
  and stops cleanly with the app, including on hot reload. A second copy running
  at once is harmless.
- Days when the app is not running are gaps. The page says so.

### Endpoints

Owner only, with the existing session checks, errors and no-store headers.

- `GET /users/{id}/analytics/performance?range=&tz=`: range `1m`, `3m`, `1y` or
  `all`, and an IANA time zone. An unknown value returns 422. Returns the first
  price date and, for each point: date, total cost, priced cost, realized profit,
  value, total profit, unpriced count and estimated. Points are daily. "All"
  switches to weekly past two years, always keeping the first and last day. If
  that is still over 1,000 points, the step widens evenly to stay within 1,000, so
  a very old trade date cannot make the request expensive.
- `GET /users/{id}/analytics/breakdown`: totals, allocation by set, card and
  rarity, best and worst by percentage and by dollars, and realized profit per
  holding with sales.

Each uses a fixed number of queries. A test with 500 holdings, 5,000 transactions
and a year of daily prices must answer in under 2 seconds.

## Design: part 2, frontend

Read the relevant guides in `node_modules/next/dist/docs/` first (see AGENTS.md).

- **Analytics page `/dashboard/analytics`**, in the existing `(portfolio)` route
  group and protected shell, with an "Analytics" link in the navigation.
- **Summary:** value, cost, unrealized, realized and total profit.
- **Performance:** two charts, value against cost and profit (realized and total),
  sharing one range switch. Estimated stretches are dashed, and the line is not
  drawn where value is unavailable. If some holdings are unpriced, the page says
  how many, and cost is also shown for the priced ones.
- **Allocation:** horizontal bars with share and amount, switchable by set, card
  or rarity.
- **Best and worst**, and **sales by realized profit**, linking to each holding.
- Range, split and ranking are in the URL, so reload, Back and signing in again
  return to the same view.
- States: loading, error with retry, no holdings ("Your portfolio starts here"),
  no saved price yet (offers "Refresh prices"), and a single day of prices (shows
  a point and explains that the line grows daily).
- Every chart has a "Show as table" option with the same numbers. Lines differ by
  label and dash as well as color, tooltips work by keyboard and touch, motion
  respects the reduced-motion setting, and all of it is usable at 360 px.
- Recharts loads only on this page.

### New package

`recharts`, plus `react-is` which it requires. Exact versions are pinned and
`package-lock.json` is committed. This is the only install allowed.

## Out of scope

Prices from before the app saved them, portfolio-versus-market comparison, tax
reports, exports, alerts, other currencies and deployment.

## Tests

Follow the patterns in [[project-notes]]. No automated test contacts a provider.

- Backend: `backend/tests/test_analytics_*.py`: the worked example, a comparison
  with a separate reference calculation over random histories, time-zone and
  daylight-saving edges, gaps, vanished prices, backdating and deletes, sold-out
  and unpriced portfolios, ranking and allocation, ownership, speed, the daily
  check (limits, failure, pause, shutdown, off by default), and migration `0007`.
- Frontend: `scripts/test_analytics.mjs` with `npm run test:analytics`.
- Browser: scenarios `portfolio-13` onward in a new `tests/e2e/analytics.spec.ts`,
  listed in `tests/e2e/README.md`. The names keep the existing reporter unchanged.
- **Regression:** the full existing suite, lint, type check and build once on each
  part's final code. Only failures are repeated, and each is explained. Logs are
  kept until the part is committed.

### Existing tests that must change

Approved by the user on 2026-12-25. No other existing test may change; if one seems to
need it, first look for a design that avoids it, then stop and ask before editing.

1. `test_revision_chain` in `backend/tests/test_sessions.py`: newest migration
   `0006` becomes `0007`.
2. `check_round_trip` in `backend/tests/test_cards_migration.py` and
3. `check_round_trip` in `backend/tests/test_portfolio_migration.py`: both compare
   the database with the models at `0006`, which `0007` makes untrue. Each will
   apply every later migration, make the same exact comparison, undo them, and
   continue unchanged. No check is removed or loosened. Because later migrations
   are found automatically, these two will not need changing again next time.
4. Approved by the user on 2026-12-26: `holdSessionCheck` in
   `tests/e2e/cards.spec.ts` no longer calls `page.unroute`, which raised an error
   while card images were loading and made `cards-10` fail now and then. No check
   changes.

## Delivery

1. Stop the app. Builder makes part 1. Tester checks it, mainly the numbers, days,
   daily check and ownership.
2. The user approves or declines migration `0007` on the development database.
3. Builder makes part 2. Tester focuses on the page matching the dashboard,
   accessibility and session protection.
4. Commit each part locally after it passes. Ask before pushing. If a part still
   fails after two rounds of fixes, stop and ask the user.

Notes: [[portfolio-analytics-build]] and [[portfolio-analytics-test]].

## Acceptance criteria

1. Every successful price check adds to history, and no refresh can change or
   remove earlier history.
2. The daily check covers each owned card at most once per UTC day when it
   succeeds, respects the request limits, and never runs in tests.
3. The worked example is exact, and today's point equals the dashboard totals.
4. Days follow the user's time zone, including around midnight and clock changes.
5. Gaps are marked as estimated, and unpriced holdings never count as $0 or
   distort profit.
6. Backdating or deleting a transaction corrects past days.
7. Allocation adds up to 100.0% and to the priced value.
8. Best, worst and sales lists follow the rules above in both rankings.
9. The page works at 360 px and by keyboard, and each chart's table matches it.
10. Reload, Back and signing in again keep the view. All states appear correctly.
11. No user can read another's analytics, and signed-out or ended sessions show no
    content.
12. Migration `0007` upgrades and downgrades on disposable databases and keeps
    existing rows.
13. All existing tests pass, apart from the approved changes above, and all new
    tests pass.
