"use client";
import { NoPermission } from "@/app/_components/server/no-permission";
import { useCanManageUsers } from "@/app/_components/server/server-tabs";
import { SubuserManager } from "@/app/_components/server/subuser-manager";
import { useServer } from "@/app/_hooks/use-server";
import { useT } from "@/app/_lib/i18n";

export default function ServerUsersPage() {
  const server = useServer();
  const t = useT();
  const canManage = useCanManageUsers(server.data);
  if (!server.data) return null;
  if (!canManage) return <NoPermission>{t.subusers.ownerOnly}</NoPermission>;
  return <SubuserManager uuid={server.data.uuid} owner={server.data.isOwner ? null : server.data.owner} />;
}
