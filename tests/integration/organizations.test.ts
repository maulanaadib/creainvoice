// tests/integration/organizations.test.ts
// Feature 01 "Check When Done" — org isolation: org A member gets 404 for org
// B (IDOR guard, same answer as a non-existent id), a forged
// activeOrganizationId fails closed (membership re-checked on every read),
// and membership management (invite INVITED-only, role change, last-OWNER).
//
// Change 13b (single-company): the workspace switcher and super-admin bypass
// are gone; the active organization is filled implicitly
// (ensureActiveOrganizationId / ensureUserOrganization) — covered at the
// bottom of this file.

import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET } from "@/app/api/organizations/[id]/route";
import { AppError, isAppError, type ApiErrorCode } from "@/lib/errors";
import {
  assignRole,
  ensureActiveOrganizationId,
  getOrganizationDetail,
  getWorkspaceOverview,
  inviteMember,
  resolveActiveOrgScope,
} from "@/modules/organizations/service";
import { clearLockoutStore } from "@/modules/auth/service";
import { auth } from "@/server/auth";
import { db } from "@/server/db";
import {
  addMembership,
  createOrganization,
  createUser,
  resetDatabase,
  type TestUser,
} from "../factories";
import { CookieJar, signIn } from "../helpers/auth";

let alice: TestUser;
let bob: TestUser;
let orgA: { id: string };
let orgA2: { id: string };
let orgB: { id: string };

async function sessionFor(jar: CookieJar) {
  try {
    return await auth.api.getSession({ headers: jar.toHeaders() });
  } catch {
    return null;
  }
}

async function getOrg(jar: CookieJar, id: string): Promise<Response> {
  const request = new Request(`http://localhost:3000/api/organizations/${id}`, {
    headers: jar.toHeaders(),
  });
  return GET(request, { params: Promise.resolve({ id }) });
}

interface OrgBody {
  ok: boolean;
  data?: { role: string | null; viaSuperAdmin: boolean; organization: { id: string } };
  error?: { code: ApiErrorCode; message: string };
}

async function expectAppFailure(promise: Promise<unknown>, code: ApiErrorCode): Promise<AppError> {
  let caught: unknown = null;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(isAppError(caught)).toBe(true);
  expect((caught as AppError).code).toBe(code);
  return caught as AppError;
}

beforeAll(async () => {
  await resetDatabase();
  alice = await createUser({ username: "alice" });
  bob = await createUser({ username: "bob" });
  orgA = await createOrganization("PT Alpha");
  orgA2 = await createOrganization("CV Beta");
  orgB = await createOrganization("Org Gamma");
  await addMembership(alice.id, orgA.id, "OWNER");
  await addMembership(alice.id, orgA2.id, "STAFF");
  await addMembership(bob.id, orgB.id, "OWNER");
});

beforeEach(() => {
  clearLockoutStore();
});

describe("org isolation (404 IDOR guard)", () => {
  it("member reads their own org, gets 404 for a foreign org and for a missing id", async () => {
    const jar = new CookieJar();
    expect((await signIn(jar, alice.username, alice.password)).status).toBe(200);
    // Single-company: the session resolves its active organization implicitly
    // (earliest ACTIVE membership — orgA here, created first).
    const session = await sessionFor(jar);
    expect(session?.session.activeOrganizationId).toBe(orgA.id);

    const own = await getOrg(jar, orgA.id);
    expect(own.status).toBe(200);
    const ownBody = (await own.json()) as OrgBody;
    expect(ownBody.ok).toBe(true);
    expect(ownBody.data?.organization.id).toBe(orgA.id);
    expect(ownBody.data?.role).toBe("OWNER");

    const foreign = await getOrg(jar, orgB.id);
    expect(foreign.status).toBe(404);
    const foreignBody = (await foreign.json()) as OrgBody;
    expect(foreignBody.ok).toBe(false);
    expect(foreignBody.error?.code).toBe("NOT_FOUND");

    // Same answer for a non-existent organization — no existence leak.
    const missing = await getOrg(jar, "org_tidak_pernah_ada");
    expect(missing.status).toBe(404);
    const missingBody = (await missing.json()) as OrgBody;
    expect(missingBody.error?.code).toBe("NOT_FOUND");

    const unauthenticated = await getOrg(new CookieJar(), orgA.id);
    expect(unauthenticated.status).toBe(401);
  });
});

