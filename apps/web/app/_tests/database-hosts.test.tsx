// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Implementation } from "@panel/api";
import { ServerDatabaseHostsCard } from "@/app/_components/admin/server-db-hosts";
import { DatabaseManager } from "@/app/_components/databases/database-manager";
import { renderWithTrpc, sessionFor } from "./utils";

afterEach(cleanup);
const SMP = "8f6c1a2e-1b2c-4d3e-9f40-a1b2c3d4e5f6";
const inputs = (bodies: Array<{ path: string; input: unknown }>, p: string) => bodies.filter((b) => b.path === p).map((b) => b.input);

describe("admin: databasehosts per server", () => {
  it("van automatisch naar zelf kiezen: de lokale host ontkoppelen en een externe koppelen", async () => {
    const { bodies } = renderWithTrpc(<ServerDatabaseHostsCard uuid={SMP} nodeId={1} />, { session: sessionFor("admin"), locale: "en" });
    fireEvent.click(await screen.findByTestId("db-hosts-custom"));
    fireEvent.click(await screen.findByTestId("db-host-1"));
    fireEvent.click(screen.getByTestId("db-host-2"));
    fireEvent.click(screen.getByTestId("db-hosts-save"));
    await waitFor(() => expect(inputs(bodies, "admin.servers.setDatabaseHosts")).toEqual([{ uuid: SMP, custom: true, hostIds: [2] }]));
    await screen.findByText("Saved.");
  });

  it("een daemon-beheerde MariaDB van een andere node is niet aan te vinken", async () => {
    const patch = (m: Implementation) => {
      const dh = m.admin.databaseHosts as { -readonly [K in keyof typeof m.admin.databaseHosts]: (typeof m.admin.databaseHosts)[K] };
      dh.list = () => [{ id: 7, name: "node2-db", host: "panel-mariadb", port: 3306, adminUser: "", nodeId: 2, daemonManaged: true, databaseCount: 0 }];
    };
    renderWithTrpc(<ServerDatabaseHostsCard uuid={SMP} nodeId={1} />, { session: sessionFor("admin"), locale: "en", patch });
    fireEvent.click(await screen.findByTestId("db-hosts-custom"));
    expect((await screen.findByTestId("db-host-7")).hasAttribute("disabled")).toBe(true);
  });
});

