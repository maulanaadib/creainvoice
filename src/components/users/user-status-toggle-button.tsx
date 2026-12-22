"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  activateInternalUserAction,
  suspendInternalUserAction,
} from "@/modules/auth/user-actions";
import { toast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";

/**
 * Change 13b: activate / deactivate an internal user from Settings → Pengguna.
 * OWNER/ADMIN only (the server action authorizes); deactivation revokes every
 * session and blocks sign-in until reactivated.
 */
export function UserStatusToggleButton({
  userId,
  status,
  username,
}: {
  userId: string;
  status: string;
  username: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const suspended = status === "SUSPENDED";

  function toggle() {
    startTransition(async () => {
      const form = new FormData();
      form.append("userId", userId);
      const result = suspended
        ? await activateInternalUserAction(form)
        : await suspendInternalUserAction(form);
      if (result.ok) {
        toast.add({
          title: suspended ? "Pengguna diaktifkan" : "Pengguna dinonaktifkan",
          description: username,
          type: "success",
        });
        router.refresh();
      } else {
        toast.add({ title: "Gagal mengubah status pengguna", description: result.error.message, type: "error" });
      }
    });
  }

  return (
    <Button
      variant={suspended ? "outline" : "destructive"}
      size="sm"
      onClick={toggle}
      disabled={pending}
    >
      {pending ? "Menyimpan…" : suspended ? "Aktifkan" : "Nonaktifkan"}
    </Button>
  );
}
