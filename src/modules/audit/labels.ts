// src/modules/audit/labels.ts
// Indonesian label for every AuditAction (moved from the removed super-admin
// panel in change 13b; the complete map is still the contract — typed as
// Record<AuditAction, string> so a new enum value fails typecheck until it
// gets a label).
import type { AuditAction } from "@prisma/client";

export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  LOGIN_SUCCESS: "Login berhasil",
  LOGIN_FAILED: "Login gagal",
  LOGOUT: "Logout",
  USER_CREATED: "User dibuat",
  USER_SUSPENDED: "User ditangguhkan",
  USER_ACTIVATED: "User diaktifkan",
  PASSWORD_RESET: "Kata sandi direset",
  PASSWORD_CHANGED: "Kata sandi diubah",
  SESSION_REVOKED: "Sesi dicabut",
  ORGANIZATION_CREATED: "Organisasi dibuat",
  MEMBERSHIP_CHANGED: "Keanggotaan diubah",
  PROFILE_CHANGED: "Profil invoice diubah",
  CUSTOMER_CREATED: "Customer dibuat",
  CUSTOMER_UPDATED: "Customer diperbarui",
  CUSTOMER_DELETED: "Customer dihapus",
  PROJECT_CREATED: "Project/PO dibuat",
  PROJECT_UPDATED: "Project/PO diperbarui",
  INVOICE_DRAFT_CREATED: "Draft invoice dibuat",
  INVOICE_UPDATED: "Invoice diperbarui",
  INVOICE_ISSUED: "Invoice diterbitkan",
  PDF_GENERATED: "PDF dibuat",
  PDF_DOWNLOADED: "PDF diunduh",
  INVOICE_SENT: "Invoice ditandai terkirim",
  INVOICE_CANCELLED: "Invoice dibatalkan",
  INVOICE_REVISED: "Invoice direvisi",
  PAYMENT_RECORDED: "Pembayaran dicatat",
  ADMIN_VIEWED_INVOICE: "Super admin membaca invoice",
  USER_ROLE_CHANGED: "Platform role diubah",
  ORGANIZATION_STATUS_CHANGED: "Status organisasi diubah",
  PDF_JOB_RETRIED: "Job PDF diulang",
};

/** Label for an action, falling back to the raw enum value if unknown. */
export function auditActionLabel(action: AuditAction | string): string {
  return AUDIT_ACTION_LABELS[action as AuditAction] ?? action;
}
