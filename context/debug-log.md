# Debug Log

One entry per investigation, newest first. Each records the Step 0 symptom, the
hypotheses and the probe that settled them, the proven root cause, and the fix —
including the **rejected** hypotheses, which are the next investigator's saved
time. Secrets are always `<REDACTED>`.

---

## Milestone single-company review fix round (BC-1..BC-4, SF-1..SF-7)

**Symptom (Step 0).** `context/.reviews/milestone-single-company.md` verdict NOT
READY: four blocks-close (un-gated member actions; `/users` readable by any
signed-in user and unscoped; suspend/activate without target-membership check;
no action-layer test for STAFF/VIEWER) plus seven should-fix items. Expected:
every BC/SF closed per the review document; probes named there return zero.

**Files read first (Step 0):** `context/.reviews/milestone-single-company.md`
(created by the review round) and `context/debug-log.md` (no prior entry for
these — new to the loop).

**Probes before edits (confirmed the review's claims):**
- `grep -rn "listOrganizationMembers\|inviteMember\|assignRole" src tests` →
  only `organizations/actions.ts` + `organizations/service.ts` (dead actions,
  zero callers) → **confirmed**.
- `grep -rn "listUsers" src tests` → only `users/page.tsx` + one test; service
  `where` had no membership filter → **confirmed** (BC-2).
- `suspendUser`/`activateUser` looked up `db.user.findUnique({id})` only; no
  `membership` query → **confirmed** (BC-3).
- `grep -rn "org.member.update" src tests` → only comments in
  `organizations.test.ts`; zero test hits in the action layer → **confirmed** (BC-4).
- `grep "modules/auth/service" src/modules/organizations/service.ts` → import
  present (cycle with `auth/service.ts → organizations/service`) → **confirmed** (SF-3).

**Fixes applied:** BC-1 deleted `organizations/actions.ts` (all four actions dead)
and `listOrganizationMembers`; BC-2 page gate `can("org.member.update", scope)` →
`redirect("/unauthorized")` (page restored at `(auth)/unauthorized`) and
`listUsers` now requires `organizationId` and filters `memberships.some`;
BC-3 `suspendUser`/`activateUser` require `ctx.organizationId` and a membership
row for the target (else `NOT_FOUND`) before any mutation, action passes
`scope.organizationId`; BC-4 matrix asserts + new `tests/integration/users-gate.test.ts`
(5 tests, real action layer via `next/headers` mock). SF-1/SF-2
`ensureUserOrganization`: OWNER only on the bootstrap branch, joining an
existing org defaults to STAFF, unknown `organizationId` → `NOT_FOUND` (tests
added in `single-company.test.ts`). SF-3 organizations no longer imports auth
(inline identifier lookup). SF-4 named exception in
`architecture-standards.md` §Dependency Direction. SF-5 copy "super admin" →
"administrator/pemilik". SF-6 stale standards/comments synced. SF-7 compose
`POSTGRES_PASSWORD` required (`:?`) + `DATABASE_URL` interpolates it, LAN IP
removed from trusted origins default, `.env.example`/`README` document the
test.env password match.

**Verification:** `npm test` 670/670 (54 files, includes the new
`users-gate.test.ts` and SF-1/SF-2 additions); lint 0 error (12 pre-existing
warnings); `tsc --noEmit` 0; `npm run build` OK (route `/unauthorized` present);
`docker compose config` fails without `POSTGRES_PASSWORD` and passes with it.
First full `npm test` run had 2 `pdf-render.test.ts` page-count failures before
`.next` existed (documented 13c gotcha: needs `npm run build` first) — rerun
after build was green.

---

## 13b acceptance E2E — 6 failures (tests 0a, 5, 6, 7, 8, 9)

**Symptom (Step 0).** `npx playwright test tests/e2e/acceptance.spec.ts` →
5 passed / 6 failed:
- `0a` — `expect(await db.organization.count()).toBe(1)` got **2**.
- `5` — preview showed `Rp 0`, today's date, empty item, no PO (a *default* draft).
- `6`–`9` — each burned the full **240 s** timeout at `login()`.

Expected: all 11 green (spec 13b `## Check When Done`).

**Files read first (Step 0):** `context/.reviews/` had no 13b review and
`context/debug-log.md` did not exist — this symptom was new to the loop.

### Hypotheses, and the probe that settled each

| # | Hypothesis | Probe | Result |
|---|---|---|---|
| H1 | Stray org left by an aborted run | queried `Organization` directly: 1 row after cleanup | **Rejected** — DB was clean between runs |
| H2 | `beforeAll` fixture org makes `count()` 2 | read the log order: `INSERT Organization` → `SELECT COUNT(*)` | **Confirmed** |
| H3 | Editor loses early fills on remount, so test 5 previews defaults | drove the editor with Playwright, dumped DOM + DB each step | **Confirmed** (see root cause 2) |
| H4 | `persist()` can double-create a draft | filled fast, waited 700 ms, clicked Save → **2 draft rows** | **Confirmed** (contributing) |
| H5 | Issue fails on a duplicate number | dev-server log showed `Unique constraint failed on the fields: (organizationId, number)` ×3 then `issue gagal setelah semua retry` | **Confirmed** — the real cause of test 6 |
| H6 | Test 7's PDF never renders | pdf-service log showed a **successful** render; the DB job reached `SUCCESS` | **Rejected** — the render works; the *page* never refreshed |
| H7 | Test 9 hangs on a real IDOR bug | it hung inside `login()`, not at the IDOR assertion | **Rejected** — the second sign-in never rendered the form |
| H8 | A failed test restarts the Playwright worker and re-evaluates the module | probe spec: one failing test, then a passing one — `beforeAll` ran **twice** with different stamp/pid | **Confirmed** — the cascade amplifier |

### Root causes (proven)

1. **`0a` — fixture vs assertion.** `beforeAll` created the "PT Other Org E2E"
   fixture org *before* `0a` counted organizations. **Fix:** create that fixture
   inside test 9 (its only consumer) and keep `afterAll` guarded.
2. **`5`/`4` — autosave remount discards in-flight input.** The editor autosaves
   1 s after `canAutosave` (profile + customer), and the first save calls
   `router.replace('/invoices/<id>/edit')`, which **remounts** the editor from
   the server draft. Selecting the customer first (arming autosave) and then
   filling meant the persisted draft kept today's date, no PO and an empty
   item — exactly what test 5 previewed. **Fix (test):** fill everything that
   does not arm autosave first, select the customer last, wait for `/edit` to
   settle, then save. **Fix (test 4):** also assert the persisted item/date/PO,
   not just the two fields a partial draft happens to keep — the old assertion
   passed while the invoice was wrong.
3. **`6` — seed never advanced `InvoiceSequence`.** `prisma/seed.mjs` inserted
   the ISSUED acceptance invoice `INV/SB/VII/2026/001` with a **hardcoded**
   `nextSeq = 1` and no `InvoiceSequence` row, so the bucket was empty. The
   first real issue then allocated `001` again and died on
   `@@unique([organizationId, number])`. **Fix (product/seed):** write/raise the
   bucket to the consumed value (`ensureSequenceBucket`), on both the
   fresh-insert and the "already present" repair path. **Also fixed a false
   positive:** `getByText("Invoice diterbitkan")` is a case-insensitive
   *substring* match and was matching the page's own "Dibekukan saat invoice
   diterbitkan …" note — the toast assertions are now scoped to the
   `region "Notifications"` viewport, and the confirm click is scoped to the
   dialog (two buttons share the label "Terbitkan invoice").
4. **`7` — the detail page never auto-refreshes.** It is `force-dynamic` with no
   poller (feature 06 behavior, unchanged here), so waiting on the DOM sits on
   the stale "PDF menunggu" render even after the file exists. **Fix (test):**
   poll the `PdfJob` row (source of truth) to `SUCCESS`, then `page.reload()`.
   Same fix applied to `tests/e2e/invoice-pdf.spec.ts`.
5. **`8` — the audit row is keyed by payment, not invoice.** `payments/service`
   writes `entityType: "payment"`, `entityId: payment.id`, with `invoiceId` in
   metadata. The test counted `PAYMENT_RECORDED` by `entityId: invoiceId`.
   **Fix (test):** look it up by the payment id and assert `metadata.invoiceId`.
6. **`9` — second sign-in never renders the form.** After logging in as the seed
   user, `/login` redirects an authenticated visitor to `/dashboard`, so the
   form never appears. **Fix (test):** `page.context().clearCookies()` between
   the two logins.
7. **The cascade (why 6–9 each cost 4 minutes).** Playwright restarts the worker
   after a failed test, which **re-evaluates the module** — `const runStamp =
   Date.now().toString(36)` then names a *different* user than the one test 2
   created, so every later `login(acc)` 401s forever. **Fix (test):** the login
   helper no longer requires `response.ok()` in the predicate (which silently
   waited the full timeout); it asserts `ok()` afterwards and throws the status
   and body, so a broken fixture fails in milliseconds and names itself.

### Pre-existing bugs found (not this feature's to fix)

- **Date-bomb in `tests/e2e/dashboard-invoice-list.spec.ts`** (feature 08):
  fixtures hardcode `dueDate: "2026-10-31"`. Once the clock passed that date the
  invoice's **effective** status became OVERDUE, so `?status=ISSUED` correctly
  stopped returning it and the spec failed on its own calendar (files
  byte-identical to the milestone base — proven with `git diff`). Fixed in
  passing because the 13b spec requires the dashboard E2E green: the fixture now
  uses a far-future due date and says why. Recorded in `context/debt.md`.
- **No auto-refresh on the PDF card** (feature 06): a user must reload to see
  "PDF siap". Not changed here (13b scope limits say PDF behavior is untouched);
  the specs poll the job and reload instead. Recorded in `context/debt.md`.
- **`persist()` has no in-flight guard** (feature 04): clicking Save inside the
  1 s autosave window creates two drafts. Symptom of the same remount race; not
  changed here. Recorded in `context/debt.md`.

### Verification

- `tests/e2e/acceptance.spec.ts` **11/11**, `invoice-pdf` **3/3**,
  `dashboard-invoice-list` **8/8**, `bank-signers` 5/5, `navbar-dropdowns` 1/1,
  `select-trigger-labels` 2/2, `ui-v4-tokens` 3/3 — each green **run
  separately** (the spec's contract). Full-suite single run: 32/33, with
  `dashboard-invoice-list: filter status` timing out in `login()` — the
  documented Better Auth sign-in rate-limit flake under a full run, green in
  isolation.
- `npm test` 665/665 (53 files); `npm run lint` 0 errors; `npm run typecheck`
  0; `npm run build` succeeds and the route table has no `/admin` or
  `/onboarding`.