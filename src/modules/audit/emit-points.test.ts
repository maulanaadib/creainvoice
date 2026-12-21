// src/modules/audit/emit-points.test.ts — feature 11A Check When Done:
// "Semua 22+ AuditAction punya emit point di codebase (grep bukti)".
//
// Change 13b removed the super-admin platform surface. Four enum values were
// emitted ONLY by that panel (ADMIN_VIEWED_INVOICE, USER_ROLE_CHANGED,
// ORGANIZATION_STATUS_CHANGED, PDF_JOB_RETRIED). The values stay in the schema
// (scope limit: no destructive migration — historical audit rows still carry
// them and the label map still resolves them), but they legitimately have no
// emit point anymore. They are listed explicitly below so a NEW action added
// without an emit point still fails this test.
//
// This is the automated grep: for EVERY value of the AuditAction enum the test
// searches the application source (excluding test files) for the quoted action
// literal — the shape every `log()` / `logAudit()` / `writeAudit()` call site
// uses (`action: "LOGIN_SUCCESS"`, `writeAudit(ctx, "CUSTOMER_CREATED", ...)`,
// the PROJECT_CREATED/PROJECT_UPDATED ternary, ...). A future enum value added
// without an emit point fails here; an action mentioned only in tests or in
// the label map (whose keys are unquoted identifiers, so they cannot match)
// never passes by accident.
//
// The viewer half proves feature 09's dropdown/filter contract still covers
// the whole enum: the select is built from Object.values(AuditAction) and
// validated by adminAuditQuerySchema, and every action carries an Indonesian
// label (Record<AuditAction, string> — typecheck already enforces presence).

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { AuditAction } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { AUDIT_ACTION_LABELS } from "@/modules/audit/labels";
import { AuditAction as AuditActionEnum } from "@prisma/client";

const SRC_ROOT = join(process.cwd(), "src");
const ALL_ACTIONS = Object.values(AuditAction);

/** A file counts as an emit point only when it BOTH mentions the action
 * literal AND imports the audit write helper — that is the service-layer
 * `log()` / `logAudit()` call shape. Label maps (`AUDIT_ACTION_LABELS`,
 * `ACTIVITY_LABELS`) and UI comparisons never import the audit module, so
 * they can never satisfy the rule (spec: emit point di service layer, bukan
 * UI — `modules/audit` is a cross-cutting import per architecture-standards). */
const AUDIT_QUOTE = /from "@\/modules\/audit\/service"/;

function filesEmitting(action: string): string[] {
  const needle = `"${action}"`;
  return SOURCE_FILES.filter((file) => {
    const content = readFileSync(file, "utf8");
    return content.includes(needle) && AUDIT_QUOTE.test(content);
  });
}

/** All application source files — tests excluded so a fixture mention
 * can never masquerade as an emit point. */
function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(full, out);
    } else if (
      entry.isFile() &&
      (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) &&
      !entry.name.includes(".test.")
    ) {
      out.push(full);
    }
  }
  return out;
}

const SOURCE_FILES = collectSourceFiles(SRC_ROOT);

/**
 * Actions whose only emit point was the super-admin panel removed in change
 * 13b. The enum value and its label stay (no destructive migration); a NEW
 * enum value is never exempt — it must ship with a service-layer emit point.
 */
const REMOVED_SURFACE_ACTIONS = new Set<string>([
  "ADMIN_VIEWED_INVOICE",
  "USER_ROLE_CHANGED",
  "ORGANIZATION_STATUS_CHANGED",
  "PDF_JOB_RETRIED",
]);

describe("every AuditAction has an emit point (grep evidence)", () => {
  it("collects the application source tree (sanity guard)", () => {
    expect(SOURCE_FILES.length).toBeGreaterThan(30);
  });

  it.each(ALL_ACTIONS.filter((action) => !REMOVED_SURFACE_ACTIONS.has(action)))(
    "%s is emitted from a service-layer module",
    (action) => {
      const hits = filesEmitting(action);
      expect(
        hits.length,
        `no service-layer emit point found for ${action} — add a log()/logAudit() call in the owning module`,
      ).toBeGreaterThan(0);
    },
  );

  it("the four actions of the removed super-admin surface have no emit point", () => {
    // Proof the exemption is a real removal, not a blanket skip: none of them
    // is emitted anywhere, and every other enum value still is.
    for (const action of REMOVED_SURFACE_ACTIONS) {
      expect(Object.values(AuditAction)).toContain(action);
      expect(filesEmitting(action)).toEqual([]);
    }
  });

  it("label maps and UI files are never counted as emit points", () => {
    // The dashboard timeline compares PAYMENT_RECORDED with a quoted literal,
    // but it does not import the audit helper — proof the rule above is strict.
    const uiOnlyFiles = SOURCE_FILES.filter((file) => {
      const content = readFileSync(file, "utf8");
      return (
        content.includes('"PAYMENT_RECORDED"') &&
        !AUDIT_QUOTE.test(content) &&
        file.includes("activity-timeline")
      );
    });
    expect(uiOnlyFiles.length).toBe(1);
    expect(uiOnlyFiles.some((file) => filesEmitting("PAYMENT_RECORDED").includes(file))).toBe(
      false,
    );
  });
});

describe("audit labels cover every action", () => {
  it("every action carries a non-empty Indonesian label", () => {
    for (const action of ALL_ACTIONS) {
      const label = AUDIT_ACTION_LABELS[action];
      expect(typeof label).toBe("string");
      expect(label.length).toBeGreaterThan(0);
      expect(label).not.toBe(action);
    }
  });

  it("every enum value is a valid AuditAction string (label map keys match the enum)", () => {
    expect(Object.keys(AUDIT_ACTION_LABELS).sort()).toEqual([...Object.values(AuditActionEnum)].sort());
  });
});
