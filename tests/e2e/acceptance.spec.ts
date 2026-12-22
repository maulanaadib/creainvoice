// tests/e2e/acceptance.spec.ts
// Change 13b "Check When Done" — final acceptance for the single-company app
// (master prompt bagian 32/33 adapted: no super-admin panel, no 12-step
// wizard, no workspace picker):
//   - 0a seed acceptance data (Karya Nusantara, profile SB, bank Mandiri,
//     customer PT Dharma Polimetal Tbk + PIC Abdul Aziz, PO 5198021181,
//     invoice INV/SB/VII/2026/001)
//   - 0b legal pages + cookie consent
//   - 1 seed user logs in → lands DIRECTLY on /dashboard (no wizard) with
//     activeOrganizationId filled with the single organization
//   - 2 OWNER creates an internal user from Settings → Pengguna (dashboard);
//     the new account is a member of the same organization, forced to change
//     its password on first login, and reaches the dashboard directly
//   - 3–9 core acceptance: customer → invoice (DP 50%) → preview numbers →
//     issue → PDF download with the acceptance values → payment recorded
//   - 10 another organization's user cannot open the invoice via direct URL
//     (IDOR guard), and /admin + /onboarding answer 404
//
// `./setup-env` MUST stay the first import: it forces DATABASE_URL from
// .env.local so fixture rows land in the same database the dev server uses.
//
// Requires the dev app on :3000 (playwright starts it — the compose app
// container must NOT hold the port, or the stale image would be tested).

import "./setup-env";
import { rm } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { PDFParse } from "pdf-parse";
import { db } from "@/server/db";
import { terbilang } from "@/lib/terbilang";
import {
  addMembership,
  createOrganization,
  createUser,
  type TestUser,
} from "../factories";

// ─── Fixtures ───────────────────────────────────────────────────────────────

// The seed user (prisma/seed.mjs) — the instance owner who logs in first.
const seedUser = {
  username: process.env.SEED_ADMIN_USERNAME ?? "superadmin",
  password: process.env.SEED_ADMIN_PASSWORD ?? "change-me-seed-password",
};

let otherOrgUser: TestUser;
let otherOrganizationId: string;

// The acceptance user is created THROUGH THE DASHBOARD "Pengguna" dialog (the
// real production path), so its mustChangePassword=true comes from
// createUserByAdmin — never from a test fixture shortcut.
const runStamp = Date.now().toString(36);
const acc = {
  username: `acc.user.${runStamp}`,
  email: `acc.user.${runStamp}@acc.test`,
  tempPassword: "Temp-Acc-12345",
  password: "KataSandi-Baru-9876",
};
let accUserId: string | undefined;

// Discovered from real data: the instance organization and the invoice the
// editor issues. Nothing is pre-created for this user outside the app.
let organizationId: string | undefined;
let invoiceId: string;
let invoiceNumber: string;

const CUSTOMER_NAME = "PT Acceptance Customer";
const PO_NUMBER = "5198021181";

function normalized(text: string): string {
  return text.replace(/\s+/g, "");
}
function lowerNormalized(text: string): string {
  return normalized(text).toLowerCase();
}

async function login(
  page: Page,
  who: { username: string; password: string },
): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Username atau email").fill(who.username);
  await page.getByLabel("Kata sandi").fill(who.password);
  // Wait for BOTH the auth response (cookie set) and the client-side
  // redirect — navigating away while the sign-in is still in flight lands
  // back on /login with no session.
  //
  // The response predicate deliberately does NOT require `ok()`: a failed
  // sign-in (wrong password, or a fixture user that no longer exists) would
  // then never match and the test would burn its whole 240s timeout with no
  // diagnostic. Asserting `ok()` afterwards fails in milliseconds and names
  // the status, so a broken fixture reads as a broken fixture.
  const [signIn] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().includes("/api/auth/sign-in/") &&
        response.request().method() === "POST",
    ),
    page.getByRole("button", { name: "Masuk", exact: true }).click(),
  ]);
  if (!signIn.ok()) {
    throw new Error(
      `sign-in failed for "${who.username}": ${signIn.status()} ${await signIn.text()}`,
    );
  }
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), {
    timeout: 30_000,
  });
}

// ─── Spec ────────────────────────────────────────────────────────────────────

