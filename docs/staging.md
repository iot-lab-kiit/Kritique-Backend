# Staging on the VPS (Docker Compose)

Dev and staging run on the team VPS as one Docker Compose project. Production is a separate Dokploy service on the same server (`docs/production.md`). Tracking issue: #106.

Our staging runs on Dokploy. There are two ways to run the stack:

- **[Deploy on Dokploy](#deploy-on-dokploy)** (`deploy/compose.dokploy.yaml`): Dokploy's Traefik does HTTPS, and Dokploy deploys and shows logs.
- **Plain Docker Compose** (`deploy/compose.staging.yaml`, the rest of this page): Caddy does HTTPS, and a `deployer` container redeploys.

The questions below apply to both.

| Service | What it is | Public? |
|---|---|---|
| `caddy` | HTTPS reverse proxy with automatic Let's Encrypt certificates | ports 80/443 |
| `v2` | v2 API (Hono on Node, SQLite on the `v2-data` volume), built from `worker/Dockerfile` | via `API_STAGING_DOMAIN` |
| `backup` | Backs up the v2 SQLite database to `./backups` daily (14-day retention), and optionally copies it to S3-compatible storage | no |
| `v1` | v1 API (Express), built from the root `Dockerfile`, for dev | via `V1_DEV_DOMAIN` |
| `mongo` | MongoDB for v1 dev data | no, internal network only |
| `deployer` | Checks GitHub every 5 minutes and rebuilds v1/v2 when `main` changes | no |
| `v2-volume-init` | One-shot: makes the v2 volume writable by the image's `node` user | no |

The images build straight from this public GitHub repo, so the VPS needs no clone and no registry. The compose file only changes through a PR. After a change, copy it to the VPS again and run `docker compose up -d`.

## What we need from the administrator

Answer in #106 with the **non-secret** answers. **Never post secrets in an issue.** Secrets go only into `.env` on the VPS.

| # | Question | Example / notes |
|---|---|---|
| 1 | VPS OS, CPU/RAM/disk | Ubuntu 24.04, 2 vCPU, 4 GB RAM, 40 GB disk is enough |
| 2 | Is anything already listening on ports **80/443**? (nginx, Traefik, another Caddy, Dokploy) | If yes, tell us. Then we drop `caddy` and route through your existing proxy instead. |
| 3 | **Staging API domain for v2** (`API_STAGING_DOMAIN`) | `api-staging.<domain>`. This is the URL the app uses: `https://api-staging.<domain>/v2` |
| 4 | **Dev domain for v1** (`V1_DEV_DOMAIN`) | `api-dev-v1.<domain>` |
| 5 | Have both DNS **A records** (and AAAA if the VPS has IPv6) been pointed at the VPS IP? | Needed before the first start, or Let's Encrypt fails |
| 6 | Email for Let's Encrypt expiry notices (`ACME_EMAIL`) | a team mailbox |
| 7 | Which **Firebase project** should staging use? | The project id goes in `V2_FIREBASE_PROJECT_ID` / `V1_FIREBASE_PROJECT_ID`. A separate staging project is preferred. Ask a maintainer if unsure. |
| 8 | v1 needs a **Firebase service account** for that project | Firebase console → Project settings → Service accounts → Generate new private key. Put `client_email` and `private_key` from the JSON in `.env`. Share it with nobody else. |
| 9 | Off-box backup storage (optional, recommended) | Any S3-compatible bucket: Cloudflare R2, Backblaze B2, AWS S3, MinIO. Tell us which one; put the keys in `.env`. Without it, backups stay on the VPS only. |
| 10 | Who gets SSH access to the VPS? | GitHub handles of the maintainers |

When it's running, post the **final URLs** and the outputs of the checks in step 5 in #106.

---

## Administrator setup (one time)

### 1. Prerequisites on the VPS
- Docker Engine with the Compose plugin (`docker compose version` shows v2.23 or newer). Install: https://docs.docker.com/engine/install/
- `git` installed on the host. Docker needs it to build from a GitHub URL. Ubuntu: `sudo apt-get install -y git`.
- Ports 80 and 443 open in the firewall (TCP 80/443, and UDP 443 for HTTP/3).
- The DNS records from questions 3–5 already resolve to the VPS.

### 2. Create the stack directory
The path matters: the `deployer` mounts this exact directory. Use `/opt/kritique-staging`, or set `STACK_DIR=<path>` in `.env` if you choose another.

```sh
sudo mkdir -p /opt/kritique-staging
sudo chown "$USER" /opt/kritique-staging
cd /opt/kritique-staging
```

### 3. Get `compose.yaml`
The stack is [`deploy/compose.staging.yaml`](../deploy/compose.staging.yaml). Copy it exactly:

```sh
curl -fsSL -o compose.yaml https://raw.githubusercontent.com/iot-lab-kiit/Kritique-Backend/main/deploy/compose.staging.yaml
```

### 4. Create `.env` (secrets, never commit or share)
Start from [`deploy/staging.env.example`](../deploy/staging.env.example) and fill it in:

```sh
curl -fsSL -o .env https://raw.githubusercontent.com/iot-lab-kiit/Kritique-Backend/main/deploy/staging.env.example
nano .env
```

Then lock it down: `sudo chmod 600 .env`.

### 5. Start and check

```sh
cd /opt/kritique-staging
docker compose config -q          # validates compose.yaml and .env; prints nothing when OK
docker compose up -d              # first build takes a few minutes
docker compose ps                 # v2 "healthy"; caddy, v1, mongo, backup, deployer "Up"; v2-volume-init "Exited (0)"
```

Checks (post the outputs in #106):

```sh
curl -i https://$API_STAGING_DOMAIN/healthz            # 200 {"status":"ok"}
curl -s https://$API_STAGING_DOMAIN/v2/universities    # lists KIIT
curl -s -o /dev/null -w '%{http_code}\n' https://$API_STAGING_DOMAIN/v2/me    # 401 (no token)
curl -s https://$V1_DEV_DOMAIN/faculties               # {"status":401,"message":"Token missing! ..."}  (v1 reports errors in the body)
docker compose logs backup | tail -2                    # "backup ok /backups/kritique-<time>.db.gz"
docker compose logs deployer | tail -2                  # "deployed <commit sha>"
```

Replace `$API_STAGING_DOMAIN` with the real domain, or run `set -a; . ./.env; set +a` first.

### 6. Test a restore once (required)
```sh
cd /opt/kritique-staging
ls backups/                                        # pick a file
docker compose stop v2
docker run --rm -v kritique-staging_v2-data:/data -v "$PWD/backups:/backups" alpine sh -c \
  'rm -f /data/kritique.db-wal /data/kritique.db-shm && gunzip -c /backups/<file>.db.gz > /data/kritique.db && chown 1000:1000 /data/kritique.db'
docker compose start v2
curl -s https://$API_STAGING_DOMAIN/v2/universities   # still lists KIIT
```

---

## Day-to-day operations

| Task | Command (in `/opt/kritique-staging`) |
|---|---|
| Logs | `docker compose logs -f v2` (or `v1`, `caddy`, `deployer`, `backup`) |
| Deploys | Automatic within 5 minutes of a merge to `main`. A failed build keeps the previous version running and logs `FAILED` in `docker compose logs deployer`. |
| Deploy now | `docker compose restart deployer` |
| Roll back to a commit | `docker compose stop deployer`, then `GIT_REF=<good sha> docker compose up -d --build v2 v1`. Run `docker compose start deployer` once `main` is fixed. |
| Restart everything | `docker compose up -d` |
| Change a secret | Edit `.env`, then `docker compose up -d` |
| Update Caddy/Mongo/base images | `docker compose pull && docker compose up -d` |

**Security notes**
- `deployer` mounts the Docker socket, which makes it root-equivalent on the VPS. It only runs `docker compose up` for this project, from this public repo's `main`.
- MongoDB and the backups are never published; only Caddy listens publicly.
- `v1` runs with `NODE_ENV=production`, so its auth bypass can't be switched on.

**Loading production data (#71 dry run):** follow `docs/cutover.md` §3. Build the SQLite file locally with `scripts/migrate-from-mongo.ts`, then put it in place with the same commands as the restore in step 6.

---

## Deploy on Dokploy

[`deploy/compose.dokploy.yaml`](../deploy/compose.dokploy.yaml) is the same stack without `caddy` and `deployer`, because Dokploy provides both. Backups go to the named volume `v2-backups` instead of `./backups`. Dokploy wipes repo-relative folders on every deploy.

### 1. Dokploy on the VPS
- Install it if it isn't there yet: `curl -sSL https://dokploy.com/install.sh | sh` (see docs.dokploy.com), then open `http://<vps-ip>:3000` and create the admin account.
- Point the DNS A records for `API_STAGING_DOMAIN` and `V1_DEV_DOMAIN` at the VPS. Dokploy's Traefik owns ports 80 and 443, so nothing else may listen there.

**Behind Cloudflare (our `iotkiit.in` setup).** `dokploy.iotkiit.in` and a wildcard `*.iotkiit.in` are proxied by Cloudflare and already reach Dokploy's Traefik, so new subdomains need no DNS records.
- Use **one-level** names such as `kritique-staging-api.iotkiit.in`. Cloudflare's free certificate covers `*.iotkiit.in` only, so `api.kritique.iotkiit.in` would fail TLS.
- Match the Dokploy domain setting to Cloudflare's **SSL/TLS mode** (Cloudflare dashboard → SSL/TLS), and do the same as the other apps on this Dokploy:
  - **Full** (recommended): Dokploy domain **HTTPS on**, certificate **None**. Cloudflare accepts Traefik's default certificate.
  - **Flexible**: Dokploy domain **HTTPS off**. With HTTPS on, the redirect loops forever.
  - Don't pick Let's Encrypt behind the Cloudflare proxy. Its HTTP challenge often fails there.
- v1's rate limits see Cloudflare's IP, not the student's, because only private proxies are trusted. That's fine for the dev v1. v2 limits per signed-in user, so it isn't affected.

### 2. Create the service
1. **Projects → Create Project** `Kritique`, then **Create Service → Compose**, named `staging`. Use the type **Docker Compose**, not Stack, because Stack can't `build`.
2. **General → Provider**:
   - **GitHub** (recommended): this needs the Dokploy GitHub App installed on the `iot-lab-kiit` org (an org admin does this once). It gives auto-deploy on every push.
   - **Git**: `https://github.com/iot-lab-kiit/Kritique-Backend.git`. This needs no org access, but you deploy with the **Deploy** button.
   - Branch `main`, **Compose Path** `./deploy/compose.dokploy.yaml`. Save.
3. **Environment**: paste the variables below. Dokploy writes them to `.env` next to the compose file, and the file passes them to the containers.

   ```sh
   V2_FIREBASE_PROJECT_ID=your-staging-project-id
   V1_FIREBASE_PROJECT_ID=your-staging-project-id
   V1_FIREBASE_CLIENT_EMAIL=firebase-adminsdk-xxxx@your-staging-project-id.iam.gserviceaccount.com
   V1_FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nMIIE...\n-----END PRIVATE KEY-----\n"
   # letters and digits only: openssl rand -hex 24
   MONGO_PASSWORD=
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
   # SHA-256 of debug keys whose builds may open shared links, separated by commas. Staging only
   ANDROID_TEST_CERT_SHA256=
   # <team ID>.<bundle ID> of the iOS app, for shared links. Empty until it exists
   APPLE_APP_ID=
   ```

4. **Domains → Add Domain**, twice. Turn **HTTPS** on with the **Let's Encrypt** certificate both times, or behind Cloudflare, use the setting from the note above:

   | Service | Host | Container port | Path |
   |---|---|---|---|
   | `v2` | `API_STAGING_DOMAIN` (e.g. `api-staging.<domain>`) | `8080` | `/` |
   | `v1` | `V1_DEV_DOMAIN` | `3300` | `/` |

5. **Deploy**. The first build takes a few minutes. Watch it under **Deployments** and **Logs**.

### 3. Check
Run the same checks as in step 5 of the plain setup: `/healthz`, `/readyz`, `/v2/universities`, `/v2/me` (401), and v1 `/faculties`. Also check that **Logs → backup** shows `backup ok`. Post the outputs and final URLs in #106.

### 4. Backups and restore

The `backup` service takes a snapshot every 6 hours and on each start, checks it for damage, and keeps it for 14 days. If none succeeds for 13 hours, the container shows as **unhealthy** in Dokploy.

Everything works from the service's terminals in Dokploy, so nobody needs SSH. In the `backup` terminal:

| Task | Command |
|---|---|
| Back up now | `kritique-backup once` |
| List backups | `kritique-backup list` |
| Prepare a restore | `kritique-backup restore <name>` |

To restore:

1. In the `backup` terminal, run `kritique-backup once` to save the current state. Skip this if the database is too damaged to back up.
2. Run `kritique-backup restore <name>` with a name from the list. A damaged file is refused. Nothing has changed at this point.
3. In the `v2` terminal, run `kill 1`. The API restarts within seconds. **Logs → v2** shows `restored database is in place`.
4. Check `/readyz` and `/v2/universities`.

Anything written after that backup is lost. The replaced database stays as `/data/before-restore.db` until the next restore. Once you're sure, delete it from the `v2` terminal: `rm -f /data/before-restore.db*`.

**Do this once after setup,** and again after any change to the backup service.

**Off the server (optional).** Under **Settings → S3 Destinations**, add a bucket. Then open the service's **Volume Backups** and add a daily backup of the `v2-backups` volume. **Turn off Container** isn't needed.

### 5. Uptime check
Add an external monitor (UptimeRobot, for example) on `https://<API_STAGING_DOMAIN>/readyz`. It answers `503` when the server can't reach its database.

### Operations on Dokploy
- **Deploy**: automatic on push with the GitHub provider and **Auto Deploy** on; otherwise press **Deploy**. **Deployments** lists each deploy and what started it.
- **Roll back**: revert the change on `main` through a PR and deploy.
- **Logs**: the **Logs** tab, per service.
- **Secrets**: edit **Environment**, then **Deploy**.
- **Don't** add `ports`, `container_name` or repo-relative bind mounts to the compose file. Dokploy's routing, logs and redeploys depend on that.

