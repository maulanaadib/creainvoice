# Milestone Review: single-company

Reviewer-Model: omniroute/claude-code-v4.1-flash
Base: main (0f51436) · Head: milestone/single-company (sesudah merge 13a/13b/13c)
Lenses: Standards, Spec, Security, Tests (4 sesi reviewer paralel, read-only; klaim blocks-close diverifikasi ulang orchestrator dengan probe grep/baca file:line)
Verdict: **NOT READY — blocks-close open, satu putaran fix wajib sebelum milestone PR**

## Blocks-close (wajib fix sebelum PR)

### BC-1 — Server action anggota tanpa gate org (Standards #1 = Security #1; Tests #2 should-fix)
- `src/modules/organizations/actions.ts:70-93` `listOrganizationMembersAction` hanya `requireSession()` lalu `listOrganizationMembers(organizationId)` untuk organizationId arbitrer; mengembalikan username+email+role+status semua anggota org mana pun. Di main dulu digate `requireSuperAdmin()`; 13b mewarisinya sebagai permukaan mati tanpa pemanggil (dialog pemanggil dihapus).
- Probe orchestrator: tidak ada pemanggil di src/tests; service di `organizations/service.ts:244` findMany polos.
- Fix: hapus action ini + `listOrganizationMembers` (mati). Sekalian tiga action mati lain di file yang sama (`inviteMemberAction`:21, `assignRoleAction`:40 — tanpa pemanggil UI/test; service-nya terotorisasi, jadi penghapusan action adalah langkah terkecil; service `inviteMember`/`assignRole` hanya ikut dihapus bila grep membuktikan nol pemanggil termasuk test).

### BC-2 — Direktori `/users` tanpa gate baca dan tanpa scope org (Security #2 = Standards #3 = Tests #3)
- `src/app/(dashboard)/users/page.tsx:44-48` memanggil `listUsers()` untuk sesi login apa pun; `listUsers` (`auth/service.ts:569+`) tanpa filter `organizationId`. VIEWER/STAFF yang membuka URL langsung mendapat nama/username/email/role/status seluruh akun (di instance upgrade: lintas org legacy).
- Probe orchestrator: page hanya memakai `mayManage` untuk menyembunyikan kontrol; pemanggil `listUsers` hanya page ini + `auth-login.test.ts:276`.
- Fix: gate baca di page (`can("org.member.update", scope)`, non-manager diarahkan ke `/unauthorized` mengikuti pola existing) DAN scope `listUsers` ke anggota `scope.organizationId` (parameter org wajib; sesuaikan pemanggil test).

### BC-3 — Suspend/activate akun tanpa cek membership target (Security #3)
- `src/modules/auth/service.ts` `suspendUser`/`activateUser` lookup target global `findUnique({id})`; `user-actions.ts:57-69` hanya mengecek izin aktor. OWNER org A dapat men-suspend user yang hanya anggota org legacy B (+ revoke semua session).
- Probe orchestrator: terkonfirmasi tidak ada join/verifikasi membership target di kedua fungsi.
- Fix: verifikasi target punya membership di org aktor (`organizationId` dari scope diteruskan ke service; bukan anggota → NOT_FOUND), sebelum mutasi apa pun.

### BC-4 — Gate `/users` tanpa coverage test (Tests #1)
- Tidak ada test yang memanggil `createInternalUserAction`/`suspendInternalUserAction`/`activateInternalUserAction` sebagai STAFF/VIEWER; `org.member.update` tidak pernah ditegaskan benar/salah di matriks permission (komentar saja di `organizations.test.ts:216,241`).
- Probe orchestrator: grep test untuk ketiga action = 0 hasil; literal di test hanya 2 komentar.
- Fix: assert matriks `org.member.update` (OWNER/ADMIN true, STAFF/VIEWER false) di `permissions/service.test.ts`; integration test: STAFF memanggil suspend action → FORBIDDEN dan target tetap ACTIVE; OWNER pada target lintas-org → NOT_FOUND (penguat BC-3); OWNER same-org suspend berhasil (regresi jalur bahagia sudah ada di acceptance).

## Should-fix yang ikut putaran fix ini (murah, file sama)

