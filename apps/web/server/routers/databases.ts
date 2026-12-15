/** databases.* (vereist database.manage) en admin.databaseHosts.*. */
import type { Implementation } from "@panel/api";
import { TRPCError } from "@trpc/server";
import { and, asc, count, eq, inArray, isNull, or } from "drizzle-orm";
import { logActivity } from "../activity";
import { getDb, schema } from "../db";
import { assertHostNode } from "../node-role";
import { decrypt, encrypt, randomToken } from "../lib/crypto";
import { createDatabase, dropDatabase, setPassword, testHost } from "../lib/mariadb";
import { DaemonHttpError, daemonFor, toTrpcError } from "../daemon";
import { apiKeyOf } from "../apikey";
import { isFullAdmin, requireServer, type ServerAccess } from "../servers-data";
import { issueToken, pmaAccess, pmaEnabled, pmaHasAccess } from "../pma";
import { getEnv } from "../env";
import { reserveDatabase } from "./quotas";
import { ImageProxyError, resolvePublic } from "../webmail/image-proxy";
import type { Ctx } from "@panel/api";

type HostRow = typeof schema.databaseHosts.$inferSelect;
type DbRow = typeof schema.databases.$inferSelect;

const ok = { ok: true as const };
const newPassword = () => randomToken(18);

const toDatabase = (d: DbRow, h: HostRow, serverUuid: string, sharedFrom: { uuid: string; name: string } | null = null) => ({
  id: d.id,
  serverUuid,
  hostId: h.id,
  hostName: h.name,
  host: h.host,
  port: h.port,
  name: d.name,
  username: d.username,
  password: decrypt(d.passwordEnc),
  adminerUrl: null,
  sharedNetwork: d.sharedNetwork,
  sharedFrom,
});

/**
 * De andere servers in het Minecraft-netwerk van deze server (de proxy en zijn backends), of [] als hij in geen netwerk zit.
 */
async function networkPeers(serverId: number): Promise<number[]> {
  const db = getDb();
  const [asBackend] = await db.select({ proxyId: schema.networkMembers.proxyServerId }).from(schema.networkMembers).where(eq(schema.networkMembers.backendServerId, serverId));
  const proxyId = asBackend?.proxyId ?? serverId;
  const backends = await db.select({ id: schema.networkMembers.backendServerId }).from(schema.networkMembers).where(eq(schema.networkMembers.proxyServerId, proxyId));
  if (!asBackend && backends.length === 0) return [];
  return [proxyId, ...backends.map((b) => b.id)].filter((id) => id !== serverId);
}

/** Gedeelde databases van de andere servers in het netwerk: zelfde eigenaar en een host die deze server bereikt. */
async function sharedFromNetwork(server: { id: number; ownerId: number }, nodeId: number) {
  const peers = await networkPeers(server.id);
  if (!peers.length) return [];
  const rows = await getDb()
    .select({ d: schema.databases, h: schema.databaseHosts, s: { uuid: schema.servers.uuid, name: schema.servers.name } })
    .from(schema.databases)
    .innerJoin(schema.databaseHosts, eq(schema.databaseHosts.id, schema.databases.hostId))
    .innerJoin(schema.servers, eq(schema.servers.id, schema.databases.serverId))
    .where(and(inArray(schema.databases.serverId, peers), eq(schema.databases.sharedNetwork, true), eq(schema.servers.ownerId, server.ownerId)))
    .orderBy(asc(schema.databases.id));
  return rows.filter((r) => reachableFrom(r.h, nodeId)).map((r) => toDatabase(r.d, r.h, r.s.uuid, r.s));
}

const mariaError = (e: unknown) => new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: `DATABASE_HOST_ERROR: ${(e as Error).message?.slice(0, 300)}`, cause: e });

/** Database op id met host en servercontrole (database.manage). */
async function databaseById(ctx: Ctx, id: number, mutates = false) {
  const [r] = await getDb()
    .select({ d: schema.databases, h: schema.databaseHosts, uuid: schema.servers.uuid })
    .from(schema.databases)
    .innerJoin(schema.databaseHosts, eq(schema.databaseHosts.id, schema.databases.hostId))
    .innerJoin(schema.servers, eq(schema.servers.id, schema.databases.serverId))
    .where(eq(schema.databases.id, id));
  if (!r) throw new TRPCError({ code: "NOT_FOUND", message: "DATABASE_NOT_FOUND" });
  const a = await requireServer(ctx, r.uuid, "database.manage", { mutates });
  return { ...r, a };
}

