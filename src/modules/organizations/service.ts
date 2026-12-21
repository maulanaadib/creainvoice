// src/modules/organizations/service.ts
// Organization + membership domain, simplified for single-company (change
// 13b): this instance owns exactly ONE organization. The schema and the
// organizationId scoping are kept (no destructive migration) — what is gone is
// the multi-tenant surface (workspace switcher, super-admin org bootstrap).
// Authorization runs through the central permission service — this module
// never compares role strings on its own.

import { log } from "@/modules/audit/service";
import { AppError } from "@/lib/errors";
import { assertCan, requireOrgScope } from "@/modules/permissions/service";
import { auth } from "@/server/auth";
import { db } from "@/server/db";
import type { AuthSession } from "@/server/session";
import type { OrgStatus, OrganizationRole } from "@prisma/client";
import { z } from "zod";

// ─── Input schemas ───────────────────────────────────────────────────────

export const assignRoleSchema = z.object({
  organizationId: z.string().min(1, "Organisasi wajib dipilih."),
  targetUserId: z.string().min(1, "Target user wajib dipilih."),
  role: z.enum(["OWNER", "ADMIN", "STAFF", "VIEWER"]),
});
export type AssignRoleInput = z.infer<typeof assignRoleSchema>;

export const inviteMemberSchema = z.object({
  organizationId: z.string().min(1, "Organisasi wajib dipilih."),
  identifier: z.string().trim().min(3, "Masukkan username atau email user."),
  role: z.enum(["OWNER", "ADMIN", "STAFF", "VIEWER"]),
});
export type InviteMemberInput = z.infer<typeof inviteMemberSchema>;

// ─── Helpers ──────────────────────────────────────────────────────────────

// ─── Workspace scope ──────────────────────────────────────────────────────

export interface ActiveOrgScope {
  organizationId: string;
  role: OrganizationRole;
  userId: string;
  /** Feature 09: flows into PermissionContext so a suspended org blocks mutations. */
  organizationStatus: OrgStatus;
}

/**
 * Resolves the active organization from the session and RE-VALIDATES the
 * membership every time (ACTIVE only). Session fields can be written by any
 * authenticated request, so scope is never trusted without this check —
 * the invariant that keeps cross-tenant queries impossible.
 * The organization status travels with the scope (feature 09 suspend rule).
 *
 * Change 13b: the organization is implicit — when the session has no
 * `activeOrganizationId` yet, it is filled with the user's own organization
 * (there is only one per instance), so no user ever has to pick a workspace.
 */
export async function resolveActiveOrgScope(
  session: AuthSession,
): Promise<ActiveOrgScope | null> {
  const activeOrganizationId = await ensureActiveOrganizationId(session);
  if (!activeOrganizationId) return null;
  const membership = await db.membership.findUnique({
    where: {
      userId_organizationId: { userId: session.user.id, organizationId: activeOrganizationId },
    },
    include: { organization: { select: { status: true } } },
  });
  if (!membership || membership.status !== "ACTIVE") return null;
  return {
    organizationId: activeOrganizationId,
    role: membership.role,
    userId: session.user.id,
    organizationStatus: membership.organization.status,
  };
}

/**
 * The single-company active organization id for this session: the session's
 * stored value when present, otherwise the user's earliest ACTIVE membership
 * (the one organization of this instance) — persisted on the session row so
 * every later read sees it without recomputing.
 */
export async function ensureActiveOrganizationId(session: AuthSession): Promise<string | null> {
  if (session.session.activeOrganizationId) return session.session.activeOrganizationId;
  const first = await db.membership.findFirst({
    where: { userId: session.user.id, status: "ACTIVE" },
    orderBy: [{ organization: { status: "asc" } }, { joinedAt: "asc" }],
    select: { organizationId: true },
  });
  if (!first) return null;
  await db.session.update({
    where: { id: session.session.id },
    data: { activeOrganizationId: first.organizationId },
  });
  return first.organizationId;
}

/**
 * The single organization of this instance (change 13b): the earliest one, or
 * null on a brand-new database. Used to assign a newly created user to the
 * instance's organization and to auto-create it on first login when absent.
 */
export async function getSingleOrganization() {
  return db.organization.findFirst({ orderBy: { createdAt: "asc" } });
}

