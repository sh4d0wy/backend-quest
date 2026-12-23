---
question: "Sale day: 2 million people open the app, each looks at 30 pages and one in five books. What is the peak requests per second, how much storage do bookings need in a year, and how much bandwidth do you need at the edge? Which of these numbers decides the design, and which one can you ignore?"
---

You will turn the estimation of a design into a tool you can run and test, then use it for the worst day of the year. Read [Back-of-the-Envelope Estimation](/chapters/back-of-the-envelope-estimation) first. It builds on the template of `system-design-interview-framework`.

### What to build

**1. `scripts/estimate.js`.** Flags (all numbers, `--dau` is required): `--dau` (daily active users), `--views-per-user` (reads per user per day, default `10`), `--bookings-per-user` (bookings per user per day, may be below 1, default `0.1`), `--peak-factor` (peak over average, default `10`), `--bytes-per-booking` (default `500`, a row with its indexes) and `--bytes-per-view` (default `20000`, one response). It prints one line of JSON with exactly these four fields, each rounded to 2 decimals with `Math.round(x * 100) / 100` (round at the end, not in between; `toFixed(2)` rounds the exact tie 1.825 of the second check down to 1.82 and fails it):

- `avgQps` = `dau * (views + bookings) / 86400`
- `peakQps` = `avgQps * peakFactor`
- `storageGbPerYear` = `dau * bookings * 365 * bytesPerBooking / 1e9`
- `egressMbps` = peak read rate (`dau * views / 86400 * peakFactor`) `* bytesPerView * 8 / 1e6`

A missing `--dau`, a negative number or a value that is not a number prints a usage line to stderr and exits with `2`. Put the arithmetic in a function you can import (`src/estimate.js`) and keep the script a thin wrapper, so a unit test does not need a process.

**2. A unit test** `test/estimate.test.js` (`node:test`) with the three known inputs of the checks below, plus the invalid cases.

**3. `docs/design/estimates.md`** for a sale day, in the template headings of the previous task (`## Requirements` to `## Trade-offs`). Use the inputs `--dau 2000000 --views-per-user 30 --bookings-per-user 0.2 --peak-factor 50`. Write the four numbers into `## Estimation`, then say in `## Bottlenecks` which one is the hard one (reads per second, writes per second, storage or bandwidth) and in `## Trade-offs` what you would do about it (cache, CDN, queue, nothing). Show your arithmetic: a number without its steps is a guess. Also write the number that surprises people: how many booking writes per second is that, and does one Postgres take it?

Earlier checks do not change. No server is needed.

### Done when

- [ ] Known inputs give known outputs. Expected: `{"avgQps":121.53,"peakQps":1215.28,"storageGbPerYear":91.25,"egressMbps":185.19}`, then `{"avgQps":5.9,"peakQps":29.51,"storageGbPerYear":1.83,"egressMbps":4.63}`:

  ```bash
  node scripts/estimate.js --dau 1000000 --views-per-user 10 --bookings-per-user 0.5 --peak-factor 10
  node scripts/estimate.js --dau 100000 --views-per-user 5 --bookings-per-user 0.1 --peak-factor 5
  ```
- [ ] The byte flags change storage and bandwidth and nothing else. Expected: `121.53 182.5 92.59`:

  ```bash
  node scripts/estimate.js --dau 1000000 --views-per-user 10 --bookings-per-user 0.5 --peak-factor 10 --bytes-per-booking 1000 --bytes-per-view 10000 | node -pe "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); [r.avgQps, r.storageGbPerYear, r.egressMbps].join(' ')"
  ```
- [ ] Bad input is refused with exit code `2`, a good call with `0`. Expected: `2 2 2 0`:

  ```bash
  node scripts/estimate.js >/dev/null 2>&1; echo -n "$? "
  node scripts/estimate.js --dau -5 >/dev/null 2>&1; echo -n "$? "
  node scripts/estimate.js --dau abc >/dev/null 2>&1; echo -n "$? "
  node scripts/estimate.js --dau 1000 >/dev/null 2>&1; echo $?
  ```
- [ ] Your unit test passes, and the sale-day document passes the template checker and contains the same peak number your script prints. Expected: `pass`, then `ok`:

  ```bash
  node --test test/estimate.test.js >/dev/null 2>&1 && echo pass
  PEAK=$(node scripts/estimate.js --dau 2000000 --views-per-user 30 --bookings-per-user 0.2 --peak-factor 50 | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).peakQps")
  node scripts/check-design-doc.js docs/design/estimates.md --mention "$PEAK"
  ```
