---
question: "At 2 a.m. someone runs a DELETE without a WHERE on the bookings table, or the disk of the database server is gone. What do you have, how much data do you lose (RPO) and how long until the platform is back (RTO)? Why is a backup you never restored not a backup, what does point-in-time recovery add to a nightly dump, and where do the copies live?"
---

You will back up the database, restore it somewhere else and prove that the copy is complete. Read [Disaster Recovery](/chapters/disaster-recovery) first. It needs the Postgres tasks (data modeling, the `ticketing-pg` container).

### What to build

**1. `scripts/backup.sh`.** Runs `pg_dump` in custom format (`-Fc`) inside the container `ticketing-pg` for the database `ticketing` and writes it to `$BACKUP_DIR/ticketing-<UTC timestamp to the second>.dump` (`BACKUP_DIR` default `out/backups`, created if missing). The file is readable only by you (mode `600`). The last line it prints is the path of the file. It exits with a non-zero status and a message if the container is not running or the dump is empty.

**2. `scripts/restore-check.sh`.** Proves the newest dump in `BACKUP_DIR` can be restored. It starts the container `ticketing-pg-restore` (the same image as `ticketing-pg`, on the network `ticketing-net`, password `pw`, host port `5442`) if it is not running, waits until it accepts TCP connections (`docker exec ticketing-pg-restore pg_isready -h localhost -U postgres -q` in a loop of at most 30 seconds, never the socket-only check, because the image's first start restarts the server once; after 30 seconds it prints a message and exits `1`), drops and recreates the database `ticketing` in it, restores the dump with `pg_restore` and compares the number of rows of `bookings`, `events`, `shows` and `seats` in the restored copy with the live database. If all match it prints `restored bookings=<n> match` as the last line and exits `0`; otherwise it prints `MISMATCH` and which table differs (for example `MISMATCH bookings source=4 restored=3`) and exits `1`. Running it twice in a row gives the same answer. Remove the test container with `docker rm -f ticketing-pg-restore`.

**3. The numbers.** `docs/disaster-recovery.md` has two lines that start with `RPO: ` and `RTO: `, each with a number and a unit. The RTO is what you measured: how long `restore-check.sh` took for your data, plus what a human would add (finding the right backup, pointing the app at the new database). The RPO is how much data you lose if the server dies just before the next backup, with your schedule. Below them write: where the copies would live (a different machine and a different region, not the same disk), how long you keep them, how you would make the backup point-in-time (WAL archiving) and what that changes for the RPO.

Earlier checks do not change.

### Done when

Run the checks in order, on a freshly started server (`RESET_DB=1 node src/app.js`), then `setup`. The scripts read `BACKUP_DIR`; the checks use `out/bk-check` so they do not touch your own backups. Three bookings give the backup something to hold. Helper `rsql` queries the restored copy:

```bash
rsql() { docker exec -i ticketing-pg-restore psql -U postgres -d ticketing -X -A -t -c "$1"; }
for S in A1 A2 A3; do acurl -s -o /dev/null -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"$S\"]}"; done
```

- [ ] The backup is a file in the directory you chose, it is not empty, and only you can read it. Expected: `ok 1 dir-ok`:

  ```bash
  F=$(BACKUP_DIR=out/bk-check bash scripts/backup.sh | tail -n 1)
  echo "$([ -s "$F" ] && echo ok) $(find "$F" -perm 600 | wc -l | tr -d ' ') $(case "$F" in out/bk-check/*) echo dir-ok;; esac)"
  ```
- [ ] The backup restores into a separate database on port `5442`, with the same data, and the check can be repeated. Expected: `ok ok`, then `yes`, then `true`:

  ```bash
  for i in 1 2; do [ "$(BACKUP_DIR=out/bk-check bash scripts/restore-check.sh | tail -n 1)" = "restored bookings=$(sql 'SELECT count(*) FROM bookings') match" ] && printf 'ok '; done; echo
  docker port ticketing-pg-restore 5432/tcp | grep -q 5442 && echo yes
  node -pe "$(rsql 'SELECT count(*) FROM bookings') === $(sql 'SELECT count(*) FROM bookings')"
  ```
- [ ] The check can fail. A booking made after the backup is not in the dump, so the restored copy no longer matches the live database. Expected: `MISMATCH 1`:

  ```bash
  acurl -s -o /dev/null -X POST localhost:3000/v1/bookings -H 'content-type: application/json' -d "{\"showId\":\"$SHOW\",\"seatIds\":[\"B1\"]}"
  OUT=$(BACKUP_DIR=out/bk-check bash scripts/restore-check.sh); C=$?
  echo "$(echo "$OUT" | tail -n 1 | cut -d' ' -f1) $C"
  ```
- [ ] The numbers are written down. Expected: `2`. When you are done, remove the container with `docker rm -f ticketing-pg-restore`:

  ```bash
  grep -cE '^(RPO|RTO): .*[0-9]' docs/disaster-recovery.md
  ```
