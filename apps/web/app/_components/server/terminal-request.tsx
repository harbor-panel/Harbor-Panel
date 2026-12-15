"use client";
import { SquareTerminal } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/app/_components/ui/button";
import { errorText } from "@/app/_lib/errors";
import { formatDate } from "@/app/_lib/format";
import { useT } from "@/app/_lib/i18n";

/** Eigenaar: de terminal bij de beheerders aanvragen (één keer per 24 uur). */
export function RequestTerminal({ uuid, requestedAt }: { uuid: string; requestedAt: Date | null }) {
  const tt = useT().devaccess.terminal;
  const utils = trpc.useUtils();
  const m = trpc.servers.requestTerminal.useMutation({ onSuccess: () => utils.servers.get.invalidate({ uuid }) });
  if (requestedAt) {
    return (
      <p className="text-foreground" data-testid="terminal-requested">
        {tt.requested(formatDate(requestedAt))}
      </p>
    );
  }
  return (
    <div className="space-y-2 pt-1">
      <p>{tt.requestText}</p>
      <Button size="sm" onClick={() => m.mutate({ uuid })} disabled={m.isPending} data-testid="terminal-request">
        <SquareTerminal /> {tt.request}
      </Button>
      {m.error && <p className="text-destructive">{errorText(m.error)}</p>}
    </div>
  );
}
