/**
 * HTTP client for the 4Mica core operator API.
 *
 * Mirrors `crates/rpc/src/proxy.rs`: the paths here are exactly the routes
 * core serves (`core/src/http.rs`); anything else is another service's
 * endpoint. GETs retry on 429/5xx, except `health`, whose 503 is an answer
 * rather than an outage; POSTs never retry — they may have acted.
 */

import { RpcError } from "@/errors";
import { GuaranteeReceipt } from "@/guarantee";
import { normalizeBaseUrl, requestJson } from "@/http";
import {
  ActiveCycleResponse,
  AssetBalanceInfo,
  CheckpointAcceptedResponse,
  CheckpointBatchResponse,
  ClearingParticipantProof,
  ClearingPosition,
  type ClearingSettlementAction,
  ClearingSettlementActionResponse,
  CorePublicParameters,
  PayerGuaranteesPage,
  PaymentRequest,
  RecipientGuaranteesPage,
  RecipientPaymentInfo,
  type SignedCheckpoint,
  SupportedTokensResponse,
  UserSuspensionStatus,
} from "@/models";
import type { BearerTokenProvider, FetchFn } from "@/rpc/models";
import { isRecord } from "@/serde";
import { normalizeBytes32Hex } from "@/utils";

export type { BearerTokenProvider, FetchFn } from "@/rpc/models";

const SDK_CLIENT_HEADER_VALUE = `ts-sdk-4mica/${__SDK_VERSION__}`;

const RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503, 504]);
const MAX_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 500;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface RequestOptions {
  authed?: boolean;
}

export class RpcProxy {
  private baseUrl: string;
  private bearerToken?: string;
  private bearerTokenProvider?: BearerTokenProvider;
  private fetchFn: FetchFn;

  constructor(endpoint: string, fetchFn: FetchFn = fetch) {
    this.baseUrl = normalizeBaseUrl(endpoint);
    this.fetchFn = fetchFn;
  }

  async aclose(): Promise<void> {
    // no-op for symmetry with the Python SDK
  }

  withBearerToken(token: string): RpcProxy {
    this.bearerToken = token;
    return this;
  }

  withTokenProvider(provider: BearerTokenProvider): RpcProxy {
    this.bearerTokenProvider = provider;
    return this;
  }

