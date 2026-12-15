/**
 * Stappen van de rondleiding bij het eerste gebruik. Elke stap heeft een `since`: de rondleidingversie waarin hij
 * erbij kwam. De database bewaart per gebruiker en per deel de hoogste versie die hij gezien heeft; bij een nieuwe stap
 * (hogere `since`) verschijnen later alleen de nieuwe stappen.
 *
 * Een stap wijst naar het eerste zichtbare element uit `targets` (CSS-selectors); is er geen, dan staat de uitleg in
 * het midden (bv. op mobiel, waar de zijbalk in de lade zit, of als een groep ingeklapt is).
 */
import type { Permission, ServerType, TourId, TourProgress } from "@panel/api";
import type { Dict } from "@/app/_lib/i18n";

/** Wat de serverrondleiding over de open server weet: soort, rechten en de onderdelen die de gebruiker ziet. */
export interface ServerTourContext {
  type: ServerType;
  hasAddress: boolean;
  permissions: Permission[];
  /** Sleutels uit `serverTabs` (files, backups, users, …). */
  tabs: string[];
}

export interface TourStep {
  id: string;
  since: number;
  targets: string[];
  /** Alleen voor admins (de laatste stap van Panel verwijst naar Beheer). */
  adminOnly?: boolean;
  /** Alleen als dit klopt voor de open server (serverrondleiding); zonder server valt de stap weg. */
  when?: (c: ServerTourContext) => boolean;
  text: (t: Dict["onb"]["tour"], c?: ServerTourContext) => { title: string; body: string };
}

const nav = (href: string) => [`[data-testid="sidebar"] a[href="${href}"]`];
/** Hoofditem in de Beheer-zijbalk (data-tour van de shell). */
const adminNav = (id: string) => [`[data-tour="nav-admin-${id}"]`];
/** Onderdeel van de open server (zijbalk, of de tabbalk op een smal scherm). */
const tab = (key: string) => [`[data-tour="server-tab-${key}"]`];
/** Onderdeel van een server in Beheer (zijbalk, of de tabbalk op een smal scherm). */
const adminSection = (key: string) => [`[data-tour="admin-server-${key}"]`];
const hasTab = (key: string) => (c: ServerTourContext) => c.tabs.includes(key);

