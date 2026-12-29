import { PaymentRequestPayload, RpcProxy } from '@4mica/sdk'
import { resolveToken } from '@4mica/sdk/amounts'
import { resolveNetwork } from '@4mica/sdk/networks'
import { type Challenge, type Credential, Errors, Method, Receipt } from 'mppx'
import { challengeHash } from 'mppx/evm'

import * as Methods from '../methods.js'
import { type CreditPayment, Facilitator, type FacilitatorExtra } from './facilitator.js'

export * from './facilitator.js'

export interface ChargeAsset {
  address: string
  decimals: number
}

export interface ChargeConfig {
  network: string
  recipient: string
  asset?: string | ChargeAsset
  coreUrl?: string
  facilitatorUrl?: string
  fetch?: typeof fetch
}

export interface ChargeDefaults {
  chainId: number
  currency: string
  decimals: number
  recipient: string
}

export type ChargeServer = Method.Server<typeof Methods.charge, ChargeDefaults>

type ChargeCredential = Credential.Credential<
  Methods.ChargePayload,
  Challenge.Challenge<Methods.ChargeRequest>
>

function refused(
  reason: string | undefined,
  message: string | undefined,
  extra: FacilitatorExtra | undefined
): Errors.VerificationFailedError {
  const errorReason = reason ?? 'payment_refused'
  return new Errors.VerificationFailedError({
    reason: message ? `${errorReason}: ${message}` : errorReason,
    details: {
      errorReason,
      ...(message ? { errorMessage: message } : {}),
      ...(extra ? { extra } : {}),
    },
  })
}

function read(credential: ChargeCredential) {
  const { challenge, payload } = credential
  let signed: PaymentRequestPayload
  try {
    signed = PaymentRequestPayload.fromRpc(payload.payment)
  } catch (err) {
    throw new Errors.VerificationFailedError({
      reason: err instanceof Error ? err.message : 'malformed payment',
    })
  }
  if (signed.reqId !== BigInt(challengeHash(challenge))) {
    throw new Errors.VerificationFailedError({
      reason: 'payment request id is not bound to this challenge',
    })
  }
  const { request } = challenge
  const source = `did:pkh:eip155:${request.methodDetails.chainId}:${signed.userAddress}`
  if (credential.source && credential.source.toLowerCase() !== source.toLowerCase()) {
    throw new Errors.VerificationFailedError({ reason: 'credential source is not the payer' })
  }
  const payment: CreditPayment = {
    chainId: request.methodDetails.chainId,
    asset: request.currency,
    amount: request.amount,
    payTo: request.recipient,
    validation: request.methodDetails.validation,
    payment: payload.payment,
    signature: payload.signature,
  }
  return { payment, signed, source }
}

async function resolveAsset(config: ChargeConfig, coreUrl: string | undefined, caip2: string) {
  if (typeof config.asset === 'object') return config.asset
  if (!coreUrl) {
    throw new Error(`no core API URL known for ${config.network}; pass coreUrl or an asset address`)
  }
  const { tokens } = await new RpcProxy(coreUrl, config.fetch).getSupportedTokens()
  const token = resolveToken(tokens, config.asset ?? 'USDC', {
    network: caip2,
    nativeSymbol: resolveNetwork(caip2)?.info.nativeSymbol,
  })
  return { address: token.address, decimals: token.decimals }
}

export async function charge(config: ChargeConfig): Promise<ChargeServer> {
  const hosted = resolveNetwork(config.network)?.info
  const chainId = hosted?.chainId ?? Number(/^eip155:(\d+)$/.exec(config.network.trim())?.[1])
  if (!Number.isSafeInteger(chainId)) {
    throw new Error(`unknown network "${config.network}"; use a hosted shorthand or a CAIP-2 id`)
  }
  const facilitatorUrl = config.facilitatorUrl ?? hosted?.facilitatorUrl
  if (!facilitatorUrl) {
    throw new Error(`no facilitator known for ${config.network}; pass facilitatorUrl`)
  }
  const asset = await resolveAsset(config, config.coreUrl ?? hosted?.rpcUrl, `eip155:${chainId}`)
  const facilitator = new Facilitator(facilitatorUrl, config.fetch)

  return Method.toServer(Methods.charge, {
    defaults: {
      chainId,
      currency: asset.address,
      decimals: asset.decimals,
      recipient: config.recipient,
    },

    async validate({ credential, operation }) {
      const { payment, signed, source } = read(credential)
      if (operation !== 'broadcast') {
        const verified = await facilitator.verify(payment)
        if (!verified.isValid) {
          throw refused(verified.invalidReason, verified.invalidMessage, verified.extra)
        }
      }
      return {
        challenge: credential.challenge,
        credential,
        details: { payer: signed.userAddress },
        intent: Methods.INTENT,
        method: Methods.METHOD,
        payer: signed.userAddress,
        request: credential.challenge.request,
        source,
      }
    },

    async broadcast({ credential }) {
      const { payment, signed } = read(credential)
      const settled = await facilitator.settle(payment)
      if (!settled.success) {
        throw refused(settled.errorReason, settled.errorMessage, settled.extra)
      }
      return Receipt.from({
        method: Methods.METHOD,
        reference: Methods.receiptReference(signed.cycleId, signed.reqId),
        status: 'success',
        timestamp: new Date().toISOString(),
        ...(settled.extra?.receipt ? { guarantee: settled.extra.receipt } : {}),
      })
    },
  })
}

export const clearing = { charge }