/**
 * Ensures the instance's single organization exists and the user is an ACTIVE
 * member of it (change 13b "Onboarding" new state): the target organization is
 * the one named by the caller (the manager's own organization), else the
 * instance's earliest organization, and when none exists at all it creates
 * "Creainvoice" with the user as OWNER. When the user is not yet a member, an
 * ACTIVE membership is added. Idempotent — a user who already belongs is left
 * untouched (their role is never overwritten).
 *
 * Review fix SF-1/SF-2: OWNER is only granted when THIS call bootstraps a new
 * organization; joining an existing organization without an explicit role
 * defaults to STAFF. A caller-supplied organizationId that does not exist is
 * NOT_FOUND — never a silent second organization.
 */
export async function ensureUserOrganization(
  userId: string,
  options?: { organizationId?: string; role?: OrganizationRole; request?: Request | null },
): Promise<{ organizationId: string }> {
  let organization;
  let bootstrapped = false;
  if (options?.organizationId) {
    organization = await db.organization.findUnique({ where: { id: options.organizationId } });
    if (!organization) {
      throw new AppError("NOT_FOUND", "Organisasi tidak ditemukan.");
    }
  } else {
    organization = await getSingleOrganization();
  }
  if (!organization) {
    organization = await db.organization.create({
      data: { name: "Creainvoice", slug: "creainvoice" },
    });
    bootstrapped = true;
    await log({
      actorUserId: userId,
      organizationId: organization.id,
      action: "ORGANIZATION_CREATED",
      entityType: "organization",
      entityId: organization.id,
      metadata: { name: organization.name, slug: organization.slug, reason: "single_company_bootstrap" },
      request: options?.request ?? null,
    });
  }
  const role: OrganizationRole = options?.role ?? (bootstrapped ? "OWNER" : "STAFF");
  const existing = await db.membership.findUnique({
    where: { userId_organizationId: { userId, organizationId: organization.id } },
  });
  if (existing && existing.status === "ACTIVE") {
    return { organizationId: organization.id };
  }
  if (existing) {
    await db.membership.update({
      where: { id: existing.id },
      data: { role: existing.role, status: "ACTIVE" },
    });
  } else {
    await db.membership.create({
      data: { userId, organizationId: organization.id, role, status: "ACTIVE" },
    });
  }
  await log({
    actorUserId: userId,
    organizationId: organization.id,
    action: "MEMBERSHIP_CHANGED",
    entityType: "membership",
    entityId: userId,
    metadata: { userId, role: existing?.role ?? role, status: "ACTIVE", reason: "single_company_assign" },
    request: options?.request ?? null,
  });
  return { organizationId: organization.id };
}

/**
 * Throwing wrapper for organization-scoped mutations (profile, bank account,
 * signer): FORBIDDEN when the session has no active, membership-verified org.
 */
export async function requireActiveOrgScope(session: AuthSession): Promise<ActiveOrgScope> {
  const scope = await resolveActiveOrgScope(session);
  if (!scope) {
    throw new AppError(
      "FORBIDDEN",
      "Tidak ada organisasi aktif. Pilih organisasi terlebih dahulu.",
    );
  }
  return scope;
}

/** Active memberships of the user (single-company: at most one organization). */
export async function listMembershipsForUser(userId: string) {
  return db.membership.findMany({
    where: { userId, status: "ACTIVE" },
    include: {
      organization: { select: { id: true, name: true, slug: true, status: true } },
    },
    orderBy: { joinedAt: "asc" },
  });
}

export interface WorkspaceOverview {
  memberships: Awaited<ReturnType<typeof listMembershipsForUser>>;
  activeOrganizationId: string | null;
  organizationName: string | null;
}

export async function getWorkspaceOverview(session: AuthSession): Promise<WorkspaceOverview> {
  const memberships = await listMembershipsForUser(session.user.id);
  const activeOrganizationId =
    (await ensureActiveOrganizationId(session)) ?? (memberships[0]?.organization.id ?? null);
  const active = memberships.find((m) => m.organization.id === activeOrganizationId);
  return {
    memberships,
    activeOrganizationId,
    organizationName: active?.organization.name ?? null,
  };
}

/**
 * GET /api/organizations/[id] service — 404 IDOR guard: callers only ever see
 * the organization matching their ACTIVE membership (change 13b: no super
 * admin bypass — the platform role is gone).
 */
