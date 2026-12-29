# Performance

What was slow, what was changed in December 2026, and how to measure it again.

## Results

Median times of one request at a time, on the same computer and the same data, with the memory limit of the live
server (192 MB for Node). The data is made up and larger than a shop usually has: 80,000 bills, 15,000 online orders,
24,000 variants in 8 stores, 30,000 customers and 10,800 returns and exchanges. A real shop with less data was
already faster than the first column, but gets slower the same way as it grows.

### Till

| | Before | After | Queries |
|---|---|---|---|
| Bills that can be exchanged | error 503 after 11.5 s | 29 ms | 86 → 3 |
| Search a bill to exchange | error 503 after 10.6 s | 30 ms | 84 → 3 |
| Search a bill to return | 3.5 s | 12 ms | 29 → 3 |
| One bill with what can be returned | 175 ms | 6 ms | 5 → 3 |
| All till sessions together | 8.3 s | 46 ms | 1004 → 7 |
| Bill list | 223 ms | 15 ms | 12 → 8 |
| Order list | 37 ms | 30 ms | 8 → 8 |
| Save a bill of 5 lines | 123 ms | 44 ms | 58 → 25 |
| Save an online order of 3 lines | 58 ms | 37 ms | 55 → 30 |

### Dashboards

| | Before | After | Queries |
|---|---|---|---|
| CRM dashboard, all stores and years | 2.1 s | 682 ms | 10 → 5 |
| CRM dashboard, one month | 1.7 s | 137 ms | 9 → 5 |
| CRM dashboard, one store | 1.9 s | 142 ms | 9 → 5 |
| Customer insight | 1.1 s | 593 ms | 7 → 5 |
| Ecommerce dashboard | 1.0 s | 88 ms | 11 → 7 |

### Reports

| | Before | After | Queries |
|---|---|---|---|
| Item register, one year | 12.7 s | 145 ms | 4 → 2 |
| Item register with filters | 1.2 s | 253 ms | 5 → 3 |
| Sales and returns by item | 2.2 s | 343 ms | 4 → 2 |
| Sales by brand | 1.7 s | 481 ms | 4 → 2 |
| Brand summary | 1.7 s | 512 ms | 5 → 3 |
| GST summary | 1.1 s | 98 ms | 4 → 2 |
| Sales overview | 773 ms | 51 ms | 7 → 3 |
| Sales by channel | 965 ms | 68 ms | 6 → 2 |
| Best products | 940 ms | 150 ms | 6 → 2 |
| Customer cohorts | 1.3 s | 973 ms | 8 → 4 |

### Exports

| | Before | After | Queries |
|---|---|---|---|
| Products | server ran out of memory | 141 ms | ? → 3 |
| Item register, one month | no answer in 20 s | 571 ms | ? → 3 |
| Item register, one year | no answer in 20 s | 765 ms | ? → 3 |
| Stock | 911 ms | 411 ms | 11 → 7 |
| Online orders | 530 ms | 468 ms | 6 → 22 |
| Customer insights | 869 ms | 561 ms | 7 → 3 |

With 12 people opening tills, reports and exports at the same moment, the old code ran out of memory after 9 answers.
The new code answered all 69 requests of the test. Lists and reports are also sent compressed, which makes them five
to twenty times smaller on the way to the browser.

The answers were compared with those of the old code on 438 addresses and are the same, apart from two things:

- Lines of the same bill now always come in the same order in the item registers (by item code). Before, the order
  could change between two pages, so a line could be missing or shown twice.
- The ecommerce admin's stock list failed with an error when it was filtered by stock state on more than 32,000 stock
  rows. It works now.

## What was changed

- **Joins on variants.** Reports compared variant ids as text, which read the whole variant table for every bill. Use
  `variantIdOf()` from `dashboard.service.js` for ids inside bill lines.
- **Returns and exchanges.** The till read all returns once per bill on the screen. `returnRecords.js` now reads those of
  all bills at once.
- **Register summaries.** One query per table for all registers instead of several queries per register.
- **Stock.** `applyChanges()` in `stock.service.js` changes all lines of a bill in four queries. When the branch lacks
  something, the older way runs, item by item, because goods then come from other branches.
- **Exports.** They read only the columns of the file. The products export used to load every product with its stock in
  every store and all pictures.
- **Signing in.** The session, user, role and permissions are read in one query instead of three to five. They are still
  read on every request, so a change of role works at once. Nothing is cached anywhere.
- **Database settings.** `jit` is off: compiling a query took longer than running it.

## Indexes

Migrations 0012 to 0015 only add indexes. While an index is built, that table can be read but not written, so a bill
saved in that moment waits. On the data above this took 0.5 s for bills, 0.15 s for master records, 0.1 s for payments
and expenses, and 0.15 s for the history. Each migration covers one group of tables, so the waits don't add up.

## Measuring again

Use two empty databases on your own computer. The seed refuses any other.

```bash
npm run setup
node tests/perf/seed.js                                # about a minute
node tests/perf/bench.js before.json                   # before your change
node tests/perf/bench.js after.json before.json        # after it, next to the earlier figures
ONLY=/crm/pos node tests/perf/bench.js till.json       # only some addresses
```

It also prints the number of queries per request and the memory the server used.
