// src/modules/invoices/actions.ts
// Server actions for the invoice DRAFT editor (feature 04). Autosave-safe:
// every call re-validates the full draft with the same Zod schema the client
// runs, resolves the active-org scope from the SESSION (never from the
// payload), and lets the service decide authorization + recalculation. The
// response carries the fresh server view — the editor renders its preview
// from server numbers (invariant 2).

"use server";

import {
  runAction,
  serviceContext,
  zodFailure,
} from "@/lib/action";
import { apiFailure, apiOk, type ActionResult } from "@/lib/api-response";
import {
  invoiceDraftFormSchema,
  type InvoiceDraftFormValues,
} from "@/modules/invoices/schema";
import {
  createDraft,
  deleteDraft,
  getDraft,
  getEditorOptions,
  getDraftNumberPreview,
  listCustomerContacts,
  listDrafts,
  prefillEditorFromProject,
  updateDraft,
  type DraftPartyView,
  type EditorOptions,
  type InvoiceDraftView,
  type InvoiceListItem,
} from "@/modules/invoices/service";
import { issueInvoice, type IssueOutcome } from "@/modules/invoices/issue-service";
import {
  quickSearchInvoices,
  type InvoiceQuickMatch,
} from "@/modules/invoices/query-service";
import {
  cancelInvoice,
  createRevision,
  markSent,
  type CancelOutcome,
  type MarkSentOutcome,
  type RevisionOutcome,
} from "@/modules/invoices/lifecycle-service";

export async function createInvoiceDraftAction(
  values: InvoiceDraftFormValues,
): Promise<ActionResult<InvoiceDraftView>> {
  return runAction("invoices.actions", async () => {
    const ctx = await serviceContext();
    const parsed = invoiceDraftFormSchema.safeParse(values);
    if (!parsed.success) return zodFailure(parsed.error);
    const draft = await createDraft(parsed.data, ctx);
    return apiOk(draft);
  });
}

export async function updateInvoiceDraftAction(
  values: InvoiceDraftFormValues & { invoiceId: string },
): Promise<ActionResult<InvoiceDraftView>> {
  return runAction("invoices.actions", async () => {
    const ctx = await serviceContext();
    if (!values.invoiceId) return apiFailure("VALIDATION_ERROR", "Invoice tidak valid.");
    const parsed = invoiceDraftFormSchema.safeParse(values);
    if (!parsed.success) return zodFailure(parsed.error);
    const draft = await updateDraft(values.invoiceId, parsed.data, ctx);
    return apiOk(draft);
  });
}

export async function getInvoiceDraftAction(values: {
  invoiceId: string;
}): Promise<ActionResult<InvoiceDraftView>> {
  return runAction("invoices.actions", async () => {
    const ctx = await serviceContext();
    if (!values.invoiceId) return apiFailure("VALIDATION_ERROR", "Invoice tidak valid.");
    return apiOk(await getDraft(values.invoiceId, ctx));
  });
}

export async function deleteInvoiceDraftAction(values: {
  invoiceId: string;
}): Promise<ActionResult<{ invoiceId: string }>> {
  return runAction("invoices.actions", async () => {
    const ctx = await serviceContext();
    if (!values.invoiceId) return apiFailure("VALIDATION_ERROR", "Invoice tidak valid.");
    await deleteDraft(values.invoiceId, ctx);
    return apiOk({ invoiceId: values.invoiceId });
  });
}

export async function listInvoiceDraftsAction(values: {
  page?: number;
} = {}): Promise<ActionResult<{ rows: InvoiceListItem[]; total: number; page: number; totalPages: number }>> {
  return runAction("invoices.actions", async () => {
    const ctx = await serviceContext();
    const result = await listDrafts(ctx, { page: values.page });
    return apiOk({ rows: result.rows, total: result.total, page: result.page, totalPages: result.totalPages });
  });
}

/** Editor option bundle (profiles, banks, signers) — one round-trip. */
export async function getEditorOptionsAction(): Promise<ActionResult<EditorOptions>> {
  return runAction("invoices.actions", async () => {
    const ctx = await serviceContext();
    return apiOk(await getEditorOptions(ctx));
  });
}

/** Live preview number for the editor (bucket + 1, never allocated). */
export async function invoiceNumberPreviewAction(values: {
  profileId: string;
  invoiceDate?: string;
}): Promise<ActionResult<string | null>> {
  return runAction("invoices.actions", async () => {
    const ctx = await serviceContext();
    if (!values.profileId) return apiOk(null);
    return apiOk(
      await getDraftNumberPreview(values.profileId, values.invoiceDate ?? "", ctx),
    );
  });
}

