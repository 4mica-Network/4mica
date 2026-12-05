import type { Environment } from "@4mica/db";
import { networkForChainId, PAYMENT_NETWORKS } from "@4mica/rules";
import { Client, ConfigBuilder } from "@4mica/sdk";
import { config } from "@config/index";
import { createScopedLogger } from "@logger/index";

const logger = createScopedLogger("core");

interface CoreSettings {
  url: string;
  signerKey: `0x${string}`;
}

const pending = new Map<Environment, Promise<Client | null>>();

const connect = async (
  environment: Environment,
  { url, signerKey }: CoreSettings,
): Promise<Client | null> => {
  const client = await Client.connect(
    new ConfigBuilder().rpcUrl(url).walletPrivateKey(signerKey).build(),
  );
  logger.info("Connected to 4mica core", {
    environment,
    url,
    chainId: client.publicParams.chainId,
    signer: client.signerAddress,
  });
  return client;
};

const isSandboxSafe = (client: Client): boolean => {
  const network = networkForChainId(client.publicParams.chainId);
  return network !== null && PAYMENT_NETWORKS[network].isTestnet;
};

const productionCore = (): Promise<Client | null> => {
  if (!config.core.url || !config.core.signerKey) {
    logger.warn(
      "CORE_URL or CORE_SIGNER_KEY is unset; 4mica core reads are disabled",
    );
    return Promise.resolve(null);
  }
  return connect("PRODUCTION", {
    url: config.core.url,
    signerKey: config.core.signerKey,
  });
};

const dedicatedSandboxCore = async (
  settings: CoreSettings,
): Promise<Client | null> => {
  const client = await connect("SANDBOX", settings);
  if (isSandboxSafe(client)) {
    return client;
  }
  logger.error(
    "SANDBOX_CORE_URL is not on a supported test network; sandbox core reads are disabled",
    { chainId: client.publicParams.chainId },
  );
  await client.aclose().catch(() => {});
  return null;
};

const sandboxCore = async (): Promise<Client | null> => {
  const { url, signerKey } = config.sandboxCore;
  if (url && signerKey) {
    return dedicatedSandboxCore({ url, signerKey });
  }
  if (url || signerKey) {
    logger.error(
      "Only one of SANDBOX_CORE_URL and SANDBOX_CORE_SIGNER_KEY is set; sandbox core reads are disabled",
    );
    return null;
  }

  const shared = await getCoreClient("PRODUCTION");
  if (shared && !isSandboxSafe(shared)) {
    logger.warn(
      "SANDBOX_CORE_URL is unset and core is not on a supported test network; sandbox core reads are disabled",
      { chainId: shared.publicParams.chainId },
    );
    return null;
  }
  return shared;
};

export const getCoreClient = (
  environment: Environment = "PRODUCTION",
): Promise<Client | null> => {
  let client = pending.get(environment);
  if (!client) {
    client = (
      environment === "SANDBOX" ? sandboxCore() : productionCore()
    ).catch((error) => {
      pending.delete(environment);
      throw error;
    });
    pending.set(environment, client);
  }
  return client;
};

export const closeCoreClient = async (): Promise<void> => {
  const clients = await Promise.all(
    [...pending.values()].map((client) => client.catch(() => null)),
  );
  pending.clear();
  await Promise.all([...new Set(clients)].map((client) => client?.aclose()));
};
