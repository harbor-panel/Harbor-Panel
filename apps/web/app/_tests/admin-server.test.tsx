// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ServerDetail } from "@panel/api";
import { AddPortButton } from "@/app/_components/admin/add-port";
import { DeleteServerCard, LimitsCard, MoveNodeCard, OwnerCard, PortsCard } from "@/app/_components/admin/server-manage";
import { VariablesCard } from "@/app/_components/server/server-settings";
import AdminServersPage from "@/app/(panel)/admin/servers/page";
import { renderWithTrpc, sessionFor } from "./utils";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => "/admin", useParams: () => ({}) }));

afterEach(cleanup);
const GAME = "8f6c1a2e-1b2c-4d3e-9f40-a1b2c3d4e5f6";
const admin = { session: sessionFor("admin"), locale: "en" as const };
const inputs = (bodies: Array<{ path: string; input: unknown }>, p: string) => bodies.filter((b) => b.path === p).map((b) => b.input);

async function loadServer(uuid = GAME): Promise<ServerDetail> {
  const { buildRouter } = await import("@panel/api");
  const { createMock } = await import("@panel/api/mock");
  const caller = buildRouter(createMock()).createCaller({ session: sessionFor("admin"), ip: null, userAgent: null, resHeaders: new Headers() } as never);
  return (await caller.servers.get({ uuid })) as ServerDetail;
}

