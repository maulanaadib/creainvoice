// tests/integration/proxy.test.ts
// Change 13b contract for src/proxy.ts (Next 16's middleware): anonymous users
// are redirected to /login with ?next=, signed-in users are kept off /login,
// mustChangePassword forces /change-password before anything else, public
// pages (/privacy, /terms) stay open, the onboarding gate is GONE (an
// un-onboarded user reaches the dashboard directly), and the removed
// /admin/* + /onboarding surfaces are no longer special-cased by the proxy —
// they fall through to the App Router's 404.

import { NextRequest } from "next/server";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearLockoutStore } from "@/modules/auth/service";
import { proxy } from "@/proxy";
import { createUser, resetDatabase, type TestUser } from "../factories";
import { CookieJar, signIn } from "../helpers/auth";

let regularUser: TestUser;
let forcedChangeUser: TestUser;
let regularJar: CookieJar;
let forcedJar: CookieJar;

function req(path: string, jar?: CookieJar): NextRequest {
  return new NextRequest(`http://localhost:3000${path}`, {
    headers: jar ? jar.toHeaders() : undefined,
  });
}

function locationOf(response: Response): string {
  return response.headers.get("location") ?? "";
}

function isNext(response: Response): boolean {
  return response.headers.get("x-middleware-next") === "1";
}

async function login(user: TestUser): Promise<CookieJar> {
  const jar = new CookieJar();
  const res = await signIn(jar, user.username, user.password);
  expect(res.status).toBe(200);
  return jar;
}

beforeAll(async () => {
  await resetDatabase();
  regularUser = await createUser({ username: "proxy.user" });
  forcedChangeUser = await createUser({ username: "proxy.forced", mustChangePassword: true });
  regularJar = await login(regularUser);
  forcedJar = await login(forcedChangeUser);
});

beforeEach(() => {
  clearLockoutStore();
});

describe("anonymous requests", () => {
  it("redirects protected routes to /login preserving ?next=", async () => {
    const res = await proxy(req("/dashboard"));
    expect(res.status).toBe(307);
    const location = locationOf(res);
    expect(location).toContain("/login");
    expect(location).toContain("next=");
    expect(location).toContain("dashboard");

    const adminRes = await proxy(req("/admin/users"));
    expect(locationOf(adminRes)).toContain("/login");
  });

  it("lets anonymous visitors onto the public auth pages and legal pages", async () => {
    const loginPage = await proxy(req("/login"));
    expect(isNext(loginPage)).toBe(true);

    const forgot = await proxy(req("/forgot-password"));
    expect(isNext(forgot)).toBe(true);

    expect(isNext(await proxy(req("/privacy")))).toBe(true);
    expect(isNext(await proxy(req("/terms")))).toBe(true);
  });
});

describe("signed-in regular user", () => {
  it("reaches the dashboard but not /login", async () => {
    expect(isNext(await proxy(req("/dashboard", regularJar)))).toBe(true);

    const loginRes = await proxy(req("/login", regularJar));
    expect(loginRes.status).toBe(307);
    expect(locationOf(loginRes)).toContain("/dashboard");
  });

  it("does not special-case the removed /admin and /onboarding surfaces (App Router 404s them)", async () => {
    // Change 13b: no redirect gate for these paths — the routes do not exist,
    // so the proxy passes them through and Next answers 404.
    expect(isNext(await proxy(req("/admin", regularJar)))).toBe(true);
    expect(isNext(await proxy(req("/admin/users", regularJar)))).toBe(true);
    expect(isNext(await proxy(req("/onboarding", regularJar)))).toBe(true);
  });
});

describe("forced password change", () => {
  it("locks every route — including /login and removed paths — behind /change-password", async () => {
    const dashboard = await proxy(req("/dashboard", forcedJar));
    expect(dashboard.status).toBe(307);
    expect(locationOf(dashboard)).toContain("/change-password");

    const admin = await proxy(req("/admin/users", forcedJar));
    expect(admin.status).toBe(307);
    expect(locationOf(admin)).toContain("/change-password");

    const loginPage = await proxy(req("/login", forcedJar));
    expect(loginPage.status).toBe(307);
    expect(locationOf(loginPage)).toContain("/change-password");

    // The target page itself stays reachable.
    expect(isNext(await proxy(req("/change-password", forcedJar)))).toBe(true);
  });
});

describe("no onboarding gate (change 13b)", () => {
  let newbie: TestUser;
  let newbieJar: CookieJar;
  let forcedNewbie: TestUser;
  let forcedNewbieJar: CookieJar;

  beforeAll(async () => {
    newbie = await createUser({ username: "proxy.newbie", onboardingComplete: false });
    newbieJar = await login(newbie);
    forcedNewbie = await createUser({
      username: "proxy.newbie.forced",
      onboardingComplete: false,
      mustChangePassword: true,
    });
    forcedNewbieJar = await login(forcedNewbie);
  });

  it("lets an un-onboarded user reach the dashboard directly (no /onboarding redirect)", async () => {
    expect(isNext(await proxy(req("/dashboard", newbieJar)))).toBe(true);
  });

  it("does not redirect a finished user away from the removed /onboarding route", async () => {
    expect(isNext(await proxy(req("/onboarding", regularJar)))).toBe(true);
    expect(isNext(await proxy(req("/onboarding", newbieJar)))).toBe(true);
  });

  it("mustChangePassword still wins first", async () => {
    const toDashboard = await proxy(req("/dashboard", forcedNewbieJar));
    expect(toDashboard.status).toBe(307);
    expect(locationOf(toDashboard)).toContain("/change-password");
  });
});