export async function getOrganizationDetail(request: Request, organizationId: string) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    throw new AppError("UNAUTHORIZED", "Sesi Anda sudah berakhir. Silakan masuk kembali.");
  }
  const organization = await db.organization.findUnique({ where: { id: organizationId } });
  if (!organization) {
    throw new AppError("NOT_FOUND", "Organisasi tidak ditemukan.");
  }
  const scope = await resolveActiveOrgScope(session);
  const isMemberScope = scope?.organizationId === organizationId;
  if (!isMemberScope) {
    // Same answer as a non-existent organization — no existence leak.
    throw new AppError("NOT_FOUND", "Organisasi tidak ditemukan.");
  }
  return {
    organization: {
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      status: organization.status,
      createdAt: organization.createdAt,
    },
    role: scope?.role ?? null,
  };
}

// ─── Membership management (invitations + role assignment) ───────────────

interface MembershipActor {
  userId: string;
}

/** The actor's ACTIVE membership + permission (no platform bypass). */
async function authorizeMemberManagement(actor: MembershipActor, organizationId: string) {
  const actorMembership = await db.membership.findUnique({
    where: { userId_organizationId: { userId: actor.userId, organizationId } },
    // Status travels with the context so a suspended organization also blocks
    // membership mutations (feature 09 — the central gate decides, here).
    include: { organization: { select: { status: true } } },
  });
  const ctx = {
    organizationId,
    role: actorMembership && actorMembership.status === "ACTIVE" ? actorMembership.role : null,
    organizationStatus: actorMembership?.organization.status ?? null,
  };
  requireOrgScope(ctx);
  assertCan("org.member.update", ctx);
}

export async function assignRole(
  input: AssignRoleInput,
  actor: MembershipActor,
  request?: Request | null,
) {
  await authorizeMemberManagement(actor, input.organizationId);
  const target = await db.membership.findUnique({
    where: {
      userId_organizationId: { userId: input.targetUserId, organizationId: input.organizationId },
    },
  });
  if (!target) {
    throw new AppError("NOT_FOUND", "Target bukan anggota organisasi ini.");
  }
  if (target.role === input.role) return target;
  if (target.role === "OWNER" && input.role !== "OWNER") {
    const otherOwners = await db.membership.count({
      where: {
        organizationId: input.organizationId,
        role: "OWNER",
        status: "ACTIVE",
        userId: { not: target.userId },
      },
    });
    if (otherOwners === 0) {
      throw new AppError("CONFLICT", "Organisasi harus memiliki minimal satu OWNER aktif.");
    }
  }
  const updated = await db.membership.update({
    where: { id: target.id },
    data: { role: input.role },
  });
  await log({
    actorUserId: actor.userId,
    organizationId: input.organizationId,
    action: "MEMBERSHIP_CHANGED",
    entityType: "membership",
    entityId: target.userId,
    metadata: { userId: target.userId, from: target.role, to: input.role, reason: "role_assigned" },
    request,
  });
  return updated;
}

/**
 * Records an INVITED membership for an existing user. Email sending is
 * explicitly deferred (feature 01 spec) — no message is composed or faked.
 */
export async function inviteMember(
  input: InviteMemberInput,
  actor: MembershipActor,
  request?: Request | null,
) {
  await authorizeMemberManagement(actor, input.organizationId);
  // Inline lookup (same rule as auth's findUserByIdentifier) so this module
  // never imports auth — breaks the organizations ↔ auth cycle (SF-3).
  const identifier = input.identifier.trim().toLowerCase();
  const target = identifier
    ? identifier.includes("@")
      ? await db.user.findUnique({ where: { email: identifier } })
      : await db.user.findUnique({ where: { username: identifier } })
    : null;
  if (!target) {
    throw new AppError(
      "CONFLICT",
      "User belum terdaftar. Buat akun pengguna terlebih dahulu.",
    );
  }
  const existing = await db.membership.findUnique({
    where: { userId_organizationId: { userId: target.id, organizationId: input.organizationId } },
  });
  if (existing && existing.status !== "REMOVED") {
    throw new AppError("CONFLICT", "User sudah menjadi anggota organisasi ini.");
  }
  const membership = existing
    ? await db.membership.update({
        where: { id: existing.id },
        data: { role: input.role, status: "INVITED" },
      })
    : await db.membership.create({
        data: {
          userId: target.id,
          organizationId: input.organizationId,
          role: input.role,
          status: "INVITED",
        },
      });
  await log({
    actorUserId: actor.userId,
    organizationId: input.organizationId,
    action: "MEMBERSHIP_CHANGED",
    entityType: "membership",
    entityId: target.id,
    metadata: { userId: target.id, role: input.role, status: "INVITED", reason: "invited" },
    request,
  });
  return membership;
}
