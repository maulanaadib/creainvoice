# Change 13a: Docker 2-Container (app + 1 Postgres)

## Goal

Konsolidasikan deployment dari 3 service + compose dev terpisah menjadi **2 container di satu compose**: `app` (termasuk renderer PDF) dan **satu instance Postgres** untuk semua database logis (prod/dev/test). App harus bisa dibangun dari fresh clone dan jalan sehat via `docker compose up`.

## Context Needed

- `AGENTS.md`, `context/architecture-context.md`, `context/data-model.md`, `context/security-standards.md`, `context/testing-standards.md`, `context/progress-tracker.md` (Session Notes feature 06/07/11C)

## Touches

- `docker-compose.yml`
- `docker-compose.dev.yml` (dihapus)
- `Dockerfile`, `Dockerfile.pdf` (dihapus), `docker-entrypoint.sh`
- `pdf-service/` (source difolderkan ulang di dalam image app; `node_modules` di-untrack)
- `.dockerignore`, `.gitignore`, `.env.example`
- `playwright.config.ts`, `README.md`, `AGENTS.md`, `context/architecture-context.md`, `context/progress-tracker.md`

## Depends-On

none

## What This Changes

### Topologi container

- **Status quo:** compose prod = postgres + app + pdf-service (+ cloudflared profile); compose dev = Postgres instance kedua (port 5432, volume bind terpisah).
- **New state:** tepat 2 service (`postgres`, `app`). `docker-compose.dev.yml` dihapus; Postgres memublikasikan `127.0.0.1:5432` agar dev/test dari host memakai instance yang sama. Service `cloudflared` dihapus dari compose.

### PDF rendering

- **Status quo:** container pdf-service terpisah (image Playwright noble penuh), token HMAC antar-container, shared volume `invoices` + volume redundan `pdf-data:/data`, `node_modules` pdf-service ter-track di git (805 file) karena Dockerfile menyalin dari host.
- **New state:** renderer PDF berjalan **di dalam container app** sebagai proses lokal `127.0.0.1:3001` yang distart entrypoint sebelum Next server. `PDF_SERVICE_URL=http://127.0.0.1:3001`, `INTERNAL_APP_URL=http://127.0.0.1:3000`. Kode render (`pdf-service/src/index.js`) tidak berubah perilakunya; dependensinya diinstall dari lockfile saat build (`npm ci`), Chromium diinstall saat build di atas `node:22-bookworm-slim` (bukan image noble). `pdf-service/node_modules` di-untrack dari git.

### Volume & resource

- **Status quo:** volume `uploads`, `invoices`, `pdf-data` tumpang tindih; tidak ada resource limit.
- **New state:** satu volume `app-data:/data` (berisi `uploads/` + `invoices/`) untuk app, `postgres-data` untuk DB. Kedua service memasang `deploy.resources.limits` (postgres ≥ 512MB; app ≥ 1GB memori, CPU wajar) — nilai pasti mengikuti hasil build, tapi limit harus ada.

## Design

- Entrypoint: start pdf-service di background (log ke stdout container), tunggu `/health` lokal, lalu `exec node server.js`. Dua-duanya harus mati bersama saat container stop (trap SIGTERM sederhana cukup untuk MVP internal).
- Build harus berhasil dari fresh clone **tanpa** `node_modules` host dan tanpa artefak `.next` host (hapus fallback `COPY . .` dari Dockerfile lama bila bertabrakan; jalur `npm ci` di dalam build adalah jalur resmi).
- Dev lokal (tanpa Docker): tetap `npm run dev` + pdf-service dev di port 3090 seperti sekarang; `npm --prefix pdf-service ci` didokumentasikan di README sebagai prasyarat E2E.

## Implementation

1. Tulis ulang `docker-compose.yml`: 2 service, network internal tetap, postgres `127.0.0.1:5432`, volume `app-data`, resource limits, healthcheck tetap. Hapus `docker-compose.dev.yml`.
2. Ubah `Dockerfile`: build stage `npm ci` (root) + `npm ci --prefix pdf-service` + install Chromium (`npx playwright install --with-deps chromium` atau setara, path browser di dalam image); runner menyalin standalone + `pdf-service/{src,package.json,node_modules}` + browser. Hapus `Dockerfile.pdf`.
3. Ubah `docker-entrypoint.sh`: start proses pdf-service lokal, healthcheck tunggu, lalu Next. Env compose disesuaikan (`PDF_SERVICE_URL`/`INTERNAL_APP_URL` ke localhost container).
4. `git rm -r --cached pdf-service/node_modules`, hapus file `.build04-*.txt` dari repo, pastikan `.gitignore` menutup keduanya.
5. Sinkronkan dok: README (deployment 2 service, dev/test satu Postgres, prasyarat `npm --prefix pdf-service ci`), `AGENTS.md` stack snapshot, `architecture-context.md` (invariant pdf-service internal → proses lokal; SLO/topologi), `.env.example` (komentar `PG_CONTAINER` default tetap terdeteksi otomatis).
6. Verifikasi penuh sesuai Check When Done, termasuk build dari bersih (`docker compose down -v` lalu `up -d --build`).

