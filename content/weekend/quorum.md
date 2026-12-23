---
question: "A key-value store keeps each value on 3 replicas. You write to 2 of them and read from 2. Why does the read always see the latest write? What happens with writes to 1 and reads from 1, or when one replica is down, or two? How do you choose W and R for the seat map and for the sales counter, and what repairs a replica that missed a write?"
---

You will simulate a replicated store with versioned values and count how often a read returns an old value for different choices of N, W and R. Read [Quorum (R + W > N)](/chapters/quorum) first. This task builds on the consistency levels of the strong versus eventual consistency task, which it explains from underneath.

### What to build

`node src/experiments/quorum.js [options]`. In memory, no sockets. There are `--n` replicas (default `3`), each holding `{version, value}` for one key. The run is a number of rounds (`--rounds`, default `1000`). A round is: one write of the next version (1, 2, 3, ...), then `--reads` reads (default `3`).

- A write goes to `--w` replicas chosen at random (seeded by `--seed`, default `1`) among the replicas that are up. The other replicas do not get it (this experiment has no background sync: that is what makes the effect visible). If fewer than `w` replicas are up the write fails, nothing is stored, and the version counter does not advance.
- A read asks `--r` replicas chosen at random among those up. It returns the highest version it sees. It is stale when that is lower than the latest version that was written successfully. If fewer than `r` replicas are up, the read fails and does not count as stale.
- `--down K` marks K replicas as down for the whole run (the first K).
- `--read-repair`: after a read, the replicas it asked that had an older version receive the highest version it saw.
- It prints one JSON line: `{"n","w","r","down","rounds","failedWrites","failedReads","staleReads"}` (counts over the whole run).

In your notes file write which W and R you would pick for the seat map and for a page-view counter, and what happens to your choice when a replica is down.

### Done when

The helper `q` runs the experiment and `j` evaluates an expression on its JSON output:

```bash
q() { node src/experiments/quorum.js "$@"; }
j() { node -pe "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); $1"; }
```

- [ ] With `R + W > N` the read always overlaps the latest write: `n=3, w=2, r=2` never reads stale, and still does not when one replica is down (the two that are up both hold it). Expected: `0 0 0 0 0 0` (stale reads, failed writes and failed reads, once without and once with a replica down):

  ```bash
  q --n 3 --w 2 --r 2 | j "[r.staleReads, r.failedWrites, r.failedReads].join(' ')" | tr '\n' ' '
  q --n 3 --w 2 --r 2 --down 1 | j "[r.staleReads, r.failedWrites, r.failedReads].join(' ')"
  ```
- [ ] With `R + W <= N` stale reads happen. `n=3, w=1, r=1` reads stale in a large share of the reads, more than a fifth. Expected: `true`:

  ```bash
  q --n 3 --w 1 --r 1 | j "r.staleReads > r.rounds * 3 * 0.2"
  ```
- [ ] The rule holds for every combination in a cluster of 5: zero stale reads whenever `w + r > 5`, and some whenever `w + r <= 5`. Expected: `true`:

  ```bash
  OK=true; for W in 1 2 3 4 5; do for R in 1 2 3 4 5; do S=$(q --n 5 --w $W --r $R | j "r.staleReads"); if [ $((W+R)) -gt 5 ]; then [ "$S" = 0 ] || OK=false; else [ "$S" -gt 0 ] || OK=false; fi; done; done; echo $OK
  ```
- [ ] Availability is the price: with two of three down, a write quorum of 2 cannot be formed and every write fails; with three of five up, `w=3, r=3` still works, with two up it does not. Expected: `1000`, `0`, `1000`:

  ```bash
  q --n 3 --w 2 --r 2 --down 2 | j "r.failedWrites"
  q --n 5 --w 3 --r 3 --down 2 | j "r.failedWrites + r.failedReads + r.staleReads"
  q --n 5 --w 3 --r 3 --down 3 | j "r.failedWrites"
  ```
- [ ] Read repair reduces stale reads of a weak quorum: with `n=5, w=1, r=2` (a read asks two replicas, so there is something to compare and repair) the same run has fewer stale reads with `--read-repair` than without. Expected: `true`:

  ```bash
  A=$(q --n 5 --w 1 --r 2 | j "r.staleReads"); B=$(q --n 5 --w 1 --r 2 --read-repair | j "r.staleReads"); [ "$B" -lt "$A" ] && echo true
  ```
