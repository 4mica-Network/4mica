import { HttpMethod } from "@4mica/http";
import type { AgentListResponse } from "@stores/agent/type";
import type {
  CursorList,
  FinancialAlert,
  GovernanceSettings,
  SpendingPolicy,
  SpendingPolicyInput,
} from "@stores/finance/type";
import { httpClient } from "./client";

type Params = Record<string, string | number | boolean | undefined>;

export interface SpendingPolicyPage {
  items: SpendingPolicy[];
  total: number;
  page: number;
  limit: number;
}

export const getSpendingPolicies = (params: Params = {}) =>
  httpClient.request<SpendingPolicyPage>({
    url: "/me/spending-policies",
    method: HttpMethod.GET,
    params,
  });

export const getSpendingPolicy = (id: string) =>
  httpClient.request<SpendingPolicy>({
    url: `/me/spending-policies/${encodeURIComponent(id)}`,
    method: HttpMethod.GET,
  });

export const createSpendingPolicy = (data: SpendingPolicyInput) =>
  httpClient.request<SpendingPolicy, typeof data>({
    url: "/me/spending-policies",
    method: HttpMethod.POST,
    data,
  });

export const updateSpendingPolicy = (
  id: string,
  data: Partial<SpendingPolicyInput>,
) =>
  httpClient.request<SpendingPolicy, typeof data>({
    url: `/me/spending-policies/${encodeURIComponent(id)}`,
    method: HttpMethod.PATCH,
    data,
  });

export const deleteSpendingPolicy = (id: string) =>
  httpClient.request<void>({
    url: `/me/spending-policies/${encodeURIComponent(id)}`,
    method: HttpMethod.DELETE,
  });

export const getAlerts = (params: Params = {}) =>
  httpClient.request<CursorList<FinancialAlert>>({
    url: "/me/finance/alerts",
    method: HttpMethod.GET,
    params,
  });

export const acknowledgeAlert = (id: string) =>
  httpClient.request<FinancialAlert>({
    url: `/me/finance/alerts/${encodeURIComponent(id)}/acknowledge`,
    method: HttpMethod.POST,
  });

export const getGovernance = () =>
  httpClient.request<GovernanceSettings>({
    url: "/me/organization/governance",
    method: HttpMethod.GET,
  });

export const updateGovernance = (data: GovernanceSettings) =>
  httpClient.request<GovernanceSettings, typeof data>({
    url: "/me/organization/governance",
    method: HttpMethod.PUT,
    data,
  });

export const getProjectAgents = (projectId: string) =>
  httpClient.request<AgentListResponse>({
    url: "/me/agents",
    method: HttpMethod.GET,
    params: { limit: 100 },
    headers: { "X-Project-Id": projectId },
  });
