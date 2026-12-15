/** databases.move: database naar een andere toegestane host via de daemon (MariaDB zelf nagebootst). */
import { desc, eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "./db";
import { decrypt, encrypt } from "./lib/crypto";
import { OWNER, useHarness, type TestUser } from "./test/harness";

const maria = vi.hoisted(() => ({ created: [] as string[], dropped: [] as string[], exists: new Set<string>() }));
vi.mock("./lib/mariadb", async (orig) => ({
  ...(await orig<typeof import("./lib/mariadb")>()),
  createDatabase: async (h: { host: string }, db: string) => {
    const key = `${h.host}/${db}`;
    if (maria.exists.has(key)) throw Object.assign(new Error("exists"), { errno: 1007 });
    maria.exists.add(key);
    maria.created.push(key);
  },
  dropDatabase: async (h: { host: string }, db: string) => {
    maria.exists.delete(`${h.host}/${db}`);
    maria.dropped.push(`${h.host}/${db}`);
  },
}));

const h = useHarness();
let admin: TestUser, player: TestUser, helper: TestUser;
let uuid = "", serverId = 0, localId = 0, extId = 0, otherId = 0;

beforeAll(async () => {
  admin = await h.user({ discordId: OWNER, name: "eigenaar", admin: true, totp: true });
  player = await h.user({ discordId: "295000000000000001", name: "speler" });
  helper = await h.user({ discordId: "295000000000000002", name: "helper" });
  uuid = (
    await admin.api.admin.servers.create({
      name: "Db", ownerId: player.id, nodeId: h.localNodeId, templateId: await h.templateId("testgame"),
      limits: { cpuPct: 100, ramMb: 512, swapMb: 0, diskMb: 1024 }, allocationIds: [await h.allocation(25720)], variables: {}, startOnInstall: false,
    })
  ).uuid;
  serverId = (await getDb().select().from(schema.servers).where(eq(schema.servers.uuid, uuid)))[0]!.id;
  const host = (name: string, addr: string, port: number) =>
    getDb().insert(schema.databaseHosts).values({ name, host: addr, port, adminUser: "root", adminPasswordEnc: encrypt("root-pw"), nodeId: null }).returning().then((r) => r[0]!.id);
  localId = await host("een", "db1.test", 3306);
  extId = await host("twee", "db2.test", 3307);
  otherId = await host("drie", "db3.test", 3306);
  await admin.api.admin.servers.setDatabaseHosts({ uuid, custom: true, hostIds: [localId, extId] });
});

beforeEach(() => {
  maria.created.length = 0;
  maria.dropped.length = 0;
});

describe("databases.move", () => {
  it("kopieert via de daemon naar de nieuwe host; zelfde naam, gebruiker en wachtwoord; de bron is daarna weg", async () => {
    const d = await player.api.databases.create({ uuid, name: "shop", hostId: localId });
    expect(d.hostId).toBe(localId);
    const moved = await player.api.databases.move({ id: d.id, hostId: extId });
    expect(moved).toMatchObject({ id: d.id, hostId: extId, hostName: "twee", host: "db2.test", port: 3307, name: d.name, username: d.username, password: d.password });
    expect(h.daemon.dbMoves).toEqual([
      { uuid, from: { name: d.name, host: "db1.test", port: 3306, username: d.username, password: d.password }, to: { name: d.name, host: "db2.test", port: 3307, username: d.username, password: d.password } },
    ]);
    expect(maria.created).toEqual([`db1.test/${d.name}`, `db2.test/${d.name}`]);
    expect(maria.dropped).toEqual([`db1.test/${d.name}`]);
    const [row] = await getDb().select().from(schema.databases).where(eq(schema.databases.id, d.id));
    expect(row!.hostId).toBe(extId);
    expect(decrypt(row!.passwordEnc)).toBe(d.password);
    const [log] = await getDb().select().from(schema.activityLog).where(eq(schema.activityLog.action, "server.database.move")).orderBy(desc(schema.activityLog.id)).limit(1);
    expect(log!.metadata).toEqual({ name: d.name, from: "een", to: "twee", sourceDropped: true });
    await player.api.databases.delete({ id: d.id });
  });

  it("weigert: zelfde host, niet gekoppelde host, naam bestaat al, zonder recht; daemonfout ruimt het doel op", async () => {
    const d = await player.api.databases.create({ uuid, name: "forum", hostId: localId });
    await expect(player.api.databases.move({ id: d.id, hostId: localId })).rejects.toMatchObject({ code: "BAD_REQUEST", message: "DATABASE_SAME_HOST" });
    await expect(player.api.databases.move({ id: d.id, hostId: otherId })).rejects.toMatchObject({ code: "FORBIDDEN", message: "DATABASE_HOST_NOT_ALLOWED" });
    await expect(player.api.databases.move({ id: d.id, hostId: 999_999 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(helper.api.databases.move({ id: d.id, hostId: extId })).rejects.toMatchObject({ code: "FORBIDDEN" });

    // De naam bestaat al op het doel (bv. dezelfde MariaDB onder een andere naam): niets aangeraakt.
    maria.exists.add(`db2.test/${d.name}`);
    await expect(player.api.databases.move({ id: d.id, hostId: extId })).rejects.toMatchObject({ code: "CONFLICT", message: "DATABASE_EXISTS" });
    expect(maria.dropped).toEqual([]);
    maria.exists.delete(`db2.test/${d.name}`);

    // De daemon faalt: het nieuwe doel weer weg, de database blijft op de oude host.
    h.daemon.dbMoveFails = true;
    await expect(player.api.databases.move({ id: d.id, hostId: extId })).rejects.toThrow();
    h.daemon.dbMoveFails = false;
    expect(maria.dropped).toEqual([`db2.test/${d.name}`]);
    expect(maria.exists.has(`db1.test/${d.name}`)).toBe(true);
    const [row] = await getDb().select().from(schema.databases).where(eq(schema.databases.id, d.id));
    expect(row!.hostId).toBe(localId);
    expect(serverId).toBeGreaterThan(0);
  });
});

describe("databases.setShared (Minecraft-netwerk)", () => {
  it("gedeelde database verschijnt alleen-lezen bij de andere servers in het netwerk van dezelfde eigenaar", async () => {
    const mk = async (name: string, port: number, ownerId: number) =>
      (
        await admin.api.admin.servers.create({
          name, ownerId, nodeId: h.localNodeId, templateId: await h.templateId("testgame"),
          limits: { cpuPct: 100, ramMb: 512, swapMb: 0, diskMb: 1024 }, allocationIds: [await h.allocation(port)], variables: {}, startOnInstall: false,
        })
      ).uuid;
    const backend = await mk("Lobby", 25721, player.id);
    const foreign = await mk("Vreemd", 25722, helper.id);
    const idOf = async (u: string) => (await getDb().select().from(schema.servers).where(eq(schema.servers.uuid, u)))[0]!.id;
    await getDb().insert(schema.networkMembers).values([
      { proxyServerId: serverId, backendServerId: await idOf(backend), name: "lobby", position: 0 },
      { proxyServerId: serverId, backendServerId: await idOf(foreign), name: "vreemd", position: 1 },
    ]);
    const d = await player.api.databases.create({ uuid, name: "luckperms", hostId: localId });
    expect(await player.api.databases.list({ uuid: backend })).toEqual([]);
    await expect(helper.api.databases.setShared({ id: d.id, shared: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await player.api.databases.setShared({ id: d.id, shared: true })).sharedNetwork).toBe(true);

    const seen = await player.api.databases.list({ uuid: backend });
    expect(seen).toEqual([expect.objectContaining({ id: d.id, name: d.name, username: d.username, password: d.password, sharedNetwork: true, sharedFrom: { uuid, name: "Db" } })]);
    // eigen lijst van de proxy: gewoon van hemzelf
    expect((await player.api.databases.list({ uuid })).find((x) => x.id === d.id)!.sharedFrom).toBeNull();
    // een server van een andere eigenaar in hetzelfde netwerk ziet hem niet
    expect(await helper.api.databases.list({ uuid: foreign })).toEqual([]);

    await player.api.databases.setShared({ id: d.id, shared: false });
    expect(await player.api.databases.list({ uuid: backend })).toEqual([]);
    const [log] = await getDb().select().from(schema.activityLog).where(eq(schema.activityLog.action, "server.database.unshare")).orderBy(desc(schema.activityLog.id)).limit(1);
    expect(log!.metadata).toEqual({ name: d.name });
  });
});

describe("databases.importFrom (losse database kopiëren)", () => {
  it("maakt een nieuwe database en laat de daemon de bron erin kopiëren; privé-adres alleen voor beheerders; fout ruimt op", async () => {
    const { imageProxyHooks } = await import("./webmail/image-proxy");
    const orig = imageProxyHooks.resolve;
    imageProxyHooks.resolve = async (host) => (host === "db.pelican.test" ? ["198.51.200.7"] : host === "intern.test" ? ["10.0.0.5"] : []);
    try {
      h.daemon.dbMoves.length = 0;
      const source = { host: "db.pelican.test", port: 3306, database: "s1_luckperms", username: "u1_abc", password: "bron-geheim" };
      const d = await player.api.databases.importFrom({ uuid, name: "perms", hostId: localId, source });
      expect(d.name).toMatch(/_perms$/);
      expect(h.daemon.dbMoves).toEqual([
        { uuid, from: { name: "s1_luckperms", host: "db.pelican.test", port: 3306, username: "u1_abc", password: "bron-geheim" }, to: { name: d.name, host: "db1.test", port: 3306, username: d.username, password: d.password } },
      ]);
      const [log] = await getDb().select().from(schema.activityLog).where(eq(schema.activityLog.action, "server.database.import")).orderBy(desc(schema.activityLog.id)).limit(1);
      expect(log!.metadata).toEqual({ name: d.name, from: "db.pelican.test:3306/s1_luckperms" });
      expect(JSON.stringify(log!.metadata)).not.toContain("bron-geheim");

      // Privé-adres: gebruiker geweigerd, beheerder mag.
      await expect(player.api.databases.importFrom({ uuid, name: "p2", hostId: localId, source: { ...source, host: "intern.test" } })).rejects.toMatchObject({ code: "FORBIDDEN", message: "DATABASE_SOURCE_PRIVATE" });
      await expect(player.api.databases.importFrom({ uuid, name: "p2", hostId: localId, source: { ...source, host: "127.0.0.1" } })).rejects.toMatchObject({ code: "FORBIDDEN", message: "DATABASE_SOURCE_PRIVATE" });
      await expect(player.api.databases.importFrom({ uuid, name: "p2", hostId: localId, source: { ...source, host: "onbekend.test" } })).rejects.toMatchObject({ code: "BAD_REQUEST", message: "DATABASE_SOURCE_DNS" });
      const a = await admin.api.databases.importFrom({ uuid, name: "p3", hostId: localId, source: { ...source, host: "intern.test" } });
      await expect(helper.api.databases.importFrom({ uuid, name: "p4", hostId: localId, source })).rejects.toMatchObject({ code: "FORBIDDEN" });

      // Daemon faalt: nieuwe database weer weg (rij en MariaDB).
      maria.dropped.length = 0;
      h.daemon.dbMoveFails = true;
      await expect(player.api.databases.importFrom({ uuid, name: "kapot", hostId: localId, source })).rejects.toThrow();
      h.daemon.dbMoveFails = false;
      expect(maria.dropped).toHaveLength(1);
      expect(maria.dropped[0]).toMatch(/_kapot$/);
      const names = (await player.api.databases.list({ uuid })).map((x) => x.name);
      expect(names.some((n) => n.endsWith("_kapot"))).toBe(false);
      await player.api.databases.delete({ id: d.id });
      await admin.api.databases.delete({ id: a.id });
    } finally {
      imageProxyHooks.resolve = orig;
    }
  });
});
