"use client";
import { ArrowRightLeft, Database as DbIcon, Download, Network, Eye, EyeOff, ExternalLink, KeyRound, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { Database } from "@panel/api";
import { trpc } from "@/lib/trpc";
import { CopyButton } from "@/app/_components/copy-button";
import { QueryError } from "@/app/_components/query-error";
import { Button } from "@/app/_components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/app/_components/ui/card";
import { Input } from "@/app/_components/ui/input";
import { Label } from "@/app/_components/ui/label";
import { Select } from "@/app/_components/ui/select";
import { Skeleton } from "@/app/_components/ui/skeleton";
import { Spinner } from "@/app/_components/ui/spinner";
import { PMA_DB_RE, usePhpMyAdmin } from "@/app/_hooks/use-phpmyadmin";
import { errorText } from "@/app/_lib/errors";
import { useT } from "@/app/_lib/i18n";

export const DB_NAME_RE = /^[a-zA-Z0-9_]{1,48}$/;

export function DatabaseManager({ uuid }: { uuid: string }) {
  const list = trpc.databases.list.useQuery({ uuid });
  const t = useT();
  return (
    <div className="max-w-4xl space-y-6" data-testid="database-manager">
      <CreateDatabase uuid={uuid} />
      {(list.data?.length ?? 0) > 0 && <PhpMyAdminCard />}
      {list.error ? (
        <QueryError error={list.error} />
      ) : !list.data ? (
        <Skeleton className="h-40 rounded-xl" />
      ) : list.data.length === 0 ? (
        <Card className="grid min-h-32 place-items-center p-6 text-sm text-muted-foreground">{t.databases.empty}</Card>
      ) : (
        list.data.map((d) => <DatabaseCard key={d.id} uuid={uuid} db={d} />)
      )}
    </div>
  );
}

/** Knop "Open in phpMyAdmin": naar de ingebedde phpMyAdmin van het panel (single sign-on). */
function PhpMyAdminCard() {
  const t = useT();
  const pma = usePhpMyAdmin();
  if (!pma.info?.visible) return null;
  return (
    <Card data-testid="phpmyadmin-card">
      <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-6">
        <div className="min-w-0 space-y-1">
          <p className="text-sm text-muted-foreground">{t.phpmyadmin.text}</p>
          {pma.info.hasRemoteDatabases && <p className="text-xs text-warning">{t.phpmyadmin.remote}</p>}
        </div>
        <Button asChild variant="outline" data-testid="open-phpmyadmin">
          <Link href="/databases">
            <DbIcon /> {t.phpmyadmin.open}
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}

function CreateDatabase({ uuid }: { uuid: string }) {
  const utils = trpc.useUtils();
  const t = useT();
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  const hosts = trpc.databases.hosts.useQuery({ uuid }, { staleTime: 60_000 });
  const [hostId, setHostId] = useState<number | null>(null);
  const create = trpc.databases.create.useMutation({
    onSuccess: () => {
      setName("");
      setTouched(false);
      void utils.databases.list.invalidate({ uuid });
    },
  });
  const [imp, setImp] = useState(false);
  const [src, setSrc] = useState({ host: "", port: "", database: "", username: "", password: "" });
  const importFrom = trpc.databases.importFrom.useMutation({
    onSuccess: () => {
      setName("");
      setTouched(false);
      setImp(false);
      setSrc({ host: "", port: "", database: "", username: "", password: "" });
      void utils.databases.list.invalidate({ uuid });
    },
  });
  const srcOk = !!src.host.trim() && /^[A-Za-z0-9_]{1,64}$/.test(src.database.trim()) && !!src.username.trim() && !!src.password;
  const busy = create.isPending || importFrom.isPending;
  const err = DB_NAME_RE.test(name) ? null : t.databases.nameError;
  const srcField = (k: keyof typeof src, label: string, extra?: { type?: string; placeholder?: string; numeric?: boolean }) => (
    <div className="min-w-0 space-y-1">
      <Label htmlFor={`db-src-${k}`}>{label}</Label>
      <Input
        id={`db-src-${k}`}
        type={extra?.type}
        inputMode={extra?.numeric ? "numeric" : undefined}
        placeholder={extra?.placeholder}
        value={src[k]}
        autoComplete="off"
        onChange={(e) => setSrc((cur) => ({ ...cur, [k]: extra?.numeric ? e.target.value.replace(/\D/g, "") : e.target.value }))}
      />
    </div>
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t.databases.createTitle}</CardTitle>
        <CardDescription>{t.databases.createText}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-wrap items-start gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setTouched(true);
            if (err) return;
            const host = hostId && hosts.data?.some((h) => h.id === hostId) ? hostId : null;
            if (!imp) return create.mutate({ uuid, name, hostId: host });
            if (!srcOk) return;
            importFrom.mutate({
              uuid,
              name,
              hostId: host,
              source: { host: src.host.trim(), port: src.port ? Number(src.port) : 3306, database: src.database.trim(), username: src.username.trim(), password: src.password },
            });
          }}
        >
          <div className="min-w-56 flex-1 space-y-1">
            <Label htmlFor="db-name" className="sr-only">
              {t.databases.name}
            </Label>
            <Input id="db-name" placeholder={t.databases.placeholder} value={name} onChange={(e) => setName(e.target.value)} aria-invalid={(touched && !!err) || undefined} />
            {touched && err && <p className="text-xs text-destructive">{err}</p>}
            {create.error && <p className="text-sm text-destructive">{errorText(create.error)}</p>}
            {importFrom.error && <p className="text-sm text-destructive">{errorText(importFrom.error)}</p>}
          </div>
          {hosts.data && hosts.data.length > 1 && (
            <div className="w-full space-y-1 sm:w-56">
              <Label htmlFor="db-host" className="sr-only">
                {t.databases.hostLabel}
              </Label>
              <Select id="db-host" value={hostId ?? hosts.data[0]!.id} onChange={(e) => setHostId(Number(e.target.value))} title={t.databases.hostLabel} data-testid="db-host">
                {hosts.data.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.isDefault ? t.databases.hostDefault(h.name) : h.name}
                  </option>
                ))}
              </Select>
            </div>
          )}
          <Button type="submit" disabled={busy || hosts.data?.length === 0 || (imp && !srcOk)} data-testid="db-create-submit">
            {busy ? <Spinner /> : imp ? <Download /> : <Plus />} {imp ? t.databases.importRun : t.common.create}
          </Button>
          {hosts.data?.length !== 0 && (
            <Button type="button" variant="ghost" size="sm" className="w-full justify-start sm:w-auto" onClick={() => setImp((v) => !v)} disabled={busy} data-testid="db-import-toggle">
              <Download /> {imp ? t.databases.importClose : t.databases.importOpen}
            </Button>
          )}
          {imp && (
            <div className="w-full space-y-3 rounded-lg border border-border p-3" data-testid="db-import">
              <p className="text-sm text-muted-foreground">{t.databases.importText}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                {srcField("host", t.databases.importHost, { placeholder: "db.example.com" })}
                {srcField("port", t.databases.port, { placeholder: "3306", numeric: true })}
                {srcField("database", t.databases.importDatabase, { placeholder: "s1_luckperms" })}
                {srcField("username", t.databases.user)}
                {srcField("password", t.databases.password, { type: "password" })}
              </div>
              {importFrom.isPending && <p className="text-xs text-muted-foreground">{t.databases.importing}</p>}
            </div>
          )}
          {hosts.data?.length === 0 && <p className="w-full text-sm text-muted-foreground" data-testid="db-no-hosts">{t.databases.noHosts}</p>}
        </form>
      </CardContent>
    </Card>
  );
}

