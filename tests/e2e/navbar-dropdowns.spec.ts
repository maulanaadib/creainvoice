// tests/e2e/navbar-dropdowns.spec.ts
// Regression guard for the Base UI "MenuGroupContext is missing" crash (#31).
//
// The topbar user menu puts a DropdownMenuLabel directly inside
// DropdownMenuContent. Base UI's Menu.GroupLabel requires a Menu.Group
// ancestor; without it, opening the dropdown THREW on the client and React
// unmounted the entire header — the navbar (logo, theme toggle, user menu)
// vanished and every topbar action became unreachable in the browser.
//
// Change 13b: the workspace switcher is gone (single-company) — the org name
// is static text; this spec exercises the user menu end-to-end: it must open,
// render its items, keep the header mounted, and navigate to /change-password.

import "./setup-env";
import { expect, test, type Page } from "@playwright/test";
import { db } from "@/server/db";
import {
  addMembership,
  createOrganization,
  createUser,
  type TestUser,
} from "../factories";

let user: TestUser;
let organizationId: string;

async function login(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Username atau email").fill(user.username);
  await page.getByLabel("Kata sandi").fill(user.password);
  await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().includes("/api/auth/sign-in/") &&
        response.request().method() === "POST" &&
        response.ok(),
    ),
    page.getByRole("button", { name: "Masuk", exact: true }).click(),
  ]);
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 60_000 });
}

test.describe("navbar dropdowns (Base UI group-context regression)", () => {
  test.beforeAll(async () => {
    test.setTimeout(180_000);
    user = await createUser({ username: `e2enav.${Date.now().toString(36)}` });
    const org = await createOrganization("PT E2E Navbar Dropdown");
    organizationId = org.id;
    await addMembership(user.id, org.id, "OWNER");
  });

  test.afterAll(async () => {
    await db.membership.deleteMany({ where: { organizationId } });
    await db.organization.deleteMany({ where: { id: organizationId } });
    await db.user.deleteMany({ where: { id: user.id } });
  });

  test("user menu terbuka tanpa menghancurkan header; nama organisasi tampil statis", async ({ page }) => {
    // A client-side throw in the dropdown unmounts the header; capture it.
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });

    await login(page);
    await page.goto("/dashboard");
    await page.waitForLoadState("networkidle");

    const headerButtons = page.locator("header button");
    // Change 13b: command palette + theme toggle + user menu (no workspace
    // switcher trigger anymore).
    await expect(headerButtons).toHaveCount(4);
    await expect(page.getByTestId("organization-name")).toHaveText("PT E2E Navbar Dropdown");

    // User menu
    await page.locator('header button[aria-label="Menu akun"]').click();
    await expect(page.getByText("Ubah kata sandi")).toBeVisible();
    await expect(headerButtons).toHaveCount(4);

    // Navigation through the menu (guardedPush) reaches the target page.
    await page.getByText("Ubah kata sandi").click();
    await page.waitForURL(/\/change-password/, { timeout: 30_000 });
    await expect(page).toHaveURL(/\/change-password/);
    // /change-password is an (auth) route: a centered form, no app shell. The
    // point of this assertion is that we navigated at all — no error boundary.
    await expect(page.getByRole("button", { name: /Simpan|Ubah|Kirim/i })).toBeVisible();

    expect(errors, "no client-side error may escape the navbar dropdowns").toEqual([]);
  });
});
