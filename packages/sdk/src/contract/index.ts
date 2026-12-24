import {
  type Account,
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  createPublicClient,
  createWalletClient,
  decodeErrorResult,
  erc20Abi,
  getContract,
  type Hex,
  HttpRequestError,
  http,
  InternalRpcError,
  type NonceManager,
  parseAbi,
  RpcRequestError,
  TimeoutError,
} from "viem";
import { getTransactionCount } from "viem/actions";
import { clearingHouseAbi } from "@/abi/clearinghouse";
import { treasuryAbi } from "@/abi/treasury";
import { ZERO_ADDRESS } from "@/amounts";
import { getChain } from "@/chain";
import type {
  ClearingHouseContract,
  CoreContract,
  Erc20Contract,
  TPublicClient,
  TWalletClient,
  TxReceiptWaitOptions,
} from "@/contract/models";
import {
  AlreadyClaimedError,
  AlreadyPaidError,
  AmountZeroError,
  AuthorizationAlreadyUsedError,
  AuthorizationCycleMismatchError,
  AuthorizationExpiredError,
  AuthorizationNotYetValidError,
  ClaimConversionShortfallError,
  ClaimExceedsFundedLiquidityError,
  ClaimedCreditExceedsCommittedError,
  ContractError,
  CycleNotFoundError,
  CycleUnderfundedError,
  DepositsDisabledError,
  EscrowUnderflowError,
  EthReconciliationLossError,
  ExactPaymentRequiredError,
  GracePeriodNotElapsedError,
  InsufficientAvailableError,
  InsufficientLiquidityError,
  InvalidCycleStatusError,
  InvalidProofError,
  InvalidSignatureError,
  NativeAssetUnsupportedError,
  NoWithdrawalRequestedError,
  PausedError,
  PaymentFinalityPendingError,
  PaymentWindowElapsedError,
  PoolInsolventError,
  ReconciliationLossError,
  ResolvedDebitExceedsCommittedError,
  RevertedOnChainError,
  StablecoinDepositsDisabledError,
  TransactionOutcomeUnknownError,
  TransferFailedError,
  UnknownRevertError,
  UnsupportedAssetError,
  UserShareUnderflowError,
  ValueMismatchError,
  WithdrawalAlreadyRequestedError,
  ZeroCollateralCreditError,
} from "@/errors";
import { normalizeAddress, parseU256 } from "@/utils";

export type { TxReceiptWaitOptions } from "@/contract/models";

function revertStr(value: unknown): string {
  return String(value ?? "");
}

function revertU256(value: unknown): bigint {
  return typeof value === "bigint" ? value : parseU256(String(value ?? 0));
}

const AAVE_REASONS: Record<string, string> = {
  "26": "amount must be greater than zero",
  "27": "reserve is inactive",
  "28": "reserve is frozen",
  "29": "reserve is paused",
  "51": "supply cap exceeded",
};

function describeReason(reason: string): string {
  const aave = AAVE_REASONS[reason];
  return aave ? `${reason} (Aave: ${aave})` : reason;
}

/**
 * Errors the vendored ABIs no longer declare, raised by Treasuries and
 * ClearingHouses deployed before they were dropped.
 */
const legacyErrorsAbi = parseAbi([
  "error ClaimExceedsFundedLiquidity(uint256 available, uint256 requested)",
  "error UserShareUnderflow(address asset, address user, uint256 deduction, uint256 balance)",
]);

/**
 * Map a decoded Treasury / ClearingHouse custom error to its typed SDK
 * exception. Reverts with no matching decoder fall through to
 * {@link UnknownRevertError}; anything without revert data stays a plain
 * {@link ContractError} carrying the extracted message.
 */
const revertAbi = [
  ...treasuryAbi,
  ...clearingHouseAbi,
  ...legacyErrorsAbi,
].filter((item) => item.type === "error");

function decodeAnyContractError(raw: Hex | undefined) {
  if (raw === undefined) return undefined;
  try {
    return decodeErrorResult({ abi: revertAbi, data: raw });
  } catch {
    return undefined;
  }
}