test.describe("final acceptance (change 13b — single-company)", () => {
  test.afterAll(async () => {
    test.setTimeout(60_000);
    // Scoped cleanup only: the acceptance rows this spec created INSIDE the
    // seed organization (never the seed org itself — change 13b has exactly
    // one organization and other specs/tests rely on it).
    if (invoiceId) {
      await db.auditLog.deleteMany({ where: { entityId: invoiceId } });
      await db.payment.deleteMany({ where: { invoiceId } });
      await db.pdfJob.deleteMany({ where: { invoiceId } });
      await db.invoicePdf.deleteMany({ where: { invoiceId } });
      await db.invoiceItem.deleteMany({ where: { invoiceId } });
      await db.invoice.deleteMany({ where: { id: invoiceId } });
    }
    // Every draft the editor created for the acceptance customer, not just the
    // one `invoiceId` happens to point at: an autosave that fires before the
    // explicit save can leave a second (partial) draft behind, and deleting
    // only `invoiceId` leaves that row holding the customer FK — which makes
    // the customer delete below fail with `Invoice_customerId_fkey`.
    const strayDrafts = await db.invoice.findMany({
      where: { customer: { companyName: CUSTOMER_NAME } },
      select: { id: true },
    });
    for (const draft of strayDrafts) {
      await db.auditLog.deleteMany({ where: { entityId: draft.id } });
      await db.payment.deleteMany({ where: { invoiceId: draft.id } });
      await db.pdfJob.deleteMany({ where: { invoiceId: draft.id } });
      await db.invoicePdf.deleteMany({ where: { invoiceId: draft.id } });
      await db.invoiceItem.deleteMany({ where: { invoiceId: draft.id } });
      await db.invoice.deleteMany({ where: { id: draft.id } });
    }
    await db.customer.deleteMany({ where: { companyName: CUSTOMER_NAME } });
    if (organizationId) {
      await rm(path.join(".data", "invoices", "organizations", organizationId), {
        recursive: true,
        force: true,
      });
    }
    if (otherOrganizationId) {
      await db.auditLog.deleteMany({ where: { organizationId: otherOrganizationId } });
      await db.membership.deleteMany({ where: { organizationId: otherOrganizationId } });
      await db.organization.deleteMany({ where: { id: otherOrganizationId } });
    }
    for (const u of [otherOrgUser]) {
      if (!u) continue;
      await db.auditLog.deleteMany({ where: { actorUserId: u.id } });
      await db.session.deleteMany({ where: { userId: u.id } });
      await db.account.deleteMany({ where: { userId: u.id } });
      await db.user.deleteMany({ where: { id: u.id } });
    }
    if (accUserId) {
      await db.auditLog.deleteMany({ where: { actorUserId: accUserId } });
      await db.membership.deleteMany({ where: { userId: accUserId } });
      await db.session.deleteMany({ where: { userId: accUserId } });
      await db.account.deleteMany({ where: { userId: accUserId } });
      await db.user.deleteMany({ where: { id: accUserId } });
    }
  });

  test("0a. Seed acceptance data lengkap (Karya Nusantara, bagian 33)", async () => {
    // Verified against real DB rows, not a claim. Change 13b: exactly ONE
    // organization on the instance.
    expect(await db.organization.count()).toBe(1);
    const org = await db.organization.findUnique({ where: { slug: "karya-nusantara" } });
    expect(org?.name).toBe("Karya Nusantara");

    const profile = await db.invoiceProfile.findFirst({
      where: { organizationId: org!.id, code: "SB" },
    });
    expect(profile?.name).toBe("Karya Nusantara");
    expect(profile?.address).toContain("Yogyakarta");
    expect(profile?.whatsapp).toBe("0812 3456 7890");

    const bank = await db.bankAccount.findFirst({
      where: { organizationId: org!.id, bankName: "Bank Mandiri" },
    });
    expect(bank?.accountNumberLast4).toBe("0123");
    expect(bank?.isDefault).toBe(true);
    // Encrypted at rest: the plaintext number never appears in the row.
    expect(bank?.accountNumberEncrypted).not.toContain("1234567890123");

    const customer = await db.customer.findFirst({
      where: { organizationId: org!.id, companyName: "PT Dharma Polimetal Tbk" },
    });
    expect(customer).not.toBeNull();
    const pic = await db.customerContact.findFirst({
      where: { customerId: customer!.id, name: "Abdul Aziz" },
    });
    expect(pic?.division).toBe("Purchasing");

    const po = await db.projectReference.findFirst({
      where: { organizationId: org!.id, referenceNumber: "5198021181" },
    });
    expect(po?.referenceDate?.toISOString().slice(0, 10)).toBe("2026-07-15");
    // Prisma Decimal.toString() normalizes away trailing zeros — compare
    // numerically (same gotcha as feature 08's roundMoney note).
    expect(po?.workValue.toNumber()).toBe(4500000);

    const invoice = await db.invoice.findUnique({
      where: { organizationId_number: { organizationId: org!.id, number: "INV/SB/VII/2026/001" } },
      include: { items: true },
    });
    expect(invoice).not.toBeNull();
    expect(invoice!.status).toBe("ISSUED");
    expect(invoice!.invoiceType).toBe("DOWN_PAYMENT");
    expect(invoice!.billingPercent?.toNumber()).toBe(50);
    expect(invoice!.invoiceDate.toISOString().slice(0, 10)).toBe("2026-07-31");
    expect(invoice!.grandTotal.toNumber()).toBe(2250000);
    expect(invoice!.stampMode).toBe("E_METERAI");
    expect(invoice!.items).toHaveLength(1);
    expect(invoice!.items[0]!.quantity.toNumber()).toBe(5);
    expect(invoice!.items[0]!.unitPrice.toNumber()).toBe(900000);
    // Terbilang of the seeded grand total matches the spec phrase exactly.
    expect(terbilang(invoice!.grandTotal)).toBe(
      "Dua juta dua ratus lima puluh ribu rupiah",
    );
  });

  test("0b. Halaman legal publik + cookie consent banner berfungsi", async ({ page }) => {
    // /privacy dan /terms wajib render tanpa session (proxy PUBLIC_PATHS).
    await page.goto("/privacy");
    await expect(page.getByRole("heading", { level: 1, name: "Kebijakan Privasi" })).toBeVisible();
    await expect(page.getByText(/UU No\. 27 Tahun 2022/)).toBeVisible();

    await page.goto("/terms");
    await expect(
      page.getByRole("heading", { level: 1, name: "Syarat & Ketentuan" }),
    ).toBeVisible();

    // Cookie consent banner: tampil, accept/reject berfungsi, pilihan persist.
    await page.goto("/login");
    const banner = page.getByLabel("Persetujuan cookie");
    await expect(banner).toBeVisible();
    // Banner is click-through: the login submit button stays operable under it.
    await expect(page.getByRole("button", { name: "Masuk", exact: true })).toBeEnabled();

    // Reject path.
    await page.getByRole("button", { name: "Hanya esensial" }).click();
    await expect(banner).toHaveCount(0);
    expect(
      await page.evaluate(() => localStorage.getItem("creainvoice.cookie-consent")),
    ).toBe("rejected");
    await page.reload();
    await expect(banner).toHaveCount(0);

    // Accept path (after resetting the stored choice).
    await page.evaluate(() => localStorage.removeItem("creainvoice.cookie-consent"));
    await page.reload();
    await expect(banner).toBeVisible();
    await page.getByRole("button", { name: "Terima", exact: true }).click();
    await expect(banner).toHaveCount(0);
    expect(
      await page.evaluate(() => localStorage.getItem("creainvoice.cookie-consent")),
    ).toBe("accepted");
  });

  test("1. Seed user logs in and lands directly on the dashboard (no wizard)", async ({ page }) => {
    await login(page, seedUser);
    // Change 13b: no /onboarding redirect — straight to the dashboard.
    await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });

    // activeOrganizationId filled with the single organization.
    const org = await db.organization.findUnique({ where: { slug: "karya-nusantara" } });
    expect(org).not.toBeNull();
    const user = await db.user.findUnique({ where: { username: seedUser.username } });
    expect(user).not.toBeNull();
    const session = await db.session.findFirst({
      where: { userId: user!.id },
      orderBy: { createdAt: "desc" },
    });
    expect(session?.activeOrganizationId).toBe(org!.id);

    // The shell shows the organization name as static text (no switcher).
    await expect(page.getByTestId("organization-name")).toHaveText("Karya Nusantara");
    await expect(page.locator('header button[aria-label="Pilih workspace"]')).toHaveCount(0);

    organizationId = org!.id;
  });

  test("2. Owner creates an internal user from Settings → Pengguna (dashboard)", async ({ page }) => {
    await login(page, seedUser);
    await page.goto("/users");
    await page.getByRole("button", { name: "Buat user" }).click();
    await expect(page.getByText("Buat pengguna baru")).toBeVisible();

    await page.locator("#create-username").fill(acc.username);
    await page.locator("#create-email").fill(acc.email);
    await page.locator("#create-name").fill("User Acceptance");
    await page.locator("#create-temp-password").fill(acc.tempPassword);
    await page.getByRole("button", { name: "Buat pengguna" }).click();

    // Success toast (exact: the dialog DESCRIPTION also starts "User dibuat…"
    // but with more words) + the dialog closes on success.
    await expect(page.getByText("User dibuat", { exact: true })).toBeVisible();
    await expect(page.getByText("Buat pengguna baru")).toHaveCount(0);

    // The row exists with the production contract: forced change + a member of
    // the instance's single organization.
    const created = await db.user.findUnique({ where: { username: acc.username } });
    expect(created).not.toBeNull();
    expect(created!.mustChangePassword).toBe(true);
    accUserId = created!.id;
    const membership = await db.membership.findFirst({
      where: { userId: created!.id, status: "ACTIVE" },
    });
    expect(membership?.organizationId).toBe(organizationId);

    // The new account is visible in the list with the "wajib ganti sandi" badge.
    await expect(page.locator("body")).toContainText(acc.username);
  });

  test("3. New user logs in, is forced to change the password, then reaches the dashboard", async ({ page }) => {
    await login(page, { username: acc.username, password: acc.tempPassword });
    // Proxy forces the change before anything else (security-standards).
    await expect(page).toHaveURL(/\/change-password$/, { timeout: 30_000 });
    await expect(page.getByText("Ubah kata sandi sementara")).toBeVisible();

    await page.locator("#currentPassword").fill(acc.tempPassword);
    await page.locator("#newPassword").fill(acc.password);
    await page.locator("#confirmPassword").fill(acc.password);
    await page.getByRole("button", { name: "Simpan kata sandi baru" }).click();
    await expect(page.getByText("Kata sandi diubah")).toBeVisible();
    // Leaves /change-password and lands on the dashboard (no wizard).
    await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });

    const reloaded = await db.user.findUnique({ where: { username: acc.username } });
    expect(reloaded?.mustChangePassword).toBe(false);
  });

  test("4. User creates a customer and issues a DP 50% invoice", async ({ page }) => {
    test.setTimeout(300_000);
    await login(page, acc);
    await expect(page).toHaveURL(/\/dashboard$/, { timeout: 30_000 });

    // ── Customer ────────────────────────────────────────────────────────────
    await page.goto("/customers/new");
    await page.locator("#companyName").fill(CUSTOMER_NAME);
    await page.getByRole("button", { name: "Buat customer" }).click();
    await expect(page).toHaveURL(/\/customers\/[^/]+$/, { timeout: 30_000 });

    // ── Editor: invoice DP 50% ──────────────────────────────────────────────
    // The editor renders the FORM twice in the DOM (desktop split-screen +
    // mobile tab panel — the mobile copy is CSS-hidden). Every form locator
    // therefore resolves two matches: take the first (desktop) everywhere.
    await page.goto("/invoices/new");
    await expect(page.getByRole("heading", { level: 1, name: "Invoice baru" }).first()).toBeVisible({
      timeout: 30_000,
    });

    // ORDER MATTERS — this is what made the suite flaky. The editor autosaves
    // 1s after the form becomes saveable (`canAutosave` = profile + customer),
    // and the first save calls router.replace(/invoices/<id>/edit), which
    // REMOUNTS the editor from the server draft. If that remount lands between
    // two fills, the in-flight input is replaced by the draft that existed at
    // save time — a partial one. The old sequence selected the customer first
    // (arming autosave) and then filled, so the persisted draft kept today's
    // date, no PO and an empty item, and test 5 previewed exactly those zeros.
    //
    // So: fill everything that does not arm autosave first, select the customer
    // LAST, then let the autosave-created draft settle at /edit before saving.
    await page.locator("#invoice-type").first().click();
    await page.getByRole("option", { name: "Down Payment (DP)" }).click();

    await page.locator("#billing-percent").first().fill("50");

    await page.getByLabel("Deskripsi item 1").first().fill("Pemasangan bracket frame");
    await page.getByLabel("Qty item 1").first().fill("5");
    await page.getByLabel("Unit item 1").first().click();
    await page.getByRole("option", { name: "Unit", exact: true }).click();
    await page.getByPlaceholder("Harga/satuan").first().fill("900000");

    await page.locator("#invoice-date").first().fill("2026-07-31");
    await page.locator("#reference-number").first().fill(PO_NUMBER);

    await page.locator("#stamp-mode").first().click();
    await page.getByRole("option", { name: "E-Meterai", exact: true }).click();

    // Arms autosave (profile + customer are now both set) — the draft it
    // creates carries every value above.
    await page.locator("#invoice-customer").first().click();
    await page.getByRole("option", { name: CUSTOMER_NAME, exact: true }).click();

    // The autosave draft remounts the editor at /edit. Wait for that to
    // settle, so the explicit save below updates the SAME row instead of
    // racing a second create.
    await expect(page).toHaveURL(/\/invoices\/[^/]+\/edit$/, { timeout: 30_000 });
    await expect(page.getByTestId("autosave-indicator").first()).toHaveText("Tersimpan", {
      timeout: 30_000,
    });

    await page.getByRole("button", { name: /^Simpan (draft|perubahan)$/ }).first().click();
    await expect(page.getByTestId("autosave-indicator").first()).toHaveText("Tersimpan", {
      timeout: 30_000,
    });

    // Assert the values the editor actually persisted, not just the two fields
    // that survive a partial draft — the previous version passed while the
    // item, date and PO were all wrong.
    const draft = await db.invoice.findFirst({
      where: { organizationId: organizationId!, status: "DRAFT" },
      orderBy: { createdAt: "desc" },
      include: { items: true },
    });
    expect(draft).not.toBeNull();
    expect(draft!.invoiceType).toBe("DOWN_PAYMENT");
    expect(draft!.billingPercent?.toNumber()).toBe(50);
    expect(draft!.invoiceDate.toISOString().slice(0, 10)).toBe("2026-07-31");
    expect(draft!.referenceNumber).toBe(PO_NUMBER);
    expect(draft!.stampMode).toBe("E_METERAI");
    expect(draft!.items).toHaveLength(1);
    expect(draft!.items[0]!.description).toBe("Pemasangan bracket frame");
    expect(draft!.items[0]!.quantity.toNumber()).toBe(5);
    expect(draft!.items[0]!.unitPrice.toNumber()).toBe(900000);
    invoiceId = draft!.id;
  });

  test("5. Live preview shows the correct numbers", async ({ page }) => {
    await login(page, acc);
    await page.goto(`/invoices/${invoiceId}/edit`);

    const document = page.getByLabel("Pratinjau invoice");
    await expect(document).toBeVisible({ timeout: 30_000 });
    await expect(document).toContainText("DOWN PAYMENT 50%");
    await expect(document).toContainText("Rp 4.500.000"); // nilai pekerjaan
    await expect(document).toContainText("Rp 2.250.000"); // total ditagihkan
    await expect(document).toContainText(
      "Dua juta dua ratus lima puluh ribu rupiah", // terbilang
    );
    await expect(document).toContainText("Pemasangan bracket frame");
    await expect(document).toContainText("900.000");
    await expect(document).toContainText(PO_NUMBER);
  });

  test("6. User issues the invoice", async ({ page }) => {
    await login(page, acc);
    await page.goto(`/invoices/${invoiceId}`);

    await page.getByRole("button", { name: "Terbitkan invoice", exact: true }).click();
    await expect(page.getByText("Terbitkan invoice ini?")).toBeVisible();
    // The dialog's own confirm button is ALSO called "Terbitkan invoice", so
    // scope the click to the dialog — otherwise the trigger is clicked twice
    // and the confirm never runs.
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Terbitkan invoice", exact: true })
      .click();

    // The success toast only fires when the server action returned ok WITH the
    // allocated number (invoice-lifecycle-actions: title + `Nomor ${number}`).
    //
    // Scoped to the toast viewport (`region "Notifications"`, base-ui's toast
    // region): `getByText` is a case-insensitive SUBSTRING match, so a bare
    // `getByText("Invoice diterbitkan")` also matches the detail page's own
    // "Dibekukan saat invoice diterbitkan …" note — the assertion passed while
    // the issue action had actually failed and the dialog stayed open.
    const notifications = page.getByRole("region", { name: "Notifications" });
    await expect(notifications.getByText("Invoice diterbitkan")).toBeVisible({ timeout: 30_000 });
    const toastWithNumber = notifications.getByText(/^Nomor INV\//);
    await expect(toastWithNumber).toBeVisible({ timeout: 10_000 });
    const numberFromToast = (await toastWithNumber.textContent())!.replace(/^Nomor\s+/, "");

    // The commit precedes the toast (server action await), but poll anyway so
    // a pooler/replica visibility lag can never masquerade as a bug.
    await expect
      .poll(async () => (await db.invoice.findUnique({ where: { id: invoiceId } }))?.status, {
        timeout: 20_000,
        message: "invoice must be ISSUED in the database after the success toast",
      })
      .toBe("ISSUED");

    const issued = await db.invoice.findUnique({ where: { id: invoiceId } });
    // Number comes from the REAL engine (profile pattern, code SB, VII 2026).
    expect(issued?.number).toMatch(/^INV\/SB\/VII\/2026\/\d{3}$/);
    expect(issued?.number).toBe(numberFromToast);
    // Issue side-effects in the same transaction: audit + PDF job enqueued.
    const issueAudit = await db.auditLog.findFirst({
      where: { action: "INVOICE_ISSUED", entityId: invoiceId },
    });
    expect(issueAudit).not.toBeNull();
    const pdfJob = await db.pdfJob.findFirst({ where: { invoiceId } });
    expect(pdfJob?.status).toBe("PENDING");
    invoiceNumber = issued!.number!;
  });

  test("7. PDF is generated, downloadable, and carries the acceptance values", async ({ page }) => {
    await login(page, acc);
    await page.goto(`/invoices/${invoiceId}`);

    // In-process worker → real pdf-service (Playwright Chromium). The worker
    // polls every 5s, so the PDF badge flips to "PDF siap" only once the job
    // has committed.
    //
    // The detail page is `force-dynamic` and has NO auto-refresh (feature 06
    // behavior, unchanged by this change), so a single `getByText` wait would
    // sit on the stale "PDF menunggu" render for the whole timeout even though
    // the file already exists. Wait for the JOB in the database (the source of
    // truth), then reload to render it — a real user reloads the same way.
    await expect
      .poll(async () => (await db.pdfJob.findFirst({ where: { invoiceId } }))?.status, {
        timeout: 180_000,
        message: "the in-process worker must finish the PdfJob for this invoice",
      })
      .toBe("SUCCESS");
    await page.reload();
    await expect(page.getByText("PDF siap", { exact: true })).toBeVisible({ timeout: 30_000 });
    const expectedFilename = `${invoiceNumber.replace(/\//g, "-")}.pdf`;
    await expect(page.getByText(expectedFilename, { exact: true })).toBeVisible();

    const downloadButton = page.getByTestId("download-pdf");
    await expect(downloadButton).toBeVisible();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      downloadButton.click(),
    ]);
    expect(download.suggestedFilename()).toBe(expectedFilename);

    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    const bytes = Buffer.concat(chunks);
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(bytes.length).toBeGreaterThan(1_000);

    // ── Acceptance PDF values (bagian 33) on the extracted, selectable text ──
    const parser = new PDFParse({ data: new Uint8Array(bytes) });
    const info = await parser.getInfo();
    expect(info.info?.Title).toBe(invoiceNumber); // metadata Title = nomor
    const text = await parser.getText();
    await parser.destroy();
    const flat = normalized(text.text);
    const lower = lowerNormalized(text.text);

    expect(flat).toContain(invoiceNumber);
    expect(flat).toContain(normalized("DOWN PAYMENT 50%")); // badge
    expect(flat).toContain("900.000"); // item 5 × Rp900.000
    expect(flat).toContain(normalized("Rp 4.500.000")); // nilai pekerjaan
    expect(flat).toContain(normalized("Rp 2.250.000")); // total
    expect(lower).toContain(
      lowerNormalized("Dua juta dua ratus lima puluh ribu rupiah"), // terbilang
    );
    // Slot e-meterai compact di KIRI blok tanda tangan (DOM/PDF text order).
    const stampIndex = flat.indexOf(normalized("Slot E-Meterai"));
    const signatureIndex = flat.indexOf(normalized("Hormat kami"));
    expect(stampIndex).toBeGreaterThanOrEqual(0);
    expect(signatureIndex).toBeGreaterThan(stampIndex);
    // Footer referensi PO dari pdf-service (Playwright displayHeaderFooter).
    expect(lower).toContain(
      lowerNormalized(
        `Invoice ini dibuat berdasarkan Purchase Order ${CUSTOMER_NAME} Nomor ${PO_NUMBER}.`,
      ),
    );
    expect(flat).toContain(normalized("Halaman 1 dari 1"));
  });

  test("8. User records a payment on the issued invoice", async ({ page }) => {
    await login(page, acc);
    await page.goto(`/invoices/${invoiceId}`);

    await page.getByTestId("record-payment").click();
    await expect(page.getByText("Catat pembayaran", { exact: true }).first()).toBeVisible();

    // Pay a part of the remaining amount (Rp 1.000.000 of Rp 2.250.000).
    await page.locator("#paymentAmount").fill("1000000");
    await page.getByRole("button", { name: "Catat pembayaran" }).last().click();

    // Server-side recompute: PARTIALLY_PAID with the remaining amount.
    await expect
      .poll(
        async () => (await db.invoice.findUnique({ where: { id: invoiceId } }))?.status,
        { timeout: 20_000 },
      )
      .toBe("PARTIALLY_PAID");
    const invoice = await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    expect(invoice.amountPaid.toNumber()).toBe(1000000);
    expect(invoice.remainingAfter.toNumber()).toBe(1250000);
    const payment = await db.payment.findFirst({ where: { invoiceId } });
    expect(payment?.amount.toNumber()).toBe(1000000);
    // Audited through the real service path. The audit row's `entityId` is the
    // PAYMENT id and the invoice id travels in metadata (payments/service.ts:
    // `entityType: "payment"`), so query by the payment, not the invoice.
    expect(payment).not.toBeNull();
    const paymentAudit = await db.auditLog.findFirst({
      where: { action: "PAYMENT_RECORDED", entityType: "payment", entityId: payment!.id },
    });
    expect(paymentAudit).not.toBeNull();
    expect((paymentAudit!.metadata as { invoiceId?: string }).invoiceId).toBe(invoiceId);
  });

  test("9. A user from another org cannot open the invoice; /admin and /onboarding 404", async ({ page }) => {
    test.setTimeout(180_000);
    expect(invoiceNumber, "test 6 must have issued the invoice first").not.toBe("");

    // The removed platform surfaces answer 404 for a signed-in user.
    await login(page, seedUser);
    for (const removed of ["/admin", "/admin/users", "/onboarding"]) {
      const res = await page.goto(removed);
      expect(res?.status()).toBe(404);
      await expect(page.locator("body")).toContainText("404");
    }

    // Drop the seed session before the next sign-in: /login redirects an
    // already-authenticated visitor straight to /dashboard, so without this
    // the login form never renders and login() waits forever.
    await page.context().clearCookies();

    // The foreign organization is created HERE, not in beforeAll: test 0a
    // asserts the instance has exactly ONE organization (change 13b), so a
    // fixture org existing earlier in the run would fail that assertion — the
    // fixture must not outlive the single test that consumes it.
    otherOrgUser = await createUser({ username: `acc.other.${runStamp}` });
    const otherOrg = await createOrganization("PT Other Org E2E");
    otherOrganizationId = otherOrg.id;
    await addMembership(otherOrgUser.id, otherOrg.id, "OWNER");

    // IDOR guard: another organization's user cannot open the invoice.
    await login(page, otherOrgUser);
    await db.session.updateMany({
      where: { userId: otherOrgUser.id },
      data: { activeOrganizationId: otherOrganizationId },
    });
    const response = await page.goto(`/invoices/${invoiceId}`);
    // IDOR guard contract: the service answers NOT_FOUND and the page throws
    // notFound(). Because the dashboard SHELL layout streams first, the
    // transport status stays 200 and Next client-renders the 404 fallback
    // (NEXT_HTTP_ERROR_FALLBACK;404) — the user sees a 404 page either way.
    await expect(page.locator("body")).toContainText("404");
    // No document data ever reaches this user — page DOM AND raw HTML.
    await expect(page.locator("body")).not.toContainText(invoiceNumber);
    await expect(page.locator("body")).not.toContainText("Data saat diterbitkan");
    await expect(page.locator("body")).not.toContainText("Grand total");
    const html = await response!.text();
    expect(html).not.toContain(invoiceNumber);
    expect(html).not.toContain("Grand total");
  });
});
