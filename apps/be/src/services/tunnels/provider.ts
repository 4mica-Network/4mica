export interface ReservedDomain {
  id: string;
  domain: string;
}

export interface TunnelCredential {
  id: string;
  authtoken: string;
}

export interface TunnelProvider {
  reserveDomain(domain: string, description: string): Promise<ReservedDomain>;
  createCredential(
    domain: string,
    description: string,
  ): Promise<TunnelCredential>;
  findDomain(domain: string): Promise<string | null>;
  findCredentials(description: string): Promise<string[]>;
  stopSessions(credentialId: string): Promise<{ stillConnected: number }>;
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
