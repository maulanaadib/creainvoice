// tests/integration/single-company.test.ts
// Change 13b — the instance owns exactly ONE organization and every account
// joins it implicitly:
//   - ensureUserOrganization creates "Creainvoice" when no organization exists
//     and makes the user its OWNER (idempotent, never a second organization)
//   - a later account joins the SAME organization with the requested role
//   - creating an internal user through the auth service assigns the manager's
//     organization and forces a password change on first login
//
// Kept in its own file because it starts from an EMPTY database
// (resetDatabase) — the shared fixtures of organizations.test.ts must not be
// wiped mid-file.

import { beforeAll, describe, expect, it } from "vitest";
import { isAppError } from "@/lib/errors";
import { createUserByAdmin } from "@/modules/auth/service";
import { ensureUserOrganization } from "@/modules/organizations/service";
import { db } from "@/server/db";
import { createUser, resetDatabase } from "../factories";

beforeAll(async () => {
  await resetDatabase();
});

describe("single organization per instance (change 13b)", () => {
  it("ensureUserOrganization creates the Creainvoice org and assigns OWNER", async () => {
    const first = await createUser({ username: "first.org" });
    const { organizationId } = await ensureUserOrganization(first.id);
    const org = await db.organization.findUnique({ where: { id: organizationId } });
    expect(org?.name).toBe("Creainvoice");
    const membership = await db.membership.findUnique({
      where: { userId_organizationId: { userId: first.id, organizationId } },
    });
    expect(membership?.role).toBe("OWNER");
    expect(membership?.status).toBe("ACTIVE");
    // The creation is audited like every other organization write.
    expect(
      await db.auditLog.count({ where: { action: "ORGANIZATION_CREATED", entityId: organizationId } }),
    ).toBe(1);

    // Idempotent: a second call does not create another organization or
    // overwrite the existing role.
    const again = await ensureUserOrganization(first.id);
    expect(again.organizationId).toBe(organizationId);
    expect(await db.organization.count()).toBe(1);

    // A new user joins the SAME organization (never a second one).
    const second = await createUser({ username: "second.org" });
    const assigned = await ensureUserOrganization(second.id, { role: "STAFF" });
    expect(assigned.organizationId).toBe(organizationId);
    expect(await db.organization.count()).toBe(1);
    const secondMembership = await db.membership.findUnique({
      where: { userId_organizationId: { userId: second.id, organizationId } },
    });
    expect(secondMembership?.role).toBe("STAFF");

    // SF-1 (review fix): joining an EXISTING organization without an explicit
    // role defaults to STAFF — OWNER is only the bootstrap branch.
    const third = await createUser({ username: "third.org" });
    const joinedDefault = await ensureUserOrganization(third.id);
    expect(joinedDefault.organizationId).toBe(organizationId);
    const thirdMembership = await db.membership.findUnique({
      where: { userId_organizationId: { userId: third.id, organizationId } },
    });
    expect(thirdMembership?.role).toBe("STAFF");
    expect(await db.organization.count()).toBe(1);

    // SF-2 (review fix): an unknown organizationId is NOT_FOUND — never a
    // silent second "Creainvoice" bootstrap.
    const fourth = await createUser({ username: "fourth.org" });
    let unknownOrgError: unknown = null;
    try {
      await ensureUserOrganization(fourth.id, { organizationId: "org_tidak_ada" });
    } catch (error) {
      unknownOrgError = error;
    }
    expect(isAppError(unknownOrgError) && unknownOrgError.code === "NOT_FOUND").toBe(true);
    expect(await db.organization.count()).toBe(1);
  });

  it("an internal user created by a manager joins the manager's organization", async () => {
    const manager = await createUser({ username: "manager.org" });
    const { organizationId } = await ensureUserOrganization(manager.id);

    const created = await createUserByAdmin(
      {
        username: "staff.org",
        email: "staff.org@test.local",
        tempPassword: "Sementara123",
        role: "STAFF",
      },
      { actorUserId: manager.id, organizationId },
    );

    const membership = await db.membership.findUnique({
      where: { userId_organizationId: { userId: created.id, organizationId } },
    });
    expect(membership?.role).toBe("STAFF");
    expect(membership?.status).toBe("ACTIVE");
    const row = await db.user.findUnique({ where: { id: created.id } });
    expect(row?.mustChangePassword).toBe(true);
    expect(row?.platformRole).toBe("USER");
    expect(await db.organization.count()).toBe(1);
  });
});