function decodeRevert(error: unknown, context: string): ContractError | null {
  if (!(error instanceof BaseError)) return null;
  const revert = error.walk(
    (err) => err instanceof ContractFunctionRevertedError,
  );
  if (!(revert instanceof ContractFunctionRevertedError)) return null;

  const data = revert.data ?? decodeAnyContractError(revert.raw);
  const name = data?.errorName;
  const args = data?.args ?? [];
  switch (name) {
    case "AmountZero":
      return new AmountZeroError(`${context}: amount is zero`);
    case "InsufficientAvailable":
      return new InsufficientAvailableError(
        `${context}: insufficient available balance`,
      );
    case "NoWithdrawalRequested":
      return new NoWithdrawalRequestedError(
        `${context}: no withdrawal requested`,
      );
    case "WithdrawalAlreadyRequested":
      return new WithdrawalAlreadyRequestedError(
        `${context}: a withdrawal of this asset is already pending; ` +
          "cancel or finalize it first",
      );
    case "GracePeriodNotElapsed":
      return new GracePeriodNotElapsedError(
        `${context}: withdrawal grace period has not elapsed`,
      );
    case "TransferFailed":
      return new TransferFailedError(`${context}: transfer failed`);
    case "UnsupportedAsset":
      return new UnsupportedAssetError(String(args[0] ?? "unknown"));
    case "InsufficientLiquidity":
      return new InsufficientLiquidityError(
        revertStr(args[0]),
        revertU256(args[1]),
        revertU256(args[2]),
      );
    case "PoolInsolvent":
      return new PoolInsolventError(revertStr(args[0]));
    case "DepositsDisabled":
      return new DepositsDisabledError(`${context}: deposits are disabled`);
    case "StablecoinDepositsDisabled":
      return new StablecoinDepositsDisabledError(revertStr(args[0]));
    case "EnforcedPause":
      return new PausedError(`${context}: the treasury is paused`);
    case "ValueMismatch":
      return new ValueMismatchError(
        `${context}: token delivered a different amount than expected`,
      );
    case "ZeroCollateralCredit":
      return new ZeroCollateralCreditError(
        `${context}: deposit too small to mint any pool shares`,
      );
    case "EscrowUnderflow":
      return new EscrowUnderflowError(
        `${context}: escrow holds less than the operation needs`,
      );
    case "AuthorizationExpired":
      return new AuthorizationExpiredError(revertU256(args[0]));
    case "AuthorizationNotYetValid":
      return new AuthorizationNotYetValidError(revertU256(args[0]));
    case "AuthorizationAlreadyUsed":
      return new AuthorizationAlreadyUsedError(
        revertStr(args[0]),
        revertStr(args[1]),
      );
    case "InvalidProof":
      return new InvalidProofError(`${context}: invalid clearing proof`);
    case "CycleNotFound":
      return new CycleNotFoundError(revertStr(args[0]));
    case "InvalidCycleStatus":
      return new InvalidCycleStatusError(
        revertStr(args[0]),
        Number(args[1] ?? 0),
      );
    case "AlreadyPaid":
      return new AlreadyPaidError(revertStr(args[0]), revertStr(args[1]));
    case "AlreadyClaimed":
      return new AlreadyClaimedError(revertStr(args[0]), revertStr(args[1]));
    case "PaymentWindowElapsed":
      return new PaymentWindowElapsedError(revertU256(args[0]));
    case "PaymentFinalityPending":
      return new PaymentFinalityPendingError(revertU256(args[0]));
    case "ExactPaymentRequired":
      return new ExactPaymentRequiredError(
        revertU256(args[0]),
        revertU256(args[1]),
      );
    case "ClaimExceedsFundedLiquidity":
      return new ClaimExceedsFundedLiquidityError(
        revertU256(args[0]),
        revertU256(args[1]),
      );
    case "AuthorizationCycleMismatch":
      return new AuthorizationCycleMismatchError(
        revertStr(args[0]),
        revertStr(args[1]),
      );
    case "CycleUnderfunded":
      return new CycleUnderfundedError(
        revertU256(args[0]),
        revertU256(args[1]),
      );
    case "ClaimedCreditExceedsCommitted":
      return new ClaimedCreditExceedsCommittedError(
        revertU256(args[0]),
        revertU256(args[1]),
      );
    case "ResolvedDebitExceedsCommitted":
      return new ResolvedDebitExceedsCommittedError(
        revertU256(args[0]),
        revertU256(args[1]),
      );
    case "ClaimConversionShortfall":
      return new ClaimConversionShortfallError(
        revertU256(args[0]),
        revertU256(args[1]),
      );
    case "NativeAssetUnsupported":
      return new NativeAssetUnsupportedError(
        `${context}: a native-asset cycle cannot be paid by signature`,
      );
    case "InvalidSignature":
      return new InvalidSignatureError(
        `${context}: the authorization is not signed by the user`,
      );
    case "ReconciliationLoss":
      return new ReconciliationLossError(
        revertStr(args[0]),
        revertU256(args[1]),
        revertU256(args[2]),
      );
    case "EthReconciliationLoss":
      return new EthReconciliationLossError(
        revertU256(args[0]),
        revertU256(args[1]),
      );
    case "UserShareUnderflow":
      return new UserShareUnderflowError(
        revertStr(args[0]),
        revertStr(args[1]),
        revertU256(args[2]),
        revertU256(args[3]),
      );
    case "Error":
    case "Panic":
      return new ContractError(
        `${context}: reverted: ${describeReason(revert.reason ?? revertStr(args[0]))}`,
      );
    case undefined:
      break;
    default:
      return new ContractError(`${context}: reverted with ${name}`);
  }
  const raw = revert.raw;
  if (typeof raw === "string" && raw.length >= 10) {
    return new UnknownRevertError(raw.slice(0, 10), raw);
  }
  return null;
}

