/** Import uit Pterodactyl/Pelican: de databases van een server gaan mee (MariaDB nagebootst, kopie via de nep-daemon). */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "./db";
import { decrypt, encrypt } from "./lib/crypto";
import { waitImports } from "./importer/router";
import { FakePtero } from "./test/fake-ptero";
import { OWNER, useHarness, type TestUser } from "./test/harness";

const maria = vi.hoisted(() => ({ created: [] as string[], dropped: [] as string[] }));
vi.mock("./lib/mariadb", async (orig) => ({
  ...(await orig<typeof import("./lib/mariadb")>()),
  createDatabase: async (h: { host: string }, db: string, user: string) => void maria.created.push(`${h.host}/${db}/${user}`),
  dropDatabase: async (h: { host: string }, db: string) => void maria.dropped.push(`${h.host}/${db}`),
}));

const h = useHarness();
let admin: TestUser;
const ptero = new FakePtero();
const dbOf = (database: string, username: string, password: string, remote = "%", host = "10.0.0.5") => ({
  id: 1, server: 1, host: 9, database, username, remote, max_connections: 0,
  relationships: { password: { object: "database_password", attributes: { password } }, host: { object: "database_host", attributes: { id: 9, name: "db", host, port: 3306 } } },
});

beforeAll(async () => {
  admin = await h.user({ discordId: OWNER, name: "eigenaar", admin: true, totp: true });
  await h.user({ discordId: "291500000000000001", name: "sanne-panel" });
  ptero.seed();
  ptero.servers = ptero.servers.slice(0, 1); // alleen Survival (eigenaar sanne)
  ptero.databases.set(1, [dbOf("s1_luckperms", "u1_AbCdEf1234", "Wachtwoord123"), dbOf("s1_coreprotect", "u1_ZyXw987654", "kort", "10.0.0.%")]);
  await ptero.start();
  await h.allocation(25565, "0.0.0.0");
  await getDb().insert(schema.databaseHosts).values({ name: "local", host: "panel-mariadb", port: 3306, adminUser: "root", adminPasswordEnc: encrypt("x"), nodeId: h.localNodeId, daemonManaged: true }).onConflictDoNothing();
});
afterAll(async () => {
  await ptero.stop();
});

const connect = (database: { host: string; port: number; username: string; password: string } | null) =>
  admin.api.admin.importer.connect({ kind: "pterodactyl", url: `${ptero.url}/`, apiKey: ptero.appKey, clientApiKey: null, sftp: null, database });

describe("import: server-databases", () => {
  it("dry run noemt de databases en waarschuwt voor beperkte gebruikers zonder databaselogin", async () => {
    const s = await connect(null);
    expect(s.databaseLogin).toBeNull();
    const plan = await admin.api.admin.importer.dryRun();
    const w = plan.servers[0]!.warnings.join(" | ");
    expect(w).toMatch(/database\(s\) copied to local: s1_luckperms, s1_coreprotect/);
    expect(w).toMatch(/u1_ZyXw987654 may only log in from 10\.0\.0\.%/);
    expect(ptero.requests.some((r) => r.path.startsWith("/api/application/servers/1/databases?include=password,host"))).toBe(true);
  });

  it("met databaselogin: zelfde naam en gebruiker; geldig wachtwoord blijft, te kort wordt nieuw; daemon kopieert met de login", async () => {
    const s = await connect({ host: "db.source.test", port: 3307, username: "root", password: "bron-root-pw" });
    expect(s.databaseLogin).toBe("root@db.source.test:3307");
    const [row0] = await getDb().select().from(schema.importSessions);
    expect(JSON.stringify(row0)).not.toContain("bron-root-pw");
    await admin.api.admin.importer.start();
    await waitImports();
    const cur = (await admin.api.admin.importer.get())!;
    expect(cur.servers[0]).toMatchObject({ status: "done" });
    const uuid = cur.servers[0]!.newUuid!;
    expect(maria.created).toEqual(["panel-mariadb/s1_luckperms/u1_AbCdEf1234", "panel-mariadb/s1_coreprotect/u1_ZyXw987654"]);
    expect(h.daemon.dbMoves.map((m) => [m.uuid, m.from, m.to.name, m.to.host])).toEqual([
      [uuid, { name: "s1_luckperms", host: "db.source.test", port: 3307, username: "root", password: "bron-root-pw" }, "s1_luckperms", "panel-mariadb"],
      [uuid, { name: "s1_coreprotect", host: "db.source.test", port: 3307, username: "root", password: "bron-root-pw" }, "s1_coreprotect", "panel-mariadb"],
    ]);
    const [srv] = await getDb().select().from(schema.servers).where(eq(schema.servers.uuid, uuid));
    const rows = await getDb().select().from(schema.databases).where(eq(schema.databases.serverId, srv!.id));
    expect(rows.map((r) => [r.name, r.username, decrypt(r.passwordEnc)])).toEqual([
      ["s1_luckperms", "u1_AbCdEf1234", "Wachtwoord123"],
      ["s1_coreprotect", "u1_ZyXw987654", h.daemon.dbMoves[1]!.to.password],
    ]);
    expect(h.daemon.dbMoves[1]!.to.password).not.toBe("kort");
    // klaar: ook de databaselogin is gewist
    const [row] = await getDb().select().from(schema.importSessions);
    expect(row!.dbLogin).toBeNull();
    expect(ptero.writes()).toEqual([]);
  });

  it("kopie mislukt: server en doeldatabases weer weg, status failed", async () => {
    await getDb().delete(schema.importItems);
    await getDb().delete(schema.importSessions);
    await h.allocation(25599, "0.0.0.0");
    maria.created.length = 0;
    h.daemon.dbMoveFails = true;
    await connect({ host: "db.source.test", port: 3306, username: "root", password: "pw-123456" });
    await admin.api.admin.importer.start();
    await waitImports();
    h.daemon.dbMoveFails = false;
    const cur = (await admin.api.admin.importer.get())!;
    expect(cur.servers[0]!.status).toBe("failed");
    expect(cur.servers[0]!.error).toMatch(/^database s1_luckperms:/);
    expect(maria.dropped).toContain(`panel-mariadb/${maria.created[0]!.split("/")[1]}`);
  });
});
