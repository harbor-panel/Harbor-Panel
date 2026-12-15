// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Implementation } from "@panel/api";
import { afterEach, describe, expect, it } from "vitest";
import { ProblemHelpCard, ProblemHelpView } from "@/app/_components/server/problem-help";
import { LocaleProvider } from "@/app/_lib/i18n";
import { renderWithTrpc, sessionFor } from "./utils";

afterEach(cleanup);
const view = (data: Parameters<typeof ProblemHelpView>[0]["data"]) => render(<LocaleProvider initial="nl"><ProblemHelpView data={data} /></LocaleProvider>);

describe("ProblemHelpView", () => {
  it("toont oorzaak, detail (als tekst) en stap", () => {
    view({ crashedAt: new Date(), exitCode: 1, problems: [{ code: "plugin_error", detail: "<b>Foo.jar</b>" }] });
    expect(screen.getByTestId("problem-plugin_error").textContent).toContain("<b>Foo.jar</b>");
    expect(screen.getByTestId("problem-help").textContent).toContain("Werk de plugin bij");
  });
  it("onbekende oorzaak: verwijst naar de console; geen crash: niets", () => {
    view({ crashedAt: new Date(), exitCode: null, problems: [] });
    expect(screen.getByTestId("problem-help").textContent).toContain("herkennen de oorzaak niet");
    cleanup();
    view({ crashedAt: null, exitCode: null, problems: [] });
    expect(screen.queryByTestId("problem-help")).toBeNull();
  });
});

describe("ProblemHelpCard: crash gezien", () => {
  it("Gezien verbergt de melding en roept acknowledgeCrash aan", async () => {
    const UUID = "3a1d9b7c-5e6f-4a8b-9c0d-112233445566";
    let acked = false;
    const patch = (m: Implementation) => {
      const sv = m.servers as { -readonly [K in keyof typeof m.servers]: (typeof m.servers)[K] };
      sv.problems = () => (acked ? { crashedAt: null, exitCode: null, problems: [] } : { crashedAt: new Date(), exitCode: 137, problems: [{ code: "memory_limit", detail: null }] });
      sv.acknowledgeCrash = () => ((acked = true), { ok: true as const });
    };
    const { bodies } = renderWithTrpc(<ProblemHelpCard uuid={UUID} status="offline" />, { session: sessionFor("user"), locale: "nl", patch });
    fireEvent.click(await screen.findByTestId("problem-ack"));
    await waitFor(() => expect(screen.queryByTestId("problem-help")).toBeNull());
    expect(bodies.filter((b) => b.path === "servers.acknowledgeCrash").map((b) => b.input)).toEqual([{ uuid: UUID }]);
  });
});
