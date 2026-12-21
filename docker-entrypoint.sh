#!/bin/sh
# docker-entrypoint.sh — runs at container start (feature 11C + change 13a):
#   1. Start the PDF renderer (pdf-service/src/index.js) as a local loopback
#      process on 127.0.0.1:3001 — logs to the container stdout. Wait for its
#      /health before continuing (the PdfJob worker starts with Next and would
#      otherwise hit a dead port).
#   2. prisma migrate deploy — forward-only migration (data-model.md rule).
#   3. prisma db seed — idempotent acceptance seed (super admin from env,
#      Karya Nusantara org + demo data). Skipped when SEED_ADMIN_PASSWORD is
#      unset so a production instance without seed credentials boots cleanly
#      (the migration still runs; no fake data is created without the env
#      contract being met).
#   4. node server.js — the standalone Next.js server runs as this shell's
#      child (see the note at the bottom: not `exec`, so the renderer keeps
#      its supervisor).
#
# Both processes die together: the renderer runs in the background and a
# simple trap forwards SIGTERM/SIGINT to it before this shell exits. The
# renderer binds 127.0.0.1 only (invariant 10) — its port is never published.
set -e

export CHECKPOINT_DISABLE=1
export PDF_PORT="${PDF_PORT:-3001}"

# ─── 1. PDF renderer (local loopback process) ────────────────────────────────
PDF_PID=""
cleanup() {
  if [ -n "$PDF_PID" ] && kill -0 "$PDF_PID" 2>/dev/null; then
    kill -TERM "$PDF_PID" 2>/dev/null || true
  fi
}
trap cleanup TERM INT EXIT

echo "[entrypoint] Starting PDF renderer on 127.0.0.1:${PDF_PORT}…"
PORT="$PDF_PORT" node pdf-service/src/index.js &
PDF_PID=$!

# Wait for the renderer's health endpoint (up to 30s). Fail fast if the
# process dies before becoming healthy — a broken renderer must not boot an
# app that would silently fail every PDF job.
i=0
until node -e "const h=require('http');const r=h.get('http://127.0.0.1:'+process.env.PDF_PORT+'/health',(res)=>process.exit(res.statusCode===200?0:1));r.on('error',()=>process.exit(1));r.setTimeout(2000,()=>{r.destroy();process.exit(1)})" 2>/dev/null; do
  if ! kill -0 "$PDF_PID" 2>/dev/null; then
    echo "[entrypoint] PDF renderer exited before becoming healthy — aborting." >&2
    exit 1
  fi
  i=$((i + 1))
  if [ "$i" -ge 60 ]; then
    echo "[entrypoint] PDF renderer health check timed out after 30s — aborting." >&2
    exit 1
  fi
  sleep 0.5
done
echo "[entrypoint] PDF renderer healthy (pid ${PDF_PID})."

# ─── 2. Migrations ───────────────────────────────────────────────────────────
echo "[entrypoint] Applying database migrations…"
node prisma/migrate-deploy.mjs

# ─── 3. Seed (idempotent, only when credentials are provided) ────────────────
if [ -n "$SEED_ADMIN_PASSWORD" ]; then
  echo "[entrypoint] Running acceptance seed (SEED_ADMIN_PASSWORD is set)…"
  node prisma/seed.mjs
else
  echo "[entrypoint] SEED_ADMIN_PASSWORD not set — skipping acceptance seed."
fi

# ─── 4. Next.js server ───────────────────────────────────────────────────────
echo "[entrypoint] Starting Next.js server…"
# Deliberately NOT `exec node server.js`: exec replaces this shell and the
# renderer would lose its supervisor (the spec requires both processes to die
# together on container stop). Instead keep this shell as the parent, forward
# SIGTERM/SIGINT to both children, and wait for Next so its exit status is the
# container's exit status.
node server.js &
NEXT_PID=$!

forward() {
  kill -TERM "$NEXT_PID" 2>/dev/null || true
  kill -TERM "$PDF_PID" 2>/dev/null || true
}
trap forward TERM INT

wait "$NEXT_PID"
STATUS=$?
kill -TERM "$PDF_PID" 2>/dev/null || true
exit "$STATUS"
