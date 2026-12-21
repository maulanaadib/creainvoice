# Change 13b: Single-Company UX (tanpa super-admin, workspace, wizard)

## Goal

Ubah aplikasi dari platform multi-tenant menjadi **aplikasi satu perusahaan**: satu organisasi milik instance ini, tanpa panel super-admin, tanpa pemilih workspace, dan tanpa wizard onboarding 12 langkah. Pengguna diarahkan langsung ke dashboard; pengaturan perusahaan dikelola dari halaman Settings yang sudah ada.

## Context Needed

- `AGENTS.md`, `context/product-context.md`, `context/project-overview.md`, `context/architecture-context.md`, `context/security-standards.md`, `context/ui-context.md`, `context/testing-standards.md`, `context/progress-tracker.md`

## Touches

- `src/app/admin/` (dihapus)
- `src/app/onboarding/`, `src/components/onboarding/` (dihapus)
- `src/proxy.ts`, `src/components/layout/app-shell.tsx`, `src/components/layout/nav-config.ts`, `src/components/layout/workspace-switcher.tsx` (dihapus dari pemakaian)
- `src/modules/auth/`, `src/modules/organizations/` (otorisasi tetap, permukaan admin dibuang)
- `src/app/(auth)/`, halaman `/settings`-style di `src/app/(dashboard)/` bila perlu
- `tests/e2e/admin*`/`onboarding*`/acceptance terkait, `tests/integration/admin.test.ts`, `tests/integration/organizations.test.ts` (disesuaikan/dihapus yang memang menguji permukaan terbuang)
- `context/product-context.md`, `context/project-overview.md`, `context/architecture-context.md`, `context/ui-context.md`, `context/progress-tracker.md`, `README.md`

## Depends-On

13a

## What This Changes

### Permukaan platform

- **Status quo:** `/admin/*` 14 halaman untuk SUPER_ADMIN (users, organizations, invoices lintas-org, pdf-jobs, storage, system, audit-logs, settings); workspace switcher di shell; lockout multi-org.
- **New state:** route `/admin/*` tidak ada (404). Tidak ada konsep platformRole di UI. Pengguna internal mengelola anggota dari halaman pengaturan sederhana di dashboard.

### Onboarding

- **Status quo:** wizard 12 langkah wajib sebelum dashboard; guard proxy mengarahkan pengguna belum onboarding ke `/onboarding`.
- **New state:** wizard dihapus. Saat pertama kali login, sistem memastikan pengguna memiliki organisasi tunggal instance ini (auto-assign membership organisasi pertama yang ada, atau buat organisasi “Creainvoice” bila belum ada — perilaku persisnya mengikuti jalur seed yang sudah ada) dan langsung membuka dashboard. Profil invoice, rekening bank, dan penanda tangan diisi/diubah dari halaman pengaturan yang sudah ada (`/profiles`, `/bank-accounts`, `/signers`).

### Model data & otorisasi

- **Status quo:** `Organization` + `Membership` + role per org (OWNER/ADMIN/STAFF/VIEWER), `session.activeOrganizationId` dipilih pengguna.
- **New state:** skema dan `organizationId` **dipertahankan** (satu baris organisasi untuk instance ini; migrasi destruktif tidak dilakukan). `activeOrganizationId` selalu organisasi tunggal tersebut — diisi otomatis, bukan dipilih. Permission per org tetap ditegakkan di service layer; yang hilang adalah permukaan platform & pemilihan workspace.

## Design

- Shell: hapus workspace-switcher dari app-shell dan nav-config; nama organisasi tunggal boleh tetap tampil sebagai teks statis bila sudah ada polanya.
- Proxy: hapus blok redirect onboarding. Pertahankan: publik (/login, /forgot-password, /privacy, /terms), force-change-password, dan gate login.
- Buat pengguna baru: pertahankan jalur yang sudah ada untuk membuat akun internal (service auth yang ada) melalui halaman pengaturan minimal (nama form “Pengguna” di dashboard) — **bukan** panel super-admin lintas org. Bila jalur service saat ini terikat platformRole, sesuaikan sesedikit mungkin agar akun baru langsung menjadi anggota organisasi tunggal dan wajib ganti password saat login pertama (perilaku lama dipertahankan).

## Implementation

