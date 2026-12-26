# PASS: sealed product support, part 1 (backend), with three open defects

Spec: [[sealed-product-support-spec]]. Build: [[sealed-product-support-build]].
Back to [[index]]. Tested 2026-12-26, uncommitted, branch
`feature/sealed-product-support`. Part 2 is not tested. Scripts and raw logs:
`/tmp/pf-sealed-tester.tInTAt/`; builder's full run: `/tmp/pf-sealed-verify.ZzVmeS/`
(file checksums still matched).

## Criteria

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

## Defects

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

## Classification

No single cards or accessories let in; nothing sealed left out (every row without
number and rarity was kept). Borderline: two "Basic Energy Box", "Double Album
Box", four pencil cases (type Other or Collection). "Mini Tin Display" and "Battle
Deck Display" are multi-packs typed Tin or Deck, while "... Case" is Case.

## Existing tests

Diff holds only the approved changes; nothing removed or loosened. The
SQLite-only foreign key omission hides no real risk: SQLite does not enforce keys
by default, PostgreSQL builds from models and migrated databases both have it.

## Added

`backend/tests/test_sealed_races.py`, 3 PostgreSQL race tests (pass).

## Not verified

No live provider request; development database untouched; only 4 of 222 groups
sampled; browser, frontend and criterion 9 are part 2; other suites and build rely
on the builder's run; two real sync processes were not started.
