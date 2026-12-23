---
question: "Your cluster needs exactly one node to run the sweeper and accept writes, and it must be safe when the leader dies or the network splits the nodes into two groups. How does Raft choose a leader, what stops two leaders in one term, and why can a group of two out of five never elect one? What does a node that was cut off do to the cluster when it comes back?"
---

You will build the election half of Raft as a simulation on one machine: several nodes, randomized timeouts, votes and terms, with a clock and a network that you control. Read [Leader Election & Consensus](/chapters/leader-election-consensus) first. This task builds on the lock of the distributed locking task (compare the two in your notes file: a lease on one Redis versus a majority of nodes).

### What to build

`node src/experiments/raft.js [options]`. No sockets and no real time: each node is an object, messages go through a network object that can drop messages between nodes, and a simulated clock moves in steps of 1 ms. Nothing sleeps, and the same options always give the same output.

- Each node is a `follower`, `candidate` or `leader`, with a `currentTerm` and a `votedFor` (one vote per term). A follower that hears nothing from a leader for its election timeout, picked at random for each timeout between 150 and 300 ms, becomes a candidate: it increases its term, votes for itself and asks the others (`RequestVote`). It wins with votes from a majority of all nodes (not of the reachable ones) and starts sending heartbeats (`AppendEntries` without entries) every 50 ms. Anyone that sees a higher term in any message steps down to follower in that term. A node grants at most one vote per term. Messages take 5 ms.
- `--nodes N` (default `5`). `--seed S` (default `1`) seeds the random timeouts. `--kill-leader`: once a leader exists and has sent heartbeats, stop it (it neither sends nor receives) and run until a new leader is elected. `--partition 2,3` splits the nodes into groups of those sizes (consecutive node numbers, starting at 0, so `2,3` is nodes 0 and 1 against 2, 3 and 4) that cannot talk across groups. It is applied from the start. Without `--kill-leader` the run lasts until 3000 ms of simulated time have passed, with it until the second leader exists.
- It prints one JSON line `{"terms":<highest term any node reached>,"leaders":[{"term":<n>,"node":<id>},...],"elections":<how many times a node became a candidate>}`. `leaders` has one entry for each time a node became leader, in order.

Write in your notes file what you did about split votes, and what a Raft leader needs besides an election before it may answer a read.

### Done when

The helper `r` runs the simulation and `j` evaluates an expression on its JSON output:

```bash
r() { node src/experiments/raft.js "$@"; }
j() { node -pe "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); $1"; }
```

- [ ] Five healthy nodes elect exactly one leader and keep it. Expected: `1 true`:

  ```bash
  r --nodes 5 | j "[r.leaders.length, r.leaders[0].term >= 1].join(' ')"
  ```
- [ ] Kill the leader and a different node takes over in a higher term. Expected: `2 true true`:

  ```bash
  r --nodes 5 --kill-leader | j "[r.leaders.length, r.leaders[1].node !== r.leaders[0].node, r.leaders[1].term > r.leaders[0].term].join(' ')"
  ```
- [ ] Safety: over 30 different seeds, with and without killing the leader, no term ever has two leaders. Expected: `true`:

  ```bash
  OK=true; for S in $(seq 30); do for F in "" --kill-leader; do r --nodes 5 --seed $S $F | j "new Set(r.leaders.map(l=>l.term)).size === r.leaders.length" | grep -q true || OK=false; done; done; echo $OK
  ```
- [ ] A split into 2 and 3: only the group of three can elect, and the group of two keeps trying without success. With groups of 2, 2 and 1 nobody has a majority, so nobody is ever elected. Expected: `true true`, then `0`:

  ```bash
  r --nodes 5 --partition 2,3 | j "[r.leaders.length >= 1 && r.leaders.every(l => l.node >= 2), r.elections > 1].join(' ')"
  r --nodes 5 --partition 2,2,1 | j "r.leaders.length"
  ```
- [ ] Even a larger cluster agrees with itself, and a run is repeatable. Expected: `true true`:

  ```bash
  r --nodes 7 --kill-leader | j "r.leaders.length === 2"
  [ "$(r --nodes 5 --seed 9)" = "$(r --nodes 5 --seed 9)" ] && echo true
  ```
