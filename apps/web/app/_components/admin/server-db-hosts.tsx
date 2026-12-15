"use client";
/** Admin, serverpagina (Netwerk en toegang): welke databasehosts deze server mag gebruiken. */
import { Database } from "lucide-react";
import { useEffect, useState } from "react";
import type { DatabaseHost } from "@panel/api";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { Button } from "@/app/_components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/app/_components/ui/card";
import { Checkbox } from "@/app/_components/ui/checkbox";
import { Skeleton } from "@/app/_components/ui/skeleton";
import { Spinner } from "@/app/_components/ui/spinner";
import { errorText } from "@/app/_lib/errors";
import { useT } from "@/app/_lib/i18n";

/** Een daemon-beheerde MariaDB is alleen bereikbaar vanaf servers op zijn eigen node (zoals de API het afdwingt). */
const reachable = (h: Pick<DatabaseHost, "daemonManaged" | "nodeId">, nodeId: number) => !h.daemonManaged || h.nodeId === nodeId;

export function ServerDatabaseHostsCard({ uuid, nodeId }: { uuid: string; nodeId: number }) {
  const t = useT().adminServer.dbHosts;
  const utils = trpc.useUtils();
  const current = trpc.admin.servers.databaseHosts.useQuery({ uuid });
  const hosts = trpc.admin.databaseHosts.list.useQuery();
  const nodes = trpc.admin.nodes.list.useQuery(undefined, { staleTime: 60_000 });
  const [custom, setCustom] = useState(false);
  const [picked, setPicked] = useState<number[]>([]);
  const [saved, setSaved] = useState(false);
  const save = trpc.admin.servers.setDatabaseHosts.useMutation({
    onSuccess: (d) => {
      utils.admin.servers.databaseHosts.setData({ uuid }, d);
      void utils.databases.hosts.invalidate({ uuid });
      setSaved(true);
    },
  });
  // Formulier volgt de opgeslagen stand (ook na opslaan).
  useEffect(() => {
    if (!current.data) return;
    setCustom(current.data.custom);
    setPicked(current.data.custom ? current.data.hostIds : current.data.automaticHostId ? [current.data.automaticHostId] : []);
  }, [current.data]);

  if (!current.data || !hosts.data) return <Skeleton className="h-40 rounded-xl" />;
  const nodeName = (id: number | null) => nodes.data?.find((n) => n.id === id)?.name ?? (id ? `#${id}` : "");
  const auto = hosts.data.find((h) => h.id === current.data.automaticHostId) ?? null;
  const dirty = custom !== current.data.custom || (custom && [...picked].sort((a, b) => a - b).join() !== current.data.hostIds.join());
  const toggle = (id: number, on: boolean) => (setSaved(false), setPicked((p) => (on ? [...p, id] : p.filter((x) => x !== id))));

  return (
    <Card data-testid="server-db-hosts">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Database className="size-5 text-muted-foreground" /> {t.title}
        </CardTitle>
        <CardDescription>{t.text}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {hosts.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t.none}</p>
        ) : (
          <>
            <div role="radiogroup" aria-label={t.title} className="grid gap-2 sm:grid-cols-2">
              {([false, true] as const).map((c) => (
                <label key={String(c)} className={cn("flex cursor-pointer gap-2.5 rounded-lg border p-3 text-sm transition-colors", custom === c ? "border-primary bg-primary/5" : "border-border hover:bg-accent/40")}>
                  <input type="radio" name={`db-hosts-${uuid}`} className="mt-0.5 accent-primary" checked={custom === c} onChange={() => (setSaved(false), setCustom(c))} data-testid={c ? "db-hosts-custom" : "db-hosts-auto"} />
                  <span>
                    <span className="block font-medium">{c ? t.custom : t.auto}</span>
                    <span className="block text-xs text-muted-foreground">{c ? t.customText : t.autoText(auto?.name ?? null)}</span>
                  </span>
                </label>
              ))}
            </div>
            {custom && (
              <ul className="divide-y divide-border rounded-lg border border-border" data-testid="db-host-list">
                {hosts.data.map((h) => {
                  const ok = reachable(h, nodeId);
                  return (
                    <li key={h.id}>
                      <label className={cn("flex items-center gap-3 px-3 py-2 text-sm", ok ? "cursor-pointer" : "cursor-not-allowed opacity-60")}>
                        <Checkbox checked={picked.includes(h.id)} disabled={!ok} onChange={(e) => toggle(h.id, e.target.checked)} data-testid={`db-host-${h.id}`} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{h.name}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {h.host}:{h.port} · {ok ? (h.nodeId ? t.onNode(nodeName(h.nodeId)) : t.external) : t.otherNode(nodeName(h.nodeId))}
                          </span>
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button size="sm" disabled={!dirty || save.isPending} onClick={() => save.mutate({ uuid, custom, hostIds: custom ? picked : [] })} data-testid="db-hosts-save">
                {save.isPending && <Spinner />} {t.save}
              </Button>
              {saved && !dirty && <span className="text-sm text-muted-foreground">{t.saved}</span>}
            </div>
            {save.error && <p className="text-sm text-destructive">{errorText(save.error)}</p>}
          </>
        )}
      </CardContent>
    </Card>
  );
}