/**
 * Standaardhost: de (daemon-beheerde) MariaDB van de node van de server, anders een andere host op die node,
 * anders `local`, anders een host zonder node. Zo hoort de database altijd bij de node waar de site draait.
 */
export async function defaultHost(nodeId: number): Promise<HostRow> {
  const hosts = await getDb()
    .select()
    .from(schema.databaseHosts)
    .where(or(eq(schema.databaseHosts.name, "local"), eq(schema.databaseHosts.nodeId, nodeId), isNull(schema.databaseHosts.nodeId)))
    .orderBy(asc(schema.databaseHosts.id));
  const onNode = hosts.filter((x) => x.nodeId === nodeId);
  const h = onNode.find((x) => x.daemonManaged) ?? onNode[0] ?? hosts.find((x) => x.name === "local") ?? hosts[0];
  if (!h) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "NO_DATABASE_HOST" });
  return h;
}

/** Een daemon-beheerde MariaDB is alleen bereikbaar vanaf servers op zijn eigen node (geen MariaDB-poort naar buiten). */
const reachableFrom = (h: HostRow, nodeId: number) => !h.daemonManaged || h.nodeId === nodeId;

type ServerRef = { id: number; databaseHostsCustom: boolean };

/**
 * Hosts waarop deze server databases mag maken, de standaard eerst. Automatisch: alleen de standaardhost van zijn node.
 * Zelf gekozen: de gekoppelde hosts die vanaf zijn node bereikbaar zijn (na een verhuizing vallen hosts van de oude node af).
 */
export async function allowedHosts(server: ServerRef, nodeId: number): Promise<HostRow[]> {
  if (!server.databaseHostsCustom) {
    const h = await defaultHost(nodeId).catch(() => null);
    return h ? [h] : [];
  }
  const rows = await getDb()
    .select({ h: schema.databaseHosts })
    .from(schema.serverDatabaseHosts)
    .innerJoin(schema.databaseHosts, eq(schema.databaseHosts.id, schema.serverDatabaseHosts.hostId))
    .where(eq(schema.serverDatabaseHosts.serverId, server.id))
    .orderBy(asc(schema.databaseHosts.id));
  const hosts = rows.map((r) => r.h).filter((h) => reachableFrom(h, nodeId));
  // Standaard: de eigen MariaDB van de node, dan een andere host op de node, dan de eerste.
  const first = hosts.find((h) => h.nodeId === nodeId && h.daemonManaged) ?? hosts.find((h) => h.nodeId === nodeId) ?? hosts[0];
  return first ? [first, ...hosts.filter((h) => h !== first)] : [];
}

/** Creates a database + user on a host and records it (shared by `databases.create` and the app installer). */
export async function createServerDatabase(ctx: Ctx, a: ServerAccess, uuid: string, baseName: string, hostId: number | null) {
  const allowed = await allowedHosts(a.bundle.server, a.bundle.node.id);
  let host: HostRow;
  if (hostId) {
    const h = allowed.find((x) => x.id === hostId);
    if (!h) {
      const [exists] = await getDb().select({ id: schema.databaseHosts.id }).from(schema.databaseHosts).where(eq(schema.databaseHosts.id, hostId));
      throw exists ? new TRPCError({ code: "FORBIDDEN", message: "DATABASE_HOST_NOT_ALLOWED" }) : new TRPCError({ code: "NOT_FOUND", message: "DATABASE_HOST_NOT_FOUND" });
    }
    host = h;
  } else {
    const h = allowed[0];
    if (!h) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "NO_DATABASE_HOST" });
    host = h;
  }
  const short = uuid.slice(0, 8);
  const name = `s${short}_${baseName}`;
  const username = `u${short}_${randomToken(6).replace(/[^A-Za-z0-9]/g, "x").slice(0, 7)}`;
  const password = newPassword();
  const [dup] = await getDb().select({ id: schema.databases.id }).from(schema.databases).where(and(eq(schema.databases.hostId, host.id), eq(schema.databases.name, name)));
  if (dup) throw new TRPCError({ code: "CONFLICT", message: "DATABASE_EXISTS" });
  // Eerst de rij reserveren (binnen de quotumlock), dan pas de database aanmaken; bij een fout weer weg.
  const bundle = a.bundle;
  const insert = (tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0]) =>
    tx
      .insert(schema.databases)
      .values({ serverId: bundle.server.id, hostId: host.id, name, username, passwordEnc: encrypt(password) })
      .returning()
      .then((r) => r[0]!);
  // Admins omzeilen het quotum.
  const row = await (isFullAdmin(ctx) ? getDb().transaction(insert) : reserveDatabase(bundle.server.ownerId, insert, bundle.server.id));
  try {
    await createDatabase(host, name, username, password);
  } catch (e) {
    await getDb().delete(schema.databases).where(eq(schema.databases.id, row.id));
    if ((e as { errno?: number }).errno === 1007) throw new TRPCError({ code: "CONFLICT", message: "DATABASE_EXISTS" });
    throw mariaError(e);
  }
  await logActivity({ action: "server.database.create", userId: ctx.session!.userId, serverId: a.bundle.server.id, metadata: { name, hostId: host.id }, ip: ctx.ip, ctx });
  return toDatabase(row, host, uuid);
}