  private async headers(
    options: RequestOptions,
  ): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      "x-4mica-sdk": SDK_CLIENT_HEADER_VALUE,
    };
    if (options.authed === false) {
      return headers;
    }
    const token = await this.resolveBearerToken();
    if (token) {
      headers.Authorization = token;
    }
    return headers;
  }

  private async resolveBearerToken(): Promise<string | undefined> {
    let token: string | undefined;
    if (this.bearerTokenProvider) {
      token = await this.bearerTokenProvider();
    } else if (this.bearerToken) {
      token = this.bearerToken;
    }
    if (!token) {
      return undefined;
    }
    const trimmed = token.trim();
    if (/^bearer\s+/i.test(trimmed)) {
      return trimmed;
    }
    return `Bearer ${trimmed}`;
  }

  private errorsFor(path: string) {
    return {
      decodeError: (message: string) => new RpcError(message),
      // Core's error body is {"error": <message>, "code"?, "details"?}.
      httpError: (message: string, response: Response, body: unknown) =>
        new RpcError(message, {
          status: response.status,
          body,
          code:
            isRecord(body) && typeof body.code === "string"
              ? body.code
              : undefined,
          details: isRecord(body) ? body.details : undefined,
        }),
      wrapTransportError: (err: unknown) =>
        new RpcError(`request to ${path} failed: ${String(err)}`),
    };
  }

  private async get<T>(path: string, options: RequestOptions = {}): Promise<T> {
    let lastError: RpcError | undefined;
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      if (attempt > 0) {
        await sleep(RETRY_BASE_DELAY_MS * 2 ** (attempt - 1));
      }
      try {
        return await requestJson<T>(
          this.fetchFn,
          `${this.baseUrl}${path}`,
          {
            headers: await this.headers(options),
            method: "GET",
          },
          this.errorsFor(path),
        );
      } catch (err) {
        if (
          err instanceof RpcError &&
          err.status !== undefined &&
          RETRYABLE_STATUS_CODES.has(err.status)
        ) {
          lastError = err;
          continue;
        }
        throw err;
      }
    }
    throw lastError as RpcError;
  }

  private async post<T>(
    path: string,
    body: unknown,
    options: RequestOptions = {},
  ): Promise<T> {
    return requestJson<T>(
      this.fetchFn,
      `${this.baseUrl}${path}`,
      {
        headers: {
          "content-type": "application/json",
          ...(await this.headers(options)),
        },
        method: "POST",
        body: JSON.stringify(body),
      },
      this.errorsFor(path),
    );
  }

  async getPublicParams(): Promise<CorePublicParameters> {
    const data = await this.get<Record<string, unknown>>(
      "/core/public-params",
      { authed: false },
    );
    return CorePublicParameters.fromRpc(data);
  }

  async getSupportedTokens(): Promise<SupportedTokensResponse> {
    const data = await this.get<Record<string, unknown>>("/core/tokens", {
      authed: false,
    });
    return SupportedTokensResponse.fromRpc(data);
  }

  async health(): Promise<Record<string, unknown>> {
    const path = "/core/health";
    return requestJson<Record<string, unknown>>(
      this.fetchFn,
      `${this.baseUrl}${path}`,
      { headers: await this.headers({ authed: false }), method: "GET" },
      {
        ...this.errorsFor(path),
        isSuccess: (response) => response.ok || response.status === 503,
      },
    );
  }

  /**
   * Redeem a payer-signed payment request for the operator's guarantee
   * receipt. Takes the {@link PaymentRequest} or its wire form as a payer
   * sent it — what a seller's paywall relays from the `X-PAYMENT` header.
   */
  async issueGuarantee(
    request: PaymentRequest | Record<string, unknown>,
  ): Promise<GuaranteeReceipt> {
    const body =
      request instanceof PaymentRequest ? request.toPayload() : request;
    const data = await this.post<Record<string, unknown>>(
      "/core/guarantees",
      body,
    );
    return GuaranteeReceipt.fromRpc(data);
  }

  /** The settlement cycle a payment for `assetAddress` must be signed for now. */
  async getActiveCycle(assetAddress: string): Promise<ActiveCycleResponse> {
    const query = new URLSearchParams({ asset: assetAddress });
    const data = await this.get<Record<string, unknown>>(
      `/core/cycles/active?${query}`,
    );
    return ActiveCycleResponse.fromRpc(data);
  }

  /**
   * The previous checkpoint and the authorizations `payer`'s next one must
   * cover, in the active cycle or the one `cycleId` names. A closed cycle
   * still answers until settlement has read what it holds.
   */
  async getCheckpointBatch(
    payer: string,
    assetAddress: string,
    cycleId?: string,
  ): Promise<CheckpointBatchResponse> {
    const query = new URLSearchParams({ asset: assetAddress });
    if (cycleId !== undefined) {
      query.set("cycle_id", normalizeBytes32Hex(cycleId));
    }
    const data = await this.get<Record<string, unknown>>(
      `/core/payers/${payer}/checkpoint-batch?${query}`,
    );
    return CheckpointBatchResponse.fromRpc(data);
  }

  async submitCheckpoint(
    checkpoint: SignedCheckpoint,
  ): Promise<CheckpointAcceptedResponse> {
    const data = await this.post<Record<string, unknown>>(
      "/core/checkpoints",
      checkpoint.toPayload(),
    );
    return CheckpointAcceptedResponse.fromRpc(data);
  }

  /**
   * Fetch a participant's committed position + Merkle proof for a settlement
   * cycle.
   *
   * @param cycleId - The cycle's text id (`{asset}:{period_start}`, as
   *   returned in `cycle_id_text`). Core resolves the path segment by text id
   *   only; the on-chain `bytes32` id is not accepted here.
   * @param participant - Participant address.
   */
  async getClearingParticipantProof(
    cycleId: string,
    participant: string,
  ): Promise<ClearingParticipantProof> {
    const raw = await this.get<Record<string, unknown>>(
      `/core/cycles/${cycleId}/participants/${participant}/clearing-proof`,
    );
    return ClearingParticipantProof.fromRpc(raw);
  }

  /** Fetch a prepared ClearingHouse settlement action for a participant. */
  async getClearingSettlementAction(
    cycleId: string,
    participant: string,
    action: ClearingSettlementAction,
  ): Promise<ClearingSettlementActionResponse> {
    const raw = await this.get<Record<string, unknown>>(
      `/core/cycles/${cycleId}/participants/${participant}/clearing-action?action=${encodeURIComponent(action)}`,
    );
    return ClearingSettlementActionResponse.fromRpc(raw);
  }

  /** Prepared `payNetDebit` action for a net-debtor participant. */
  async getClearingPayNetDebitAction(
    cycleId: string,
    debtor: string,
  ): Promise<ClearingSettlementActionResponse> {
    return this.getClearingSettlementAction(cycleId, debtor, "pay_net_debit");
  }

  /** Prepared `claimNetCreditFor` action for a net-creditor participant. */
  async getClearingClaimNetCreditAction(
    cycleId: string,
    creditor: string,
  ): Promise<ClearingSettlementActionResponse> {
    return this.getClearingSettlementAction(
      cycleId,
      creditor,
      "claim_net_credit",
    );
  }

  /**
   * The positions `participant` can still settle, across every cycle and
   * asset, soonest payment deadline first: net debits that are unpaid and
   * still payable, and net credits that are unclaimed. Paid, claimed,
   * defaulted and flat positions are not listed.
   */
  async listParticipantPositions(
    participant: string,
  ): Promise<ClearingPosition[]> {
    const raw = await this.get<Record<string, unknown>>(
      `/core/participants/${participant}/positions`,
    );
    const positions = isRecord(raw) ? raw.positions : undefined;
    return (Array.isArray(positions) ? positions : []).map((item) =>
      ClearingPosition.fromRpc(item as Record<string, unknown>),
    );
  }

  /**
   * One page of the guarantees `payer` issued in a cycle, whatever their
   * settlement status, in the order core stored them.
   *
   * @param cycleId - The cycle's on-chain `bytes32` id (`cycleId` on a
   *   position or an active cycle), not its text id.
   * @param page - `limit` defaults to 100 and is capped at 500 by core;
   *   `after` is the `nextCursor` of the page before.
   */
  async listPayerGuarantees(
    payer: string,
    cycleId: string,
    page: { limit?: number; after?: string } = {},
  ): Promise<PayerGuaranteesPage> {
    const query = new URLSearchParams({
      cycle_id: normalizeBytes32Hex(cycleId),
    });
    if (page.limit !== undefined) query.set("limit", String(page.limit));
    if (page.after !== undefined) query.set("after", page.after);
    const raw = await this.get<Record<string, unknown>>(
      `/core/payers/${payer}/guarantees?${query}`,
    );
    return PayerGuaranteesPage.fromRpc(raw);
  }

  /**
   * One page of the guarantees issued to `recipient` in a cycle, whatever
   * their settlement status, in the order core stored them: what the
   * recipient was paid.
   *
   * @param cycleId - The cycle's on-chain `bytes32` id (`cycleId` on a
   *   position or an active cycle), not its text id.
   * @param page - `limit` defaults to 100 and is capped at 500 by core;
   *   `after` is the `nextCursor` of the page before.
   */
  async listRecipientGuarantees(
    recipient: string,
    cycleId: string,
    page: { limit?: number; after?: string } = {},
  ): Promise<RecipientGuaranteesPage> {
    const query = new URLSearchParams({
      cycle_id: normalizeBytes32Hex(cycleId),
    });
    if (page.limit !== undefined) query.set("limit", String(page.limit));
    if (page.after !== undefined) query.set("after", page.after);
    const raw = await this.get<Record<string, unknown>>(
      `/core/recipients/${recipient}/guarantees?${query}`,
    );
    return RecipientGuaranteesPage.fromRpc(raw);
  }

  /**
   * @deprecated Core no longer records the payments this lists, so it only
   * returns old rows. Use {@link listRecipientGuarantees}.
   */
  async listRecipientPayments(
    recipientAddress: string,
  ): Promise<RecipientPaymentInfo[]> {
    const raw = await this.get<Record<string, unknown>[] | null>(
      `/core/recipients/${recipientAddress}/payments`,
    );
    return (raw ?? []).map((item) => RecipientPaymentInfo.fromRpc(item));
  }

  async getUserAssetBalance(
    userAddress: string,
    assetAddress: string,
  ): Promise<AssetBalanceInfo | null> {
    // Core answers JSON null (not 404) when the user holds nothing in the asset.
    const raw = await this.get<Record<string, unknown> | null>(
      `/core/users/${userAddress}/assets/${assetAddress}`,
    );
    return raw === null || raw === undefined
      ? null
      : AssetBalanceInfo.fromRpc(raw);
  }

  /** Operator-only: the session wallet must hold core's admin role. */
  async updateUserSuspension(
    userAddress: string,
    suspended: boolean,
  ): Promise<UserSuspensionStatus> {
    const data = await this.post<Record<string, unknown>>(
      `/core/users/${userAddress}/suspension`,
      { suspended },
    );
    return UserSuspensionStatus.fromRpc(data);
  }
}