/**
 * Whether a failed read means the contract has no such view: it reverted with
 * its own error or with none, or answered nothing. viem also files a node's
 * internal error under "reverted", and that says nothing about the contract.
 */
function lacksTheView(error: unknown): boolean {
  if (!(error instanceof BaseError)) return false;
  const refusal = error.walk(
    (err) =>
      err instanceof ContractFunctionRevertedError ||
      err instanceof ContractFunctionZeroDataError,
  );
  if (refusal instanceof ContractFunctionZeroDataError) return true;
  if (!(refusal instanceof ContractFunctionRevertedError)) return false;
  if (refusal.raw !== undefined && refusal.raw !== "0x") return true;
  return /execution reverted/i.test(refusal.reason ?? "execution reverted");
}

// The requests that put a signed transaction on the wire, as viem prints them
// in the errors of the request that failed.
const BROADCAST_REQUEST = /"method":"eth_send(Raw)?Transaction"/;

/**
 * What went wrong with a write whose broadcast was already on the wire: the
 * request that carried the signed transaction got no answer, or one that
 * says nothing about the transaction (a gateway's 5xx, an HTTP 408, a
 * JSON-RPC internal error). Nothing earlier counts: a failed gas estimate or
 * nonce read means the transaction was never sent. Nor does a refusal: any
 * other JSON-RPC error, or any other HTTP 4xx, is the node (or its
 * gatekeeper) saying no.
 */
function lostBroadcast(error: unknown): BaseError | null {
  if (!(error instanceof BaseError)) return null;
  const lost = error.walk(
    (err) =>
      err instanceof HttpRequestError ||
      err instanceof TimeoutError ||
      err instanceof RpcRequestError,
  );
  if (lost instanceof HttpRequestError) {
    // 408 is the one 4xx that is not a refusal: whoever sent it gave up
    // waiting, which says nothing of what the node did with the request.
    const { status } = lost;
    if (status !== undefined && status < 500 && status !== 408) return null;
  } else if (lost instanceof RpcRequestError) {
    // "Internal error" is what a node, or the provider in front of it,
    // answers when it failed at its own work, an upstream timeout included.
    if (lost.code !== InternalRpcError.code) return null;
  } else if (!(lost instanceof TimeoutError)) {
    return null;
  }
  const request = (lost.metaMessages ?? []).join("\n");
  return BROADCAST_REQUEST.test(request) ? lost : null;
}

/** `depositStablecoin failed` names the call; this is the call. */
const operationOf = (context: string): string =>
  context.replace(/ failed\b.*$/, "");

/**
 * Extract a human-readable message from a viem contract error, mapping known
 * custom errors to their typed exceptions. A write whose broadcast went
 * unanswered is not a failed write: it comes back as
 * {@link TransactionOutcomeUnknownError}.
 */
function wrapViemError(
  error: unknown,
  context: string,
): ContractError | TransactionOutcomeUnknownError {
  // Already said what it is: a typed revert, or the unknown outcome of a
  // receipt wait that ran inside the caller's `try`.
  if (
    error instanceof ContractError ||
    error instanceof TransactionOutcomeUnknownError
  ) {
    return error;
  }
  const lost = lostBroadcast(error);
  if (lost) {
    return new TransactionOutcomeUnknownError(
      `${operationOf(context)}: the transaction was sent and no usable ` +
        `answer came back (${lost.shortMessage}); it may or may not have been accepted`,
      { stage: "broadcast" },
    );
  }
  const decoded = decodeRevert(error, context);
  if (decoded) return decoded;
  if (error instanceof Error) {
    const e = error as unknown as Record<string, unknown>;
    const cause = e.cause as Record<string, unknown> | undefined;
    const reason =
      cause?.reason ?? cause?.message ?? e.shortMessage ?? error.message;
    const details = e.details ?? cause?.details;
    const suffix = details ? ` (${details})` : "";
    return new ContractError(`${context}: ${reason}${suffix}`);
  }
  return new ContractError(`${context}: ${String(error)}`);
}