describe("implicit active organization (single-company, change 13b)", () => {
  it("fills the session's activeOrganizationId from the user's membership on first resolve", async () => {
    const jar = new CookieJar();
    expect((await signIn(jar, alice.username, alice.password)).status).toBe(200);
    // Login already auto-assigned the earliest active org (see auth service).
    const session = await sessionFor(jar);
    expect(session?.session.activeOrganizationId).toBe(orgA.id);

    // Clearing the session field still resolves — ensureActiveOrganizationId
    // re-fills it from the membership and persists it on the session row.
    await db.session.update({
      where: { id: session!.session.id },
      data: { activeOrganizationId: null },
    });
    const cleared = await sessionFor(jar);
    expect(cleared?.session.activeOrganizationId).toBeNull();
    const resolved = await ensureActiveOrganizationId(cleared as NonNullable<typeof cleared>);
    expect(resolved).toBe(orgA.id);
    const reread = await sessionFor(jar);
    expect(reread?.session.activeOrganizationId).toBe(orgA.id);

    const overview = await getWorkspaceOverview(reread as NonNullable<typeof reread>);
    expect(overview.activeOrganizationId).toBe(orgA.id);
    expect(overview.organizationName).toBe("PT Alpha");
  });

  it("refuses a user with no active membership (scope null)", async () => {
    const lonely = await createUser({ username: "lonely.org" });
    const jar = new CookieJar();
    expect((await signIn(jar, lonely.username, lonely.password)).status).toBe(200);
    const session = await sessionFor(jar);
    // Login ensures the instance organization exists and assigns the user.
    expect(session?.session.activeOrganizationId).toBeTruthy();
    const scope = await resolveActiveOrgScope(session as NonNullable<typeof session>);
    expect(scope?.organizationId).toBe(session?.session.activeOrganizationId);

    // Removing the membership fails closed.
    await db.membership.deleteMany({ where: { userId: lonely.id } });
    const orphanSession = await sessionFor(jar);
    const orphanScope = await resolveActiveOrgScope(orphanSession as NonNullable<typeof orphanSession>);
    expect(orphanScope).toBeNull();
  });

});

describe("forged activeOrganizationId", () => {
  it("fails closed: the membership re-check rejects a tampered session field", async () => {
    const jar = new CookieJar();
    expect((await signIn(jar, alice.username, alice.password)).status).toBe(200);

    // Simulate a tampered session row pointing at org B (alice is not a member).
    const session = await sessionFor(jar);
    await db.session.update({
      where: { id: session!.session.id },
      data: { activeOrganizationId: orgB.id },
    });

    const reread = await sessionFor(jar);
    expect(reread?.session.activeOrganizationId).toBe(orgB.id);
    const scope = await resolveActiveOrgScope(reread as NonNullable<typeof reread>);
    expect(scope).toBeNull();

    const forged = await getOrg(jar, orgB.id);
    expect(forged.status).toBe(404);
  });
});

