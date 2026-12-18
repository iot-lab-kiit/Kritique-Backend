# --- Base image ---
FROM oven/bun:1 AS base
# Apply Debian security fixes the upstream image hasn't picked up yet; CI's Trivy gate blocks on
# fixable CRITICAL/HIGH findings in OS packages too.
RUN apt-get update \
  && apt-get upgrade -y --no-install-recommends \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /usr/src/app

# --- Install dependencies ---
FROM base AS deps
COPY package.json bun.lock /usr/src/app/
RUN bun install --frozen-lockfile --production

# --- Copy source code ---
FROM base AS release
WORKDIR /usr/src/app
COPY --from=deps /usr/src/app/node_modules ./node_modules
COPY . .
EXPOSE 3300
USER bun
ENTRYPOINT ["bun", "run", "start"]
