// src/components/layout/nav-config.ts
// Sidebar navigation source of truth. Every entry points at a real route —
// features that do not exist yet are deliberately absent here (no placeholder
// links, per non-negotiables). `requires` marks entries the shell hides for
// roles without that permission (feature 08: permission-aware menu — the
// server layout resolves the booleans from the CENTRAL matrix in
// modules/permissions, never by comparing role strings here).

import {
  CreditCardIcon,
  FileTextIcon,
  FolderKanbanIcon,
  LandmarkIcon,
  LayoutDashboardIcon,
  ReceiptTextIcon,
  SignatureIcon,
  UsersIcon,
  UsersRoundIcon,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

export interface NavVisibility {
  payments: boolean;
  customers: boolean;
  projects: boolean;
  /** Feature 10: VIEWER sees the masked lists, STAFF+ manages them. */
  bankAccounts: boolean;
  signers: boolean;
  /** Change 13b: internal user management (OWNER/ADMIN). */
  users: boolean;
}

export interface NavLink {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Hidden when this flag is false (no active workspace → all gated). */
  requires?: keyof NavVisibility;
}

export interface NavGroup {
  title: string;
  links: NavLink[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    title: "Ruang kerja",
    links: [
      { href: "/dashboard", label: "Dashboard", icon: LayoutDashboardIcon },
      { href: "/invoices", label: "Invoice", icon: ReceiptTextIcon },
      { href: "/payments", label: "Pembayaran", icon: CreditCardIcon, requires: "payments" },
      { href: "/customers", label: "Customer", icon: UsersRoundIcon, requires: "customers" },
      { href: "/projects", label: "Project / PO", icon: FolderKanbanIcon, requires: "projects" },
      { href: "/profiles", label: "Profil Invoice", icon: FileTextIcon },
      // Feature 10 — these routes exist now (feature 08 deliberately deferred
      // the links: no placeholder hrefs before the feature ships).
      { href: "/bank-accounts", label: "Rekening Bank", icon: LandmarkIcon, requires: "bankAccounts" },
      { href: "/signers", label: "Penanda Tangan", icon: SignatureIcon, requires: "signers" },
      { href: "/users", label: "Pengguna", icon: UsersIcon, requires: "users" },
    ],
  },
];

/** Links of a group the current session may see. */
export function visibleLinks(
  links: NavLink[],
  visibility: NavVisibility,
): NavLink[] {
  return links.filter((link) => !link.requires || visibility[link.requires]);
}