describe("admin: server beheren", () => {
  it("serverlijst linkt naar /admin/servers/<uuid>", async () => {
    renderWithTrpc(<AdminServersPage />, admin);
    const rows = await screen.findAllByTestId("admin-server-row");
    expect(within(rows[0]!).getByRole("link", { name: "SMP" }).getAttribute("href")).toBe(`/admin/servers/${GAME}`);
  });

  it("limieten: controle en opslaan", async () => {
    const { bodies } = renderWithTrpc(<LimitsCard server={await loadServer()} />, admin);
    // geheugen staat in GB (4096 MB → 4); 0.01 GB = 10 MB is te weinig
    const ram = screen.getByLabelText("Memory") as HTMLInputElement;
    expect(ram.value).toBe("4");
    fireEvent.change(ram, { target: { value: "0.01" } });
    expect(screen.getByText("Too low")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Save limits/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(ram, { target: { value: "6" } });
    fireEvent.click(screen.getByRole("button", { name: /Save limits/ }));
    expect(await screen.findByText("Limits saved.")).toBeTruthy();
    expect(inputs(bodies, "admin.servers.updateLimits")[0]).toEqual({ uuid: GAME, limits: { cpuPct: 200, ramMb: 6144, swapMb: 0, diskMb: 20000 } });
  });

  it("eigenaar wijzigen via zoeken, en vooraf aanmaken op Discord-ID", async () => {
    const { bodies } = renderWithTrpc(<OwnerCard server={await loadServer()} />, admin);
    fireEvent.change(screen.getByLabelText("Change owner"), { target: { value: "blok" } });
    fireEvent.click(await screen.findByRole("option", { name: /blokgenoot/ }));
    fireEvent.click(screen.getByRole("button", { name: /Make owner: blokgenoot/ }));
    expect(await screen.findByText("Owner changed.")).toBeTruthy();
    expect(inputs(bodies, "admin.servers.updateOwner")[0]).toEqual({ uuid: GAME, ownerId: 2 });

    fireEvent.change(screen.getByLabelText("Change owner"), { target: { value: "123456789012345678" } });
    fireEvent.click(await screen.findByRole("button", { name: /Create in advance/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Make owner: Discord 123456789012345678/ }));
    await waitFor(() => expect(inputs(bodies, "admin.servers.updateOwner")).toHaveLength(2));
  });

  it("poorten: vrije poort toevoegen met het plusje", async () => {
    const { bodies } = renderWithTrpc(<PortsCard server={await loadServer()} />, admin);
    fireEvent.click(screen.getByTestId("add-port"));
    const sel = (await screen.findByLabelText("Free ports on this node")) as HTMLSelectElement;
    expect(Array.from(sel.options).map((o) => o.textContent)).toEqual([expect.stringContaining("25567"), expect.stringContaining("25568")]);
    fireEvent.change(sel, { target: { value: sel.options[1]!.value } });
    fireEvent.click(screen.getByTestId("add-port-submit"));
    expect(await screen.findByText(/Port 25568 added/)).toBeTruthy();
    expect(inputs(bodies, "admin.servers.addPort")[0]).toEqual({ uuid: GAME, allocationId: 4 });
  });

  it("poorten: protocol achteraf wijzigen (alleen UDP)", async () => {
    const server = await loadServer();
    const { bodies } = renderWithTrpc(<PortsCard server={server} />, admin);
    const p = server.allocations[0]!;
    fireEvent.change(screen.getByLabelText(`Protocol of port ${p.port}`), { target: { value: "udp" } });
    await waitFor(() => expect(inputs(bodies, "admin.servers.setPortProtocol")).toEqual([{ uuid: GAME, allocationId: p.id, protocol: "udp" }]));
  });

  it("poorten: label geven (opslaan met Enter)", async () => {
    const server = await loadServer();
    const { bodies } = renderWithTrpc(<PortsCard server={server} />, admin);
    const p = server.allocations[0]!;
    const input = screen.getByLabelText(`Label of port ${p.port}`);
    fireEvent.change(input, { target: { value: "Voice" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(inputs(bodies, "admin.servers.setPortLabel")).toEqual([{ uuid: GAME, allocationId: p.id, label: "Voice" }]));
  });

  it("poorten: nieuwe poort aanmaken; een ongeldig nummer kan niet", async () => {
    const { bodies } = renderWithTrpc(<AddPortButton server={await loadServer()} compact />, admin);
    fireEvent.click(screen.getByRole("button", { name: "Add a port to SMP" }));
    fireEvent.click(await screen.findByTestId("add-port-new"));
    const nr = await screen.findByLabelText("Port number");
    fireEvent.change(nr, { target: { value: "70000" } });
    expect((screen.getByTestId("add-port-submit") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(nr, { target: { value: "8123" } });
    fireEvent.change(screen.getByLabelText("Protocol"), { target: { value: "tcp" } });
    fireEvent.click(screen.getByTestId("add-port-submit"));
    expect(await screen.findByText(/Port 8123 added/)).toBeTruthy();
    expect(inputs(bodies, "admin.servers.addPort")[0]).toEqual({ uuid: GAME, port: 8123, protocol: "tcp" });
  });

  it("poorten: primair maken en weghalen; de laatste poort blijft", async () => {
    const base = await loadServer();
    const { unmount } = renderWithTrpc(<PortsCard server={base} />, admin);
    expect((screen.getByRole("button", { name: /Remove port 25565/ }) as HTMLButtonElement).disabled).toBe(true);
    unmount();
    const two = { ...base, allocations: [...base.allocations, { ...base.allocations[0]!, id: 3, port: 25567, primary: false }] };
    const r = renderWithTrpc(<PortsCard server={two} />, admin);
    fireEvent.click(screen.getByRole("button", { name: "Make port 25567 the primary port" }));
    await screen.findByText(/Ports saved/);
    expect(inputs(r.bodies, "admin.servers.updateAllocations")[0]).toEqual({ uuid: GAME, allocationIds: [3, 1] });
    fireEvent.click(screen.getByRole("button", { name: /Remove port 25567/ }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(inputs(r.bodies, "admin.servers.updateAllocations")[1]).toEqual({ uuid: GAME, allocationIds: [1] }));
  });

  it("verplaatsen naar een andere node: bevestigen en transfer aanroepen", async () => {
    const server = await loadServer();
    const { bodies } = renderWithTrpc(<MoveNodeCard server={server} />, {
      ...admin,
      patch: (m) => {
        const list = m.admin.nodes.list;
        (m.admin.nodes as { list: unknown }).list = (async (o: never) => [...(await list(o)), { id: 2, name: "node2", fqdn: "node2.test", daemonPort: 8080, sftpPort: 2023, maxRamMb: 0, maxDiskMb: 0, s3TargetId: null, diskQuotaMode: "soft", isLocal: false, supportsDomains: true, publicPort: 443, publicIp: null, joinState: null, httpRelayNodeId: null, httpMode: "direct", role: "full" }]) as never;
      },
    });
    const sel = (await screen.findByLabelText("Target node")) as HTMLSelectElement;
    await waitFor(() => expect(sel.options.length).toBeGreaterThan(0));
    expect(Array.from(sel.options).every((o) => o.value !== String(server.node.id))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Move server" }));
    fireEvent.click(await screen.findByRole("button", { name: "Move server" }));
    expect(await screen.findByText("Server moved.")).toBeTruthy();
    expect(screen.getByText(/needs a restart/)).toBeTruthy();
    expect(inputs(bodies, "admin.servers.transfer")[0]).toEqual({ uuid: GAME, nodeId: Number(sel.value) });
  });

  it("verplaatsen met Bedrock aan: uitleg dat de Bedrock-poort meegaat", async () => {
    const base = await loadServer();
    renderWithTrpc(<MoveNodeCard server={base} />, admin);
    expect(screen.queryByTestId("move-bedrock-hint")).toBeNull();
    cleanup();
    const p = base.allocations[0]!;
    const server = { ...base, allocations: [...base.allocations, { ...p, id: 999, port: 19132, primary: false, role: "bedrock" as const }] };
    renderWithTrpc(<MoveNodeCard server={server} />, admin);
    expect(screen.getByTestId("move-bedrock-hint").textContent).toMatch(/Bedrock \(Geyser\) is on/);
  });

  it("variabelen: admin ziet ook niet-aanpasbare", async () => {
    const base = await loadServer();
    const server = { ...base, variables: [...base.variables, { key: "JAVA_FLAGS", name: "Java flags", description: null, value: "-Xmx1G", default: "", userEditable: false, pattern: null }] };
    const { bodies } = renderWithTrpc(<VariablesCard server={server} all />, admin);
    expect(screen.getByText("(admin only)")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Java flags/), { target: { value: "-Xmx2G" } });
    fireEvent.click(screen.getByRole("button", { name: /Save variables/ }));
    await waitFor(() => expect(inputs(bodies, "servers.updateVariables")[0]).toEqual({ uuid: GAME, variables: { JAVA_FLAGS: "-Xmx2G" } }));
  });

  it("verwijderen pas na het intypen van de naam", async () => {
    const onDeleted = vi.fn();
    const { bodies } = renderWithTrpc(<DeleteServerCard server={await loadServer()} onDeleted={onDeleted} />, admin);
    fireEvent.click(screen.getByRole("button", { name: /Delete server…/ }));
    const go = screen.getByRole("button", { name: /Delete permanently/ }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Type “SMP”/), { target: { value: "smp" } });
    expect(go.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Type “SMP”/), { target: { value: "SMP" } });
    fireEvent.click(go);
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(inputs(bodies, "admin.servers.delete")[0]).toEqual({ uuid: GAME });
  });
});
