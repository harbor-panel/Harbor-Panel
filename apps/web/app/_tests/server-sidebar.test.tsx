// @vitest-environment jsdom
/**
 * Serveronderdelen in de zijbalk: één bron (serverTabs) voor de tabbalk (mobiel) en de zijbalk (desktop), ingedeeld in
 * groepen; op een serverpagina vervangt de servernavigatie de gewone groepen, met een link terug naar alle servers.
 */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Me, Permission } from "@panel/api";
import { ALL_PERMISSIONS } from "@panel/api/schemas";
import ServerUsersPage from "@/app/(panel)/servers/[uuid]/users/page";
import { AppShell, switchServerHref } from "@/app/_components/app-shell";
import { groupServerTabs, SERVER_TAB_GROUPS, serverTabActive, serverTabs, serverUuidFromPath } from "@/app/_components/server/server-tabs";
import { renderWithTrpc, sessionFor } from "./utils";

const nav = vi.hoisted(() => ({ path: "/" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
  usePathname: () => nav.path,
  useParams: () => ({ uuid: nav.path.split("/")[2] }),
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(() => {
  cleanup();
  nav.path = "/";
  localStorage.clear();
});

const SMP = "8f6c1a2e-1b2c-4d3e-9f40-a1b2c3d4e5f6";
/** Van de mock-gebruiker (rol user, id 2). */
const CREATIVE = "3a1d9b7c-5e6f-4a8b-9c0d-112233445566";
const ALL = [...ALL_PERMISSIONS] as Permission[];
const fullGame = { uuid: SMP, type: "game" as const, isOwner: true, permissions: ALL, terminal: { enabled: true }, domainsAllowed: true, network: { role: "proxy" as const }, content: "plugin" as const, bedrock: true, players: true, bluemap: true };
const fullWeb = { uuid: SMP, type: "web" as const, isOwner: true, permissions: ALL, terminal: { enabled: true } };
const grouped = (t: Parameters<typeof serverTabs>[0]) => Object.fromEntries(groupServerTabs(serverTabs(t)).map((g) => [g.group, g.tabs.map((x) => x.key)]));

describe("indeling van de serveronderdelen", () => {
  it("game-server met alles: elk onderdeel in de juiste groep, in vaste volgorde", () => {
    expect(grouped(fullGame)).toEqual({
      manage: ["console", "stats", "players", "activity", "terminal", "map", "uptime"],
      data: ["files", "content", "databases", "backups"],
      network: ["domains", "network", "bedrock"],
      config: ["schedules", "users", "settings"],
    });
    expect(groupServerTabs(serverTabs(fullGame)).map((g) => g.group)).toEqual([...SERVER_TAB_GROUPS]);
  });

  it("website: apps, deploy en staging bij Bestanden & data; geen game-onderdelen", () => {
    const g = grouped(fullWeb);
    expect(g.data).toEqual(["files", "apps", "deploy", "staging", "databases", "backups"]);
    expect(g.network).toEqual(["domains"]);
    expect(g.manage).not.toContain("players");
    expect(g.manage).not.toContain("map");
  });

  it("zelfde zichtbaarheid als de tabs: lege groepen vallen weg, niets gaat verloren", () => {
    const sub = { uuid: SMP, type: "game" as const, isOwner: false, permissions: ["console.read"] as Permission[] };
    expect(grouped(sub)).toEqual({ manage: ["console", "stats", "uptime"], config: ["settings"] });
    for (const t of [fullGame, fullWeb, sub]) expect(groupServerTabs(serverTabs(t)).flatMap((g) => g.tabs).length).toBe(serverTabs(t).length);
  });

  it("actief onderdeel en uuid uit het pad", () => {
    const tabs = serverTabs(fullGame);
    const console = tabs.find((t) => t.key === "console")!;
    const files = tabs.find((t) => t.key === "files")!;
    expect(serverTabActive(console, `/servers/${SMP}`)).toBe(true);
    expect(serverTabActive(console, `/servers/${SMP}/`)).toBe(true);
    expect(serverTabActive(console, `/servers/${SMP}/files`)).toBe(false);
    expect(serverTabActive(files, `/servers/${SMP}/files/edit`)).toBe(true);
    expect(serverTabActive(files, `/servers/${SMP}/filesx`)).toBe(false);
    expect(serverUuidFromPath(`/servers/${SMP}/backups`)).toBe(SMP);
    expect(serverUuidFromPath(`/servers/${SMP}`)).toBe(SMP);
    expect(serverUuidFromPath("/servers/new")).toBeNull();
    expect(serverUuidFromPath("/servers")).toBeNull();
    expect(serverUuidFromPath("/account")).toBeNull();
  });
});

describe("zijbalk op een serverpagina", () => {
  const me = { user: { id: 1, discordId: "100000000000000001", name: "sanne", avatarUrl: null }, isAdmin: false, isOwner: false, totpEnabled: false, totpVerified: false } as unknown as Me;
  const shell = (path: string) => {
    nav.path = path;
    localStorage.setItem("panel.sidebar.collapsed", "0");
    return renderWithTrpc(<AppShell me={me}>inhoud</AppShell>, { session: sessionFor("user"), locale: "en" });
  };

  it("toont server, terug-link en de onderdelen in groepen; actieve pagina gemarkeerd", async () => {
    shell(`/servers/${CREATIVE}/files`);
    const sb = screen.getByTestId("sidebar");
    const navEl = within(sb).getByRole("navigation", { name: "Server sections" });
    expect(await within(within(sb).getByTestId("server-nav")).findByText("Creative")).toBeTruthy();
    expect(within(sb).getByRole("link", { name: "All servers" }).getAttribute("href")).toBe("/");
    const files = await within(navEl).findByRole("link", { name: "Files" });
    expect(files.getAttribute("aria-current")).toBe("page");
    expect(files.getAttribute("data-tour")).toBe("server-tab-files");
    expect(within(navEl).getByRole("link", { name: "Console" }).getAttribute("aria-current")).toBeNull();
    expect(within(navEl).getByRole("link", { name: "Settings" }).getAttribute("href")).toBe(`/servers/${CREATIVE}/settings`);
    const titles = within(navEl).getAllByTestId("nav-group-toggle").map((b) => b.textContent);
    expect(titles).toEqual(expect.arrayContaining(["Manage", "Files & data", "Configuration"]));
    // de gewone groepen (Account, API) staan er niet tussen
    expect(within(sb).queryByRole("link", { name: "API" })).toBeNull();
  });

  it("kruimelpad noemt de server en het onderdeel; met het servermenu wissel je naar een andere server", async () => {
    nav.path = `/servers/${SMP}/files`;
    localStorage.setItem("panel.sidebar.collapsed", "0");
    renderWithTrpc(<AppShell me={me}>inhoud</AppShell>, { session: sessionFor("admin"), locale: "en" });
    await within(await screen.findByTestId("server-nav")).findByText("SMP");
    const crumbs = within(screen.getByTestId("breadcrumbs"));
    await waitFor(() => expect(crumbs.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["My servers", "SMP", "Files"]));
    expect(crumbs.getByRole("link", { name: "SMP" }).getAttribute("href")).toBe(`/servers/${SMP}`);
    fireEvent.keyDown(screen.getByTestId("server-nav-card"), { key: "Enter" });
    const others = await screen.findAllByTestId("switch-server");
    expect(others.some((x) => x.getAttribute("href")!.startsWith(`/servers/${SMP}`))).toBe(false);
  });

  it("wisselen houdt het onderdeel vast als de andere server dat ook heeft", () => {
    const cur = { uuid: SMP, type: "game" as const };
    const own = { uuid: CREATIVE, type: "game" as const, isOwner: true };
    expect(switchServerHref(`/servers/${SMP}/files`, cur, own, false)).toBe(`/servers/${CREATIVE}/files`);
    expect(switchServerHref(`/servers/${SMP}/map`, cur, own, false)).toBe(`/servers/${CREATIVE}`);
    expect(switchServerHref(`/servers/${SMP}/files`, cur, { ...own, type: "web" }, false)).toBe(`/servers/${CREATIVE}`);
    expect(switchServerHref(`/servers/${SMP}/files`, cur, { ...own, isOwner: false }, false)).toBe(`/servers/${CREATIVE}`);
    expect(switchServerHref(`/admin/servers/${SMP}/network`, cur, { ...own, isOwner: false }, true)).toBe(`/admin/servers/${CREATIVE}/network`);
  });

  it("buiten een server: de gewone navigatie", async () => {
    shell("/");
    const sb = screen.getByTestId("sidebar");
    await within(sb).findByRole("link", { name: "My servers" });
    expect(within(sb).queryByTestId("server-nav")).toBeNull();
    shell("/servers/new");
    expect(screen.getAllByTestId("sidebar").some((s) => within(s).queryByTestId("server-nav"))).toBe(false);
  });
});

describe("gebruikers (subusers) van een server van iemand anders", () => {
  const admin = { user: { id: 1, discordId: "100000000000000001", name: "beheer", avatarUrl: null }, isAdmin: true, isOwner: false, totpEnabled: true, totpVerified: true } as unknown as Me;

  it("een admin ziet Gebruikers in de zijbalk en kan ze beheren; de tekst noemt de echte eigenaar", async () => {
    nav.path = `/servers/${CREATIVE}/users`;
    localStorage.setItem("panel.sidebar.collapsed", "0");
    renderWithTrpc(<AppShell me={admin}><ServerUsersPage /></AppShell>, { session: sessionFor("admin"), locale: "en" });
    const navEl = within(screen.getByTestId("sidebar")).getByRole("navigation", { name: "Server sections" });
    expect((await within(navEl).findByRole("link", { name: "Users" })).getAttribute("href")).toBe(`/servers/${CREATIVE}/users`);
    expect(await screen.findByText(/is the owner and has every permission/)).toBeTruthy();
    expect(screen.queryByText(/You're the owner/)).toBeNull();
    expect(screen.queryByText(/Only the server owner or an administrator/)).toBeNull();
  });

  it("een admin zonder TOTP, of een subuser met alle rechten, ziet het niet", async () => {
    nav.path = `/servers/${CREATIVE}/users`;
    renderWithTrpc(<ServerUsersPage />, { session: sessionFor("admin", { totpEnabled: false, totpVerified: false }), locale: "en" });
    expect(await screen.findByText(/Only the server owner or an administrator/)).toBeTruthy();
    expect(serverTabs({ ...fullGame, isOwner: false }).map((t) => t.key)).not.toContain("users");
    expect(serverTabs({ ...fullGame, isOwner: false, manageUsers: true }).map((t) => t.key)).toContain("users");
  });
});
