# Debt Ledger

Pre-existing bugs and per-module gotchas, each owned by a feature or module.
Read the rows for the modules a feature touches **before** building, so a gotcha
paid for by an earlier chat is not paid for twice.

Rows are added by `/selcy-debt`. A builder never fixes another feature's row
while building — it records here and finishes its own feature.

Status values: `open` (still wrong), `closed` (fixed; says by what), or
`gotcha` (working as designed, but a trap worth knowing).

---

## Feature 08 — dashboard & invoice list

### DEBT-08-01 — `open` — E2E fixtures date-bomb on a hardcoded past due date

- **Module:** `tests/e2e/dashboard-invoice-list.spec.ts`
- **Owner:** feature 08 (dashboard-invoice-list)
- **Found:** 2026-12-21 by `/selcy-debug` during 13b (acceptance E2E triage).
- **What:** the `draftFor()` fixture hardcoded `invoiceDate: "2026-10-01"` /
  `dueDate: "2026-10-31"`. Once the clock passed 2026-10-31, every issued row
  became **OVERDUE** under the read-time effective-status rule
  (`query-service.statusWhere`), so `?status=ISSUED` correctly stopped
  returning it and `invoice list: filter status lewat URL` failed on its own
  calendar. Nothing in the product was wrong — the fixture was.
- **Fix in passing (13b):** the due date is now `"2099-12-31"` with a comment
  explaining the trap, because the 13b spec requires the dashboard E2E green.
- **Ceiling / trigger:** `invoiceDate` is still a fixed 2026 date. If a future
  assertion depends on "this month" buckets, make the fixture relative rather
  than bumping the constant.
- **Related:** the same class of bug was fixed earlier in
  `tests/integration/invoice-list.test.ts` (quick-search date bomb).

---

## Feature 06 — invoice preview & PDF

### DEBT-06-01 — `open` — the PDF status card never auto-refreshes

- **Module:** `src/app/(dashboard)/invoices/[id]/page.tsx`
- **Owner:** feature 06 (invoice-preview-pdf)
- **Found:** 2026-12-21 by `/selcy-debug` during 13b.
- **What:** the invoice detail page is `export const dynamic =
  "force-dynamic"` and has **no poller**, so the "PDF resmi" badge flips to
  "PDF siap" only when the page is reloaded. A user who issues an invoice and
  waits on the detail page sees "PDF menunggu" indefinitely even after the file
  exists. The specs now poll the `PdfJob` row and reload.
- **Ceiling / trigger:** harmless for a user who reloads; becomes a real UX
  complaint the moment support is asked "why is my PDF stuck?". Add a small
  client poller (e.g. `router.refresh()` every 5 s while the job is
  PENDING/RUNNING) when someone reports it.
- **Not fixed in 13b:** spec `## Scope Limits` — "PDF ... tidak diubah
  perilakunya".

### DEBT-06-02 — `gotcha` — pdf-service renders, but the app must be reloaded

- **What:** when the in-process `PdfJob` worker logs **"PDF invoice berhasil
  dibuat"**, the render genuinely succeeded; if a spec then still fails to see
  the file, check the **page** (stale `force-dynamic` render) before the
  renderer. See DEBT-06-01.
- **Also:** `recoverStaleJobs()` logs `Render terputus (proses berhenti) —
  diantre ulang.` — a long-lived dev server accumulates these after repeated
  killed runs (one session logged 1202 of them). It is queue hygiene, not a
  failure; restart `npm run dev` + the pdf-service if the queue looks stuck.

---

## Feature 04 — invoice editor (autosave)

### DEBT-04-01 — `open` — the first autosave remounts the editor and can drop in-flight input

- **Module:** `src/components/invoice/invoice-editor.tsx` (`persist`)
- **Owner:** feature 04 (invoice-engine-core)
- **Found:** 2026-12-21 by `/selcy-debug` during 13b.
- **What:** `persist()` calls `router.replace('/invoices/<id>/edit')` after the
  first successful create. That navigation **remounts** the editor from the
  server draft, so any field typed between the save snapshot and the remount is
  lost. `persist()` also has **no in-flight guard**: clicking "Simpan draft"
  inside the 1 s autosave debounce creates **two** drafts (proven by probe).
  A real user hitting Save quickly after the customer select can therefore end
  up with a second, partially-filled draft.
- **Workaround in 13b's specs:** fill everything else first, select the customer
  last, wait for the `/edit` URL to settle, then save — plus assert the
  persisted item/date/PO so a partial draft can never pass silently.
- **Ceiling / trigger:** a single user drafting slowly never notices. Fix when
  someone reports duplicate drafts or "my typing vanished"; the fix is an
  in-flight guard in `persist()` and either deferring the URL swap or preserving
  local state across it.
- **Not fixed in 13b:** the editor is untouched by this change.

---

## Auth / E2E harness

### DEBT-AUTH-01 — `gotcha` — a failed E2E restarts the worker and re-evaluates module state

- **What:** Playwright restarts the worker after a failed test, re-running
  `beforeAll` in a fresh process. Any module-level `const` derived from the
  clock (`runStamp = Date.now().toString(36)`) therefore names **different**
  fixture rows, and later tests reference users/invoices that no longer exist.
  Symptom: the *next* test burns its whole timeout at `login()`.
- **Mitigation now in place:** `login()` in the acceptance spec asserts the
  sign-in response instead of waiting for `ok()`, so a stale fixture fails in
  milliseconds and says which username 401'd. Keep that pattern.

### DEBT-AUTH-02 — `gotcha` — full-suite E2E can hit the Better Auth sign-in rate limit

- **What:** running every spec in one `npx playwright test` logs in often
  enough to trip the sign-in rate limiter (max 20 / 60 s per endpoint), and a
  spec then times out in `login()`. Isolated runs are green.
- **Mitigation:** run specs separately (the 13b spec's `## Check When Done`
  asks for exactly that) or restart `next dev` (the limiter is in-memory)
  between sweeps. Pre-existing, documented in the progress tracker's session
  notes.