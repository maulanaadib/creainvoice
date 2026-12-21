import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import type { NavVisibility } from "@/components/layout/nav-config";
import { can } from "@/modules/permissions/service";
import { getWorkspaceOverview, resolveActiveOrgScope } from "@/modules/organizations/service";
import { getSession } from "@/server/session";

export const metadata: Metadata = {
  title: "Dashboard — creainvoice",
};

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  // Change 13b (single-company): no setup-wizard gate and no workspace
  // picker — the active organization is resolved implicitly (session value
  // or the user's own membership) and the dashboard opens directly.
  const overview = await getWorkspaceOverview(session);
  const scope = await resolveActiveOrgScope(session);

  // Permission-aware menu (feature 08): flags come from the central matrix;
  // no active workspace → gated entries stay hidden (fail closed).
  const navVisibility: NavVisibility = {
    payments: scope ? can("payment.view", scope) : false,
    customers: scope ? can("customer.view", scope) : false,
    projects: scope ? can("project.view", scope) : false,
    bankAccounts: scope ? can("bankAccount.view", scope) : false,
    signers: scope ? can("signer.view", scope) : false,
    users: scope ? can("org.member.update", scope) : false,
  };

  return (
    <AppShell
      user={{
        name: session.user.name,
        username: session.user.username ?? null,
        email: session.user.email,
      }}
      organizationName={overview.organizationName}
      navVisibility={navVisibility}
    >
      {children}
    </AppShell>
  );
}