describe("no platform bypass (change 13b)", () => {
  it("a non-member gets 404 for any organization — even with a legacy SUPER_ADMIN platformRole", async () => {
    const legacyAdmin = await createUser({ username: "legacy.root", platformRole: "SUPER_ADMIN" });
    const jar = new CookieJar();
    expect((await signIn(jar, legacyAdmin.username, legacyAdmin.password)).status).toBe(200);
    // Login auto-assigned the single organization; orgB is foreign to them.
    const res = await getOrg(jar, orgB.id);
    expect(res.status).toBe(404);
    const body = (await res.json()) as OrgBody;
    expect(body.ok).toBe(false);
    expect(body.error?.code).toBe("NOT_FOUND");

    await expectAppFailure(
      getOrganizationDetail(
        new Request(`http://localhost:3000/api/organizations/${orgB.id}`, {
          headers: jar.toHeaders(),
        }),
        orgB.id,
      ),
      "NOT_FOUND",
    );
  });
});

describe("membership management", () => {
  it("denies STAFF (permission matrix) and non-members before touching data", async () => {
    // STAFF of orgA2: no org.member.update permission.
    const staffDenied = await expectAppFailure(
      inviteMember(
        { organizationId: orgA2.id, identifier: bob.username, role: "VIEWER" },
        { userId: alice.id },
      ),
      "FORBIDDEN",
    );
    expect(staffDenied.message).toMatch(/izin/i);

    // bob is not a member of orgA at all: fail closed.
    const nonMember = await expectAppFailure(
      inviteMember(
        { organizationId: orgA.id, identifier: alice.username, role: "VIEWER" },
        { userId: bob.id },
      ),
      "FORBIDDEN",
    );
    expect(nonMember.message).toMatch(/bukan anggota/i);

    expect(await db.membership.count({ where: { organizationId: orgA2.id } })).toBe(1);
  });

  it("invites as INVITED (no email) with OWNER permission; duplicate invite conflicts", async () => {
    const carol = await createUser({ username: "carol.invite" });
    // alice is OWNER of orgA (org.member.update) — no platform bypass needed.
    const actor = { userId: alice.id };

    const invited = await inviteMember(
      { organizationId: orgA.id, identifier: carol.username, role: "VIEWER" },
      actor,
    );
    expect(invited.status).toBe("INVITED");
    expect(invited.role).toBe("VIEWER");

    const duplicate = await expectAppFailure(
      inviteMember({ organizationId: orgA.id, identifier: carol.username, role: "STAFF" }, actor),
      "CONFLICT",
    );
    expect(duplicate.message).toMatch(/sudah menjadi anggota/i);

    // Unknown user is a CONFLICT with an actionable Indonesian message.
    const unknown = await expectAppFailure(
      inviteMember({ organizationId: orgA.id, identifier: "belum.terdaftar", role: "STAFF" }, actor),
      "CONFLICT",
    );
    expect(unknown.message).toMatch(/belum terdaftar/i);
  });

  it("protects the last OWNER and audits successful role changes", async () => {
    // Dedicated organization: single-company auto-assignment means a fresh
    // sign-in elsewhere in this file may add another OWNER to a shared org,
    // so the last-OWNER rule is proven on an org with exactly one owner.
    const solo = await createOrganization("CV Solo Owner");
    await addMembership(alice.id, solo.id, "OWNER");
    const actor = { userId: alice.id };

    // alice is the only ACTIVE owner of `solo` → demotion must fail.
    const lastOwner = await expectAppFailure(
      assignRole({ organizationId: solo.id, targetUserId: alice.id, role: "ADMIN" }, actor),
      "CONFLICT",
    );
    expect(lastOwner.message).toMatch(/OWNER/i);

    // Add a second owner, then the demotion is allowed.
    await addMembership(bob.id, solo.id, "OWNER");
    const updated = await assignRole(
      { organizationId: solo.id, targetUserId: alice.id, role: "ADMIN" },
      actor,
    );
    expect(updated.role).toBe("ADMIN");

    const demotion = await db.auditLog.findFirst({
      where: { action: "MEMBERSHIP_CHANGED", entityId: alice.id, organizationId: solo.id },
    });
    expect(demotion).not.toBeNull();
    expect(JSON.stringify(demotion?.metadata ?? {})).toContain("role_assigned");
  });
});