export async function removeServerDatabase(id: number): Promise<void> {
  const [r] = await getDb().select({ d: schema.databases, h: schema.databaseHosts }).from(schema.databases).innerJoin(schema.databaseHosts, eq(schema.databaseHosts.id, schema.databases.hostId)).where(eq(schema.databases.id, id));
  if (!r) return;
  await dropDatabase(r.h, r.d.name, r.d.username);
  await getDb().delete(schema.databases).where(eq(schema.databases.id, id));
}

export const databases: Implementation["databases"] = {
  list: async ({ input, ctx }) => {
    const a = await requireServer(ctx, input.uuid, "database.manage");
    const rows = await getDb()
      .select({ d: schema.databases, h: schema.databaseHosts })
      .from(schema.databases)
      .innerJoin(schema.databaseHosts, eq(schema.databaseHosts.id, schema.databases.hostId))
      .where(eq(schema.databases.serverId, a.bundle.server.id))
      .orderBy(asc(schema.databases.id));
    return [...rows.map((r) => toDatabase(r.d, r.h, input.uuid)), ...(await sharedFromNetwork(a.bundle.server, a.bundle.node.id))];
  },

  setShared: async ({ input, ctx }) => {
    const r = await databaseById(ctx, input.id, true);
    const [row] = await getDb().update(schema.databases).set({ sharedNetwork: input.shared }).where(eq(schema.databases.id, r.d.id)).returning();
    await logActivity({ action: input.shared ? "server.database.share" : "server.database.unshare", userId: ctx.session!.userId, serverId: r.a.bundle.server.id, metadata: { name: r.d.name }, ip: ctx.ip, ctx });
    return toDatabase(row!, r.h, r.uuid);
  },

  create: async ({ input, ctx }) => {
    const a = await requireServer(ctx, input.uuid, "database.manage", { mutates: true });
    return createServerDatabase(ctx, a, input.uuid, input.name, input.hostId);
  },

  importFrom: async ({ input, ctx }) => {
    const a = await requireServer(ctx, input.uuid, "database.manage", { mutates: true });
    const src = input.source;
    // Gewone gebruikers mogen de daemon niet naar interne adressen laten verbinden (de dbtool krijgt een egress-uitzondering).
    if (!isFullAdmin(ctx)) {
      try {
        await resolvePublic(src.host);
      } catch (e) {
        if (e instanceof ImageProxyError && e.status === 502) throw new TRPCError({ code: "BAD_REQUEST", message: "DATABASE_SOURCE_DNS" });
        throw new TRPCError({ code: "FORBIDDEN", message: "DATABASE_SOURCE_PRIVATE" });
      }
    }
    const db = await createServerDatabase(ctx, a, input.uuid, input.name, input.hostId);
    const b = a.bundle;
    const [h] = await getDb().select().from(schema.databaseHosts).where(eq(schema.databaseHosts.id, db.hostId));
    try {
      await daemonFor(b.node).moveDatabase(b.server.uuid, {
        from: { name: src.database, host: src.host, port: src.port, username: src.username, password: src.password },
        to: { name: db.name, host: h!.host, port: h!.port, username: db.username, password: db.password },
      });
    } catch (e) {
      await dropDatabase(h!, db.name, db.username).catch(() => {});
      await getDb().delete(schema.databases).where(eq(schema.databases.id, db.id));
      if (e instanceof DaemonHttpError && e.status === 404 && /unknown path/i.test(e.message)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "DAEMON_TOO_OLD" });
      throw toTrpcError(e);
    }
    await logActivity({ action: "server.database.import", userId: ctx.session!.userId, serverId: b.server.id, metadata: { name: db.name, from: `${src.host}:${src.port}/${src.database}` }, ip: ctx.ip, ctx });
    return db;
  },

  hosts: async ({ input, ctx }) => {
    const a = await requireServer(ctx, input.uuid, "database.manage");
    return (await allowedHosts(a.bundle.server, a.bundle.node.id)).map((h, i) => ({ id: h.id, name: h.name, isDefault: i === 0 }));
  },

  move: async ({ input, ctx }) => {
    const r = await databaseById(ctx, input.id, true);
    const b = r.a.bundle;
    if (input.hostId === r.h.id) throw new TRPCError({ code: "BAD_REQUEST", message: "DATABASE_SAME_HOST" });
    const to = (await allowedHosts(b.server, b.node.id)).find((h) => h.id === input.hostId);
    if (!to) {
      const [exists] = await getDb().select({ id: schema.databaseHosts.id }).from(schema.databaseHosts).where(eq(schema.databaseHosts.id, input.hostId));
      throw exists ? new TRPCError({ code: "FORBIDDEN", message: "DATABASE_HOST_NOT_ALLOWED" }) : new TRPCError({ code: "NOT_FOUND", message: "DATABASE_HOST_NOT_FOUND" });
    }
    const [dup] = await getDb().select({ id: schema.databases.id }).from(schema.databases).where(and(eq(schema.databases.hostId, to.id), eq(schema.databases.name, r.d.name)));
    if (dup) throw new TRPCError({ code: "CONFLICT", message: "DATABASE_EXISTS" });
    const password = decrypt(r.d.passwordEnc);
    // Leeg doel met dezelfde naam, gebruiker en wachtwoord; de daemon kopieert er de inhoud in.
    try {
      await createDatabase(to, r.d.name, r.d.username, password);
    } catch (e) {
      if ((e as { errno?: number }).errno === 1007) throw new TRPCError({ code: "CONFLICT", message: "DATABASE_EXISTS" });
      throw mariaError(e);
    }
    const cred = (h: HostRow) => ({ name: r.d.name, host: h.host, port: h.port, username: r.d.username, password });
    try {
      await daemonFor(b.node).moveDatabase(b.server.uuid, { from: cred(r.h), to: cred(to) });
    } catch (e) {
      await dropDatabase(to, r.d.name, r.d.username).catch(() => {});
      // Oudere daemon zonder dit endpoint.
      if (e instanceof DaemonHttpError && e.status === 404 && /unknown path/i.test(e.message)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "DAEMON_TOO_OLD" });
      throw toTrpcError(e);
    }
    const [row] = await getDb().update(schema.databases).set({ hostId: to.id }).where(eq(schema.databases.id, r.d.id)).returning();
    // De bron pas na de omzetting weg; lukt dat niet, dan blijft er een kopie staan (gelogd), de site gebruikt al het doel.
    let sourceDropped = true;
    await dropDatabase(r.h, r.d.name, r.d.username).catch((e: unknown) => {
      sourceDropped = false;
      console.warn(`[databases] move: dropping ${r.d.name} on ${r.h.name} failed:`, (e as Error).message);
    });
    await logActivity({ action: "server.database.move", userId: ctx.session!.userId, serverId: b.server.id, metadata: { name: r.d.name, from: r.h.name, to: to.name, sourceDropped }, ip: ctx.ip, ctx });
    return toDatabase(row!, to, r.uuid);
  },

  resetPassword: async ({ input, ctx }) => {
    const r = await databaseById(ctx, input.id, true);
    const password = newPassword();
    try {
      await setPassword(r.h, r.d.username, password, r.d.name);
    } catch (e) {
      throw mariaError(e);
    }
    const [row] = await getDb().update(schema.databases).set({ passwordEnc: encrypt(password) }).where(eq(schema.databases.id, r.d.id)).returning();
    await logActivity({ action: "server.database.reset_password", userId: ctx.session!.userId, serverId: r.a.bundle.server.id, metadata: { name: r.d.name }, ip: ctx.ip, ctx });
    return toDatabase(row!, r.h, r.uuid);
  },

  delete: async ({ input, ctx }) => {
    const r = await databaseById(ctx, input.id, true);
    try {
      await dropDatabase(r.h, r.d.name, r.d.username);
    } catch (e) {
      throw mariaError(e);
    }
    await getDb().delete(schema.databases).where(eq(schema.databases.id, r.d.id));
    await logActivity({ action: "server.database.delete", userId: ctx.session!.userId, serverId: r.a.bundle.server.id, metadata: { name: r.d.name }, ip: ctx.ip, ctx });
    return ok;
  },

  phpMyAdminInfo: async ({ ctx }) => {
    if (!pmaEnabled()) return { visible: false, hasRemoteDatabases: false, hostIds: [] };
    const admin = isFullAdmin(ctx);
    const a = await pmaAccess(ctx.session!.userId, admin);
    return { visible: pmaHasAccess(a, admin), hasRemoteDatabases: a.external > 0, hostIds: a.nodes.flatMap((n) => n.hostIds).sort((x, y) => x - y) };
  },

  phpMyAdminUrl: async ({ ctx }) => {
    if (!pmaEnabled()) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "PHPMYADMIN_DISABLED" });
    // Een API-sleutel krijgt nooit directe databasetoegang via phpMyAdmin.
    if (apiKeyOf(ctx)) throw new TRPCError({ code: "FORBIDDEN", message: "NO_ACCESS" });
    const admin = isFullAdmin(ctx);
    const userId = ctx.session!.userId;
    if (!admin && !pmaHasAccess(await pmaAccess(userId, false), false)) throw new TRPCError({ code: "FORBIDDEN", message: "NO_DATABASES" });
    const token = await issueToken({ userId, admin });
    await logActivity({ action: "account.phpmyadmin.open", userId, metadata: {}, ip: ctx.ip, ctx });
    return { url: `/phpmyadmin/signon.php?token=${encodeURIComponent(token)}` };
  },
};