describe("gebruiker: databaseserver kiezen", () => {
  const withHosts = (hosts: ReturnType<Implementation["databases"]["hosts"]>) => (m: Implementation) => {
    const d = m.databases as { -readonly [K in keyof typeof m.databases]: (typeof m.databases)[K] };
    d.hosts = () => hosts;
  };
  it("meerdere hosts: keuze gaat mee met aanmaken", async () => {
    const { bodies } = renderWithTrpc(<DatabaseManager uuid={SMP} />, { session: sessionFor("admin"), locale: "en", patch: withHosts([{ id: 1, name: "mariadb", isDefault: true }, { id: 2, name: "extern", isDefault: false }]) });
    const sel = (await screen.findByTestId("db-host")) as HTMLSelectElement;
    expect(sel.options[0]!.textContent).toBe("mariadb (default)");
    fireEvent.change(sel, { target: { value: "2" } });
    fireEvent.change(screen.getByPlaceholderText(/wordpress/), { target: { value: "shop" } });
    fireEvent.click(screen.getByRole("button", { name: /Create/ }));
    await waitFor(() => expect(inputs(bodies, "databases.create")).toEqual([{ uuid: SMP, name: "shop", hostId: 2 }]));
  });
  it("verplaatsen naar een andere gekoppelde host", async () => {
    const one = { id: 7, serverUuid: SMP, hostId: 1, hostName: "mariadb", host: "203.0.113.10", port: 3306, name: "s8f6c1a2e_shop", username: "u8f6c1a2e_ab", password: "pw-123456", adminerUrl: null };
    const hosts = withHosts([{ id: 1, name: "mariadb", isDefault: true }, { id: 2, name: "extern", isDefault: false }]);
    const { bodies } = renderWithTrpc(<DatabaseManager uuid={SMP} />, {
      session: sessionFor("admin"),
      locale: "en",
      patch: (m) => {
        hosts(m);
        (m.databases as { list: unknown }).list = () => [one];
      },
    });
    fireEvent.click(await screen.findByTestId("db-move"));
    const sel = screen.getByTestId("db-move-host") as HTMLSelectElement;
    expect([...sel.options].map((o) => o.textContent)).toEqual(["extern"]);
    expect(screen.getByTestId("db-move-confirm").textContent).toContain("stopped while copying");
    fireEvent.click(screen.getByTestId("db-move-run"));
    await waitFor(() => expect(inputs(bodies, "databases.move")).toEqual([{ id: 7, hostId: 2 }]));
  });
  it("delen in een Minecraft-netwerk; gedeelde database is alleen-lezen", async () => {
    const own = { id: 7, serverUuid: SMP, hostId: 1, hostName: "mariadb", host: "h", port: 3306, name: "s_x", username: "u_x", password: "p", adminerUrl: null, sharedNetwork: false, sharedFrom: null };
    const foreign = { ...own, id: 8, name: "s_lobby", sharedNetwork: true, sharedFrom: { uuid: "11111111-2222-4333-8444-555555555555", name: "Lobby" } };
    const { bodies } = renderWithTrpc(<DatabaseManager uuid={SMP} />, {
      session: sessionFor("admin"),
      locale: "en",
      patch: (m) => {
        withHosts([{ id: 1, name: "mariadb", isDefault: true }])(m);
        (m.databases as { list: unknown }).list = () => [own, foreign];
        const get = (m.servers as { get: (...a: unknown[]) => Promise<{ network: { role: string } }> }).get;
        (m.servers as { get: unknown }).get = async (...a: unknown[]) => {
          const r = await get(...a);
          return { ...r, network: { ...r.network, role: "backend" } };
        };
      },
    });
    const cards = await screen.findAllByTestId("database-card");
    expect(cards[1]!.textContent).toContain("shared by Lobby");
    expect(cards[1]!.querySelector("[data-testid=db-share]")).toBeNull();
    expect(cards[1]!.textContent).not.toContain("Delete");
    fireEvent.click(await screen.findByTestId("db-share"));
    await waitFor(() => expect(inputs(bodies, "databases.setShared")).toEqual([{ id: 7, shared: true }]));
  });
  it("bestaande database importeren met de login van de bron", async () => {
    const { bodies } = renderWithTrpc(<DatabaseManager uuid={SMP} />, { session: sessionFor("admin"), locale: "en", patch: (m) => withHosts([{ id: 1, name: "mariadb", isDefault: true }])(m) });
    fireEvent.click(await screen.findByTestId("db-import-toggle"));
    const submit = screen.getByTestId("db-create-submit") as HTMLButtonElement;
    expect(submit.textContent).toContain("Import");
    expect(submit.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText("e.g. wordpress"), { target: { value: "perms" } });
    fireEvent.change(screen.getByLabelText("Source host"), { target: { value: "db.pelican.test" } });
    fireEvent.change(screen.getByLabelText("Source database name"), { target: { value: "s1_luckperms" } });
    fireEvent.change(screen.getByLabelText("User"), { target: { value: "u1_abc" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "geheim" } });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() =>
      expect(inputs(bodies, "databases.importFrom")).toEqual([{ uuid: SMP, name: "perms", hostId: null, source: { host: "db.pelican.test", port: 3306, database: "s1_luckperms", username: "u1_abc", password: "geheim" } }]),
    );
    expect(inputs(bodies, "databases.create")).toEqual([]);
  });
  it("één host: geen verplaatsknop", async () => {
    renderWithTrpc(<DatabaseManager uuid={SMP} />, { session: sessionFor("admin"), locale: "en", patch: (m) => (withHosts([{ id: 1, name: "mariadb", isDefault: true }])(m), ((m.databases as { list: unknown }).list = () => [{ id: 7, serverUuid: SMP, hostId: 1, hostName: "mariadb", host: "h", port: 3306, name: "s_x", username: "u_x", password: "p", adminerUrl: null }])) });
    await screen.findByTestId("database-card");
    expect(screen.queryByTestId("db-move")).toBeNull();
  });
  it("geen host gekoppeld: uitleg en geen knop", async () => {
    renderWithTrpc(<DatabaseManager uuid={SMP} />, { session: sessionFor("admin"), locale: "en", patch: withHosts([]) });
    await screen.findByTestId("db-no-hosts");
    expect(screen.getByRole("button", { name: /Create/ }).hasAttribute("disabled")).toBe(true);
  });
});
