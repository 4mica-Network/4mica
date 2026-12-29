import { Client, FourMica, parseChallenges, parseReceipt } from '@4mica/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  CYCLE,
  fakeClient,
  fakeFacilitator,
  GUARANTEE,
  KEY,
  PAYER,
  SELLER,
  USDC,
} from '../../tests/helpers.js'
import { ORIGIN, startApp } from './helpers.js'

const PAID = `${ORIGIN}/paid`

let facilitator: ReturnType<typeof fakeFacilitator>
let seller: ReturnType<typeof startApp>

beforeEach(() => {
  facilitator = fakeFacilitator()
  seller = startApp({}, { fetch: facilitator.fetch, now: () => Date.UTC(2026, 0, 1) })
  vi.spyOn(Client, 'connect').mockResolvedValue(fakeClient().asClient)
})

afterEach(() => {
  vi.restoreAllMocks()
})

const sellerFetch = ((input: RequestInfo | URL, init?: RequestInit) =>
  seller.app(new Request(input, init))) as typeof fetch

const connect = () =>
  FourMica.connect({ privateKey: KEY, network: 'base-sepolia', fetch: sellerFetch })

describe('GET /paid', () => {
  it('asks for a clearing charge in the token core lists', async () => {
    const response = await seller.get('/paid')

    expect(response.status).toBe(402)
    const header = response.headers.get('WWW-Authenticate') ?? ''
    expect(header.startsWith('Payment ')).toBe(true)
    const [challenge] = parseChallenges(header)
    expect(challenge).toMatchObject({ method: 'clearing', intent: 'charge', realm: 'seller.test' })
    expect(challenge?.request).toEqual({
      amount: '1000',
      currency: USDC,
      methodDetails: { chainId: 84532 },
      recipient: SELLER,
    })
    expect(facilitator.calls).toEqual([])
  })

  it('points the unpaid answer at its own page, not at another wallet', async () => {
    const response = await seller.get('/paid')

    expect(response.headers.get('content-type')).toBe('application/problem+json')
    const [challenge] = parseChallenges(response.headers.get('WWW-Authenticate') ?? '')
    const problem = await response.json()
    expect(problem).toMatchObject({
      type: 'https://paymentauth.org/problems/payment-required',
      status: 402,
      challengeId: challenge?.id,
    })
    expect(problem.hint).toContain('0.001 USDC')
    expect(problem.hint).toContain(`npx -y @4mica/cli fetch ${PAID} --json`)
    expect(problem.hint).toContain(`${ORIGIN}/try.md`)
    expect(problem.hint).not.toContain('mpp.dev')
  })

  it('serves a 4Mica buyer and hands back a clearing receipt', async () => {
    const buyer = await connect()

    const response = await buyer.fetch(PAID)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      paid: true,
      method: 'clearing',
      servedAt: '2026-01-01T00:00:00.000Z',
    })
    const receipt = parseReceipt(response.headers.get('Payment-Receipt') ?? '')
    expect(receipt).toMatchObject({ method: 'clearing', status: 'success', guarantee: GUARANTEE })
    expect(receipt.reference.startsWith(`${CYCLE}:0x`)).toBe(true)
    expect(buyer.paymentFor(response)).toMatchObject({ protocol: 'mpp', amount: '0.001' })
    const [settled] = facilitator.settled()
    expect(settled?.body.paymentRequirements).toMatchObject({ amount: '1000', payTo: SELLER })
    expect(settled?.body.paymentPayload.payload.payload.user_address).toBe(PAYER)
  })

  it("hands the facilitator's refusal back as a 402", async () => {
    facilitator.settlements.push({
      success: false,
      errorReason: 'invalid_4mica_credit_payer_not_registered',
      errorMessage: 'user not registered',
      payer: PAYER,
      network: 'eip155:84532',
      extra: { retryable: false },
    })
    const buyer = await connect()

    const response = await buyer.fetch(PAID)

    expect(response.status).toBe(402)
    expect(response.headers.get('Payment-Receipt')).toBeNull()
    const problem = await response.json()
    expect(problem).toMatchObject({
      type: 'https://paymentauth.org/problems/verification-failed',
      details: { errorReason: 'invalid_4mica_credit_payer_not_registered' },
    })
    expect(problem.hint ?? '').not.toContain('try.md')
  })

  it('answers 503 while core cannot be reached, and recovers when it can', async () => {
    let down = true
    const fetchFn = ((input: RequestInfo | URL, init?: RequestInit) =>
      down
        ? Promise.reject(new Error('connect ECONNREFUSED'))
        : facilitator.fetch(input, init)) as typeof fetch
    const flaky = startApp({}, { fetch: fetchFn })

    const failed = await flaky.get('/paid')
    expect(failed.status).toBe(503)
    expect((await failed.json()).error).toBe('unavailable')

    down = false
    expect((await flaky.get('/paid')).status).toBe(402)
  })
})
