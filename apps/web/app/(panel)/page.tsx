"use client";
import { Plus, Server, User, Users } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { trpc } from "@/lib/trpc";
import { QuotaMeters } from "@/app/_components/quota/quota-meters";
import { Button } from "@/app/_components/ui/button";
import { PageHeader } from "@/app/_components/page-header";
import { QueryError } from "@/app/_components/query-error";
import { ServerCard } from "@/app/_components/server-card";
import { EmptyState } from "@/app/_components/ui/empty-state";
import { Card } from "@/app/_components/ui/card";
import { Skeleton } from "@/app/_components/ui/skeleton";
import { useDocumentTitle } from "@/app/_hooks/use-document-title";
import { isRunning } from "@/app/_lib/format";
import { useT } from "@/app/_lib/i18n";
import { useLiveInterval } from "@/app/_lib/realtime/provider";
import { canCreateMinecraft } from "@/app/_components/onboarding/wizard-state";

/** Onthouden keuze "alle servers" (per browser). */
const ALL_KEY = "panel.overview.all";

function readAll(): boolean {
  try {
    return localStorage.getItem(ALL_KEY) === "1";
  } catch {
    return false;
  }
}

function saveAll(on: boolean): void {
  try {
    if (on) localStorage.setItem(ALL_KEY, "1");
    else localStorage.removeItem(ALL_KEY);
  } catch {
    // zonder opslag geldt de keuze alleen voor dit bezoek
  }
}

/**
 * Panel-overzicht: je eigen servers en websites (en gedeelde). Een volledige admin (TOTP geverifieerd) kan met een knop
 * naar alle servers van het panel wisselen; beheren gebeurt in Beheer > Servers.
 */
export default function OverviewPage() {
  const t = useT();
  // Status komt live binnen (realtime-kanaal); polling alleen als vangnet of zonder verbinding.
  const listEvery = useLiveInterval(10_000, 60_000);
  const sparkEvery = useLiveInterval(60_000, false);
  const me = trpc.auth.me.useQuery(undefined, { staleTime: 30_000 });
  const fullAdmin = !!(me.data?.isAdmin && me.data.totpEnabled && me.data.totpVerified);
  // Eerst je eigen servers (zo rendert de server ook), daarna de onthouden keuze.
  const [wantAll, setWantAll] = useState(false);
  useEffect(() => setWantAll(readAll()), []);
  const all = fullAdmin && wantAll;
  const toggleAll = () => (setWantAll(!all), saveAll(!all));
  const title = all ? t.overview.allTitle : t.overview.title;
  useDocumentTitle(title);
  const servers = trpc.servers.list.useQuery(all ? { all: true } : undefined, { refetchInterval: listEvery, placeholderData: (prev) => prev });
  const quota = trpc.account.quota.useQuery(undefined, { retry: false });
  const canWizard = !!me.data && !quota.isPending && canCreateMinecraft(me.data, quota.data);
  const list = servers.data ?? [];
  const online = list.filter((s) => s.status === "online").length;
  // Sparklines voor alle draaiende servers in één aanroep (elke minuut ververst, zoals de metingen).
  const runningUuids = list.filter((s) => isRunning(s.status)).map((s) => s.uuid).sort();
  const sparks = trpc.servers.statsSparklines.useQuery({ uuids: runningUuids.slice(0, 200) }, { enabled: runningUuids.length > 0, refetchInterval: sparkEvery, placeholderData: (prev) => prev, retry: false });

  return (
    <>
      <PageHeader
        title={title}
        description={servers.data ? t.overview.summary(list.length, online) : t.overview.fallback}
        actions={
          canWizard || fullAdmin ? (
            <>
              {fullAdmin && (
                <Button variant="outline" onClick={toggleAll} data-testid="toggle-all-servers">
                  {all ? <User /> : <Users />} {all ? t.overview.showMine : t.overview.showAll}
                </Button>
              )}
              {canWizard && (
                <Button asChild data-tour="new-server">
                  <Link href="/servers/new" data-testid="new-server">
                    <Plus /> {t.swz.open}
                  </Link>
                </Button>
              )}
            </>
          ) : undefined
        }
      />
      {quota.data && (
        <Card className="mb-5 p-4 sm:mb-6" data-testid="quota-card">
          <div className="mb-3 text-sm font-medium">{t.quota.title}</div>
          <QuotaMeters overview={quota.data} />
        </Card>
      )}
      {servers.error ? (
        <QueryError error={servers.error} />
      ) : servers.isPending ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-64 rounded-2xl" />
          ))}
        </div>
      ) : list.length === 0 ? (
        <Card data-testid="no-servers">
          <EmptyState icon={Server} title={all ? t.overview.allEmpty : t.overview.emptyTitle}>
            {all ? null : quota.data ? t.quota.emptyHint : t.overview.emptyText}
          </EmptyState>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" data-testid="server-list">
          {list.map((s) => (
            <ServerCard key={s.uuid} server={s} sparkline={sparks.data?.[s.uuid]} showOwner={all} lazyStats={all} />
          ))}
        </div>
      )}
    </>
  );
}
