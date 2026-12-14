// @vitest-environment jsdom
/** Submenu's van Beheer > Servers > <server>: zijbalk, tabbalk, routes en de groep "Admin" op de gewone serverpagina. */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Me } from "@panel/api";
import AdminServerSectionPage from "@/app/(panel)/admin/servers/[uuid]/[section]/page";
import AdminServerLayout from "@/app/(panel)/admin/servers/[uuid]/layout";
import AdminServerPage from "@/app/(panel)/admin/servers/[uuid]/page";
import { ADMIN_SERVER_SECTIONS, adminServerHref, adminServerSections, adminServerUuidFromPath } from "@/app/_components/admin/server-sections";
import { AppShell } from "@/app/_components/app-shell";
import { renderWithTrpc, sessionFor } from "./utils";

const GAME = "8f6c1a2e-1b2c-4d3e-9f40-a1b2c3d4e5f6";
const SITE = "c0ffee00-1234-4abc-8def-0123456789ab";
const nav = vi.hoisted(() => ({ path: "/", params: {} as Record<string, string> }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
  usePathname: () => nav.path,
  useParams: () => nav.params,
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
beforeAll(() => {
  process.env.NEXT_PUBLIC_PANEL_MOCK = "1";
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

const admin = { session: sessionFor("admin"), locale: "en" as const };
const go = (path: string) => {
  nav.path = path;
  const [, , , uuid, section] = path.split("/");
  nav.params = path.startsWith("/admin/") ? { uuid: uuid ?? "", ...(section ? { section } : {}) } : { uuid: path.split("/")[2] ?? "" };
};

describe("indeling", () => {
  it("uuid uit het pad en adressen", () => {
    expect(adminServerUuidFromPath(`/admin/servers/${GAME}`)).toBe(GAME);
    expect(adminServerUuidFromPath(`/admin/servers/${GAME}/sleep`)).toBe(GAME);
    for (const p of ["/admin/servers", "/admin/servers/new", `/servers/${GAME}`]) expect(adminServerUuidFromPath(p)).toBeNull();
    expect(adminServerHref(GAME, "general")).toBe(`/admin/servers/${GAME}`);
    expect(adminServerHref(GAME, "danger")).toBe(`/admin/servers/${GAME}/danger`);
    expect(adminServerSections({ sleep: { supported: false } } as never)).not.toContain("sleep");
  });
});

describe("pagina's", () => {
  const CARDS: Record<string, string[]> = {
    general: ["owner-card"],
    resources: ["limits-card"],
    network: ["domains-allowed-section", "terminal-allowed-section"],
    sleep: ["sleep-card", "sleep-message-card"],
  };
  it.each(ADMIN_SERVER_SECTIONS.filter((x) => x !== "general"))("onderdeel %s laadt onder de kop", async (section) => {
    go(`/admin/servers/${GAME}/${section}`);
    renderWithTrpc(<AdminServerLayout><AdminServerSectionPage /></AdminServerLayout>, admin);
    const el = await screen.findByTestId(`admin-server-section-${section}`);
    for (const c of CARDS[section] ?? []) expect(within(el).getByTestId(c)).toBeTruthy();
    expect(within(el).queryByTestId("owner-card")).toBeNull();
    expect(within(screen.getByTestId("admin-server-tabs")).getAllByRole("link").filter((x) => x.getAttribute("aria-current") === "page")).toHaveLength(1);
  });

  it("algemeen is de startpagina; website zonder slaapstand en zonder poorten", async () => {
    go(`/admin/servers/${SITE}`);
    renderWithTrpc(<AdminServerLayout><AdminServerPage /></AdminServerLayout>, admin);
    expect(within(await screen.findByTestId("admin-server-section-general")).getByTestId("owner-card")).toBeTruthy();
    expect(within(screen.getByTestId("admin-server-tabs")).queryByRole("link", { name: "Sleep mode" })).toBeNull();
    cleanup();
    go(`/admin/servers/${SITE}/sleep`);
    renderWithTrpc(<AdminServerLayout><AdminServerSectionPage /></AdminServerLayout>, admin);
    expect(await screen.findByText("This template does not support sleep mode.")).toBeTruthy();
  });

  it("onbekend onderdeel: 404", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    go(`/admin/servers/${GAME}/nope`);
    expect(() => renderWithTrpc(<AdminServerSectionPage />, admin)).toThrow("NOT_FOUND");
    err.mockRestore();
  });
});

describe("zijbalk", () => {
  const me = (over: Partial<Me>) => ({ user: { id: 1, discordId: "100000000000000001", name: "sanne", avatarUrl: null }, isAdmin: true, isOwner: true, totpEnabled: true, totpVerified: true, ...over }) as unknown as Me;
  const shell = (path: string, m = me({})) => {
    go(path);
    localStorage.setItem("panel.sidebar.collapsed", "0");
    renderWithTrpc(<AppShell me={m}>inhoud</AppShell>, admin);
    return screen.getByTestId("sidebar");
  };

  it("in Beheer: submenu's van de server, terug naar de serverlijst", async () => {
    const sb = shell(`/admin/servers/${GAME}/resources`);
    const n = within(sb).getByRole("navigation", { name: "Server management sections" });
    const cur = await within(n).findByRole("link", { name: "Resources & node" });
    expect(cur.getAttribute("aria-current")).toBe("page");
    expect(within(sb).getByTestId("server-nav-back").getAttribute("href")).toBe("/admin/servers");
    expect(within(n).getAllByTestId("nav-group-toggle").map((x) => x.textContent)).toEqual(["Server", "Configuration"]);
    expect(within(n).queryByRole("link", { name: "Nodes" })).toBeNull();
  });

  it("serverlijst houdt de gewone beheernavigatie", async () => {
    expect(await within(shell("/admin/servers")).findByRole("link", { name: "Nodes" })).toBeTruthy();
  });

  it("gewone serverpagina: groep Admin alleen voor een admin met 2FA", async () => {
    const sb = shell(`/servers/${GAME}`);
    expect((await within(sb).findByRole("link", { name: "Resources & node" })).getAttribute("href")).toBe(`/admin/servers/${GAME}/resources`);
    cleanup();
    const sb2 = shell(`/servers/${GAME}`, me({ totpVerified: false }));
    await within(sb2).findByRole("link", { name: "Files" });
    await waitFor(() => expect(within(sb2).queryByRole("link", { name: "Resources & node" })).toBeNull());
  });
});