function Field({ label, value, secret }: { label: string; value: string; secret?: boolean }) {
  const [show, setShow] = useState(false);
  const t = useT();
  return (
    <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-3 py-2">
      <div className="min-w-0">
        <div className="text-xs text-muted-foreground">{label}</div>
        <code className="block truncate font-mono text-sm">{secret && !show ? "••••••••••••" : value}</code>
      </div>
      <div className="flex shrink-0">
        {secret && (
          <Button variant="ghost" size="icon-sm" className="size-7 text-muted-foreground" aria-label={show ? t.common.hide : t.common.show} onClick={() => setShow((s) => !s)}>
            {show ? <EyeOff /> : <Eye />}
          </Button>
        )}
        <CopyButton value={value} label={t.common.copyX(label)} />
      </div>
    </div>
  );
}

function DatabaseCard({ uuid, db }: { uuid: string; db: Database }) {
  const utils = trpc.useUtils();
  const t = useT();
  const [confirm, setConfirm] = useState<null | "reset" | "delete" | "move">(null);
  const hosts = trpc.databases.hosts.useQuery({ uuid }, { staleTime: 60_000 });
  const targets = (hosts.data ?? []).filter((h) => h.id !== db.hostId);
  const [target, setTarget] = useState<number | null>(null);
  const move = trpc.databases.move.useMutation({
    onSuccess: (next) => {
      setConfirm(null);
      utils.databases.list.setData({ uuid }, (cur) => cur?.map((d) => (d.id === next.id ? next : d)));
      void utils.databases.list.invalidate({ uuid });
    },
  });
  const reset = trpc.databases.resetPassword.useMutation({
    onSuccess: (next) => {
      setConfirm(null);
      utils.databases.list.setData({ uuid }, (cur) => cur?.map((d) => (d.id === next.id ? next : d)));
    },
  });
  const del = trpc.databases.delete.useMutation({ onSuccess: () => void utils.databases.list.invalidate({ uuid }) });
  const share = trpc.databases.setShared.useMutation({
    onSuccess: (next) => utils.databases.list.setData({ uuid }, (cur) => cur?.map((d) => (d.id === next.id ? next : d))),
  });
  const server = trpc.servers.get.useQuery({ uuid }, { staleTime: 60_000 });
  const inNetwork = (server.data?.network.role ?? "none") !== "none";
  const shared = db.sharedFrom;
  const pma = usePhpMyAdmin();
  // Databases op daemon-beheerde hosts (elke node) staan in phpMyAdmin; externe hosts niet.
  const inPma = !!pma.info?.visible && PMA_DB_RE.test(db.name) && (pma.info.hostIds ?? []).includes(db.hostId);
  return (
    <Card data-testid="database-card">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <DbIcon className="size-4 text-muted-foreground" /> {db.name}
          </CardTitle>
          <div className="flex flex-wrap gap-2">
            {inPma && (
              <Button asChild size="sm" variant="outline" data-testid="open-db-phpmyadmin">
                <Link href={`/databases?db=${encodeURIComponent(db.name)}`}>
                  <DbIcon /> {t.phpmyadmin.openDb}
                </Link>
              </Button>
            )}
            {db.adminerUrl && (
              <Button asChild size="sm" variant="outline">
                <a href={db.adminerUrl} target="_blank" rel="noreferrer">
                  <ExternalLink /> Adminer
                </a>
              </Button>
            )}
          </div>
        </div>
        <CardDescription>
          {t.databases.on(db.hostName)}
          {shared && <span data-testid="db-shared-from"> · {t.databases.sharedFrom(shared.name)}</span>}
          {!shared && db.sharedNetwork && <span> · {t.databases.sharedOn}</span>}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label={t.databases.host} value={db.host} />
          <Field label={t.databases.port} value={String(db.port)} />
          <Field label={t.databases.database} value={db.name} />
          <Field label={t.databases.user} value={db.username} />
          <Field label={t.databases.password} value={db.password} secret />
          <Field label={t.databases.url} value={`mysql://${db.username}:${encodeURIComponent(db.password)}@${db.host}:${db.port}/${db.name}`} secret />
        </div>
        {!shared && (
        <div className="flex flex-wrap items-center gap-2">
          {confirm === "reset" ? (
            <>
              <span className="text-sm text-warning">{t.databases.resetWarn}</span>
              <Button size="sm" onClick={() => reset.mutate({ id: db.id })} disabled={reset.isPending}>
                {reset.isPending && <Spinner />} {t.databases.newPassword}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>
                {t.common.cancel}
              </Button>
            </>
          ) : confirm === "move" && targets.length > 0 ? (
            <div className="w-full space-y-2 rounded-lg border border-border p-3" data-testid="db-move-confirm">
              <p className="text-sm text-muted-foreground">{t.databases.moveText}</p>
              <div className="flex flex-wrap items-center gap-2">
                <Select aria-label={t.databases.moveTo} value={target ?? targets[0]!.id} onChange={(e) => setTarget(Number(e.target.value))} className="w-auto" data-testid="db-move-host">
                  {targets.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name}
                    </option>
                  ))}
                </Select>
                <Button size="sm" onClick={() => move.mutate({ id: db.id, hostId: target && targets.some((h) => h.id === target) ? target : targets[0]!.id })} disabled={move.isPending} data-testid="db-move-run">
                  {move.isPending && <Spinner />} {t.databases.move}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirm(null)} disabled={move.isPending}>
                  {t.common.cancel}
                </Button>
              </div>
              {move.isPending && <p className="text-xs text-muted-foreground">{t.databases.moving}</p>}
            </div>
          ) : confirm === "delete" ? (
            <>
              <span className="text-sm text-destructive">{t.databases.deleteWarn}</span>
              <Button size="sm" variant="destructive" onClick={() => del.mutate({ id: db.id })} disabled={del.isPending}>
                {del.isPending && <Spinner />} {t.common.delete}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>
                {t.common.cancel}
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="outline" onClick={() => setConfirm("reset")}>
                <KeyRound /> {t.databases.resetPassword}
              </Button>
              {targets.length > 0 && (
                <Button size="sm" variant="outline" onClick={() => (setTarget(null), setConfirm("move"))} data-testid="db-move">
                  <ArrowRightLeft /> {t.databases.move}
                </Button>
              )}
              {(inNetwork || db.sharedNetwork) && (
                <Button size="sm" variant="outline" onClick={() => share.mutate({ id: db.id, shared: !db.sharedNetwork })} disabled={share.isPending} data-testid="db-share" title={t.databases.shareHint}>
                  {share.isPending ? <Spinner /> : <Network />} {db.sharedNetwork ? t.databases.unshare : t.databases.share}
                </Button>
              )}
              <Button size="sm" variant="outline" className="text-destructive" onClick={() => setConfirm("delete")}>
                <Trash2 /> {t.common.delete}
              </Button>
            </>
          )}
        </div>
        )}
        {[reset.error, del.error, move.error, share.error].filter(Boolean).map((e, i) => (
          <p key={i} className="text-sm text-destructive">
            {errorText(e)}
          </p>
        ))}
      </CardContent>
    </Card>
  );
}
