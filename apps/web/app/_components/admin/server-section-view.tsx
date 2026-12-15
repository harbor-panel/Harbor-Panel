"use client";
import { useRouter } from "next/navigation";
import type { ServerDetail } from "@panel/api";
import { adminServerSections, type AdminServerSection } from "@/app/_components/admin/server-sections";
import { DeleteServerCard, DomainsAllowedSection, LimitsCard, MoveNodeCard, OwnerCard, PortsCard, SleepMessageCard, SuspendSection, TemplateSection } from "@/app/_components/admin/server-manage";
import { TerminalAllowedSection } from "@/app/_components/admin/terminal-toggles";
import { ServerDatabaseHostsCard } from "@/app/_components/admin/server-db-hosts";
import { AliasCard } from "@/app/_components/admin/alias-card";
import { useFeatures } from "@/app/_components/setup/use-features";
import { ImageUpdateCard } from "@/app/_components/image-updates";
import { ServerNotificationsCard } from "@/app/_components/notifications/webhook-card";
import { RenameCard, ReinstallCard, SleepCard, VariablesCard } from "@/app/_components/server/server-settings";
import { useServer } from "@/app/_hooks/use-server";
import { useT } from "@/app/_lib/i18n";

/** De kaarten van één submenu van Beheer > Servers > <server>. */
export function AdminServerSectionView({ section }: { section: AdminServerSection }) {
  const t = useT().adminServer;
  const { data: s } = useServer();
  if (!s) return null;
  return (
    <section className="space-y-6" aria-labelledby="admin-server-section" data-testid={`admin-server-section-${section}`}>
      <div>
        <h2 id="admin-server-section" className="text-lg font-semibold tracking-tight">
          {t.sections[section]}
        </h2>
        <p className="text-sm text-muted-foreground">{adminServerSections(s).includes(section) ? t.sectionHints[section] : t.sleepUnsupported}</p>
      </div>
      <Cards section={section} server={s} />
    </section>
  );
}

function Cards({ section, server: s }: { section: AdminServerSection; server: ServerDetail }) {
  const router = useRouter();
  const features = useFeatures();
  switch (section) {
    case "general":
      return (
        <>
          <SuspendSection uuid={s.uuid} suspended={s.suspended} />
          <RenameCard server={s} />
          <AliasCard key={`a-${s.uuid}`} server={s} />
          <OwnerCard server={s} />
        </>
      );
    case "resources":
      return (
        <>
          <LimitsCard key={`l-${s.uuid}`} server={s} />
          <MoveNodeCard key={`m-${s.node.id}`} server={s} />
        </>
      );
    case "network":
      return (
        <>
          {s.type === "game" && <PortsCard key={`p-${s.uuid}`} server={s} />}
          {s.type === "game" && <DomainsAllowedSection uuid={s.uuid} allowed={s.domainsAllowed} nodeSupportsDomains={s.node.supportsDomains} />}
          <TerminalAllowedSection uuid={s.uuid} allowed={s.terminal.serverAllowed} globalEnabled={s.terminal.globalEnabled} requestedAt={s.terminal.requestedAt} />
          {features.databases && <ServerDatabaseHostsCard key={`db-${s.uuid}`} uuid={s.uuid} nodeId={s.node.id} />}
        </>
      );
    case "software":
      return (
        <>
          <TemplateSection uuid={s.uuid} type={s.type} currentName={s.templateName} />
          <VariablesCard server={s} all />
          <ImageUpdateCard key={`i-${s.uuid}`} server={s} />
        </>
      );
    case "sleep":
      return (
        <>
          <SleepCard key={`s-${s.uuid}`} server={s} />
          <SleepMessageCard key={`sm-${s.uuid}`} server={s} />
        </>
      );
    case "notifications":
      return <ServerNotificationsCard uuid={s.uuid} />;
    case "danger":
      return (
        <>
          <ReinstallCard server={s} />
          <DeleteServerCard server={s} onDeleted={() => router.push("/admin/servers")} />
        </>
      );
  }
}
