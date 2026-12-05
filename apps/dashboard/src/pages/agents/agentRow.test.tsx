import { fireEvent, render, screen } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { createStore } from "redux";
import { describe, expect, it } from "vitest";
import "@/i18n";
import type { Agent } from "@stores/agent/type";
import { AgentRow } from "./AgentRow";

const AGENT: Agent = {
  id: "a_1",
  slug: "atlas",
  name: "Atlas",
  headline: null,
  description: null,
  avatarUrl: null,
  docsUrl: null,
  status: "ACTIVE",
  visibility: "PRIVATE",
  network: "BASE_SEPOLIA",
  walletAddress: null,
  payerWalletId: null,
  creditLimit: "0",
  walletId: "w_1",
  payToAddress: "0x3d8e1f5a7c9b2d4e6a8c0f2b4d6e8a1c3f5b7d09",
  assetAddress: null,
  priceAmount: null,
  priceCurrency: null,
  priceLabel: null,
  endpointUrl: "https://t1.ngrok.app",
  x402Endpoint: null,
  publishedAt: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
} as Agent;

const renderRow = (environment: "sandbox" | "production", agent = AGENT) =>
  render(
    <Provider
      store={createStore(() => ({
        environment: { environment },
        agent: { pending: {}, selectedIds: [] },
      }))}
    >
      <MemoryRouter>
        <AgentRow agent={agent} onDelete={() => {}} />
      </MemoryRouter>
    </Provider>,
  );

const openMenu = () => {
  const trigger = screen.getAllByRole("button").at(-1) as HTMLElement;
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  fireEvent.click(trigger);
};

describe("agent row", () => {
  it("tags an agent served through a tunnel", () => {
    renderRow("sandbox", {
      ...AGENT,
      activeTunnels: [
        {
          url: "https://t1.ngrok.app",
          field: "ENDPOINT",
          expiresAt: "2026-12-05T00:00:00.000Z",
        },
      ],
    });

    expect(screen.getByTestId("agent-tunnel-a_1-tag")).toHaveAttribute(
      "title",
      "https://t1.ngrok.app",
    );
  });

  it("has no tunnel tag otherwise", () => {
    renderRow("sandbox");

    expect(screen.queryByTestId("agent-tunnel-a_1-tag")).toBeNull();
  });

  it("hides publishing in sandbox", () => {
    renderRow("sandbox");
    openMenu();
    expect(screen.queryByTestId("agent-publish-a_1")).toBeNull();
  });

  it("offers publishing in production", () => {
    renderRow("production");
    openMenu();
    expect(screen.getByTestId("agent-publish-a_1")).toBeInTheDocument();
  });
});
