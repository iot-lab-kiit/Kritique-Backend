# Production on the VPS (Dokploy)

Production v2 runs on the team VPS as its own Dokploy service, separate from staging. Everything here works from the Dokploy dashboard, without SSH.

| Service | What it is | Public? |
|---|---|---|
| `api` | v2 API (Hono on Node, SQLite on the `prod-data` volume), built from `worker/Dockerfile` | via the production domain |
| `backup` | Backs up the database every 6 hours to `prod-backups` and to private storage outside the VPS | no |
| `prod-init` | One-shot: makes the volumes writable for uid 1000 | no |

Names differ from staging's (`v2`, `v2-data`) on purpose. Both stacks share one server, and staging's restore commands must never match production.

## 1. Set up

### Off-site storage
Create a **private** bucket in any S3-compatible storage, such as Cloudflare R2, and an access key limited to that bucket with read and write access. Backups hold student emails and names, so never make the bucket public, and give access to maintainers only.

The stack starts without this, and the backup log then says `off-site copy is off`. **Set it up before loading real data (section 4).** A backup that exists only on the same server is lost along with it.

On Cloudflare R2:

1. **R2 object storage → Create bucket**, named `kritique-backups`. Leave public access off.
2. On the R2 overview page, next to **API Tokens**, select **Manage → Create Account API token**. Choose **Object Read & Write**, limited to this bucket. An account token keeps working if the person who made it leaves.
3. Copy the **Access Key ID** and **Secret Access Key** straight into Dokploy. The secret is shown only once.
4. The endpoint is `https://<account-id>.r2.cloudflarestorage.com`. The account ID is in the Cloudflare dashboard.

### Dokploy service
1. In the `Kritique` project: **Create Service → Compose**, named `production`, type **Docker Compose**.
2. **Provider**: this repo, branch `main`, **Compose Path** `./deploy/compose.production.yaml`.
3. Turn **auto-deploy off**. Merges go to staging first; production deploys when a maintainer presses **Deploy** (#35 automates this).
4. **Environment**:

   ```sh
   # Must be the Firebase project the live app signs in with, or nobody keeps their account.
   FIREBASE_PROJECT_ID=iot-teacher-review
   # Leave the OFFSITE_ values empty until the bucket exists. Then: kritique-backups
   OFFSITE_BUCKET=
   # rclone provider name: Cloudflare, AWS, Minio, or Other
   OFFSITE_PROVIDER=Cloudflare
   # R2: https://<account-id>.r2.cloudflarestorage.com. Leave empty for AWS.
   OFFSITE_ENDPOINT=
   # AWS only, e.g. ap-south-1
   OFFSITE_REGION=
   OFFSITE_ACCESS_KEY_ID=
   OFFSITE_SECRET_ACCESS_KEY=
   # Optional policy settings
   TERMS_VERSION=
   REPORT_HIDE_THRESHOLD=
   # Turns on App Check (worker/README.md). Leave empty until the released app sends its tokens
   APP_CHECK_PROJECT_NUMBER=
   # Ollama server for the AI check (docs/moderation-model.md). Empty: checks wait
   OLLAMA_URL=
   # true: write and show AI summaries (docs/ai-summaries.md). Needs OLLAMA_URL
   AI_SUMMARIES=
   # Secret. Service account key for push notifications (worker/README.md). Empty: none are sent
   FCM_SERVICE_ACCOUNT_BASE64=
   # <team ID>.<bundle ID> of the iOS app, for shared links. Empty until it exists
   APPLE_APP_ID=
   ```

5. **Domains → Add Domain**: service `api`, container port `8080`, path `/`. Host `kritique.iotkiit.in`, with the same HTTPS setting as staging (`docs/staging.md`, "Behind Cloudflare"). The released app and shared links use this address, so it must not change.
6. **Deploy**.

### Check
```sh
curl -i https://kritique.iotkiit.in/healthz            # 200
curl -i https://kritique.iotkiit.in/readyz             # 200
curl -s https://kritique.iotkiit.in/v2/universities    # lists KIIT
curl -s -o /dev/null -w '%{http_code}\n' https://kritique.iotkiit.in/v2/me    # 401
```

**Logs → backup** should show `backup ok`, and `off-site ok` once the bucket is set. Add an external uptime check on `/readyz`.

## Account deletion

Google Play needs a public page about deleting accounts: `https://kritique.iotkiit.in/delete-account`. Enter it in Play Console → **App content** → **Data safety**, as the link for deleting an account.

Deleting an account also deletes its Firebase sign-in. That needs `FCM_SERVICE_ACCOUNT_BASE64` with the **Firebase Authentication Admin** role (`worker/README.md`). Until the key is there, the log shows `firebase_deletion_off` and those deletions wait.

**Requests by email.** The page promises deletion within 30 days. Act only on emails that really come from the student's university address, because anyone can type a name. In the `api` service's terminal:

```sh
node dist/delete-account.js student@kiit.ac.in          # shows what it found
node dist/delete-account.js student@kiit.ac.in --yes    # deletes it, can't be undone
```

If they also want their reviews gone, add `--with-reviews`. It has to be in the same command: afterwards nobody can tell which reviews were theirs. Then reply that it is done.

## 2. Backups

Every backup is a consistent snapshot. It is checked for damage, copied off-site, downloaded again and compared. Copies stay 14 days on the server and 30 days off-site, and old ones are removed only after a new one has passed.

If no backup succeeds for 13 hours, the `backup` container shows as **unhealthy** in Dokploy. Read its log for the reason.

A deleted account can remain in backups for up to 30 days. After restoring an older backup, repeat any account deletions made since.

In the `backup` service's terminal:

| Task | Command |
|---|---|
| Back up now | `kritique-backup once` |
| List backups | `kritique-backup list` |
| Prepare a restore | `kritique-backup restore <name>` |

## 3. Restore

1. In the `backup` terminal, save the current state first: `kritique-backup once`. Skip this if the live database is too damaged to back up.
2. `kritique-backup list`, then `kritique-backup restore <name>`. It fetches the file (from off-site if needed) and checks it. A damaged file is refused. Nothing has changed at this point.
3. In the `api` terminal, run `kill 1`. The API restarts within seconds and switches to the restored database.
4. Check `/readyz` and the app.

Anything written after that backup was made is lost. The replaced database stays in the volume as `/data/before-restore.db` until the next restore. It holds personal data, so delete it from the `api` terminal once you're sure: `rm -f /data/before-restore.db*`.

**Do this once before launch,** and again after any change to the backup service.

## 4. Load the migrated database (cutover)

Follow `docs/cutover.md` to build and verify the SQLite file, then:

1. Compress it (`gzip -k production.db`) and upload it to the bucket as `kritique-production/import/v1.db.gz`, using the storage provider's dashboard.
2. In the `backup` terminal: `kritique-backup restore import/v1.db.gz`. Compare the printed counts with the verification report.
3. In the `api` terminal: `kill 1`.
4. In the `backup` terminal: `kritique-backup once`. Then delete the `import/` file from the bucket; automatic cleanup doesn't cover it.

## 5. Deploy and roll back

- **Deploy**: check the change on staging, then press **Deploy**. Migrations run on start.
- **Roll back code**: revert the change on `main` through a PR, then **Deploy**. Migrations are not undone, so keep each one compatible with the previous version.
- **Roll back data**: restore a backup (section 3).
- **Never** delete the service with its volumes, and don't add `ports`, `container_name` or repo-relative bind mounts to the compose file.