const DEFAULT_CLEARING_GAS_LIMIT = 1_000_000n;
const DEFAULT_RECEIPT_TIMEOUT_MS = 60_000;
const DEFAULT_RECEIPT_POLLING_INTERVAL_MS = 2_000;
const OWN_TX_WINDOW_MS = 15_000;
const OWN_TX_ATTEMPTS = 3;
const OWN_TX_RETRY_MS = 500;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** EIP-1193's code for a request the wallet's owner said no to. */
function rejectedByUser(error: unknown): boolean {
  return (
    error instanceof BaseError &&
    error.walk((err) => (err as { code?: unknown } | null)?.code === 4001) !==
      null
  );
}

function revertedBeforeBroadcast(error: unknown): boolean {
  if (!(error instanceof BaseError) || lostBroadcast(error)) return false;
  const revert = error.walk(
    (err) => err instanceof ContractFunctionRevertedError,
  );
  if (!(revert instanceof ContractFunctionRevertedError)) return false;
  return (
    revert.data !== undefined ||
    revert.raw !== undefined ||
    /execution reverted/i.test(revert.reason ?? "")
  );
}

type TrackedNonces = NonceManager & { forget(): void };

function trackedNonces(): TrackedNonces {
  let next = 0;
  let unconfirmed: number | undefined;
  const get: NonceManager["get"] = async ({ address, client }) => {
    const pending = await getTransactionCount(client, {
      address,
      blockTag: "pending",
    });
    return Math.max(pending, next);
  };
  return {
    get,
    async consume(parameters) {
      const nonce = await get(parameters);
      next = nonce + 1;
      unconfirmed = nonce;
      return nonce;
    },
    increment() {},
    reset() {
      if (unconfirmed !== undefined) next = unconfirmed;
      unconfirmed = undefined;
    },
    forget() {
      next = 0;
      unconfirmed = undefined;
    },
  };
}

export class ContractGateway {
  readonly publicClient: TPublicClient;
  readonly walletClient: TWalletClient;
  readonly contract: CoreContract;
  private erc20Cache = new Map<string, Erc20Contract>();
  private clearingHouseCache = new Map<string, ClearingHouseContract>();
  private txQueue: Promise<void> = Promise.resolve();
  private lastMinedAt = Number.NEGATIVE_INFINITY;
  private readonly nonces: TrackedNonces;

  private constructor(
    publicClient: TPublicClient,
    walletClient: TWalletClient,
    contract: CoreContract,
    nonces: TrackedNonces = trackedNonces(),
  ) {
    this.publicClient = publicClient;
    this.walletClient = walletClient;
    this.contract = contract;
    this.nonces = nonces;
  }

  static async create(
    rpcUrl: string,
    signer: Account,
    contractAddress: Hex,
    chainId: number,
  ) {
    const chain = getChain(chainId, rpcUrl);

    const publicClient = createPublicClient({
      transport: http(rpcUrl),
      pollingInterval: 2_000,
    });

    const rpcChainId = await publicClient.getChainId();
    if (rpcChainId !== Number(chainId)) {
      throw new ContractError(
        `Connected to chain ${rpcChainId}, expected ${chainId}`,
      );
    }

    const nonces = trackedNonces();
    const account =
      signer.type === "local" && !signer.nonceManager
        ? { ...signer, nonceManager: nonces }
        : signer;

    const walletClient = createWalletClient({
      transport: http(rpcUrl),
      account,
      chain,
    });

    const contract = getContract({
      address: contractAddress,
      abi: treasuryAbi,
      client: {
        public: publicClient,
        wallet: walletClient,
      },
    });

    return new ContractGateway(publicClient, walletClient, contract, nonces);
  }

  private erc20(token: string): Erc20Contract {
    if (!this.erc20Cache.has(token)) {
      this.erc20Cache.set(
        token,
        getContract({
          address: token as Hex,
          abi: erc20Abi,
          client: { public: this.publicClient, wallet: this.walletClient },
        }),
      );
    }
    return this.erc20Cache.get(token)!;
  }

  private clearingHouse(address: string): ClearingHouseContract {
    if (!this.clearingHouseCache.has(address)) {
      this.clearingHouseCache.set(
        address,
        getContract({
          address: address as Hex,
          abi: clearingHouseAbi,
          client: { public: this.publicClient, wallet: this.walletClient },
        }),
      );
    }
    return this.clearingHouseCache.get(address)!;
  }

