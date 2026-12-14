"use client";
/** Plusje om een poort aan een server te hangen (alleen volledige admins): een vrije poort van de node, of een nieuwe. */
import type { Allocation } from "@panel/api";
import { Plus, RotateCw } from "lucide-react";
import { useState, type FormEvent } from "react";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { AdminError, Field } from "@/app/_components/admin/nodes";
import { Button } from "@/app/_components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/app/_components/ui/dialog";
import { Input } from "@/app/_components/ui/input";
import { Select } from "@/app/_components/ui/select";
import { Skeleton } from "@/app/_components/ui/skeleton";
import { Spinner } from "@/app/_components/ui/spinner";
import { isRunning } from "@/app/_lib/format";
import { useT } from "@/app/_lib/i18n";

type Target = { uuid: string; name: string };

export function AddPortButton({ server, compact = false, className }: { server: Target; /** Alleen het plusje (in een rij of op een kaart). */ compact?: boolean; className?: string }) {
  const t = useT().adminServer;
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {compact ? (
          <Button variant="ghost" size="icon" className={cn("size-8 shrink-0 text-muted-foreground hover:text-foreground", className)} title={t.portsAdd} aria-label={t.portsAddFor(server.name)} data-testid="add-port">
            <Plus />
          </Button>
        ) : (
          <Button size="sm" className={className} data-testid="add-port">
            <Plus /> {t.portsAdd}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent data-testid="add-port-dialog">
        <DialogTitle className="pr-8 text-lg font-semibold">{t.portsAddTitle}</DialogTitle>
        <DialogDescription className="mt-1 text-sm text-muted-foreground">{t.portsAddText(server.name)}</DialogDescription>
        <AddPortForm server={server} onClose={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function AddPortForm({ server, onClose }: { server: Target; onClose: () => void }) {
  const t = useT();
  const a = t.adminServer;
  const utils = trpc.useUtils();
  const detail = trpc.servers.get.useQuery({ uuid: server.uuid }, { retry: false });
  const nodeId = detail.data?.node.id;
  const list = trpc.admin.allocations.list.useQuery({ nodeId: nodeId ?? 0 }, { enabled: nodeId !== undefined });
  const free = (list.data ?? []).filter((x) => x.serverUuid === null);
  const [mode, setMode] = useState<"existing" | "new" | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [port, setPort] = useState("");
  const [protocol, setProtocol] = useState<Allocation["protocol"]>("both");
  // Zonder vrije poorten meteen het formulier voor een nieuwe.
  const current = mode ?? (list.data && free.length === 0 ? "new" : "existing");
  const add = trpc.admin.servers.addPort.useMutation({
    onSuccess: () =>
      Promise.all([utils.servers.get.invalidate({ uuid: server.uuid }), utils.servers.list.invalidate(), utils.admin.servers.list.invalidate(), utils.admin.allocations.list.invalidate({ nodeId })]),
  });
  const power = trpc.servers.power.useMutation({ onSettled: () => void utils.servers.get.invalidate({ uuid: server.uuid }) });
  const portNr = /^\d{1,5}$/.test(port.trim()) ? Number(port) : NaN;
  const portOk = portNr >= 1 && portNr <= 65535;
  const selected = free.find((x) => x.id === picked) ?? free[0];
  const ready = current === "existing" ? !!selected : portOk;
  const error = detail.error ?? list.error ?? add.error;

  if (add.data)
    return (
      <div className="mt-4 space-y-4">
        <p className="rounded-lg border border-success/30 bg-success/10 px-3 py-2.5 text-sm text-success" role="status" data-testid="add-port-done">
          {power.isSuccess ? a.portsRestarting : a.portsAdded(add.data.port)}
        </p>
        {power.error && <AdminError error={power.error} />}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t.common.close}
          </Button>
          {detail.data && isRunning(detail.data.status) && !power.isSuccess && (
            <Button onClick={() => power.mutate({ uuid: server.uuid, action: "restart" })} disabled={power.isPending}>
              {power.isPending ? <Spinner /> : <RotateCw />} {a.portsRestart}
            </Button>
          )}
        </div>
      </div>
    );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    // De knop staat ook op kaarten binnen een dialoog-portal: laat het formulier niet verder bubbelen.
    e.stopPropagation();
    if (!ready || add.isPending) return;
    add.mutate(current === "existing" ? { uuid: server.uuid, allocationId: selected!.id } : { uuid: server.uuid, port: portNr, protocol });
  };
  return (
    <form onSubmit={submit} className="mt-4 space-y-4">
      <div role="group" aria-label={a.portsAddTitle} className="grid grid-cols-2 rounded-lg border border-border bg-muted/60 p-0.5">
        {(["existing", "new"] as const).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={current === m}
            onClick={() => (setMode(m), add.reset())}
            className={cn("min-h-10 rounded-md px-3 text-sm font-medium transition-colors sm:min-h-8", current === m ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
            data-testid={`add-port-${m}`}
          >
            {m === "existing" ? a.portsExisting : a.portsNew}
          </button>
        ))}
      </div>
      {!list.data && !error ? (
        <Skeleton className="h-16" />
      ) : current === "existing" ? (
        free.length === 0 ? (
          <p className="text-sm text-muted-foreground">{a.portsNoFree}</p>
        ) : (
          <Field id="add-port-pick" label={a.portsPick}>
            <Select id="add-port-pick" value={selected?.id ?? ""} onChange={(e) => setPicked(Number(e.target.value))}>
              {free.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.ip}:{x.port} ({t.ports[x.protocol]})
                </option>
              ))}
            </Select>
          </Field>
        )
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="add-port-number" label={a.portsNumber}>
            <Input id="add-port-number" inputMode="numeric" autoComplete="off" autoFocus placeholder="8123" value={port} aria-invalid={!!port && !portOk} onChange={(e) => (setPort(e.target.value), add.reset())} />
          </Field>
          <Field id="add-port-protocol" label={a.portsProtocol}>
            <Select id="add-port-protocol" value={protocol} onChange={(e) => setProtocol(e.target.value as Allocation["protocol"])}>
              {(["both", "tcp", "udp"] as const).map((p) => (
                <option key={p} value={p}>
                  {t.ports[p]}
                </option>
              ))}
            </Select>
          </Field>
          <p className={cn("text-xs sm:col-span-2", port && !portOk ? "text-destructive" : "text-muted-foreground")}>
            {port && !portOk ? a.portsNumberInvalid : a.portsNumberHint(detail.data?.allocations.find((x) => x.primary)?.ip ?? detail.data?.node.name ?? "")}
          </p>
        </div>
      )}
      {error && <AdminError error={error} />}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>
          {t.common.cancel}
        </Button>
        <Button type="submit" disabled={!ready || add.isPending} data-testid="add-port-submit">
          {add.isPending ? <Spinner /> : <Plus />} {a.portsAdd}
        </Button>
      </div>
    </form>
  );
}
