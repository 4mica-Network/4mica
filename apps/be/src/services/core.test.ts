import { beforeEach, describe, expect, it, vi } from "vitest";

const { connect, settings } = vi.hoisted(() => ({
  connect: vi.fn(),
  settings: {
    core: { url: "http://core", signerKey: "0x1" } as {
      url?: string;
      signerKey?: string;
    },
    sandboxCore: {} as { url?: string; signerKey?: string },
  },
}));

vi.mock("@4mica/sdk", () => ({
  Client: { connect },
  ConfigBuilder: class {
    url = "";
    rpcUrl(url: string) {
      this.url = url;
      return this;
    }
    walletPrivateKey() {
      return this;
    }
    build() {
      return this.url;
    }
  },
}));

vi.mock("@config/index", () => ({ config: settings }));

vi.mock("@logger/index", () => ({
  createScopedLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

const client = (url: string, chainId: number) => ({
  url,
  publicParams: { chainId },
  signerAddress: "0x0",
  aclose: vi.fn(async () => {}),
});

const load = async () => {
  vi.resetModules();
  return import("./core");
};

describe("getCoreClient", () => {
  beforeEach(() => {
    connect.mockReset();
    settings.core = { url: "http://core", signerKey: "0x1" };
    settings.sandboxCore = {};
  });

  it("uses the dedicated sandbox core when one is configured", async () => {
    settings.sandboxCore = { url: "http://sandbox-core", signerKey: "0x2" };
    connect.mockImplementation(async (url: string) =>
      client(url, url.includes("sandbox") ? 84532 : 8453),
    );
    const { getCoreClient } = await load();

    expect((await getCoreClient("SANDBOX"))?.publicParams.chainId).toBe(84532);
    expect((await getCoreClient("PRODUCTION"))?.publicParams.chainId).toBe(
      8453,
    );
  });

  it("shares a testnet core with sandbox when no sandbox core is set", async () => {
    connect.mockResolvedValue(client("http://core", 84532));
    const { getCoreClient } = await load();

    expect(await getCoreClient("SANDBOX")).toBe(
      await getCoreClient("PRODUCTION"),
    );
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("never hands sandbox a mainnet core", async () => {
    connect.mockResolvedValue(client("http://core", 8453));
    const { getCoreClient } = await load();

    expect(await getCoreClient("SANDBOX")).toBeNull();
    expect(await getCoreClient("PRODUCTION")).not.toBeNull();
  });

  it("refuses a dedicated sandbox core on a mainnet and closes it", async () => {
    settings.sandboxCore = { url: "http://sandbox-core", signerKey: "0x2" };
    const dedicated = client("http://sandbox-core", 8453);
    connect.mockImplementation(async (url: string) =>
      url.includes("sandbox") ? dedicated : client(url, 8453),
    );
    const { getCoreClient } = await load();

    expect(await getCoreClient("SANDBOX")).toBeNull();
    expect(dedicated.aclose).toHaveBeenCalledTimes(1);
    expect(await getCoreClient("PRODUCTION")).not.toBeNull();
  });

  it("refuses a dedicated sandbox core on an unknown chain", async () => {
    settings.sandboxCore = { url: "http://sandbox-core", signerKey: "0x2" };
    connect.mockImplementation(async (url: string) =>
      client(url, url.includes("sandbox") ? 31337 : 84532),
    );
    const { getCoreClient } = await load();

    expect(await getCoreClient("SANDBOX")).toBeNull();
  });

  it("accepts every supported test network for a dedicated sandbox core", async () => {
    for (const chainId of [84532, 11155111]) {
      settings.sandboxCore = { url: "http://sandbox-core", signerKey: "0x2" };
      connect
        .mockReset()
        .mockResolvedValue(client("http://sandbox-core", chainId));
      const { getCoreClient } = await load();
      expect((await getCoreClient("SANDBOX"))?.publicParams.chainId).toBe(
        chainId,
      );
    }
  });

  it("never shares a core on an unknown chain with sandbox", async () => {
    connect.mockResolvedValue(client("http://core", 31337));
    const { getCoreClient } = await load();

    expect(await getCoreClient("SANDBOX")).toBeNull();
    expect(await getCoreClient("PRODUCTION")).not.toBeNull();
  });

  it.each([
    [{ url: "http://sandbox-core" }],
    [{ signerKey: "0x2" }],
  ])("disables sandbox instead of falling back when only half of it is set (%o)", async (partial) => {
    settings.sandboxCore = partial;
    connect.mockResolvedValue(client("http://core", 84532));
    const { getCoreClient } = await load();

    expect(await getCoreClient("SANDBOX")).toBeNull();
    expect(connect).not.toHaveBeenCalled();
    expect(await getCoreClient("PRODUCTION")).not.toBeNull();
  });

  it("retries after a failed connection instead of caching the failure", async () => {
    connect
      .mockRejectedValueOnce(new Error("ECONNREFUSED"))
      .mockResolvedValue(client("http://core", 84532));
    const { getCoreClient } = await load();

    await expect(getCoreClient("SANDBOX")).rejects.toThrow("ECONNREFUSED");
    expect(await getCoreClient("SANDBOX")).not.toBeNull();
  });

  it("closes each distinct client once", async () => {
    const shared = client("http://core", 84532);
    connect.mockResolvedValue(shared);
    const { getCoreClient, closeCoreClient } = await load();

    await getCoreClient("SANDBOX");
    await closeCoreClient();

    expect(shared.aclose).toHaveBeenCalledTimes(1);
  });
});
