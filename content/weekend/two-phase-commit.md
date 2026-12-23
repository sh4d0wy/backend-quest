---
question: "Booking a seat must take the seat and take the money, in two different systems, all or nothing. Describe two-phase commit on this example. What does each participant promise when it votes yes? What happens to the seat while everyone waits for a coordinator that crashed after the votes, and why does that make you pick a saga for the real pay flow?"
---

You will build a two-phase commit as a small simulation, crash the coordinator and a participant in it, and see exactly where it blocks. Read [Two-Phase Commit](/chapters/two-phase-commit) first. This task changes no part of the server, it is an experiment, and it needs the saga task so you can compare the two in your notes file.

### What to build

`node src/experiments/two-phase-commit.js [options]` runs one transaction, "hold seat A1 and charge 20000 cents", with one coordinator and two participants, `seats` and `payments`. Everything is in memory in one process, and time is a logical clock that you advance yourself (a message takes 5 ms of logical time, a write to a log takes 1 ms): the program never reads the real clock and never sleeps, so every run gives the same output.

- Phase one: the coordinator sends `prepare` to both. A participant that can do its part writes `prepared` to its own durable log, locks the seat or the funds, and votes yes. It must not release the lock until it hears the decision.
- Phase two: when both vote yes, the coordinator writes `commit` to its own durable decision log, then sends `commit`, and the participants apply it and release their locks. Any no vote or missing vote means `abort`.
- Options: `--decline=seats|payments` makes that participant vote no. `--crash=none|coordinator-after-prepare|participant-after-prepare` (default `none`): `coordinator-after-prepare` stops the coordinator after both votes are in, before it writes its decision; `participant-after-prepare` stops the `payments` participant after it voted yes and wrote `prepared`, before it hears the decision. `--recovery-ms=N` (default `5000`) is how long the crashed process stays down, in logical milliseconds. When it comes back it recovers from its log: a coordinator with no decision logged aborts (presumed abort), a participant that is prepared asks the coordinator for the outcome and applies it.
- It prints one JSON line `{"outcome":"committed"|"aborted","blockedMs":<logical ms the longest-waiting participant held its lock without a decision>,"participantStates":{"seats":"committed"|"aborted","payments":"committed"|"aborted"}}`.

In your notes file write what each crash costs and why the real pay flow of the saga task does not use this.

### Done when

The helper `r` runs the experiment and `j` evaluates an expression on its JSON output (`r` is the first argument list):

```bash
r() { node src/experiments/two-phase-commit.js "$@"; }
j() { node -pe "const r=JSON.parse(require('fs').readFileSync(0,'utf8')); $1"; }
```

- [ ] No failure: both commit, and nobody waits long. The same options give the same output (the logical clock, no real time). Expected: `committed committed committed true`, then `true`:

  ```bash
  r | j "[r.outcome, r.participantStates.seats, r.participantStates.payments, r.blockedMs < 5000].join(' ')"
  [ "$(r --crash=coordinator-after-prepare)" = "$(r --crash=coordinator-after-prepare)" ] && echo true
  ```
- [ ] One participant votes no: everybody aborts, including the one that voted yes. Expected: `aborted aborted aborted`:

  ```bash
  r --decline=payments | j "[r.outcome, r.participantStates.seats, r.participantStates.payments].join(' ')"
  ```
- [ ] The coordinator crashes after the votes: no decision was logged, so it aborts when it is back, and both participants sat locked all that time (at least the recovery time). The blocking time grows with the downtime of the coordinator, and nothing in the protocol shortens it. Expected: `aborted aborted aborted true`, then `true`:

  ```bash
  r --crash=coordinator-after-prepare | j "[r.outcome, r.participantStates.seats, r.participantStates.payments, r.blockedMs >= 5000].join(' ')"
  r --crash=coordinator-after-prepare --recovery-ms=60000 | j "r.blockedMs >= 60000"
  ```
- [ ] A participant crashes after it voted yes: the transaction still commits, because the decision was logged, and the participant learns it when it comes back. Expected: `committed committed committed true`:

  ```bash
  r --crash=participant-after-prepare | j "[r.outcome, r.participantStates.seats, r.participantStates.payments, r.blockedMs >= 5000].join(' ')"
  ```
