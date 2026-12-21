// tests/integration/organization-suspend.test.ts
// Feature 09's suspended-organization rule, retained after change 13b removed
// the super-admin panel (which was the only caller of setOrganizationStatus):
//   - a user whose every ACTIVE membership lives in a suspended organization
//     is blocked at sign-in (403, Indonesian message)
//   - a user with another ACTIVE membership still signs in
//   - the resolved scope carries the organization status, and the central
//     permission gate refuses mutations while reads stay open
// The suspension is set directly on the organization row (no admin surface).

import { beforeAll, describe, expect, it } from "vitest";
import { ORG_SUSPENDED_MESSAGE, assertCan } from "@/modules/permissions/service";
import { blockedBySuspendedOrganization } from "@/modules/auth/service";
import { resolveActiveOrgScope } from "@/modules/organizations/service";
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

let orgOnlyUser: TestUser;
let multiOrgUser: TestUser;
let suspendedOrg: { id: string };
let activeOrg: { id: string };

beforeAll(async () => {
  await resetDatabase();
  orgOnlyUser = await createUser({ username: "suspend.only" });
  multiOrgUser = await createUser({ username: "suspend.multi" });
  suspendedOrg = await createOrganization("Org Ditangguhkan");
  activeOrg = await createOrganization("Org Aktif Lain");
  await addMembership(orgOnlyUser.id, suspendedOrg.id, "OWNER");
  await addMembership(multiOrgUser.id, suspendedOrg.id, "OWNER");
  await addMembership(multiOrgUser.id, activeOrg.id, "OWNER");
  await db.organization.update({ where: { id: suspendedOrg.id }, data: { status: "SUSPENDED" } });
});

describe("suspended organization (feature 09 rule, retained)", () => {
  it("blocks sign-in for a user whose every active membership is suspended", async () => {
    expect(await blockedBySuspendedOrganization(orgOnlyUser.id)).toBe(true);
    const res = await signIn(new CookieJar(), orgOnlyUser.username, orgOnlyUser.password);
    expect(res.status).toBe(403);
    const body = (await res.json()) as { message?: string };
    expect(body.message).toContain("ditangguhkan");
  });

  it("a user with another ACTIVE membership still signs in", async () => {
    expect(await blockedBySuspendedOrganization(multiOrgUser.id)).toBe(false);
    const jar = new CookieJar();
    expect((await signIn(jar, multiOrgUser.username, multiOrgUser.password)).status).toBe(200);
  });

  it("the resolved scope carries the status and blocks mutations, reads stay open", async () => {
    // Point a session at the suspended organization (login auto-assigns the
    // earliest active membership — suspendedOrg was created first, so a fresh
    // sign-in lands there unless an ACTIVE org is preferred).
    const jar = new CookieJar();
    expect((await signIn(jar, multiOrgUser.username, multiOrgUser.password)).status).toBe(200);
    const session = await auth.api.getSession({ headers: jar.toHeaders() });
    expect(session).not.toBeNull();
    const scope = await resolveActiveOrgScope(session!);
    if (!scope) throw new Error("scope gagal di-resolve");
    if (scope.organizationStatus !== "SUSPENDED") {
      // Login preferred the ACTIVE organization; tamper the session to reach
      // the suspended scope the same way a stale session would.
      await db.session.update({
        where: { id: session!.session.id },
        data: { activeOrganizationId: suspendedOrg.id },
      });
      const reread = await auth.api.getSession({ headers: jar.toHeaders() });
      const suspendedScope = await resolveActiveOrgScope(reread!);
      if (!suspendedScope) throw new Error("scope gagal di-resolve");
      expect(suspendedScope.organizationStatus).toBe("SUSPENDED");
      expect(() => assertCan("invoice.draft.create", suspendedScope)).toThrow(ORG_SUSPENDED_MESSAGE);
      expect(() => assertCan("invoice.view", suspendedScope)).not.toThrow();
      return;
    }
    expect(() => assertCan("invoice.draft.create", scope)).toThrow(ORG_SUSPENDED_MESSAGE);
    expect(() => assertCan("payment.record", scope)).toThrow(ORG_SUSPENDED_MESSAGE);
    expect(() => assertCan("org.settings.update", scope)).toThrow(ORG_SUSPENDED_MESSAGE);
    expect(() => assertCan("invoice.view", scope)).not.toThrow();
    expect(() => assertCan("invoice.download", scope)).not.toThrow();
  });
});
