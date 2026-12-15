"use client";
/**
 * Submenu's van Beheer > Servers > <server>. Enige bron voor de zijbalk (desktop), de lade en tabbalk (mobiel), de groep
 * "Admin" op de gewone serverpagina en de routes /admin/servers/<uuid>/<onderdeel>.
 */
import { BellRing, Cpu, FileCode2, Moon, Network, SlidersHorizontal, TriangleAlert, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import type { ServerDetail } from "@panel/api";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import type { NavGroup, NavItem } from "@/app/_components/nav-items";
import type { ServerNav } from "@/app/_components/server/server-tabs";
import { useT } from "@/app/_lib/i18n";

export const ADMIN_SERVER_SECTIONS = ["general", "resources", "network", "software", "sleep", "notifications", "danger"] as const;
export type AdminServerSection = (typeof ADMIN_SERVER_SECTIONS)[number];

const ICON: Record<AdminServerSection, LucideIcon> = { general: SlidersHorizontal, resources: Cpu, network: Network, software: FileCode2, sleep: Moon, notifications: BellRing, danger: TriangleAlert };
const GROUPS = [
  { id: "server", sections: ["general", "resources", "network"] },
  { id: "config", sections: ["software", "sleep", "notifications", "danger"] },
] as const satisfies readonly { id: string; sections: readonly AdminServerSection[] }[];

export const isAdminServerSection = (x: string): x is AdminServerSection => (ADMIN_SERVER_SECTIONS as readonly string[]).includes(x);

/** Algemeen staat op /admin/servers/<uuid> zelf (bestaande links blijven werken), de rest eronder. */
export const adminServerHref = (uuid: string, section: AdminServerSection) => `/admin/servers/${uuid}${section === "general" ? "" : `/${section}`}`;

/** De slaapstand alleen bij templates die hem ondersteunen. */
export const adminServerSections = (server: Pick<ServerDetail, "sleep">): AdminServerSection[] => ADMIN_SERVER_SECTIONS.filter((x) => x !== "sleep" || server.sleep.supported);

/** De uuid als het pad een beheerpagina van één server is, anders null (ook bij /admin/servers en /admin/servers/new). */
export function adminServerUuidFromPath(pathname: string): string | null {
  const m = /^\/admin\/servers\/([^/]+)(?:\/|$)/.exec(pathname);
  return m?.[1] && m[1] !== "new" ? m[1] : null;
}

const trimSlash = (p: string) => (p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p);

function useItems(pathname: string) {
  const labels = useT().adminServer.sections;
  return (server: ServerDetail, sections: readonly AdminServerSection[]): NavItem[] => {
    const shown = adminServerSections(server);
    return sections
      .filter((x) => shown.includes(x))
      .map((x) => {
        const href = adminServerHref(server.uuid, x);
        const on = trimSlash(pathname) === href;
        return { id: `admin-server-${x}`, tour: `admin-server-${x}`, href, label: labels[x], icon: ICON[x], active: on, current: on };
      });
  };
}

/** Zijbalk binnen Beheer > Servers > <server>; null op andere pagina's of als de server niet te laden is. */
export function useAdminServerNav(pathname: string): ServerNav | null {
  const uuid = adminServerUuidFromPath(pathname);
  const query = trpc.servers.get.useQuery({ uuid: uuid ?? "" }, { enabled: !!uuid, retry: false, staleTime: 10_000 });
  const titles = useT().adminServer.navGroups;
  const items = useItems(pathname);
  if (!uuid || query.error) return null;
  const server = query.data;
  const groups: NavGroup[] = server ? GROUPS.map((g) => ({ id: `admin-server-${g.id}`, title: titles[g.id], items: items(server, g.sections) })) : [];
  return { uuid, server, groups };
}

/** Groep "Admin" onder aan de zijbalk van een gewone serverpagina: dezelfde onderdelen, rechtstreeks. */
export function useServerAdminGroup(server: ServerDetail | undefined, enabled: boolean): NavGroup | null {
  const title = useT().adminServer.navGroups.admin;
  const items = useItems("");
  return enabled && server ? { id: "server-admin", title, items: items(server, ADMIN_SERVER_SECTIONS) } : null;
}

/** Tabbalk voor smalle schermen; vanaf md staan de onderdelen in de zijbalk. */
export function AdminServerTabs({ server }: { server: ServerDetail }) {
  const pathname = usePathname() ?? "";
  const t = useT().adminServer;
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    nav.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView?.({ inline: "center", block: "nearest" });
  }, [pathname]);
  return (
    <nav ref={nav} aria-label={t.sectionsLabel} className="scrollbar-none -mx-4 flex snap-x gap-1 overflow-x-auto border-b border-admin/30 px-4 sm:mx-0 sm:px-0 md:hidden" data-testid="admin-server-tabs">
      {useItems(pathname)(server, ADMIN_SERVER_SECTIONS).map((x) => (
        <Link
          key={x.id}
          href={x.href}
          aria-current={x.current ? "page" : undefined}
          data-tour={x.tour}
          className={cn(
            "-mb-px inline-flex min-h-11 snap-start items-center gap-2 whitespace-nowrap border-b-2 px-3.5 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4",
            x.active ? "border-admin text-foreground [&_svg]:text-admin" : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          <x.icon aria-hidden /> {x.label}
        </Link>
      ))}
    </nav>
  );
}