1. Hapus `src/app/admin/**`, `src/app/onboarding/**`, `src/components/onboarding/**`; bersihkan referensi di `app-shell.tsx`, `nav-config.ts`, `proxy.ts`, `layout.tsx` terkait.
2. Jadikan organisasi tunggal implisit: di titik resolusi sesi/org yang ada (service organizations), bila pengguna belum punya `activeOrganizationId`, isi dengan organisasi miliknya (satu-satunya). Pastikan seed tetap menghasilkan tepat satu organisasi + profil + user admin pertama.
3. Tambahkan halaman pengguna internal minimal di dashboard (daftar + buat akun + nonaktifkan/aktifkan) memakai service auth yang ada; route mengikuti pola halaman dashboard existing.
4. Hapus/ubah test yang menguji permukaan terbuang (admin pages, onboarding wizard e2e, workspace switch). Pertahankan dan sesuaikan test acceptance inti: login → (langsung dashboard) → buat customer → invoice → issue → PDF → pembayaran.
5. Sinkronkan dok: product/project context (multi-tenant → single-company self-hosted), architecture-context (boundary platform dihapus), ui-context bila menyebut admin/onboarding, README (alur first-run baru).

## Dependencies

Bergantung pada 13a yang sudah merge (compose final dipakai untuk verifikasi E2E).

## Blast Radius

### BR-1: `tests/e2e/onboarding.spec.ts` & `acceptance.spec.ts`

- **Consequence:** Spec onboarding dan langkah acceptance yang melewati wizard 12 langkah akan gagal total.
- **Solution:** Tulis ulang alur test menjadi login langsung-dashboard; hapus spec wizard. Jangan pertahankan assertion wizard agar hijau semu.
- **Prevention:** Jalankan acceptance + onboarding pengganti **sebelum** commit dan pastikan hijau penuh, bukan sebagian.

### BR-2: `src/proxy.ts` + `tests/integration/proxy.test.ts`

- **Consequence:** Menghapus blok onboarding mengubah perilaku redirect yang di-assert test proxy.
- **Solution:** Update test proxy ke kontrak baru (anon→login, login→dashboard, force-change tetap, `/admin/*`→404, `/onboarding`→404).
- **Prevention:** Test proxy wajib hijau; tidak ada redirect onboarding yang tertinggal di kode mana pun (`grep -rn onboarding src/proxy.ts` bersih).

### BR-3: Seed (`prisma/seed.mjs`) & `src/server/auth.ts`

- **Consequence:** Seed saat ini membuat user SUPER_ADMIN platform + organisasi demo; alur baru mengandalkan auto-assign organisasi tunggal.
- **Solution:** Sesuaikan seed minimum: satu user owner pertama + satu organisasi + profil; pertahankan idempoten. Jangan ubah kontrak nomor invoice `INV/SB/…` yang di-assert banyak test.
- **Prevention:** Verifikasi seed dari DB kosong: login user seed → langsung dashboard, organisasi aktif terisi, buat invoice draft berhasil.

### BR-4: `context/security-standards.md`

- **Consequence:** Standar menyebut platform SUPER_ADMIN dan isolasi multi-tenant; menjadi basi bila permukaan dibuang.
- **Solution:** Edit standar dalam change ini: satu organisasi per instance, otorisasi service layer tetap, tidak ada pendaftaran publik.
- **Prevention:** Reviewer memeriksa tidak ada endpoint admin yang tertinggal tanpa gate (`grep -rn "admin" src/app/api src/modules --include="*.ts" | grep -v test` ditinjau manual).

## Scope Limits

- Schema Prisma tidak diubah; kolom organisasi & membership dipertahankan (defer migrasi destruktif — tidak ada manfaatnya untuk instance internal dan risikonya besar).
- Fungsionalitas inti (invoice, pembayaran, PDF, audit aktivitas internal) tidak diubah perilakunya.
- Tidak ada pendaftaran publik baruMana pun.

## Check When Done

- `GET /admin` dan `/onboarding` sebagai user login → 404; tidak ada link keduanya di UI (`grep -rn "admin/\|onboarding" src/components/layout src/app/(dashboard) --include="*.tsx"` bersih dari link mati).
- Login user seed → langsung `/dashboard` (tanpa wizard), dan `activeOrganizationId` terisi organisasi tunggal.
- Buat customer → buat invoice → issue → unduh PDF → catat pembayaran berhasil via UI/service (acceptance inti hijau) — regression guard bahwa fitur inti utuh.
- `npm test`, `npm run lint`, `npm run typecheck` hijau; E2E yang tersisa (acceptance inti + pdf + dashboard) hijau bila dijalankan terpisah.
- Build produksi `npm run build` sukses.

## Commit and Push

Di branch `feat/13b-single-company` dari `milestone/single-company`, setelah 13a merge. Commit setelah semua Check When Done hijau: `refactor(app): simplify to single-company (remove admin panel, workspace, onboarding wizard)`. Push branch; jangan merge ke `main` langsung — lewat milestone PR.

## Progress Tracker

- Tambahkan `13b-change-single-company` di **Completed**.
- **Open Questions:** catat bila pembuatan pengguna internal perlu revisi lanjutan.
- **Architecture Decisions:** satu organisasi per instance; skema org dipertahankan tanpa UI multi-tenant.
- **Session Notes:** satu baris (alur first-run baru + cara login seed).
- Jangan sentuh baris fitur lain.
