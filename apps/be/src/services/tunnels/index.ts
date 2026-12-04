import { config } from "@config/index";
import { ngrokProvider } from "./ngrok";
import type { TunnelProvider } from "./provider";

let provider: TunnelProvider | null | undefined;

export const getTunnelProvider = (): TunnelProvider | null => {
  if (provider === undefined) {
    const apiKey = config.tunnels.ngrokApiKey;
    provider = apiKey ? ngrokProvider(apiKey) : null;
  }
  return provider;
};

export type { ProvisionedTunnel, TunnelProvider } from "./provider";
export { TunnelProviderError } from "./provider";
