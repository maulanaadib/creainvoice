// src/lib/action.ts
// Shared glue for server actions: FormData access, a Request stub carrying the
// real incoming headers (so audit rows keep IP/user agent), the single
// session → active-org context resolver, the single error mapping to
// ActionResult (error-handling.md — same shape as ApiResponse), and the runner
// that keeps every action body free of try/catch boilerplate.
//
// Change 13c: `serviceContext()` and `runAction()` live HERE and only here. A
// module's actions.ts must import them instead of copying the three-line
// context or its own try/catch envelope (architecture-standards: "jangan salin
// serviceContext"). This file is the server-action boundary glue, which is why
// it may reach for server/session + the organization scope resolver.

import { headers } from "next/headers";
import { apiFailure, type ActionResult } from "@/lib/api-response";
import { isAppError } from "@/lib/errors";
import { firstZodMessage, zodFieldErrors } from "@/lib/validation";
import {
  requireActiveOrgScope,
  type ActiveOrgScope,
} from "@/modules/organizations/service";
import { logger } from "@/server/logger";
import { requireSession } from "@/server/session";
import { ZodError } from "zod";

/** What a server action hands to its service: scope + the audit request stub. */
export interface ActionServiceContext {
  scope: ActiveOrgScope;
  request: Request;
}

export function formDataString(form: FormData, key: string): string {
  const value = form.get(key);
  return typeof value === "string" ? value : "";
}

export function zodFailure(error: ZodError): ActionResult<never> {
  return apiFailure("VALIDATION_ERROR", firstZodMessage(error), zodFieldErrors(error));
}

/**
 * Request stand-in for audit logging inside a server action: the incoming
 * request headers (x-forwarded-for, user-agent) survive into extractRequestMeta.
 */
export async function actionRequest(): Promise<Request> {
  const incoming = await headers();
  return new Request("http://server-action.local", { headers: incoming });
}

/**
 * The one server-action context: authenticated session → re-validated active
 * organization scope → audit request stub. The organization always comes from
 * the session, never from the action payload (fail closed).
 */
export async function serviceContext(): Promise<ActionServiceContext> {
  const session = await requireSession();
  const scope = await requireActiveOrgScope(session);
  return { scope, request: await actionRequest() };
}

/** AppError/ZodError → ActionResult; anything else is logged, never leaked. */
export async function toActionError(scope: string, error: unknown): Promise<ActionResult<never>> {
  if (error instanceof ZodError) return zodFailure(error);
  if (isAppError(error)) return apiFailure(error.code, error.message, error.details);
  logger.error(
    { module: scope, err: error instanceof Error ? error.message : String(error) },
    "server action gagal",
  );
  return apiFailure("INTERNAL_ERROR", "Terjadi kesalahan pada server. Coba lagi.");
}

/**
 * Runs one action body and maps every throw to the shared ActionResult error
 * envelope — the single try/catch + toActionError boilerplate every action
 * used to repeat. `scope` is the module label that reaches the server log.
 */
export async function runAction<T>(
  scope: string,
  handler: () => Promise<ActionResult<T>>,
): Promise<ActionResult<T>> {
  try {
    return await handler();
  } catch (error) {
    return toActionError(scope, error);
  }
}
