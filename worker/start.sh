#!/bin/sh
# Starts the API. First swaps in a database prepared by `kritique-backup restore`
# (deploy/backup), before the server opens it. The previous one stays as
# before-restore.db. Safe to interrupt: restore.db is moved last, so the next
# start finishes the job.
set -e
data=/data
if [ -f "$data/restore.db" ]; then
  if [ -f "$data/kritique.db" ]; then
    rm -f "$data/before-restore.db" "$data/before-restore.db-wal"
    mv "$data/kritique.db" "$data/before-restore.db"
  fi
  if [ -f "$data/kritique.db-wal" ]; then mv "$data/kritique.db-wal" "$data/before-restore.db-wal"; fi
  rm -f "$data/kritique.db-shm"
  mv "$data/restore.db" "$data/kritique.db"
  echo "restored database is in place; the previous one is before-restore.db"
fi
exec node /app/dist/server.js
