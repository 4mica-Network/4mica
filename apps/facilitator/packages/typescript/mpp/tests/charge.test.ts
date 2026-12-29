import {
  base64UrlToUtf8,
  Client,
  creditReqId,
  FourMica,
  MppFlow,
  parseChallenges,
  parseReceipt,
  serializeCredential,
} from '@4mica/sdk'
import { Errors } from 'mppx'
import { Mppx as MppxClient } from 'mppx/client'
import { challengeHash } from 'mppx/evm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { clearing as clientClearing } from '../src/client/index.js'
import { receiptReference } from '../src/methods.js'
import { clearing } from '../src/server/index.js'
import {
  CORE,
  CYCLE,
  FACILITATOR,
  fakeClient,
  fakeFacilitator,
  GUARANTEE,
  KEY,
  PAYER,
  REALM,
  SELLER,
  startSeller,
  URL_,
  USDC,
} from './helpers.js'

let facilitator: ReturnType<typeof fakeFacilitator>
let seller: Awaited<ReturnType<typeof startSeller>>
let payer: ReturnType<typeof fakeClient>

beforeEach(async () => {
  facilitator = fakeFacilitator()
  seller = await startSeller(facilitator)
  payer = fakeClient()
  vi.spyOn(Client, 'connect').mockResolvedValue(payer.asClient)
})

afterEach(() => {
  vi.restoreAllMocks()
})

const connect = () =>
  FourMica.connect({ privateKey: KEY, network: 'base-sepolia', fetch: seller.fetch })

async function challenge() {
  const response = await seller.fetch(URL_)
  const [parsed] = parseChallenges(response.headers.get('WWW-Authenticate') ?? '')
  if (!parsed) throw new Error('no challenge')
  return { response, challenge: parsed }
}

describe('clearing/charge challenge', () => {
  it('asks in base units of the asset, on the chain 4Mica settles on', async () => {
    const { response, challenge: asked } = await challenge()

    expect(response.status).toBe(402)
    expect(asked).toMatchObject({ method: 'clearing', intent: 'charge', realm: REALM })
    expect(asked.request).toEqual({
      amount: '10000',
      currency: USDC,
      methodDetails: { chainId: 84532 },
      recipient: SELLER,
    })
    expect(Date.parse(asked.expires ?? '')).toBeGreaterThan(Date.now())
  })

  it('prices in the stablecoin core lists when no asset is given', async () => {
    const method = await clearing.charge({
      network: 'eip155:84532',
      recipient: SELLER,
      coreUrl: CORE,
      facilitatorUrl: FACILITATOR,
      fetch: facilitator.fetch,
    })
    expect(method.defaults).toEqual({
      chainId: 84532,
      currency: USDC,
      decimals: 6,
      recipient: SELLER,
    })
  })

  it('needs a facilitator and a network it can place', async () => {
    await expect(clearing.charge({ network: 'eip155:31337', recipient: SELLER })).rejects.toThrow(
      /pass facilitatorUrl/
    )
    await expect(clearing.charge({ network: 'nowhere', recipient: SELLER })).rejects.toThrow(
      /unknown network/
    )
  })
})

describe('a 4Mica buyer paying an mppx seller over HTTP', () => {
  it('pays, gets the resource and a receipt carrying the guarantee', async () => {
    const buyer = await connect()

    const response = await buyer.fetch(URL_)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ paid: true })
    const receipt = parseReceipt(response.headers.get('Payment-Receipt') ?? '')
    expect(receipt).toMatchObject({ method: 'clearing', status: 'success', guarantee: GUARANTEE })
    expect(receipt.reference).toMatch(new RegExp(`^${CYCLE}:0x[0-9a-f]{64}$`))
    expect(buyer.paymentFor(response)).toMatchObject({
      protocol: 'mpp',
      network: 'eip155:84532',
      amount: '0.01',
      payTo: SELLER,
    })
  })

  it('settles once through the facilitator as a 4mica-credit payment', async () => {
    const buyer = await connect()
    await buyer.fetch(URL_)
    const sent = seller.requests[1]?.headers.get('Authorization') ?? ''
    const answered = JSON.parse(base64UrlToUtf8(sent.slice('Payment '.length))).challenge

    expect(facilitator.calls.map((call) => call.path)).toEqual(['settle'])
    const [{ body }] = facilitator.settled()
    const requirements = {
      scheme: '4mica-credit',
      network: 'eip155:84532',
      asset: USDC,
      amount: '10000',
      payTo: SELLER,
      extra: {},
    }
    expect(body.x402Version).toBe(2)
    expect(body.paymentRequirements).toEqual(requirements)
    expect(body.paymentPayload.accepted).toEqual(requirements)
    expect(body.paymentPayload.payload.payload).toMatchObject({
      user_address: PAYER,
      recipient_address: SELLER,
      asset_address: USDC,
      amount: '0x2710',
    })
    expect(answered.realm).toBe(REALM)
    expect(BigInt(body.paymentPayload.payload.payload.req_id)).toBe(BigInt(challengeHash(answered)))
    expect(creditReqId(answered)).toBe(BigInt(challengeHash(answered)))
  })

  it('hands a refusal the payer cannot fix back as a 402 problem', async () => {
    facilitator.settlements.push({
      success: false,
      errorReason: 'invalid_4mica_credit_insufficient_funds',
      errorMessage: 'not enough collateral',
      extra: { retryable: false, details: { available: '0x0' } },
    })
    const buyer = await connect()

    const response = await buyer.fetch(URL_)

    expect(response.status).toBe(402)
    expect(response.headers.get('Content-Type')).toBe('application/problem+json')
    expect(await response.json()).toMatchObject({
      type: 'https://paymentauth.org/problems/verification-failed',
      details: {
        errorReason: 'invalid_4mica_credit_insufficient_funds',
        errorMessage: 'not enough collateral',
        extra: { retryable: false, details: { available: '0x0' } },
      },
    })
    expect(buyer.paymentFor(response)).toBeUndefined()
  })

  it('checkpoints when core asks and pays the same challenge again', async () => {
    facilitator.settlements.push({
      success: false,
      errorReason: 'invalid_4mica_credit_checkpoint_required',
      extra: { retryable: true },
    })
    const buyer = await connect()

    const response = await buyer.fetch(URL_)

    expect(response.status).toBe(200)
    expect(payer.client.payment.checkpointActiveCycle).toHaveBeenCalledWith(USDC)
    const [first, second] = facilitator.settled().map((call) => call.body.paymentPayload.payload)
    expect(second.payload.req_id).toBe(first.payload.req_id)
  })
})

