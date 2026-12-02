import type { PaymentNetwork } from "@4mica/rules";
import type { LoadStatus } from "@stores/organization/type";

export interface UserRef {
  id: string;
  name: string;
}

export const POLICY_SCOPES = ["ORGANIZATION", "AGENT"] as const;

export type PolicyScope = (typeof POLICY_SCOPES)[number];

export interface TokenRef {
  network: PaymentNetwork;
  assetAddress: string | null;
}

export interface PolicyUsage {
  asset: TokenRef | null;
  spentToday: string;
  spentThisMonth: string;
}

export interface SpendingPolicy {
  id: string;
  name: string;
  scope: PolicyScope;
  agentId: string | null;
  network: PaymentNetwork | null;
  assetAddress: string | null;
  dailyLimit: string | null;
  monthlyLimit: string | null;
  alertThresholds: number[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  createdBy: UserRef | null;
  usage: PolicyUsage | null;
}

export interface SpendingPolicyInput {
  name: string;
  scope: PolicyScope;
  agentId: string | null;
  network: PaymentNetwork | null;
  assetAddress: string | null;
  dailyLimit: string | null;
  monthlyLimit: string | null;
  alertThresholds: number[];
  enabled?: boolean;
}

export interface FinancialAlert {
  id: string;
  kind: string;
  title: string;
  detail: string | null;
  policyId: string | null;
  projectId: string | null;
  createdAt: string;
  acknowledgedAt: string | null;
  acknowledgedBy: UserRef | null;
}

export interface GovernanceSettings {
  financeRecipientIds: string[];
  auditRetentionDays: number | null;
}

export interface CursorList<T> {
  items: T[];
  nextCursor: string | null;
}

interface Paged<T, F> {
  items: T[];
  nextCursor: string | null;
  status: LoadStatus;
  isLoadingMore: boolean;
  error: string | null;
  filters: F;
}

export interface AlertFilters {
  acknowledged: string;
}

export interface FinanceState {
  policies: SpendingPolicy[];
  policiesTotal: number;
  policiesPage: number;
  policiesLimit: number;
  policiesStatus: LoadStatus;
  policiesError: string | null;
  policy: SpendingPolicy | null;
  policyStatus: LoadStatus;
  policyError: string | null;
  alerts: Paged<FinancialAlert, AlertFilters>;
  governance: GovernanceSettings | null;
  governanceStatus: LoadStatus;
  pending: Record<string, boolean>;
  error: string | null;
  issues: Record<string, string>;
}
