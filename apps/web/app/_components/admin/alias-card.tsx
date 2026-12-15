"use client";
/** Admin, serverpagina (Algemeen): alias van de server, vrije tekst die gebruikers als adres zien (bv. play.example.com). */
import { AtSign } from "lucide-react";
import { useState } from "react";
import type { ServerDetail } from "@panel/api";
import { ServerAlias } from "@panel/api/schemas";
import { trpc } from "@/lib/trpc";
import { Button } from "@/app/_components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/app/_components/ui/card";
import { Input } from "@/app/_components/ui/input";
import { Label } from "@/app/_components/ui/label";
import { Spinner } from "@/app/_components/ui/spinner";
import { errorText } from "@/app/_lib/errors";
import { useT } from "@/app/_lib/i18n";

export function AliasCard({ server }: { server: Pick<ServerDetail, "uuid" | "alias" | "primaryAddress"> }) {
  const t = useT().adminServer.alias;
  const common = useT().common;
  const utils = trpc.useUtils();
  const [value, setValue] = useState(server.alias ?? "");
  const save = trpc.admin.servers.setAlias.useMutation({
    onSuccess: () => Promise.all([utils.servers.get.invalidate({ uuid: server.uuid }), utils.servers.list.invalidate(), utils.admin.servers.list.invalidate()]),
  });
  const trimmed = value.trim();
  const invalid = !ServerAlias.safeParse(value).success;
  const unchanged = trimmed === (server.alias ?? "");
  return (
    <Card data-testid="alias-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <AtSign className="size-5 text-muted-foreground" /> {t.title}
        </CardTitle>
        <CardDescription>{t.text}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-wrap items-start gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!invalid) save.mutate({ uuid: server.uuid, alias: trimmed || null });
          }}
        >
          <div className="min-w-56 flex-1 space-y-1">
            <Label htmlFor="server-alias" className="sr-only">
              {t.title}
            </Label>
            <Input id="server-alias" value={value} maxLength={100} placeholder={t.placeholder} onChange={(e) => (setValue(e.target.value), save.reset())} aria-invalid={invalid || undefined} data-testid="alias-input" />
            {invalid && <p className="text-xs text-destructive">{t.invalid}</p>}
            {server.primaryAddress && <p className="text-xs text-muted-foreground">{t.real(server.primaryAddress)}</p>}
            {save.error && <p className="text-sm text-destructive">{errorText(save.error)}</p>}
            {save.isSuccess && (
              <p className="text-sm text-success" role="status">
                {trimmed ? t.saved : t.cleared}
              </p>
            )}
          </div>
          <Button type="submit" disabled={invalid || unchanged || save.isPending} data-testid="alias-save">
            {save.isPending && <Spinner />} {common.save}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
