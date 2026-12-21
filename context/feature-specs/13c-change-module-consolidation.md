# Change 13c: Konsolidasi Boilerplate Modul & Dependensi Mati

## Goal

Kurangi pajak boilerplate antar-service tanpa mengubah perilaku: satu jalur bersama untuk konteks aksi server (session + org scope + request audit) dan pola CRUD org-scoped, hapus dependensi mati, dan ukur hasilnya. Perilaku invoice/pembayaran/PDF tidak berubah.

## Context Needed

- `AGENTS.md`, `context/architecture-standards.md`, `context/code-standards.md`, `context/testing-standards.md`, `context/error-handling.md`, `context/progress-tracker.md`

## Touches

- `src/lib/action.ts`
- `src/modules/customers/`, `src/modules/projects/`, `src/modules/bank-accounts/`, `src/modules/signers/`, `src/modules/payments/` (service + actions)
- `src/modules/shared/` (baru, helper CRUD org-scoped bila pola memang berulang)
- `package.json`, `package-lock.json`
- `context/architecture-standards.md`, `context/architecture-context.md`, `context/progress-tracker.md`

## Depends-On

13b

## What This Changes

### Konteks server action

- **Status quo:** fungsi `serviceContext()` copy-paste identik di tiap `actions.ts` (requireSession → requireActiveOrgScope → actionRequest), ditambah pola parseForm/toActionError yang berulang.
- **New state:** satu helper di `src/lib/action.ts` dipakai semua actions; salinan lokal dihapus.

### Pola service CRUD

- **Status quo:** customers/projects/bank-accounts/signers/payments masing-masing mengimplementasikan sendiri: resolve org scope, assertCan, ambil entitas milik org (404 bila asing), audit. Total pola yang sama muncul puluhan kali.
- **New state:** helper bersama di `src/modules/shared/` untuk bagian yang benar-benar identik (mis. `getOwnedOr404`, pola list ter-scope bila bentuknya sama). Logika domain spesifik modul (enkripsi rekening, billed-to-date, status pembayaran) **tidak** dipindah dan tidak digenerikkan paksa.

### Dependensi

- **Status quo:** `date-fns` dan `@sentry/nextjs` terinstall tanpa pemakaian di `src/` (error tracking hanya berhenti di parsing env `GLITCHTIP_DSN`).
- **New state:** keduanya dihapus dari `package.json` (+ lockfile diperbarui). `GLITCHTIP_DSN` tetap dibaca env dan ditampilkan di health/admin lama yang masih relevan, tanpa SDK.

## Design

- Refaktor mekanis: setiap fungsi publik service mempertahankan nama, tipe, dan perilaku error yang sama. Tidak ada perubahan kontrak `ActionResult`/error envelope.
- Helper bersama hanya untuk pola yang terbukti identik di ≥3 modul; sisanya tetap lokal. Bila helper mulai membutuhkan flag/opsi yang rumit, berhenti dan biarkan lokal (tujuan change ini mengurangi boilerplate, bukan menciptakan abstraksi baru).
- Baseline ukur **sebelum** refaktor: total LOC `src/modules` non-test dan jumlah definisi `serviceContext` lokal. Laporkan angka sesudahnya di tracker.

## Implementation

1. Catat baseline: `git ls-files src/modules | grep -v test | xargs wc -l`, `grep -rn "function serviceContext" src/modules`.
2. Tambahkan helper konteks di `src/lib/action.ts`, migrasi semua `actions.ts` modul yang memakai pola sama, hapus salinannya.
3. Ekstrak helper org-owned/404 di `src/modules/shared/` dan pakai di service CRUD yang polanya identik; pertahankan audit emit points di service layer (test `emit-points` harus tetap hijau).
4. Hapus `date-fns` dan `@sentry/nextjs` (`npm uninstall`), verifikasi tidak ada import tersisa.
5. Sinkronkan `architecture-standards.md` (helper bersama + aturan “jangan salin serviceContext”) dan `architecture-context.md` (baris Sentry/GlitchTip diperjelas: env dibaca, SDK tidak terpasang).

## Dependencies

Tidak ada dependensi baru. Bergantung pada 13b yang sudah merge (permukaan admin/onboarding sudah dibuang, jadi baseline modul dihitung dari keadaan itu).

## Blast Radius

### BR-1: Test audit emit-points (`src/modules/audit/emit-points.test.ts`)

- **Consequence:** Test itu mensyaratkan file yang menyebut literal `AuditAction` juga mengimpor audit service; memindah emit ke helper bersama bisa melanggar aturan test.
- **Solution:** Helper tidak boleh menelan emit audit; emit tetap di service modul pemanggil. Bila test merah, kembalikan emit ke modul asal — jangan longgarkan test.
- **Prevention:** Jalankan test emit-points + audit-actions sebelum dan sesudah langkah 3.

### BR-2: Kontrak error & permission

- **Consequence:** Helper yang salah bisa mengubah 403/404 atau pesan `ActionResult` untuk VIEWER/cross-org.
- **Solution:** Pertahankan pemetaan error persis; test integration per modul (customers/projects/payments/bank-signers) adalah regression guard-nya.
- **Prevention:** Suite integration kelima modul wajib hijau sebelum commit; tidak ada perubahan assertion yang melemahkan cek 403/404.

### BR-3: `package-lock.json`

- **Consequence:** Menghapus dependensi mengubah lockfile besar; salah potong bisa merusak install bersih.
- **Solution:** Gunakan `npm uninstall` (bukan edit manual), lalu verifikasi `npm ci` dari direktori bersih di worktree.
- **Prevention:** `npm ci` + build harus hijau setelah penghapusan.

## Scope Limits

- Modul tidak digabung/dipindah (signers tetap modul sendiri, bank-accounts tetap sendiri). Penggabungan modul adalah change lain bila masih diinginkan.
- Interface storage lokal tidak diubah (defer S3; hanya satu implementasi memang disengaja untuk sekarang).
- Tidak menyentuh mesin kalkulasi invoice, numbering, snapshot, atau alur PDF.

## Check When Done

- Baseline vs hasil tercatat di tracker: LOC `src/modules` non-test turun terukur dan definisi lokal `serviceContext` = 0 di luar `src/lib/action.ts`.
- `grep -rn "date-fns\|@sentry/nextjs" src package.json` → kosong; `npm ci` bersih sukses.
- `npm test` hijau penuh (unit + integration kelima modul CRUD + audit), `npm run lint && npm run typecheck` hijau.
- `npm run build` sukses; smoke login + daftar customers/invoices ter-render benar — regression guard perilaku inti tidak berubah.
- `docs/CHECK.md` bila berubah tidak menyentuh kontrak lain selain yang namanya disebut di spec ini.

## Commit and Push

Di branch `feat/13c-module-consolidation` dari `milestone/single-company`, setelah 13b merge. Commit setelah semua hijau: `refactor(modules): shared action context + org CRUD helper, drop dead deps`. Push branch; milestone PR oleh orchestrator.

## Progress Tracker

- Tambahkan `13c-change-module-consolidation` di **Completed** dengan angka baseline→hasil.
- **Open Questions:** catat abstraksi yang sengaja tidak digenerikkan.
- **Architecture Decisions:** helper bersama hanya untuk pola identik ≥3 modul; emit audit tetap di service asal.
- **Session Notes:** satu baris (angka LOC + test hijau).
- Jangan sentuh baris fitur lain.