// ---------- admin ----------

async function hostWithCount(id: number) {
  const [r] = await getDb()
    .select({ h: schema.databaseHosts, n: count(schema.databases.id) })
    .from(schema.databaseHosts)
    .leftJoin(schema.databases, eq(schema.databases.hostId, schema.databaseHosts.id))
    .where(eq(schema.databaseHosts.id, id))
    .groupBy(schema.databaseHosts.id);
  if (!r) throw new TRPCError({ code: "NOT_FOUND", message: "DATABASE_HOST_NOT_FOUND" });
  return toHost(r.h, r.n);
}

const toHost = (h: HostRow, n: number) => ({ id: h.id, name: h.name, host: h.host, port: h.port, adminUser: h.adminUser, nodeId: h.nodeId, daemonManaged: h.daemonManaged, databaseCount: Number(n) });
const uid = (ctx: Ctx) => ctx.session!.userId;

export const databaseHosts: Implementation["admin"]["databaseHosts"] = {
  list: async () => {
    const rows = await getDb()
      .select({ h: schema.databaseHosts, n: count(schema.databases.id) })
      .from(schema.databaseHosts)
      .leftJoin(schema.databases, eq(schema.databases.hostId, schema.databaseHosts.id))
      .groupBy(schema.databaseHosts.id)
      .orderBy(asc(schema.databaseHosts.id));
    return rows.map((r) => toHost(r.h, r.n));
  },

  create: async ({ input, ctx }) => {
    if (input.nodeId) {
      const [n] = await getDb().select({ id: schema.nodes.id, name: schema.nodes.name, role: schema.nodes.role }).from(schema.nodes).where(eq(schema.nodes.id, input.nodeId));
      if (!n) throw new TRPCError({ code: "NOT_FOUND", message: "NODE_NOT_FOUND" });
      assertHostNode(n);
    }
    const [h] = await getDb()
      .insert(schema.databaseHosts)
      .values({ name: input.name, host: input.host, port: input.port, adminUser: input.adminUser, adminPasswordEnc: encrypt(input.adminPassword), nodeId: input.nodeId })
      .returning();
    await logActivity({ action: "admin.database_host.create", userId: uid(ctx), metadata: { id: h!.id, name: input.name }, ip: ctx.ip, ctx });
    return toHost(h!, 0);
  },

  update: async ({ input, ctx }) => {
    const { id, adminPassword, ...rest } = input;
    if (rest.nodeId) {
      const [n] = await getDb().select({ name: schema.nodes.name, role: schema.nodes.role }).from(schema.nodes).where(eq(schema.nodes.id, rest.nodeId));
      if (n) assertHostNode(n);
    }
    const set: Partial<typeof schema.databaseHosts.$inferInsert> = { ...rest };
    if (adminPassword) set.adminPasswordEnc = encrypt(adminPassword);
    if (Object.keys(set).length) {
      const r = await getDb().update(schema.databaseHosts).set(set).where(eq(schema.databaseHosts.id, id)).returning();
      if (!r.length) throw new TRPCError({ code: "NOT_FOUND", message: "DATABASE_HOST_NOT_FOUND" });
    }
    await logActivity({ action: "admin.database_host.update", userId: uid(ctx), metadata: { id, fields: Object.keys(input).filter((k) => k !== "id") }, ip: ctx.ip, ctx });
    return hostWithCount(id);
  },

  delete: async ({ input, ctx }) => {
    const h = await hostWithCount(input.id);
    if (h.databaseCount > 0) throw new TRPCError({ code: "CONFLICT", message: "DATABASE_HOST_IN_USE" });
    await getDb().delete(schema.databaseHosts).where(eq(schema.databaseHosts.id, input.id));
    await logActivity({ action: "admin.database_host.delete", userId: uid(ctx), metadata: { id: input.id, name: h.name }, ip: ctx.ip, ctx });
    return ok;
  },

  test: async ({ input }) => {
    const [h] = await getDb().select().from(schema.databaseHosts).where(eq(schema.databaseHosts.id, input.id));
    if (!h) throw new TRPCError({ code: "NOT_FOUND", message: "DATABASE_HOST_NOT_FOUND" });
    return testHost(h);
  },
};