- **SF-1 Default role auto-assign (Security #4):** `ensureUserOrganization` default `OWNER` (`organizations/service.ts:121`) dipakai jalur login untuk user tanpa membership ACTIVE. Jadikan: OWNER hanya bila organisasi baru dibuat oleh panggilan itu (branch bootstrap); bila menempel ke organisasi existing tanpa `options.role`, default `STAFF`. Pemanggil eksplisit (`createUserByAdmin` auth/service.ts:540) tidak berubah.
- **SF-2 Satu organisasi per instance (Standards #7, Tests nit #6):** `ensureUserOrganization(userId,{organizationId})` dengan id tidak dikenal saat ini diam-diam membuat org kedua "Creainvoice" (slug `creainvoice` → P2002 mentah pada panggilan berikutnya). Bila `organizationId` diberikan dan tidak ditemukan → throw NOT_FOUND; jangan bootstrap.
- **SF-3 Cycle modul (Standards #2):** `auth/service.ts:16` → `organizations/service`; `organizations/service.ts:10` → `auth/service` (`findUserByIdentifier`, satu pemakaian di invite, :331). Putus sisi organizations: ganti pemakaian itu dengan query db.user langsung di organizations/service (perilaku sama), sehingga arrow organizations→auth hilang. Bila ternyata tidak bersih, dokumentasikan pengecualian bernama di architecture-standards — jangan biarkan tanpa catatan.
- **SF-4 Arah lib→modules (Standards #4, Spec nit):** `src/lib/action.ts:18-21` mengimpor `organizations/service` membalik `architecture-standards.md:56`. Tambah satu baris pengecualian bernama di §Dependency Direction (serviceContext/runAction adalah action boundary yang disengaja), atau pindah resolusi scope — pilihan builder, tapi standar dan kode tidak boleh bertentangan diam-diam.
- **SF-5 Copy "super admin" (Standards #6):** ganti menjadi administrator/pemilik di `permissions/service.ts:153`, `auth/service.ts:284,687`, `app/(auth)/forgot-password/page.tsx:27`, `app/privacy/page.tsx:97`, komentar `server/auth.ts:62`; sesuaikan assertion di `permissions/service.test.ts`.
- **SF-6 Standar basi (Standards #5, Spec nit):** sinkronkan `code-standards.md:27,61` (segment admin), `testing-standards.md:24` (super admin monitoring), `error-handling.md:49` (panel admin), `architecture-context.md:84-86` (SEED_ADMIN_* = seed super admin), komentar `audit/emit-points.test.ts:23` (adminAuditQuerySchema sudah tidak ada).
- **SF-7 Rahasia compose (Security should-fix + nit #10):** parameterisasi `POSTGRES_PASSWORD` via env wajib `${POSTGRES_PASSWORD:?...}` (DATABASE_URL ikut), hapus IP LAN hardcode dari default `BETTER_AUTH_TRUSTED_ORIGINS`; dokumentasikan di `.env.example`/`README.md` bahwa password compose untuk dev lokal harus sama dengan yang di `tests/test.env`.

## Diterima / bukan blocks-close (dicatat, tidak dikerjakan putaran ini)

- Metadata audit `USER_CREATED` berisi email mentah (Security nit, pre-existing) dan fungsi admin lama tak terpakai di `auth/service.ts:620-796` tanpa jalur hidup (Security nit) — catat di debt bila fix builder tidak menyentuhnya dengan aman.
- Komentar tautologis di `audit-actions.test.ts:25-35` dan cabang lingkungan di `organization-suspend.test.ts:68-87` (Tests nit #4/#5) — perbaikan test terpisah.
- Gaya titik koma `modules/shared/org-crud.ts` (Standards nit) — samakan bila file disentuh; jangan jalankan prettier --write.
- Invarian compose/entrypoint 13a tanpa test otomatis — diterima, dilindungi Check When Done manual 13a + pdf-render suite (Tests accepted risk).

## Yang bersih (semua lens, terverifikasi)

Penghapusan permukaan admin/onboarding/workspace tuntas tanpa referensi nyangkut; proxy publik/force-change utuh; `disableSignUp: true`; organisasi tunggal implisit + no-platform-bypass ter-pin test; `getOwnedOr404` benar (404 tanpa existence leak); pdf-service bind loopback + token HMAC + port 3001 tidak terpublikasi; entrypoint 2 proses gagal-cepat; seed satu org idempoten; tidak ada dependensi baru (justru 42 paket terbuang); tidak ada `.env` ter-track; emit audit tetap di service asal; schema Prisma & migrasi tidak berubah (sesuai scope limit 13b).

## Addendum — Fix round & verdict akhir (orchestrator)

- Fix commit: `3aa8e45` (branch fix/milestone-single-company-review), di-merge ke milestone sebagai `7909086`.
- Orchestrator probe ulang tiap BC/SF ke kode hasil fix: BC-1 grep action mati = 0 hit dan `src/modules/organizations/` hanya `service.ts`; BC-2 gate `org.member.update` + redirect `/unauthorized` di page dan `organizationId: string` wajib di `listUsers`; BC-3 `userId_organizationId` membership check di suspend (688) dan activate (728); BC-4 `users-gate.test.ts` ada (5 test) + 4 assertion matriks `org.member.update`; SF-7 `POSTGRES_PASSWORD` wajib-env dan IP LAN hardcode hilang.
- Orchestrator menjalankan suite penuh secara independen di wt-fixsc melawan Postgres compose: **670/670 tests, 54 files passed** (76s), typecheck builder bersih terkonfirmasi gate.
- **Verdict akhir: READY — 0 blocks-close terbuka.** Item "Diterima" di atas tetap tercatat sebagai risiko diterima/debt, bukan penghalang PR.
