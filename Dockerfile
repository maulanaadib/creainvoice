# ─── creainvoice — multi-stage production image (app + PDF renderer) ─────────
#
# Change 13a: ONE app image carries both the Next.js server and the PDF
# renderer (pdf-service/src/index.js, Playwright Chromium). docker-entrypoint.sh
# starts the renderer on 127.0.0.1:3001 and then the Next server — the
# renderer port is never published to the host.
#
# Build works from a fresh clone: `npm ci` (root) and `npm ci --prefix
# pdf-service` install from the committed lockfiles, and Chromium + its
# system libraries are installed into the image on top of node:22-bookworm-slim
# (no host node_modules, no host .next artifacts needed).
#
# The Prisma migration CLI (a devDependency) is NOT part of Next's standalone
# output — the entrypoint needs it for `prisma migrate deploy`, so its
# production dependency closure is staged separately (see the node -e step).

# ─── libssl provider ─────────────────────────────────────────────────────────
# Prisma query engine needs libssl/libcrypto 3 which bookworm-slim omits.
FROM node:22-bookworm AS libs

# ─── Build stage ─────────────────────────────────────────────────────────────
FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 \
    CI=1 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

# The slim image ships no `openssl` binary — without it Prisma cannot detect
# the platform (it would default to openssl-1.1.x and try to DOWNLOAD engines
# that are already in node_modules). Same glibc, same libs as the runner.
COPY --from=libs /usr/lib/x86_64-linux-gnu/libssl.so.3 /usr/lib/x86_64-linux-gnu/libssl.so.3
COPY --from=libs /usr/lib/x86_64-linux-gnu/libcrypto.so.3 /usr/lib/x86_64-linux-gnu/libcrypto.so.3
COPY --from=libs /usr/bin/openssl /usr/bin/openssl

# App dependencies from the lockfile (official path — no host node_modules).
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# PDF renderer dependencies from its own lockfile.
COPY pdf-service/package.json pdf-service/package-lock.json ./pdf-service/
RUN npm ci --prefix pdf-service --no-audit --no-fund

# Chromium for the renderer (same playwright version as pdf-service/package.json).
# The browser binary goes into /ms-playwright (copied to the runner below);
# its OS libraries are installed in the RUNNER stage — the build stage never
# runs Chromium.
RUN npx --prefix pdf-service playwright install chromium

COPY . .
# DATABASE_URL below is a placeholder for schema parsing only — generate
# never connects; the runtime value comes from the compose environment.
# Page-data collection evaluates route modules, which load the fail-fast env
# schema — build-time placeholders satisfy it (they are NOT baked into the
# runner image; the compose environment provides the real values at start).
RUN export DATABASE_URL=postgresql://placeholder@localhost:5432/placeholder \
      BETTER_AUTH_SECRET=build-placeholder-secret-at-least-32-characters \
      INTERNAL_PDF_SECRET=build-placeholder-pdf-secret-at-least-32-chars \
      BANK_ACCOUNT_ENCRYPTION_KEY=build-placeholder-encryption-key-32chars! \
 && npx prisma generate \
 && npm run build

# Stage the Prisma CLI + its production dependency closure at a side path the
# runner copies next to the standalone node_modules (same flat layout npm uses,
# so require() resolution inside the CLI works unchanged).
RUN node -e '\
const fs = require("fs"), path = require("path"); \
const root = "node_modules", out = "/extra-cli/node_modules"; \
const seen = new Set(), queue = ["prisma", "better-auth"]; \
while (queue.length) { \
  const name = queue.shift(); \
  if (seen.has(name)) continue; \
  const file = path.join(root, name, "package.json"); \
  if (!fs.existsSync(file)) { console.error("[build] missing dependency: " + name); process.exit(1); } \
  seen.add(name); \
  const pkg = JSON.parse(fs.readFileSync(file, "utf8")); \
  for (const dep of Object.keys(pkg.dependencies || {})) if (!seen.has(dep)) queue.push(dep); \
} \
for (const name of seen) { \
  const dest = path.join(out, name); \
  fs.mkdirSync(path.dirname(dest), { recursive: true }); \
  fs.cpSync(path.join(root, name), dest, { recursive: true }); \
} \
console.log("[build] prisma CLI closure staged: " + seen.size + " packages");'

# ─── Production runner ──────────────────────────────────────────────────────
FROM node:22-bookworm-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

COPY --from=libs /usr/lib/x86_64-linux-gnu/libssl.so.3 /usr/lib/x86_64-linux-gnu/libssl.so.3
COPY --from=libs /usr/lib/x86_64-linux-gnu/libcrypto.so.3 /usr/lib/x86_64-linux-gnu/libcrypto.so.3
# openssl CLI so the Prisma migrate engine can detect the platform offline
# (same reason as the build stage — no download, no network needed at start).
COPY --from=libs /usr/bin/openssl /usr/bin/openssl

# Chromium + its system libraries for the in-container PDF renderer.
COPY --from=build /ms-playwright /ms-playwright

# PDF renderer runtime deps (installed BEFORE dropping to the non-root user):
# the renderer runs inside THIS container, so Chromium's OS libraries must be
# present in the runner too — not only in the build stage. `install-deps`
# reads the exact package list for the pinned Playwright version; it needs the
# playwright CLI from pdf-service/node_modules (copied here, then reused by
# the renderer below).
COPY --from=build /app/pdf-service/node_modules ./pdf-service/node_modules
RUN node pdf-service/node_modules/playwright-core/cli.js install-deps chromium

RUN addgroup --system --gid 1001 nodejs \
 && adduser --system --uid 1001 nextjs \
 && mkdir -p /data/uploads /data/invoices \
 && chown -R nextjs:nodejs /data

# App: standalone output (traced runtime deps) + static assets + prisma
# (schema + migrations for the entrypoint) + scripts. Paths are absolute:
# COPY --from resolves sources from the stage ROOT, not WORKDIR.
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/scripts ./scripts
# PDF renderer: source + manifest (Chromium lives in /ms-playwright above,
# node_modules was copied above for the install-deps step). Runs as a local
# loopback process started by the entrypoint — its code/behaviour is
# unchanged (change 13a scope).
COPY --from=build /app/pdf-service/src ./pdf-service/src
COPY --from=build /app/pdf-service/package.json ./pdf-service/package.json
# Extra runtime tooling NOT part of Next's standalone trace, but needed by the
# entrypoint scripts: the Prisma migration CLI (migrate deploy) and
# better-auth (seed.mjs hashes the seed admin password with the SAME hasher
# login verifies against). Staged as a flat node_modules that merges with the
# standalone tree above.
COPY --from=build /extra-cli/node_modules ./node_modules

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN chmod +x /app/scripts/healthcheck.sh \
 && chmod +x /usr/local/bin/docker-entrypoint.sh

USER nextjs

EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

CMD ["docker-entrypoint.sh"]
