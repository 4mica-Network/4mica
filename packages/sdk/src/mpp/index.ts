import { Asset } from "@/client/model";
import { MppError } from "@/errors";
import type { PaymentRequest } from "@/models";
import { serializeCredential } from "@/mpp/challenge";
import {
  creditCharge,
  creditReqId,
  isExpired,
  type MppChallenge,
  type MppCredential,
  type MppSignedCharge,
} from "@/mpp/models";
import type { FlowSigner } from "@/x402";

export * from "@/mpp/challenge";
export * from "@/mpp/models";

export class MppFlow {
  constructor(private readonly signer: FlowSigner) {}

  static fromClient(client: FlowSigner): MppFlow {
    return new MppFlow(client);
  }

  async signCharge(challenge: MppChallenge): Promise<MppSignedCharge> {
    const charge = creditCharge(challenge);
    if (isExpired(challenge)) {
      throw new MppError(`challenge ${challenge.id} has expired`);
    }
    let request: PaymentRequest;
    try {
      const fresh = await this.signer.newPayment(
        charge.recipient,
        charge.amount,
        Asset.coerce(charge.asset),
      );
      const bound = fresh.with({
        recipientAddress: String(challenge.request.recipient).trim(),
        reqId: creditReqId(challenge),
      });
      request = await this.signer.signPayment(
        charge.validation ? bound.withValidation(charge.validation) : bound,
      );
    } catch (err) {
      if (err instanceof MppError) throw err;
      throw new MppError(
        `failed to sign payment: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const credential: MppCredential = {
      challenge: challenge.echo,
      payload: {
        payment: request.payload.toPayload(),
        signature: request.signature,
      },
      source: `did:pkh:eip155:${charge.chainId}:${request.payload.userAddress}`,
    };
    return {
      credential,
      header: serializeCredential(credential),
      request,
      reqId: request.payload.reqId,
    };
  }
}