  private enqueueTx<T>(fn: () => Promise<T>): Promise<T> {
    // Serialize transaction submissions to avoid nonce collisions.
    const submit = () => this.afterOwnTxs(fn);
    const run = this.txQueue.then(submit, submit);
    this.txQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async afterOwnTxs<T>(fn: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await fn();
      } catch (error) {
        const settling = Date.now() - this.lastMinedAt <= OWN_TX_WINDOW_MS;
        if (
          !settling ||
          attempt >= OWN_TX_ATTEMPTS ||
          !revertedBeforeBroadcast(error)
        ) {
          throw error;
        }
        await sleep(OWN_TX_RETRY_MS);
      }
    }
  }

  private splitWaitOptions(waitOptions?: TxReceiptWaitOptions): {
    receipt: { timeout?: number; pollingInterval?: number };
    gas?: bigint;
  } {
    if (!waitOptions) {
      return { receipt: { timeout: DEFAULT_RECEIPT_TIMEOUT_MS } };
    }
    const { gas, timeout, pollingInterval } = waitOptions;
    return {
      gas,
      receipt: {
        ...(timeout !== undefined ? { timeout } : {}),
        ...(pollingInterval !== undefined ? { pollingInterval } : {}),
      },
    };
  }

  /**
   * Wait for the receipt and refuse a mined-but-reverted transaction. The
   * transaction is out by now, so a receipt that does not come (the wait
   * ran out, the node stopped answering) is an unknown outcome, never a
   * failure: it carries the hash to look the transaction up by.
   */
  private async waitChecked(
    hash: Hex,
    receiptOptions: { timeout?: number; pollingInterval?: number },
  ) {
    let receipt: Awaited<
      ReturnType<TPublicClient["waitForTransactionReceipt"]>
    >;
    try {
      receipt = await this.publicClient.waitForTransactionReceipt({
        hash,
        ...receiptOptions,
      });
    } catch (error) {
      const reason =
        error instanceof BaseError
          ? error.shortMessage
          : error instanceof Error
            ? error.message
            : String(error);
      this.nonces.forget();
      throw new TransactionOutcomeUnknownError(
        `transaction ${hash} was sent, but its receipt was not seen ` +
          `(${reason}); it may still be mined`,
        { stage: "receipt", txHash: hash },
      );
    }
    this.lastMinedAt = Date.now();
    if (receipt.status !== "success") {
      throw new RevertedOnChainError(hash);
    }
    return receipt;
  }

  async erc20Balance(token: string): Promise<bigint> {
    const account = this.walletClient.account;
    if (!account) {
      throw new ContractError("wallet client has no account configured");
    }
    const erc20 = this.erc20(token);
    try {
      return (await erc20.read.balanceOf([account.address])) as bigint;
    } catch (error) {
      throw wrapViemError(error, "ERC20 balance read failed");
    }
  }

  async nativeBalance(): Promise<bigint> {
    const account = this.walletClient.account;
    if (!account) {
      throw new ContractError("wallet client has no account configured");
    }
    return this.view(
      () => this.publicClient.getBalance({ address: account.address }),
      "native balance read failed",
    );
  }

  async withdrawalRequest(
    asset: string,
  ): Promise<{ timestamp: bigint; amount: bigint; gracePeriod: bigint }> {
    const account = this.walletClient.account;
    if (!account) {
      throw new ContractError("wallet client has no account configured");
    }
    const [timestamp, amount, gracePeriod] = await this.view(
      () =>
        this.contract.read.withdrawalRequests([account.address, asset as Hex]),
      "withdrawalRequests read failed",
    );
    return { timestamp, amount, gracePeriod };
  }

  /**
   * Where the signer's pending withdrawal of `asset` pays out: the address
   * named with `requestWithdrawalTo`, otherwise the signer. A Treasury
   * deployed before a request could name a recipient lacks this view and
   * always pays the user, so a revert there reads as the signer too.
   */
  async withdrawalRecipient(asset: string): Promise<string> {
    const account = this.walletClient.account;
    if (!account) {
      throw new ContractError("wallet client has no account configured");
    }
    let recipient: string;
    try {
      recipient = await this.contract.read.withdrawalRecipient([
        account.address,
        asset as Hex,
      ]);
    } catch (error) {
      if (lacksTheView(error)) return account.address;
      throw wrapViemError(error, "withdrawalRecipient read failed");
    }
    return BigInt(recipient) === 0n ? account.address : recipient;
  }

  /** Seconds. */
  async withdrawalGracePeriod(): Promise<bigint> {
    return this.view(
      () => this.contract.read.withdrawalGracePeriod(),
      "withdrawalGracePeriod read failed",
    );
  }

  async erc20Allowance(token: string, spender?: string): Promise<bigint> {
    const account = this.walletClient.account;
    if (!account) {
      throw new ContractError("wallet client has no account configured");
    }
    const erc20 = this.erc20(token);
    try {
      return (await erc20.read.allowance([
        account.address,
        (spender ?? this.contract.address) as Hex,
      ])) as bigint;
    } catch (error) {
      throw wrapViemError(error, "ERC20 allowance read failed");
    }
  }

  async approveErc20(
    token: string,
    amount: number | bigint | string,
    waitOptions?: TxReceiptWaitOptions,
    spender?: string,
  ) {
    const { receipt } = this.splitWaitOptions(waitOptions);
    const erc20 = this.erc20(token);
    const spenderAddress = (spender ?? this.contract.address) as Hex;
    const targetAllowance = parseU256(amount);
    const account = this.walletClient.account;

    if (account) {
      const currentAllowance = (await (erc20 as Erc20Contract).read.allowance([
        account.address,
        spenderAddress,
      ])) as bigint;
      if (currentAllowance >= targetAllowance) {
        return undefined;
      }
    }

    const sendApprove = async (value: bigint) => {
      const hash = await this.enqueueTx(() =>
        erc20.write.approve([spenderAddress, value]),
      );
      return this.waitChecked(hash, receipt);
    };

    let txReceipt: Awaited<ReturnType<typeof sendApprove>>;
    try {
      txReceipt = await sendApprove(targetAllowance);
    } catch (error) {
      // The approval may be out: sending a reset and another approval on top
      // of it would be two or three transactions where one was meant.
      const wrapped = wrapViemError(error, "ERC20 approve failed");
      if (wrapped instanceof TransactionOutcomeUnknownError) throw wrapped;
      // Some ERC20s (e.g. USDT) require resetting allowance to zero before
      // setting a new non-zero value. A rejected prompt is not that case, and
      // accepting the reset would wipe the standing allowance.
      if (targetAllowance === 0n || rejectedByUser(error)) {
        throw wrapped;
      }
      try {
        await sendApprove(0n);
        txReceipt = await sendApprove(targetAllowance);
      } catch (retryError) {
        throw wrapViemError(
          retryError,
          "ERC20 approve failed after allowance reset",
        );
      }
    }

    if (account) {
      const actual = await this.waitForErc20Allowance(
        erc20,
        account.address,
        spenderAddress,
        targetAllowance,
        receipt,
      );
      if (actual < targetAllowance) {
        throw new ContractError(
          `ERC20 allowance verification failed: on-chain allowance is ${actual} but expected ${targetAllowance}. ` +
            `Try calling approveErc20 again.`,
        );
      }
    }

    return txReceipt;
  }

  private async waitForErc20Allowance(
    erc20: Erc20Contract,
    owner: string,
    spender: string,
    targetAllowance: bigint,
    receiptOptions: { timeout?: number; pollingInterval?: number },
  ): Promise<bigint> {
    const timeout = receiptOptions.timeout ?? DEFAULT_RECEIPT_TIMEOUT_MS;
    const pollingInterval =
      receiptOptions.pollingInterval ?? DEFAULT_RECEIPT_POLLING_INTERVAL_MS;
    const deadline = Date.now() + timeout;
    let actual = 0n;

    while (Date.now() <= deadline) {
      actual = (await erc20.read.allowance([
        owner as Hex,
        spender as Hex,
      ])) as bigint;
      if (actual >= targetAllowance) {
        return actual;
      }
      await sleep(
        Math.min(pollingInterval, Math.max(0, deadline - Date.now())),
      );
    }
    return actual;
  }

  async deposit(
    amount: number | bigint | string,
    erc20Token?: string,
    waitOptions?: TxReceiptWaitOptions,
  ) {
    const { receipt } = this.splitWaitOptions(waitOptions);
    const parsedAmount = parseU256(amount);
    let hash: Hex;

    if (erc20Token) {
      try {
        hash = await this.enqueueTx(() =>
          this.contract.write.depositStablecoin([
            erc20Token as Hex,
            parsedAmount,
          ]),
        );
      } catch (error) {
        throw wrapViemError(error, "depositStablecoin failed");
      }
    } else {
      try {
        hash = await this.enqueueTx(() =>
          this.contract.write.deposit({
            value: parsedAmount,
          }),
        );
      } catch (error) {
        throw wrapViemError(error, "deposit failed");
      }
    }

    return this.waitChecked(hash, receipt);
  }

  async getUserAssets(opts?: { blockNumber?: bigint }) {
    const account = this.walletClient.account;
    if (!account) {
      throw new ContractError("wallet client has no account configured");
    }
    const addr = account.address;
    const result = await this.contract.read.getUserAllAssets([addr], opts);
    return result.map((a) => ({
      asset: a.asset,
      collateral: a.collateral,
      withdrawalRequestTimestamp: a.withdrawalRequestTimestamp,
      withdrawalRequestAmount: a.withdrawalRequestAmount,
    }));
  }

  private async view<T>(fn: () => Promise<T>, context: string): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      throw wrapViemError(error, context);
    }
  }

  async principalBalance(user: string, asset: string): Promise<bigint> {
    return this.view(
      () =>
        this.contract.read.principalBalance([
          normalizeAddress(user) as Hex,
          normalizeAddress(asset) as Hex,
        ]) as Promise<bigint>,
      "principalBalance failed",
    );
  }

  async withdrawableBalance(user: string, asset: string): Promise<bigint> {
    return this.view(
      () =>
        this.contract.read.withdrawableBalance([
          normalizeAddress(user) as Hex,
          normalizeAddress(asset) as Hex,
        ]) as Promise<bigint>,
      "withdrawableBalance failed",
    );
  }

  async guaranteeCapacity(user: string, asset: string): Promise<bigint> {
    return this.view(
      () =>
        this.contract.read.guaranteeCapacity([
          normalizeAddress(user) as Hex,
          normalizeAddress(asset) as Hex,
        ]) as Promise<bigint>,
      "guaranteeCapacity failed",
    );
  }

  async grossYield(user: string, asset: string): Promise<bigint> {
    return this.view(
      () =>
        this.contract.read.grossYield([
          normalizeAddress(user) as Hex,
          normalizeAddress(asset) as Hex,
        ]) as Promise<bigint>,
      "grossYield failed",
    );
  }

  async protocolYieldShare(user: string, asset: string): Promise<bigint> {
    return this.view(
      () =>
        this.contract.read.protocolYieldShare([
          normalizeAddress(user) as Hex,
          normalizeAddress(asset) as Hex,
        ]) as Promise<bigint>,
      "protocolYieldShare failed",
    );
  }

  async userNetYield(user: string, asset: string): Promise<bigint> {
    return this.view(
      () =>
        this.contract.read.userNetYield([
          normalizeAddress(user) as Hex,
          normalizeAddress(asset) as Hex,
        ]) as Promise<bigint>,
      "userNetYield failed",
    );
  }

  /** The user's pool shares in `token`. */
  async userShares(user: string, token: string): Promise<bigint> {
    return this.view(
      () =>
        this.contract.read.userShares([
          normalizeAddress(user) as Hex,
          normalizeAddress(token) as Hex,
        ]) as Promise<bigint>,
      "userShares failed",
    );
  }

  async totalUserShares(token: string): Promise<bigint> {
    return this.view(
      () =>
        this.contract.read.totalUserShares([
          normalizeAddress(token) as Hex,
        ]) as Promise<bigint>,
      "totalUserShares failed",
    );
  }

  async protocolShares(token: string): Promise<bigint> {
    return this.view(
      () =>
        this.contract.read.protocolShares([
          normalizeAddress(token) as Hex,
        ]) as Promise<bigint>,
      "protocolShares failed",
    );
  }

  /** Pool shares outstanding across users, the protocol and escrow. */
  async poolShares(token: string): Promise<bigint> {
    return this.view(
      () =>
        this.contract.read.poolShares([
          normalizeAddress(token) as Hex,
        ]) as Promise<bigint>,
      "poolShares failed",
    );
  }

  /** Underlying value backing the pool: idle holdings plus the strategy position. */
  async poolAssets(token: string): Promise<bigint> {
    return this.view(
      () =>
        this.contract.read.poolAssets([
          normalizeAddress(token) as Hex,
        ]) as Promise<bigint>,
      "poolAssets failed",
    );
  }

  /** The ERC-4626 strategy backing the pool, or the zero address while its assets sit idle. */
  async strategy(token: string): Promise<string> {
    return this.view(
      () =>
        this.contract.read.strategy([
          normalizeAddress(token) as Hex,
        ]) as Promise<string>,
      "strategy failed",
    );
  }

  async requestWithdrawal(
    amount: number | bigint | string,
    erc20Token?: string,
    waitOptions?: TxReceiptWaitOptions,
  ) {
    const { receipt } = this.splitWaitOptions(waitOptions);
    const value = parseU256(amount);

    let hash: Hex;
    try {
      if (erc20Token) {
        hash = await this.enqueueTx(() =>
          this.contract.write.requestWithdrawal([erc20Token as Hex, value]),
        );
      } else {
        hash = await this.enqueueTx(() =>
          this.contract.write.requestWithdrawal([value]),
        );
      }
    } catch (error) {
      throw wrapViemError(error, "requestWithdrawal failed");
    }

    return this.waitChecked(hash, receipt);
  }

  /** Request a withdrawal that pays `recipient` when finalized. */
  async requestWithdrawalTo(
    amount: number | bigint | string,
    recipient: string,
    erc20Token?: string,
    waitOptions?: TxReceiptWaitOptions,
  ) {
    const { receipt } = this.splitWaitOptions(waitOptions);
    const value = parseU256(amount);
    const asset = normalizeAddress(erc20Token ?? ZERO_ADDRESS) as Hex;
    const payee = normalizeAddress(recipient) as Hex;

    let hash: Hex;
    try {
      hash = await this.enqueueTx(() =>
        this.contract.write.requestWithdrawalTo([asset, value, payee]),
      );
    } catch (error) {
      throw wrapViemError(error, "requestWithdrawalTo failed");
    }

    return this.waitChecked(hash, receipt);
  }

  async cancelWithdrawal(
    erc20Token?: string,
    waitOptions?: TxReceiptWaitOptions,
  ) {
    const { receipt } = this.splitWaitOptions(waitOptions);
    let hash: Hex;
    try {
      if (erc20Token) {
        hash = await this.enqueueTx(() =>
          this.contract.write.cancelWithdrawal([erc20Token as Hex]),
        );
      } else {
        hash = await this.enqueueTx(() =>
          this.contract.write.cancelWithdrawal(),
        );
      }
    } catch (error) {
      throw wrapViemError(error, "cancelWithdrawal failed");
    }

    return this.waitChecked(hash, receipt);
  }

  async finalizeWithdrawal(
    erc20Token?: string,
    waitOptions?: TxReceiptWaitOptions,
  ) {
    const { receipt } = this.splitWaitOptions(waitOptions);
    let hash: Hex;
    try {
      if (erc20Token) {
        hash = await this.enqueueTx(() =>
          this.contract.write.finalizeWithdrawal([erc20Token as Hex]),
        );
      } else {
        hash = await this.enqueueTx(() =>
          this.contract.write.finalizeWithdrawal(),
        );
      }
    } catch (error) {
      throw wrapViemError(error, "finalizeWithdrawal failed");
    }

    return this.waitChecked(hash, receipt);
  }

  /**
   * Pay a net debit committed for a settlement cycle (`payNetDebit`).
   *
   * @param payableValue - Native value to attach (non-zero only for native-asset debtors).
   */
  async payNetDebit(
    contractAddress: string,
    cycleId: Hex,
    netDebit: bigint,
    proof: Hex[],
    payableValue: bigint,
    waitOptions?: TxReceiptWaitOptions,
  ) {
    const { gas, receipt } = this.splitWaitOptions(waitOptions);
    const ch = this.clearingHouse(contractAddress);
    const args = [cycleId, netDebit, proof] as const;
    const gasLimit = gas ?? DEFAULT_CLEARING_GAS_LIMIT;
    let hash: Hex;
    try {
      hash = await this.enqueueTx(async () => {
        // The gas limit is fixed, so viem estimates nothing and a payment
        // that would revert would be mined and paid for. Run it first: a
        // revert here costs nothing and comes back typed.
        await ch.simulate.payNetDebit(args, {
          account: this.walletClient.account?.address,
          value: payableValue,
          gas: gasLimit,
        });
        return ch.write.payNetDebit(args, {
          value: payableValue,
          gas: gasLimit,
        });
      });
    } catch (error) {
      throw wrapViemError(error, "payNetDebit failed");
    }
    return this.waitChecked(hash, receipt);
  }

  /**
   * Claim a net credit committed for a settlement cycle (`claimNetCreditFor`).
   *
   * The payout goes to `creditor` — the address the committed Merkle leaf
   * names — whoever submits the transaction.
   */
  async claimNetCreditFor(
    contractAddress: string,
    creditor: string,
    cycleId: Hex,
    netCredit: bigint,
    proof: Hex[],
    waitOptions?: TxReceiptWaitOptions,
  ) {
    const { gas, receipt } = this.splitWaitOptions(waitOptions);
    const ch = this.clearingHouse(contractAddress);
    const args = [
      normalizeAddress(creditor) as Hex,
      cycleId,
      netCredit,
      proof,
    ] as const;
    const gasLimit = gas ?? DEFAULT_CLEARING_GAS_LIMIT;
    let hash: Hex;
    try {
      hash = await this.enqueueTx(async () => {
        // As in `payNetDebit`: a claim on a cycle that is not funded yet is
        // refused here, before it can be mined as a revert.
        await ch.simulate.claimNetCreditFor(args, {
          account: this.walletClient.account?.address,
          gas: gasLimit,
        });
        return ch.write.claimNetCreditFor(args, {
          gas: gasLimit,
        });
      });
    } catch (error) {
      throw wrapViemError(error, "claimNetCreditFor failed");
    }
    return this.waitChecked(hash, receipt);
  }
}
