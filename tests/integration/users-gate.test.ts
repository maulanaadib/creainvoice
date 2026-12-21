// tests/integration/users-gate.test.ts
// Milestone review fix round (context/.reviews/milestone-single-company.md):
//   BC-2 — listUsers is scoped to the caller's organization (never spans orgs)
//   BC-3 — suspend/activate verify the target is a member of the actor's org
//   BC-4 — the /users server actions gate STAFF/VIEWER with FORBIDDEN and
//          leave the target untouched; a cross-org target answers NOT_FOUND.
//
// Server actions resolve the session through next/headers; the mock reads a
// hoisted cookie holder (same pattern as invoice-engine-edge.test.ts) so the
// real action layer runs in-process against a REAL signed-in session.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import {
  activateInternalUserAction,
  createInternalUserAction,
  suspendInternalUserAction,
} from "@/modules/auth/user-actions";
import { listUsers } from "@/modules/auth/service";
import {
  addMembership,
  createOrganization,
  createUser,
  resetDatabase,
  type TestUser,
} from "../factories";
import { CookieJar, signIn } from "../helpers/auth";

const hoistedCookie = vi.hoisted(() => ({ value: "" }));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(hoistedCookie.value ? { cookie: hoistedCookie.value } : {}),
}));

let owner: TestUser;
let staff: TestUser;
let viewer: TestUser;
let target: TestUser;
let otherOrgUser: TestUser;
let org: { id: string };
let otherOrg: { id: string };
let ownerJar: CookieJar;
let staffJar: CookieJar;
let viewerJar: CookieJar;

async function withSession<T>(jar: CookieJar, run: () => Promise<T>): Promise<T> {
  hoistedCookie.value = jar.header();
  try {
    return await run();
  } finally {
    hoistedCookie.value = "";
  }
}

function userForm(userId: string): FormData {
  const form = new FormData();
  form.append("userId", userId);
  return form;
}

beforeAll(async () => {
  await resetDatabase();
  org = await createOrganization("Organisasi Gate Pengguna");
  otherOrg = await createOrganization("Organisasi Lain Gate");
  owner = await createUser({ username: "gate.owner" });
  staff = await createUser({ username: "gate.staff" });
  viewer = await createUser({ username: "gate.viewer" });
  target = await createUser({ username: "gate.target" });
  otherOrgUser = await createUser({ username: "gate.other" });

  await addMembership(owner.id, org.id, "OWNER");
  await addMembership(staff.id, org.id, "STAFF");
  await addMembership(viewer.id, org.id, "VIEWER");
  await addMembership(target.id, org.id, "STAFF");
  await addMembership(otherOrgUser.id, otherOrg.id, "OWNER");

  ownerJar = new CookieJar();
  staffJar = new CookieJar();
  viewerJar = new CookieJar();
  expect((await signIn(ownerJar, owner.username, owner.password)).status).toBe(200);
  expect((await signIn(staffJar, staff.username, staff.password)).status).toBe(200);
  expect((await signIn(viewerJar, viewer.username, viewer.password)).status).toBe(200);
  // Pin the sessions to the organization under test (login auto-assigns the
  // earliest membership, which may be either org in this fixture).
  await db.session.updateMany({
    where: { userId: { in: [owner.id, staff.id, viewer.id] } },
    data: { activeOrganizationId: org.id },
  });
});

describe("BC-2 — listUsers is scoped to the caller's organization", () => {
  it("returns only members of the given organization", async () => {
    const listed = await listUsers({ organizationId: org.id, page: 1, pageSize: 50 });
    const ids = listed.rows.map((row) => row.id);
    expect(ids).toContain(owner.id);
    expect(ids).toContain(staff.id);
    expect(ids).toContain(viewer.id);
    expect(ids).toContain(target.id);
    expect(ids).not.toContain(otherOrgUser.id);

    const otherListed = await listUsers({ organizationId: otherOrg.id, page: 1, pageSize: 50 });
    expect(otherListed.rows.map((row) => row.id)).toEqual([otherOrgUser.id]);
  });
});

describe("BC-4 — /users server actions gate non-managers", () => {
  it("STAFF calling suspend is FORBIDDEN and the target stays ACTIVE", async () => {
    const result = await withSession(staffJar, () => suspendInternalUserAction(userForm(target.id)));
    expect(result).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
    const row = await db.user.findUniqueOrThrow({ where: { id: target.id } });
    expect(row.status).toBe("ACTIVE");
  });

  it("VIEWER calling create is FORBIDDEN and creates no account", async () => {
    const form = new FormData();
    form.append("username", "gate.created");
    form.append("email", "gate.created@test.local");
    form.append("tempPassword", "Sementara123");
    form.append("role", "STAFF");
    const before = await db.user.count();
    const result = await withSession(viewerJar, () => createInternalUserAction(form));
    expect(result).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
    expect(await db.user.count()).toBe(before);
  });

  it("OWNER targeting a user of another organization gets NOT_FOUND (BC-3)", async () => {
    const result = await withSession(ownerJar, () => suspendInternalUserAction(userForm(otherOrgUser.id)));
    expect(result).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    });
    const row = await db.user.findUniqueOrThrow({ where: { id: otherOrgUser.id } });
    expect(row.status).toBe("ACTIVE");
  });

  it("OWNER suspends a same-org member, and activate restores them", async () => {
    const suspended = await withSession(ownerJar, () => suspendInternalUserAction(userForm(target.id)));
    expect(suspended.ok).toBe(true);
    expect((await db.user.findUniqueOrThrow({ where: { id: target.id } })).status).toBe(
      "SUSPENDED",
    );

    const activated = await withSession(ownerJar, () => activateInternalUserAction(userForm(target.id)));
    expect(activated.ok).toBe(true);
    expect((await db.user.findUniqueOrThrow({ where: { id: target.id } })).status).toBe("ACTIVE");
  });
});
