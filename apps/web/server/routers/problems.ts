/** servers.problems: bekende oorzaken van de laatste crash (zie ../problem-help); servers.acknowledgeCrash: melding gezien. */
import { ProblemCode, type Implementation } from "@panel/api";
import { and, desc, eq, gt, gte, inArray, isNull } from "drizzle-orm";
import { logActivity } from "../activity";
import { daemonFor } from "../daemon";
import { getDb, schema } from "../db";
import { findProblems, parseProblems } from "../problem-help";
import { isFullAdmin, liveViews, requireServer } from "../servers-data";

const DAY = 24 * 3600_000;

export const problemServers: Pick<Implementation["servers"], "problems" | "acknowledgeCrash"> = {
  problems: async ({ ctx, input }) => {
    const { bundle } = await requireServer(ctx, input.uuid, "console.read");
    const status = (await liveViews([bundle])).get(bundle.server.uuid)?.status ?? "unknown";
    const ack = bundle.server.crashAcknowledgedAt;
    // Crashes van vóór "Gezien" tellen niet meer mee.
    const since = new Date(Math.max(Date.now() - DAY, ack ? ack.getTime() + 1 : 0));
    const [crash] = await getDb()
      .select({ at: schema.activityLog.at, metadata: schema.activityLog.metadata })
      .from(schema.activityLog)
      .where(and(eq(schema.activityLog.serverId, bundle.server.id), eq(schema.activityLog.action, "server.crashed"), gte(schema.activityLog.at, since)))
      .orderBy(desc(schema.activityLog.id))
      .limit(1);
    let problems = parseProblems(crash?.metadata.problems, (c) => ProblemCode.safeParse(c).success);
    // Staat hij uit, dan ook de console zelf: een fout zonder crash (exitcode 0, bv. de EULA) staat alleen daar. Na
    // "Gezien" pas weer na een nieuwe start (anders blijft dezelfde log de melding terugbrengen).
    if (status === "offline" && !problems.length && (crash || !ack || (await startedSince(bundle.server.id, ack)))) {
      const logs = await daemonFor(bundle.node).logs(input.uuid, 200).catch(() => null);
      problems = findProblems({ lines: logs?.lines ?? [] });
    }
    return { crashedAt: crash?.at ?? null, exitCode: typeof crash?.metadata.exitCode === "number" ? crash.metadata.exitCode : null, problems };
  },

  acknowledgeCrash: async ({ ctx, input }) => {
    const { bundle } = await requireServer(ctx, input.uuid, "console.read");
    const now = new Date();
    const uid = ctx.session!.userId;
    await getDb().update(schema.servers).set({ crashAcknowledgedAt: now }).where(eq(schema.servers.id, bundle.server.id));
    // Op één plek afhandelen: de crashmeldingen in de bel van deze gebruiker zijn daarmee gelezen, en voor een
    // admin is de crashgroep in het foutenoverzicht opgelost.
    await getDb()
      .update(schema.notifications)
      .set({ readAt: now })
      .where(and(eq(schema.notifications.userId, uid), eq(schema.notifications.serverId, bundle.server.id), eq(schema.notifications.event, "server_crashed"), isNull(schema.notifications.readAt)));
    if (isFullAdmin(ctx)) {
      const g = schema.errorGroups;
      await getDb().update(g).set({ resolvedAt: now, resolvedBy: uid }).where(and(eq(g.serverId, bundle.server.id), eq(g.source, "server_crash"), isNull(g.resolvedAt)));
    }
    await logActivity({ action: "server.crash.acknowledge", userId: ctx.session!.userId, serverId: bundle.server.id, ip: ctx.ip, ctx });
    return { ok: true };
  },
};

/** Is de server na `at` (opnieuw) gestart via het panel? */
async function startedSince(serverId: number, at: Date): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: schema.activityLog.id })
    .from(schema.activityLog)
    .where(and(eq(schema.activityLog.serverId, serverId), inArray(schema.activityLog.action, ["server.power.start", "server.power.restart"]), gt(schema.activityLog.at, at)))
    .limit(1);
  return !!row;
}
