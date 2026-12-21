// src/app/(dashboard)/users/page.tsx
// Change 13b — internal user management inside the dashboard (single-company):
// the super-admin panel is gone, so an OWNER/ADMIN manages the instance's
// accounts from here: list, create an account (temporary password, forced
// change on first login), deactivate/reactivate. Authorization runs in the
// service/action layer; this page only hides controls the caller may not use.

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { CreateUserDialog } from "@/components/forms/create-user-dialog";
import { UserStatusToggleButton } from "@/components/users/user-status-toggle-button";
import { can } from "@/modules/permissions/service";
import { listUsers } from "@/modules/auth/service";
import { resolveActiveOrgScope } from "@/modules/organizations/service";
import { getSession } from "@/server/session";

export const metadata: Metadata = {
  title: "Pengguna — creainvoice",
};

export const dynamic = "force-dynamic";

const USERS_PAGE_SIZE = 20;

const DATE_FORMAT = new Intl.DateTimeFormat("id-ID", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  timeZone: "Asia/Jakarta",
});

export default async function UsersPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  const scope = await resolveActiveOrgScope(session);
  const mayManage = scope ? can("org.member.update", scope) : false;
  const result = await listUsers({ page: 1, pageSize: USERS_PAGE_SIZE });

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">Pengguna</h1>
          <p className="text-sm text-muted-foreground">
            Akun internal yang dapat masuk ke aplikasi ini. Akun baru langsung menjadi anggota
            organisasi dan wajib mengganti kata sandi sementara saat pertama kali masuk.
          </p>
        </div>
        {mayManage ? <CreateUserDialog /> : null}
      </div>

      {!mayManage ? (
        <Card>
          <CardHeader>
            <CardTitle>Akses baca saja</CardTitle>
            <CardDescription>
              Hanya OWNER atau ADMIN yang dapat membuat dan menonaktifkan pengguna.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : null}

      {result.rows.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Belum ada pengguna</CardTitle>
            <CardDescription>Tambahkan akun pertama untuk organisasi ini.</CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <Card>
          <CardContent className="pt-6">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Pengguna</TableHead>
                  <TableHead>Peran</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Dibuat</TableHead>
                  <TableHead className="text-right">Aksi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.rows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell>
                      <div className="font-medium">{row.name ?? row.username ?? row.email}</div>
                      <div className="text-xs text-muted-foreground">
                        {row.username} · {row.email}
                      </div>
                    </TableCell>
                    <TableCell>{row.role ?? "—"}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {row.status === "ACTIVE" ? (
                          <Badge variant="secondary">Aktif</Badge>
                        ) : (
                          <Badge variant="outline">Nonaktif</Badge>
                        )}
                        {row.mustChangePassword ? (
                          <Badge variant="outline">Wajib ganti sandi</Badge>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {DATE_FORMAT.format(new Date(row.createdAt))}
                    </TableCell>
                    <TableCell className="text-right">
                      {mayManage && row.id !== session.user.id ? (
                        <UserStatusToggleButton
                          userId={row.id}
                          status={row.status}
                          username={row.username ?? row.email}
                        />
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="mt-4 text-xs text-muted-foreground">
              {result.total} pengguna · halaman {result.page} dari {result.totalPages}
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
