export interface ProvisionedTunnel {
  domain: string;
  domainId: string;
  credentialId: string;
  authtoken: string;
}

export interface TunnelProvider {
  provision(domain: string, description: string): Promise<ProvisionedTunnel>;
  stopSessions(credentialId: string): Promise<void>;
  revokeCredential(credentialId: string): Promise<void>;
  releaseDomain(domainId: string): Promise<void>;
}

export class TunnelProviderError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "TunnelProviderError";
  }
}
