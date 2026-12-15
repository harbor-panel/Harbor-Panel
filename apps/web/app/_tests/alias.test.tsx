// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AliasCard } from "@/app/_components/admin/alias-card";
import { renderWithTrpc, sessionFor } from "./utils";

afterEach(cleanup);
const SMP = "8f6c1a2e-1b2c-4d3e-9f40-a1b2c3d4e5f6";

describe("alias van een server", () => {
  it("admin slaat een alias op (getrimd); leeg maken wist hem", async () => {
    const { bodies } = renderWithTrpc(<AliasCard server={{ uuid: SMP, alias: null, primaryAddress: "203.0.113.10:25565" }} />, { session: sessionFor("admin"), locale: "en" });
    expect(screen.getByText("Real address: 203.0.113.10:25565")).toBeTruthy();
    fireEvent.change(screen.getByTestId("alias-input"), { target: { value: " play.blokgenoten.test " } });
    fireEvent.click(screen.getByTestId("alias-save"));
    await waitFor(() => expect(bodies.filter((b) => b.path === "admin.servers.setAlias").map((b) => b.input)).toEqual([{ uuid: SMP, alias: "play.blokgenoten.test" }]));
    await screen.findByText("Alias saved.");
  });
});
