"use client";
/** Admin: een gebruiker zoeken en kiezen op naam of Discord-ID (in plaats van een numeriek id intypen). */
import { Search, UserRound } from "lucide-react";
import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { Input } from "@/app/_components/ui/input";
import { Label } from "@/app/_components/ui/label";
import { useT } from "@/app/_lib/i18n";

export interface PickedUser {
  id: number;
  name: string;
}

export function UserPicker({ value, onChange, label, idBase = "user-picker" }: { value: PickedUser | null; onChange: (u: PickedUser | null) => void; label: string; idBase?: string }) {
  const t = useT().userPicker;
  const [search, setSearch] = useState("");
  const users = trpc.admin.users.list.useQuery({ limit: 20, search: search.trim() || undefined }, { placeholderData: (prev) => prev });
  return (
    <div className="space-y-1.5" data-testid={idBase}>
      <Label htmlFor={`${idBase}-search`}>{label}</Label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input id={`${idBase}-search`} type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t.placeholder} className="pl-9" autoComplete="off" />
      </div>
      <ul className="max-h-52 space-y-1 overflow-y-auto" aria-label={label}>
        {(users.data?.items ?? []).map((u) => {
          const on = value?.id === u.id;
          const name = u.name ?? `#${u.id}`;
          return (
            <li key={u.id}>
              <button
                type="button"
                onClick={() => onChange(on ? null : { id: u.id, name })}
                className={cn("flex w-full items-center gap-3 rounded-lg px-3 py-1.5 text-left text-sm transition-colors", on ? "bg-primary/12 ring-1 ring-primary/30" : "hover:bg-muted")}
                aria-pressed={on}
                data-testid="user-option"
              >
                <span className={cn("grid size-6 shrink-0 place-items-center rounded-full", on ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>
                  <UserRound className="size-3.5" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{name}</span>
                  <span className="block truncate font-mono text-xs text-muted-foreground">{u.discordId}</span>
                </span>
              </button>
            </li>
          );
        })}
        {users.data && users.data.items.length === 0 && <li className="px-3 py-1.5 text-sm text-muted-foreground">{t.none}</li>}
      </ul>
    </div>
  );
}