## Dependencies

Tidak ada dependensi paket baru. `playwright` untuk Chromium di dalam image memakai versi yang sama dengan `pdf-service/package.json` (1.63.0).

## Blast Radius

### BR-1: `context/architecture-context.md` + `AGENTS.md` (invariant 10 pdf-service)

- **Consequence:** Invariant lama “port pdf-service tidak di-expose, jaringan internal” menjadi basi; stack snapshot menyebut Docker Compose (app + postgres + pdf-service).
- **Solution:** Edit kedua file dalam change ini: topologi 2 container, renderer PDF proses lokal di container app, invariant baru “port 3001 hanya loopback container”.
- **Prevention:** Verifikasi dengan `grep -rn "pdf-service" docker-compose.yml Dockerfile AGENTS.md` —compose tidak lagi menyebut service pdf-service.

### BR-2: `playwright.config.ts` (webServer pdf-service dev :3090)

- **Consequence:** E2E dev menjalankan `node pdf-service/src/index.js` yang selama ini mengandalkan `node_modules` ter-track; setelah untrack perintah itu gagal di fresh clone tanpa install lokal.
- **Solution:** Dokumentasikan `npm --prefix pdf-service ci` di README (dan komentar config); config tidak diubah perilakunya.
- **Prevention:** Jalankan satu spec E2E PDF setelah install lokal untuk membuktikan jalur dev tetap hidup.

### BR-3: `scripts/backup.sh` / `restore.sh` (deteksi container Postgres)

- **Consequence:** Deteksi otomatis container via `docker ps` tetap menargetkan container postgres yang sama; nama container berubah menjadi `<project>-postgres-1` (sudah `creainvoice`).
- **Solution:** Tidak ada perubahan kode; cukup verifikasi suite `scripts/backup-restore.test.ts` tetap hijau.
- **Prevention:** Suite backup-restore wajib hijau sebelum commit (lihat Check When Done).

### BR-4: Testing standards — integration/E2E butuh Postgres host

- **Consequence:** Test integration membaca `tests/test.env` (database `creainvoice_test` di localhost:5432); tanpa Postgres jalan, suite tidak bisa diverifikasi.
- **Solution:** Sebelum verifikasi, nyalakan postgres dari compose baru (`docker compose up -d postgres`) — inilah gunanya port localhost.
- **Prevention:** Jangan nyatakan selesai sebelum `npm test` hijau dengan DB tersebut.

## Scope Limits

- Tidak menyentuh logika bisnis, schema Prisma, maupun UI (itu 13b/13c).
- Render PDF **tidak** diubah menjadi sinkron in-process; proses lokal terpisah dipertahankan agar perilaku render terbukti sama. Defer penyederhanaan worker/token ke change terpisah bila diinginkan.
- Cloudflare Tunnel dapat ditambahkan lagi secara manual di luar repo bila dibutuhkan (dihapus dari compose resmi).

## Check When Done

- `docker compose config` sukses dan memuat tepat 2 service (`postgres`, `app`); tidak ada `pdf-service`/`cloudflared`.
- Dari bersih: `docker compose down -v && docker compose up -d --build` → semua service healthy (menunggu healthcheck).
- `curl -fs http://localhost:3000/health` → 200 JSON ok.
- `docker compose exec app wget -qO- http://127.0.0.1:3001/health` (atau alat setara di image) → 200; port 3001 **tidak** terpublikasi ke host (`docker compose port app 3001` kosong/gagal).
- Halaman `/login` ter-render 200 dan login dengan akun seed berhasil (smoke HTTP), membuktikan app+DB+auth utuh — regression guard.
- `npm test` (Vitest) hijau dengan database test di Postgres yang sama; `npm run lint && npm run typecheck` hijau (0 error baru).
- `git ls-files pdf-service/node_modules | wc -l` → 0; `.build04-*.txt` tidak lagi ter-track.
- E2E PDF (`tests/e2e/invoice-pdf.spec.ts`) hijau bila dijalankan terpisah (sesuai gotcha: jangan bersamaan dengan Vitest).

## Commit and Push

Kerja di branch `feat/13a-docker-2container` dari `milestone/single-company`. Commit hanya setelah semua Check When Done hijau: `refactor(docker): consolidate to app + single postgres (2 containers)`. Push branch tersebut; **jangan** merge ke `main` — milestone PR dibuka orchestrator di akhir.

## Progress Tracker

- Tambahkan `13a-change-docker-2container` di **Completed** bila semua hijau.
- **Open Questions:** catat keputusan "render sinkron in-process ditunda".
- **Architecture Decisions:** topologi 2 container + satu instance Postgres untuk prod/dev/test.
- **Session Notes:** satu baris resume (port Postgres localhost, cara build dari bersih).
- Jangan sentuh baris fitur lain.
