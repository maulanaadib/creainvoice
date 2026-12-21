// Unit tests: sidebar source of truth (src/components/layout/nav-config.ts).
// Contracts: (1) every href resolves to a REAL page — the non-negotiable "no
// placeholder links" rule, checked against the App Router tree — and (2)
// permission-gated entries are revealed only by their visibility flag.
// Change 13b: the admin-only platform group is gone; single-company sidebar.

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  NAV_GROUPS,
  visibleLinks,
  type NavVisibility,
} from "@/components/layout/nav-config";

const ALL_VISIBLE: NavVisibility = {
  payments: true,
  customers: true,
  projects: true,
  bankAccounts: true,
  signers: true,
  users: true,
};
const NONE_VISIBLE: NavVisibility = {
  payments: false,
  customers: false,
  projects: false,
  bankAccounts: false,
  signers: false,
  users: false,
};

/**
 * Every route URL declared by the App Router tree. Route groups
 * (`(dashboard)`) are URL-neutral and stripped, `api/*` is not a page.
 */
function collectRoutePaths(dir: string, segments: string[] = []): Set<string> {
  const routes = new Set<string>();
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return routes;
  }
  if (entries.some((entry) => entry.isFile() && entry.name === "page.tsx")) {
    routes.add("/" + segments.filter((part) => !part.startsWith("(")).join("/"));
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === "api") continue;
    for (const route of collectRoutePaths(join(dir, entry.name), [...segments, entry.name])) {
      routes.add(route);
    }
  }
  return routes;
}

const ROUTES = collectRoutePaths(join(process.cwd(), "src", "app"));

describe("nav targets", () => {
  it("found the route tree to check against", () => {
    // Guards the check itself: an empty set would make every href "missing".
    expect(ROUTES.has("/dashboard")).toBe(true);
    expect(ROUTES.has("/users")).toBe(true);
  });

  it("every sidebar link points at a real route", () => {
    for (const group of NAV_GROUPS) {
      for (const link of group.links) {
        expect({ href: link.href, exists: ROUTES.has(link.href) }).toEqual({
          href: link.href,
          exists: true,
        });
        expect(link.label.length).toBeGreaterThan(0);
        expect(link.icon).toBeDefined();
      }
    }
  });

  it("has no link to removed platform-admin or onboarding routes", () => {
    const hrefs = NAV_GROUPS.flatMap((group) => group.links.map((link) => link.href));
    expect(hrefs.some((href) => href.startsWith("/admin"))).toBe(false);
    expect(hrefs.some((href) => href.startsWith("/onboarding"))).toBe(false);
    expect(ROUTES.has("/admin")).toBe(false);
    expect(ROUTES.has("/onboarding")).toBe(false);
  });
});

describe("visibleLinks", () => {
  it("shows unconditionally-linked entries regardless of visibility", () => {
    const hrefs = visibleLinks(NAV_GROUPS[0]!.links, NONE_VISIBLE).map((link) => link.href);
    expect(hrefs).toContain("/dashboard");
    expect(hrefs).toContain("/invoices");
    expect(hrefs).toContain("/profiles");
    // Gated entries are hidden with the flags off.
    expect(hrefs).not.toContain("/payments");
    expect(hrefs).not.toContain("/customers");
    expect(hrefs).not.toContain("/projects");
    expect(hrefs).not.toContain("/bank-accounts");
    expect(hrefs).not.toContain("/signers");
    expect(hrefs).not.toContain("/users");
  });

  it("reveals each gated entry only when its flag turns on", () => {
    expect(visibleLinks(NAV_GROUPS[0]!.links, ALL_VISIBLE).map((link) => link.href)).toEqual(
      expect.arrayContaining([
        "/payments",
        "/customers",
        "/projects",
        "/bank-accounts",
        "/signers",
        "/users",
      ]),
    );
    const onlyPayments: NavVisibility = {
      payments: true,
      customers: false,
      projects: false,
      bankAccounts: false,
      signers: false,
      users: false,
    };
    const hrefs = visibleLinks(NAV_GROUPS[0]!.links, onlyPayments).map((link) => link.href);
    expect(hrefs).toContain("/payments");
    expect(hrefs).not.toContain("/customers");
    expect(hrefs).not.toContain("/projects");
    expect(hrefs).not.toContain("/bank-accounts");
    expect(hrefs).not.toContain("/signers");
    expect(hrefs).not.toContain("/users");
  });
});