export const TOUR_STEPS: Record<TourId, TourStep[]> = {
  user: [
    { id: "welcome", since: 1, targets: [], text: (t) => t.user.welcome },
    { id: "servers", since: 1, targets: nav("/"), text: (t) => t.user.servers },
    { id: "open", since: 1, targets: ['[data-tour="new-server"]', '[data-testid="server-list"] > *:first-child'], text: (t) => t.user.open },
    { id: "console", since: 1, targets: ['[data-tour="server-tab-console"]'], text: (t) => t.user.console },
    { id: "files", since: 1, targets: ['[data-tour="server-tab-files"]'], text: (t) => t.user.files },
    { id: "backups", since: 1, targets: ['[data-tour="server-tab-backups"]'], text: (t) => t.user.backups },
    { id: "api", since: 1, targets: nav("/developers"), text: (t) => t.user.api },
    { id: "account", since: 1, targets: [...nav("/account"), '[data-testid="user-menu"]'], text: (t) => t.user.account },
    { id: "palette", since: 1, targets: ['[data-testid="palette-open"]'], text: (t) => t.user.palette },
    { id: "admin-next", since: 1, targets: ['[data-testid="workspace-admin"]'], adminOnly: true, text: (t) => t.user.adminNext },
  ],
  admin: [
    { id: "welcome", since: 1, targets: ['[data-testid="admin-banner"]'], text: (t) => t.admin.welcome },
    { id: "nodes", since: 1, targets: adminNav("nodes"), text: (t) => t.admin.nodes },
    { id: "templates", since: 1, targets: ['[data-tour="hub-servers-templates"]', ...adminNav("servers")], text: (t) => t.admin.templates },
    { id: "users", since: 1, targets: adminNav("users"), text: (t) => t.admin.users },
    { id: "settings", since: 1, targets: adminNav("settings"), text: (t) => t.admin.settings },
    { id: "backups", since: 1, targets: adminNav("backups"), text: (t) => t.admin.backups },
    { id: "dr", since: 1, targets: ['[data-tour="hub-backups-disaster-recovery"]', ...adminNav("backups")], text: (t) => t.admin.dr },
  ],
  // Op de console van een server, de eerste keer dat iemand een server opent: waar alles staat.
  server: [
    { id: "welcome", since: 1, targets: [], text: (t, c) => (c?.type === "web" ? t.server.welcomeWeb : t.server.welcome) },
    { id: "address", since: 1, targets: ['[data-tour="server-address"]'], when: (c) => c.type === "game" && c.hasAddress, text: (t) => t.server.address },
    { id: "power", since: 1, targets: ['[data-testid="power-bar"]'], when: (c) => c.permissions.includes("power"), text: (t) => t.server.power },
    { id: "console", since: 1, targets: ['[data-testid="console-input"]', '[data-tour="server-console"]'], when: (c) => c.permissions.includes("console.read"), text: (t, c) => (c?.type === "web" ? t.server.logs : t.server.console) },
    { id: "stats", since: 1, targets: ['[data-testid="live-stats"]'], text: (t) => t.server.stats },
    { id: "menu", since: 1, targets: ['[data-testid="server-nav-card"]'], text: (t) => t.server.menu },
    { id: "files", since: 1, targets: tab("files"), when: hasTab("files"), text: (t) => t.server.files },
    { id: "content", since: 1, targets: tab("content"), when: hasTab("content"), text: (t) => t.server.content },
    { id: "domains", since: 1, targets: tab("domains"), when: hasTab("domains"), text: (t) => t.server.domains },
    { id: "databases", since: 1, targets: tab("databases"), when: hasTab("databases"), text: (t) => t.server.databases },
    { id: "backups", since: 1, targets: tab("backups"), when: hasTab("backups"), text: (t) => t.server.backups },
    { id: "users", since: 1, targets: tab("users"), when: hasTab("users"), text: (t) => t.server.users },
    { id: "settings", since: 1, targets: tab("settings"), when: hasTab("settings"), text: (t) => t.server.settings },
    { id: "help", since: 1, targets: ['[data-tour="server-tour"]'], text: (t) => t.server.help },
  ],
  // Op een server in Beheer (alleen volledige admins): wat waar te regelen is.
  "admin-server": [
    { id: "welcome", since: 1, targets: [], text: (t) => t.adminServer.welcome },
    { id: "general", since: 1, targets: adminSection("general"), text: (t) => t.adminServer.general },
    { id: "resources", since: 1, targets: adminSection("resources"), text: (t) => t.adminServer.resources },
    { id: "network", since: 1, targets: adminSection("network"), text: (t) => t.adminServer.network },
    { id: "software", since: 1, targets: adminSection("software"), text: (t) => t.adminServer.software },
    { id: "notifications", since: 1, targets: adminSection("notifications"), text: (t) => t.adminServer.notifications },
    { id: "danger", since: 1, targets: adminSection("danger"), text: (t) => t.adminServer.danger },
    { id: "open", since: 1, targets: ['[data-tour="admin-open-server"]'], text: (t) => t.adminServer.open },
  ],
};

/** Huidige versie van een deel: de hoogste `since`. */
export const tourVersion = (tour: TourId): number => Math.max(...TOUR_STEPS[tour].map((s) => s.since));

/** Stappen die de gebruiker nog niet gezien heeft (alles als `seen` ontbreekt). */
export function pendingSteps(tour: TourId, progress: TourProgress[] | undefined, isAdmin: boolean, all = false, server?: ServerTourContext): TourStep[] {
  const seen = all ? 0 : (progress?.find((p) => p.tour === tour)?.version ?? 0);
  return TOUR_STEPS[tour].filter((s) => s.since > seen && (!s.adminOnly || isAdmin) && (!s.when || (!!server && s.when(server))));
}

/** Een element telt als doel als het in de pagina staat en een zichtbaar vlak heeft. */
export function findTarget(selectors: string[], doc: Document = document): HTMLElement | null {
  for (const sel of selectors) {
    for (const el of Array.from(doc.querySelectorAll<HTMLElement>(sel))) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return el;
    }
  }
  return null;
}

/** Er is een andere dialoog open (Radix-dialoog, commandopalet, alertdialog): dan geen rondleiding starten. */
export function modalOpen(doc: Document = document): boolean {
  return !!doc.querySelector('[role="dialog"]:not([data-tour-card]), [role="alertdialog"], [aria-modal="true"]:not([data-tour-card])');
}

/** Waar de rondleiding nooit verschijnt (ook als hij ooit buiten het AppShell gemount wordt). */
export const isTourBlockedPath = (pathname: string) => /^\/(login|setup|join|verify-email|status|webmail)(\/|$)/.test(pathname);
