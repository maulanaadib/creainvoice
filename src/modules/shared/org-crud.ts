// src/modules/shared/org-crud.ts
// Shared org-scoped service glue (change 13c). Only patterns PROVEN identical
// across >=3 modules live here: the service context type, the org-owned row
// lookup (IDOR -> 404), and the audit-field builder.
//
// Deliberately NOT here: anything domain-specific (bank-account encryption,
// billed-to-date, payment status), per-module default switching, list
// pagination (its shapes/max page sizes differ per module), and the audit EMIT
// itself — `log()` stays in the module that owns the action, because the
// emit-point test requires the module file to import the audit service.

import { AppError } from "@/lib/errors"
import type { OrganizationRole } from "@prisma/client"

/**
 * What every org-scoped service receives from its server action (or a direct
 * caller in tests): the re-validated active organization, the caller's role,
 * and the request the audit row copies IP/user-agent from.
 */
export interface OrgServiceContext {
  scope: { organizationId: string; role: OrganizationRole; userId: string }
  request?: Request | null
}

/**
 * Loads one row that must belong to the caller's organization. A missing row
 * AND another organization's row answer NOT_FOUND (IDOR guard: 404, never 403,
 * so existence never leaks). Callers keep their own Indonesian message and
 * their own domain rules on the returned row (e.g. Customer's soft delete).
 */
export async function getOwnedOr404<TRow extends { organizationId: string }>(
  model: {
    findFirst(args: {
      where: { id: string; organizationId: string }
    }): Promise<TRow | null>
  },
  id: string,
  organizationId: string,
  notFoundMessage: string,
): Promise<TRow> {
  const row = await model.findFirst({ where: { id, organizationId } })
  if (!row) throw new AppError("NOT_FOUND", notFoundMessage)
  return row
}

/**
 * The audit columns every module's emit shares (actor, organization, request).
 * The caller still writes `log({ ...auditFields(ctx), action: "...", ... })`,
 * so the emit point stays in the owning module.
 */
export function auditFields(ctx: OrgServiceContext): {
  actorUserId: string
  organizationId: string
  request: Request | null
} {
  return {
    actorUserId: ctx.scope.userId,
    organizationId: ctx.scope.organizationId,
    request: ctx.request ?? null,
  }
}
