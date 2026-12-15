"use client";
import { ArrowLeft, ExternalLink } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { AdminServerTabs } from "@/app/_components/admin/server-sections";
import { QueryError } from "@/app/_components/query-error";
import { StatusBadge } from "@/app/_components/status-badge";
import { Badge } from "@/app/_components/ui/badge";
import { Button } from "@/app/_components/ui/button";
import { Skeleton } from "@/app/_components/ui/skeleton";
import { useDocumentTitle } from "@/app/_hooks/use-document-title";
import { useServer } from "@/app/_hooks/use-server";
import { useT } from "@/app/_lib/i18n";

/** Kop van een server in Beheer; de onderdelen staan als submenu's in de zijbalk (mobiel: tabbalk). */
export default function AdminServerLayout({ children }: { children: ReactNode }) {
  const t = useT();
  const server = useServer();
  useDocumentTitle(server.data ? `${t.adminServer.docTitle} · ${server.data.name}` : t.adminServer.docTitle);
  const s = server.data;
  return (
    <div className="max-w-4xl space-y-6">
      <Link href="/admin/servers" className={`inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground ${server.error ? "" : "md:hidden"}`}>
        <ArrowLeft className="size-4" /> {t.adminServer.back}
      </Link>
      {server.error ? (
        <QueryError error={server.error} title={t.server.notFound} />
      ) : !s ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h1 className="flex flex-wrap items-center gap-3 text-2xl font-semibold tracking-tight">
                {s.name} <StatusBadge status={s.status} lastSeenAt={s.lastSeenAt} />
                {s.suspended && <Badge variant="warning">{t.admin2.list.suspended}</Badge>}
              </h1>
              <p className="text-sm text-muted-foreground">
                <code className="font-mono">{s.shortId}</code> · {s.templateName} · {s.node.name}
              </p>
            </div>
            <Button asChild variant="outline" data-tour="admin-open-server">
              <Link href={`/servers/${s.uuid}`}>
                <ExternalLink /> {t.adminServer.openServer}
              </Link>
            </Button>
          </div>
          <AdminServerTabs server={s} />
          {children}
        </>
      )}
    </div>
  );
}
