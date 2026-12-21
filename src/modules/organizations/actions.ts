"use server";

// src/modules/organizations/actions.ts
// Server actions for the single-company member management (change 13b:
// workspace switching and super-admin org bootstrap removed). Each action
// authorizes in the service layer and answers with the standard ActionResult
// shape.

import { actionRequest, formDataString, toActionError, zodFailure } from "@/lib/action";
import { apiFailure, apiOk, type ActionResult } from "@/lib/api-response";
import {
  assignRole,
  assignRoleSchema,
  inviteMember,
  inviteMemberSchema,
  listOrganizationMembers,
} from "@/modules/organizations/service";
import { requireSession } from "@/server/session";

/** Records an INVITED membership (no email is sent in feature 01). */
export async function inviteMemberAction(form: FormData): Promise<ActionResult<{ membershipId: string }>> {
  try {
    const session = await requireSession();
    const parsed = inviteMemberSchema.safeParse({
      organizationId: formDataString(form, "organizationId"),
      identifier: formDataString(form, "identifier"),
      role: formDataString(form, "role"),
    });
    if (!parsed.success) return zodFailure(parsed.error);
    const membership = await inviteMember(
      parsed.data,
      { userId: session.user.id },
      await actionRequest(),
    );
    return apiOk({ membershipId: membership.id });
  } catch (error) {
    return toActionError("organizations.actions", error);
  }
}

/** Changes a member's organization role (last-OWNER protection inside). */
export async function assignRoleAction(form: FormData): Promise<ActionResult<{ membershipId: string }>> {
  try {
    const session = await requireSession();
    const parsed = assignRoleSchema.safeParse({
      organizationId: formDataString(form, "organizationId"),
      targetUserId: formDataString(form, "targetUserId"),
      role: formDataString(form, "role"),
    });
    if (!parsed.success) return zodFailure(parsed.error);
    const membership = await assignRole(
      parsed.data,
      { userId: session.user.id },
      await actionRequest(),
    );
    return apiOk({ membershipId: membership.id });
  } catch (error) {
    return toActionError("organizations.actions", error);
  }
}

export interface OrgMemberView {
  membershipId: string;
  userId: string;
  username: string | null;
  name: string | null;
  email: string;
  role: string;
  status: string;
  joinedAt: string;
}

/** Members of one organization for the member-management dialog. */
export async function listOrganizationMembersAction(
  organizationId: string,
): Promise<ActionResult<{ members: OrgMemberView[] }>> {
  try {
    await requireSession();
    if (typeof organizationId !== "string" || !organizationId) {
      return apiFailure("VALIDATION_ERROR", "Organisasi tidak valid.");
    }
    const rows = await listOrganizationMembers(organizationId);
    return apiOk({
      members: rows.map((row) => ({
        membershipId: row.id,
        userId: row.userId,
        username: row.user.username,
        name: row.user.name,
        email: row.user.email,
        role: row.role,
        status: row.status,
        joinedAt: row.joinedAt.toISOString(),
      })),
    });
  } catch (error) {
    return toActionError("organizations.actions", error);
  }
}