/** Bij het verwijderen van een server: databases en gebruikers op de hosts weghalen (best effort). */
export async function dropServerDatabases(serverId: number): Promise<string[]> {
  const rows = await getDb()
    .select({ d: schema.databases, h: schema.databaseHosts })
    .from(schema.databases)
    .innerJoin(schema.databaseHosts, eq(schema.databaseHosts.id, schema.databases.hostId))
    .where(eq(schema.databases.serverId, serverId));
  const failed: string[] = [];
  for (const r of rows) {
    try {
      await dropDatabase(r.h, r.d.name, r.d.username);
    } catch (e) {
      console.error(`[databases] ${r.d.name} not deleted:`, e);
      failed.push(r.d.name);
    }
  }
  return failed;
}

/** admin.servers.databaseHosts / setDatabaseHosts: welke database-hosts een server mag gebruiken. */
async function serverDbHosts(serverId: number, custom: boolean, nodeId: number) {
  const links = await getDb().select({ hostId: schema.serverDatabaseHosts.hostId }).from(schema.serverDatabaseHosts).where(eq(schema.serverDatabaseHosts.serverId, serverId)).orderBy(asc(schema.serverDatabaseHosts.hostId));
  const auto = await defaultHost(nodeId).catch(() => null);
  return { custom, hostIds: custom ? links.map((l) => l.hostId) : [], automaticHostId: auto?.id ?? null };
}

