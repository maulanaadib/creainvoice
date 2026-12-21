import type { Metadata } from "next";
import Link from "next/link";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = {
  title: "Akses Ditolak — creainvoice",
};

export default function UnauthorizedPage() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Akses ditolak</CardTitle>
        <CardDescription>403 — Anda tidak memiliki izin untuk membuka halaman ini.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          Halaman Pengguna hanya dapat dibuka oleh pemilik atau administrator
          organisasi. Jika Anda merasa ini keliru, hubungi administrator Anda.
        </p>
        <Button render={<Link href="/dashboard">Kembali ke dashboard</Link>} variant="outline" />
      </CardContent>
    </Card>
  );
}