/** PIC dropdown data for the chosen customer (server-side lookup on select). */
export async function listInvoiceCustomerContactsAction(values: {
  customerId: string;
}): Promise<
  ActionResult<{ customer: DraftPartyView | null; contacts: Array<{ id: string; name: string; title: string | null; isPrimary: boolean }> }>
> {
  return runAction("invoices.actions", async () => {
    const ctx = await serviceContext();
    if (!values.customerId) return apiFailure("VALIDATION_ERROR", "Customer tidak valid.");
    const contacts = await listCustomerContacts(values.customerId, ctx);
    // The detail view carries the public bill-to fields (taxId masked by the
    // customers module for VIEWER roles — PII rules apply unchanged).
    const { getCustomerForScope, toCustomerDetail } = await import("@/modules/customers/service");
    const customer = await getCustomerForScope(values.customerId, ctx);
    const detail = toCustomerDetail(customer);
    return apiOk({
      customer: {
        id: detail.id,
        companyName: detail.companyName,
        address: detail.address,
        city: detail.city,
        province: detail.province,
        postalCode: detail.postalCode,
        country: detail.country,
        phone: detail.phone,
        email: detail.email,
        taxId: detail.taxIdMasked,
      },
      contacts,
    });
  });
}

/** Prefill from project (feature 03 contract, lifted to editor values). */
export async function prefillInvoiceFromProjectAction(values: { projectId: string }) {
  return runAction("invoices.actions", async () => {
    const ctx = await serviceContext();
    if (!values.projectId) return apiFailure("VALIDATION_ERROR", "Project tidak valid.");
    return apiOk(await prefillEditorFromProject(values.projectId, ctx));
  });
}

// ─── Issue & lifecycle (feature 05) ───────────────────────────────────────
/** DRAFT → ISSUED: recalculate, allocate the final number, freeze snapshots,
 * audit and enqueue the PDF job — all inside one transaction. */
export async function issueInvoiceAction(values: {
  invoiceId: string;
}): Promise<ActionResult<IssueOutcome>> {
  return runAction("invoices.actions", async () => {
    const ctx = await serviceContext();
    if (!values.invoiceId) return apiFailure("VALIDATION_ERROR", "Invoice tidak valid.");
    return apiOk(await issueInvoice(values.invoiceId, ctx));
  });
}

/** ISSUED → SENT (STAFF+), audited. */
export async function markSentInvoiceAction(values: {
  invoiceId: string;
}): Promise<ActionResult<MarkSentOutcome>> {
  return runAction("invoices.actions", async () => {
    const ctx = await serviceContext();
    if (!values.invoiceId) return apiFailure("VALIDATION_ERROR", "Invoice tidak valid.");
    return apiOk(await markSent(values.invoiceId, ctx));
  });
}

/** Cancel with a MANDATORY reason (OWNER/ADMIN), audited, excluded from
 * previouslyBilled from then on. */
export async function cancelInvoiceAction(values: {
  invoiceId: string;
  reason: string;
}): Promise<ActionResult<CancelOutcome>> {
  return runAction("invoices.actions", async () => {
    const ctx = await serviceContext();
    if (!values.invoiceId) return apiFailure("VALIDATION_ERROR", "Invoice tidak valid.");
    return apiOk(await cancelInvoice(values.invoiceId, values.reason, ctx));
  });
}

/** Old invoice → REVISED + a new draft copied from it (OWNER/ADMIN). */
export async function reviseInvoiceAction(values: {
  invoiceId: string;
}): Promise<ActionResult<RevisionOutcome>> {
  return runAction("invoices.actions", async () => {
    const ctx = await serviceContext();
    if (!values.invoiceId) return apiFailure("VALIDATION_ERROR", "Invoice tidak valid.");
    return apiOk(await createRevision(values.invoiceId, ctx));
  });
}

// ─── Command search (feature 08: Cmd+K) ───────────────────────────────────

/**
 * Quick invoice lookup for the command palette: matches number / preview /
 * customer, org-scoped, capped. Empty query answers an empty list (the
 * palette's route list is static — this only adds matches as you type).
 */
export async function searchInvoicesAction(values: {
  q: string;
}): Promise<ActionResult<InvoiceQuickMatch[]>> {
  return runAction("invoices.actions", async () => {
    const ctx = await serviceContext();
    return apiOk(await quickSearchInvoices(ctx, { q: values.q }));
  });
}