describe('the receipt reference', () => {
  it('keeps the request id at 32 bytes when it starts with zeros', () => {
    expect(receiptReference(CYCLE, 1n)).toBe(`${CYCLE}:0x${'0'.repeat(63)}1`)
    expect(receiptReference(CYCLE, 2n ** 256n - 1n)).toBe(`${CYCLE}:0x${'f'.repeat(64)}`)
  })
})

describe('what the seller refuses before the facilitator sees it', () => {
  const pay = (header: string) => seller.fetch(URL_, { headers: { Authorization: header } })

  it('a payment whose request id is not bound to the challenge', async () => {
    const { challenge: asked } = await challenge()
    const { credential } = await MppFlow.fromClient(payer.asClient).signCharge(asked)
    credential.payload.payment.req_id = '0x1'

    const response = await pay(serializeCredential(credential))

    expect(response.status).toBe(402)
    expect((await response.json()).detail).toMatch(/not bound to this challenge/)
    expect(facilitator.calls).toEqual([])
  })

  it('a signature that is not hex', async () => {
    const { challenge: asked } = await challenge()
    const { credential } = await MppFlow.fromClient(payer.asClient).signCharge(asked)
    credential.payload.signature = 'not-a-signature'

    const response = await pay(serializeCredential(credential))

    expect(response.status).toBe(402)
    expect(facilitator.calls).toEqual([])
  })

  it('a credential that names someone else as its source', async () => {
    const { challenge: asked } = await challenge()
    const { credential } = await MppFlow.fromClient(payer.asClient).signCharge(asked)
    credential.source = `did:pkh:eip155:84532:${SELLER}`

    const response = await pay(serializeCredential(credential))

    expect(response.status).toBe(402)
    expect(facilitator.calls).toEqual([])
  })

  it('a challenge it did not issue', async () => {
    const { challenge: asked } = await challenge()
    asked.echo.id = 'forged'
    const { header } = await MppFlow.fromClient(payer.asClient).signCharge({
      ...asked,
      id: 'forged',
    })

    expect((await pay(header)).status).toBe(402)
    expect(facilitator.calls).toEqual([])
  })
})

describe('checking a credential without settling it', () => {
  it("asks the facilitator's /verify and reports the payer", async () => {
    const { challenge: asked } = await challenge()
    const { header } = await MppFlow.fromClient(payer.asClient).signCharge(asked)

    const validation = await seller.mppx.validateCredential(header)

    expect(validation.payer).toBe(PAYER)
    expect(facilitator.calls.map((call) => call.path)).toEqual(['verify'])
  })

  it("raises the facilitator's reason when the payment is invalid", async () => {
    facilitator.verifications.push({
      isValid: false,
      invalidReason: 'invalid_4mica_credit_signature',
      invalidMessage: 'bad signature',
    })
    const { challenge: asked } = await challenge()
    const { header } = await MppFlow.fromClient(payer.asClient).signCharge(asked)

    const failure = await seller.mppx.validateCredential(header).catch((err: unknown) => err)

    expect(failure).toBeInstanceOf(Errors.VerificationFailedError)
    expect((failure as Errors.VerificationFailedError).details).toMatchObject({
      errorReason: 'invalid_4mica_credit_signature',
    })
  })
})

describe('an mppx client with the clearing method', () => {
  it('pays the same seller', async () => {
    const mppx = MppxClient.create({
      methods: [clientClearing.charge({ client: payer.asClient })],
      fetch: seller.fetch,
      polyfill: false,
    })

    const response = await mppx.fetch(URL_)

    expect(response.status).toBe(200)
    expect(parseReceipt(response.headers.get('Payment-Receipt') ?? '').method).toBe('clearing')
    expect(facilitator.settled()).toHaveLength(1)
  })
})
