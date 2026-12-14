"use client";
import { trpc } from "@/lib/trpc";

/** Admin met 2FA aan en in deze sessie geverifieerd: alleen die mag iets onder `admin.*` (de API controleert dat zelf ook). */
export function useFullAdmin(): boolean {
  const me = trpc.auth.me.useQuery(undefined, { staleTime: 30_000 }).data;
  return !!(me?.isAdmin && me.totpEnabled && me.totpVerified);
}
