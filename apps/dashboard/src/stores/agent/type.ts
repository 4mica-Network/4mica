import type { PaymentNetwork, PublicVisibility } from "@stores/shared/type";

export {
  type BatchDeleteResult,
  type PaymentNetwork,
  PUBLIC_VISIBILITY,
  type PublicVisibility,
} from "@stores/shared/type";

export const AGENT_STATUS = {
  PENDING: "PENDING",
  ACTIVE: "ACTIVE",
  SUSPENDED: "SUSPENDED",
} as const;

export type AgentStatus = (typeof AGENT_STATUS)[keyof typeof AGENT_STATUS];

export interface ActiveTunnel {
  url: string;
  field: "ENDPOINT" | "X402_ENDPOINT";
  expiresAt: string;
}

export interface Agent {
  activeTunnels?: ActiveTunnel[];
  id: string;
  slug: string | null;
  name: string;
  headline: string | null;
  description: string | null;
  avatarUrl: string | null;
  docsUrl: string | null;
  status: AgentStatus;
  visibility: PublicVisibility;
  network: PaymentNetwork;

  walletAddress: string | null;
  payerWalletId: string | null;
  creditLimit: string;

  walletId: string | null;
  payToAddress: string | null;
  assetAddress: string | null;
  priceAmount: string | null;
  priceCurrency: string | null;
  priceLabel: string | null;
  endpointUrl: string | null;
  x402Endpoint: string | null;

  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentListResponse {
  items: Agent[];
  total: number;
  page: number;
  limit: number;
}

export interface AgentFilters {
  q: string;
  status: AgentStatus | "";
  visibility: PublicVisibility | "";
  network: PaymentNetwork | "";
}

export type AgentState = {
  current: Agent | null;
  currentError: string | null;
  currentNotFound: boolean;
  items: Agent[];
  total: number;
  page: number;
  limit: number;
  filters: AgentFilters;
  selectedIds: string[];
  isLoading: boolean;
  hasLoaded: boolean;
  pending: Record<string, boolean>;
  error: string | null;
  validationIssues: Record<string, string>;
};
