#!/bin/sh
# Backs up and restores the v2 SQLite database. Guides: docs/production.md, docs/staging.md.
# Without OFFSITE_BUCKET, backups stay on the server.
#   run              back up now, then every BACKUP_INTERVAL_SECONDS
#   once             back up now: snapshot, check, copy off-site, download and check
#   list             show local and off-site backups
#   restore <name>   prepare a backup (or an uploaded import/<file>) for the next API restart
set -eu
umask 077

DATA=/data
BACKUPS=/backups
DB=$DATA/kritique.db
REMOTE=${OFFSITE_BUCKET:+offsite:$OFFSITE_BUCKET/${OFFSITE_PREFIX:-kritique-production}}
LOCAL_DAYS=14
OFFSITE_DAYS=30

fail() {
  echo "FAILED: $*" >&2
  exit 1
}

# Prints row counts, or fails if the file isn't a sound Kritique database.
check_db() {
  [ "$(sqlite3 "$1" 'PRAGMA integrity_check;' 2>&1)" = ok ] || return 1
  [ -z "$(sqlite3 "$1" 'PRAGMA foreign_key_check;' 2>&1)" ] || return 1
  sqlite3 "$1" "SELECT 'users ' || (SELECT count(*) FROM users) || ', faculty ' || (SELECT count(*) FROM faculty) || ', reviews ' || (SELECT count(*) FROM reviews);" 2>/dev/null
}

once() {
  name=kritique-$(date -u +%Y%m%dT%H%M%SZ).db
  tmp=$(mktemp -d "$BACKUPS/.tmp.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  [ -f "$DB" ] || fail "no database at $DB"
  sqlite3 "$DB" ".timeout 30000" ".backup '$tmp/$name'" || fail "could not read the database"
  counts=$(check_db "$tmp/$name") || fail "the snapshot did not pass its checks"
  gzip "$tmp/$name"
  mv "$tmp/$name.gz" "$BACKUPS/$name.gz"
  echo "backup ok: $name.gz ($counts)"

  if [ -n "$REMOTE" ]; then
    copy_offsite
  else
    echo "off-site copy is off: OFFSITE_BUCKET is not set"
  fi

  # Old backups go only after a new one is proven good.
  find "$BACKUPS" -maxdepth 1 -name 'kritique-*.db.gz' -mtime +$LOCAL_DAYS -delete
  touch "$BACKUPS/.last-ok"
}

# Part of once(): uses its $name, $tmp and $counts.
copy_offsite() {
  rclone copyto "$BACKUPS/$name.gz" "$REMOTE/backups/$name.gz" || fail "off-site copy"
  rclone copyto "$REMOTE/backups/$name.gz" "$tmp/check.db.gz" || fail "off-site download"
  gunzip "$tmp/check.db.gz" || fail "the off-site copy is damaged"
  [ "$(check_db "$tmp/check.db")" = "$counts" ] || fail "the off-site copy does not match"
  echo "off-site ok: backups/$name.gz"

  rclone delete "$REMOTE/backups" --include 'kritique-*.db.gz' --min-age ${OFFSITE_DAYS}d ||
    echo "warning: could not remove old off-site backups" >&2
}

restore() {
  name=${1:-}
  case "$name" in
    "" | /* | *..*) fail "usage: kritique-backup restore <name from 'kritique-backup list'>" ;;
  esac
  tmp=$(mktemp -d "$DATA/.restore.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  if [ -f "$BACKUPS/$name" ]; then
    cp "$BACKUPS/$name" "$tmp/file"
  else
    [ -n "$REMOTE" ] || fail "'$name' was not found"
    case "$name" in */*) path=$name ;; *) path=backups/$name ;; esac
    rclone copyto "$REMOTE/$path" "$tmp/file" || fail "could not download '$name'"
    # rclone succeeds without copying anything when the file doesn't exist.
    [ -f "$tmp/file" ] || fail "'$name' was not found locally or off-site"
  fi
  case "$name" in
    *.gz) gunzip -c "$tmp/file" >"$tmp/restore.db" || fail "'$name' is damaged. Nothing was changed." ;;
    *) mv "$tmp/file" "$tmp/restore.db" ;;
  esac
  counts=$(check_db "$tmp/restore.db") || fail "'$name' did not pass its checks. Nothing was changed."
  rm -f "$tmp/restore.db-wal" "$tmp/restore.db-shm"
  mv "$tmp/restore.db" "$DATA/restore.db"
  echo "Ready: $name ($counts)"
  echo "Nothing has changed yet. To switch to it, run 'kill 1' in the API's terminal."
  echo "To cancel instead: rm /data/restore.db"
}

case "${1:-}" in
  run)
    while true; do
      # A separate process, so one failed backup doesn't end the loop.
      "$0" once || echo "backup FAILED, trying again later" >&2
      sleep "${BACKUP_INTERVAL_SECONDS:-21600}" &
      wait $!
    done
    ;;
  once) once ;;
  list)
    echo "Local:"
    ls -1 "$BACKUPS"
    if [ -n "$REMOTE" ]; then
      echo "Off-site:"
      rclone lsf -R --files-only "$REMOTE"
    fi
    ;;
  restore) restore "${2:-}" ;;
  *) fail "usage: kritique-backup run|once|list|restore <name>" ;;
esac
