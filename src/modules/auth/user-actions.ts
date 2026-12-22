"use server";

// src/modules/auth/user-actions.ts
// Server actions behind the dashboard's internal user management page
// (change 13b — single-company: the super-admin panel is gone; an OWNER/ADMIN
// manages the instance's users from Settings → Pengguna). Every action
// requires a session first, then authorizes through the organization
// permission (`org.member.update`) and defers to the auth service layer.

import { actionRequest, formDataString, runAction, zodFailure } from "@/lib/action";
import { AppError } from "@/lib/errors";
import { apiFailure, apiOk, type ActionResult } from "@/lib/api-response";
import {
  activateUser,
  adminCreateUserSchema,
  createUserByAdmin,
  suspendUser,
} from "@/modules/auth/service";
import { can } from "@/modules/permissions/service";
import { resolveActiveOrgScope } from "@/modules/organizations/service";
import { requireSession } from "@/server/session";

async function requireMemberManager() {
  const session = await requireSession();
  const scope = await resolveActiveOrgScope(session);
  if (!scope || !can("org.member.update", scope)) {
    throw new AppError("FORBIDDEN", "Hanya OWNER atau ADMIN yang dapat mengelola pengguna.");
  }
  return { session, scope };
}

export async function createInternalUserAction(
  form: FormData,
): Promise<ActionResult<{ id: string }>> {
  return runAction("auth.user-actions", async () => {
    const { session, scope } = await requireMemberManager();
    const parsed = adminCreateUserSchema.safeParse({
      username: formDataString(form, "username"),
      email: formDataString(form, "email"),
      name: formDataString(form, "name") || undefined,
      tempPassword: formDataString(form, "tempPassword"),
      role: formDataString(form, "role") || "STAFF",
    });
    if (!parsed.success) return zodFailure(parsed.error);
    const created = await createUserByAdmin(parsed.data, {
      actorUserId: session.user.id,
      organizationId: scope.organizationId,
      request: await actionRequest(),
    });
    return apiOk({ id: created.id });
  });
}

export async function suspendInternalUserAction(form: FormData): Promise<ActionResult> {
  return runAction("auth.user-actions", async () => {
    const { session, scope } = await requireMemberManager();
    const userId = formDataString(form, "userId");
    if (!userId) return apiFailure("VALIDATION_ERROR", "User tidak valid.");
    await suspendUser(userId, {
      actorUserId: session.user.id,
      organizationId: scope.organizationId,
      request: await actionRequest(),
    });
    return apiOk({});
  });
}

export async function activateInternalUserAction(form: FormData): Promise<ActionResult> {
  return runAction("auth.user-actions", async () => {
    const { session, scope } = await requireMemberManager();
    const userId = formDataString(form, "userId");
    if (!userId) return apiFailure("VALIDATION_ERROR", "User tidak valid.");
    await activateUser(userId, {
      actorUserId: session.user.id,
      organizationId: scope.organizationId,
      request: await actionRequest(),
    });
    return apiOk({});
  });
}
