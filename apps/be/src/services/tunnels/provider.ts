export interface ReservedDomain {
  id: string;
  domain: string;
}

export interface TunnelCredential {
  id: string;
  authtoken: string;
}

export interface SessionStop {
  requested: number;
  refused: number;
  remaining: number;
}

export interface OwnedResource {
  id: string;
  description: string;
}

export interface OwnedResources {
  credentials: OwnedResource[];
  domains: OwnedResource[];
}

export interface TunnelProvider {
  reserveDomain(domain: string, description: string): Promise<ReservedDomain>;
  createCredential(
    domain: string,
    description: string,
  ): Promise<TunnelCredential>;
  findDomain(domain: string): Promise<string | null>;
  findCredentials(description: string): Promise<string[]>;
  stopSessions(credentialId: string): Promise<SessionStop>;
  listOwned(descriptionPrefix: string): Promise<OwnedResources>;
  revokeCredential(credentialId: string): Promise<void>;
  releaseDomain(domainId: string): Promise<void>;
}

const NOTHING_CREATED = new Set([400, 401, 402, 403, 404, 422]);

export const isDefinitiveRejection = (error: unknown): boolean =>
  error instanceof TunnelProviderError &&
  error.status !== null &&
  NOTHING_CREATED.has(error.status);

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