export const serverDatabaseHostsAdmin: Pick<Implementation["admin"]["servers"], "databaseHosts" | "setDatabaseHosts"> = {
  databaseHosts: async ({ input, ctx }) => {
    const { bundle } = await requireServer(ctx, input.uuid, "any");
    return serverDbHosts(bundle.server.id, bundle.server.databaseHostsCustom, bundle.node.id);
  },

  setDatabaseHosts: async ({ input, ctx }) => {
    const { bundle } = await requireServer(ctx, input.uuid, "any");
    const ids = [...new Set(input.custom ? input.hostIds : [])];
    if (ids.length) {
      const hosts = await getDb().select().from(schema.databaseHosts).where(inArray(schema.databaseHosts.id, ids));
      if (hosts.length !== ids.length) throw new TRPCError({ code: "NOT_FOUND", message: "DATABASE_HOST_NOT_FOUND" });
      const far = hosts.find((h) => !reachableFrom(h, bundle.node.id));
      if (far) throw new TRPCError({ code: "BAD_REQUEST", message: `DATABASE_HOST_OTHER_NODE: ${far.name}` });
    }
    await getDb().transaction(async (tx) => {
      await tx.update(schema.servers).set({ databaseHostsCustom: input.custom }).where(eq(schema.servers.id, bundle.server.id));
      await tx.delete(schema.serverDatabaseHosts).where(eq(schema.serverDatabaseHosts.serverId, bundle.server.id));
      if (ids.length) await tx.insert(schema.serverDatabaseHosts).values(ids.map((hostId) => ({ serverId: bundle.server.id, hostId })));
    });
    await logActivity({ action: "admin.server.database_hosts", userId: ctx.session!.userId, serverId: bundle.server.id, metadata: { custom: input.custom, hostIds: ids }, ip: ctx.ip, ctx });
    return serverDbHosts(bundle.server.id, input.custom, bundle.node.id);
  },
};
