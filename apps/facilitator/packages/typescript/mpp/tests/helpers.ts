import { type Client, PaymentRequest, PaymentRequestPayload } from '@4mica/sdk'
import { Mppx } from 'mppx/server'
import { vi } from 'vitest'

import { clearing, type SettleResponse, type VerifyResponse } from '../src/server/index.js'

export const KEY = `0x${'11'.repeat(32)}`
export const PAYER = '0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A'
export const SELLER = '0x90F79bf6EB2c4f870365E785982E1f101E93b906'
export const USDC = '0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f'
export const CYCLE = `0x${'22'.repeat(32)}`
export const FACILITATOR = 'https://facilitator.test'
export const CORE = 'https://core.test'
export const REALM = 'seller.test'
export const URL_ = 'https://seller.test/paid'
export const GUARANTEE = { receipt: `0x${'ab'.repeat(256)}`, signature: `0x${'cd'.repeat(65)}` }

const SECRET = 'mpp-test-secret-key-that-is-long-enough-0123456789'

export interface FacilitatorCall {
  path: string
  body: {
    x402Version: number
    paymentPayload: {
      accepted: Record<string, unknown>
      payload: { payload: Record<string, string>; signature: string }
    }
    paymentRequirements: Record<string, unknown>
  }
}

export function fakeFacilitator() {
  const calls: FacilitatorCall[] = []
  const settlements: SettleResponse[] = []
  const verifications: VerifyResponse[] = []
  const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url === `${CORE}/core/tokens`) {
      return Response.json({
        chain_id: 84532,
        tokens: [{ symbol: 'USDC', address: USDC, decimals: 6 }],
      })
    }
    const path = url.slice(FACILITATOR.length + 1)
    const body = JSON.parse(String(init?.body)) as FacilitatorCall['body']
    calls.push({ path, body })
    const payer = body.paymentPayload.payload.payload.user_address
    if (path === 'verify') {
      return Response.json(verifications.shift() ?? { isValid: true, payer })
    }
    return Response.json(
      settlements.shift() ?? {
        success: true,
        payer,
        transaction: '',
        network: 'eip155:84532',
        extra: { receipt: GUARANTEE },
      }
    )
  })
  return {
    calls,
    settlements,
    verifications,
    fetch: fetchFn as unknown as typeof fetch,
    settled: () => calls.filter((call) => call.path === 'settle'),
  }
}

export function fakeClient(address = PAYER) {
  const client = {
    signerAddress: address,
    ctx: { chainId: 84532 },
    tokens: {
      supported: async () => ({ tokens: [{ symbol: 'USDC', address: USDC, decimals: 6 }] }),
    },
    newPayment: async (recipient: string, amount: bigint, asset: { erc20Token?: string | null }) =>
      PaymentRequestPayload.new({
        userAddress: address,
        recipientAddress: recipient,
        cycleId: CYCLE,
        reqId: 1n,
        amount,
        timestamp: 1_700_000_000,
        erc20Token: asset.erc20Token,
      }),
    signPayment: async (payload: PaymentRequestPayload) =>
      new PaymentRequest(payload, `0x${'11'.repeat(65)}`),
    payment: {
      activeCycle: vi.fn(async () => ({})),
      checkpointActiveCycle: vi.fn(async () => undefined),
      checkpointCycle: vi.fn(async () => undefined),
    },
    aclose: async () => undefined,
  }
  return { client, asClient: client as unknown as Client }
}

export async function chargeMethod(facilitator: ReturnType<typeof fakeFacilitator>) {
  return clearing.charge({
    network: 'base-sepolia',
    recipient: SELLER,
    asset: { address: USDC, decimals: 6 },
    facilitatorUrl: FACILITATOR,
    fetch: facilitator.fetch,
  })
}

export async function startSeller(facilitator: ReturnType<typeof fakeFacilitator>) {
  const mppx = Mppx.create({
    methods: [await chargeMethod(facilitator)],
    realm: REALM,
    secretKey: SECRET,
  })
  const handle = async (request: Request): Promise<Response> => {
    const result = await mppx.charge({ amount: '0.01' })(request)
    if (result.status === 402) return result.challenge
    return result.withReceipt(Response.json({ paid: true }))
  }
  const requests: Request[] = []
  const fetchFn = ((input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    requests.push(request.clone())
    return handle(request)
  }) as typeof fetch
  return { mppx, handle, fetch: fetchFn, requests }
}
