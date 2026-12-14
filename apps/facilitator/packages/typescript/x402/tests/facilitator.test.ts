import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  FACILITATOR_URLS,
  FourMicaFacilitatorClient,
  hostedFacilitatorClients,
} from '../src/server/facilitator.js'

const REQUIREMENTS = {
  scheme: '4mica-credit',
  network: 'eip155:84532',
  asset: '0x2222222222222222222222222222222222222222',
  amount: '10',
  payTo: '0x1111111111111111111111111111111111111111',
}
const PAYLOAD = {
  x402Version: 2,
  accepted: REQUIREMENTS,
  payload: { payload: { version: 'v1' }, signature: '0x1234' },
}
const RECEIPT = { receipt: `0x${'11'.repeat(32)}`, signature: `0x${'22'.repeat(65)}` }

function respondWith(body: unknown, status = 200) {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function settle() {
  return new FourMicaFacilitatorClient({ url: 'https://facilitator.example' }).settle(
    PAYLOAD as never,
    REQUIREMENTS as never
  )
}

describe('FourMicaFacilitatorClient', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('lifts the guarantee receipt out of extra', async () => {
    const fetchMock = respondWith({
      success: true,
      payer: '0x9999999999999999999999999999999999999999',
      transaction: '',
      network: 'eip155:84532',
      extra: { receipt: RECEIPT },
    })

    const result = await settle()

    expect(result.success).toBe(true)
    expect(result.transaction).toBe('')
    expect(result.network).toBe('eip155:84532')
    expect(result.payer).toBe('0x9999999999999999999999999999999999999999')
    expect(result.receipt).toEqual(RECEIPT)

    const body = String(fetchMock.mock.calls[0]?.[1]?.body)
    expect(body).toContain('"x402Version":2')
    expect(body).toContain('"version":"v1"')
  })

  it('leaves receipt empty when extra carries none, or a BLS-shaped one', async () => {
    respondWith({ success: true, transaction: '', network: 'eip155:84532' })
    expect((await settle()).receipt).toBeUndefined()

    respondWith({
      success: true,
      transaction: '',
      network: 'eip155:84532',
      extra: { receipt: { claims: '0xaa', signature: '0xbb' } },
    })
    expect((await settle()).receipt).toBeUndefined()
  })

  it('returns a refusal whole, extra included', async () => {
    respondWith({
      success: false,
      errorReason: 'invalid_4mica_credit_checkpoint_required',
      errorMessage: 'checkpoint required',
      transaction: '',
      network: 'eip155:84532',
      extra: { retryable: false, details: { uncheckpointed: 64 } },
    })

    const result = await settle()

    expect(result.success).toBe(false)
    expect(result.errorReason).toBe('invalid_4mica_credit_checkpoint_required')
    expect(result.errorMessage).toBe('checkpoint required')
    expect(result.extra).toEqual({ retryable: false, details: { uncheckpointed: 64 } })
    expect(result.receipt).toBeUndefined()
  })

  it('throws on a non-200 response', async () => {
    respondWith('unsupported x402Version 3', 422)
    await expect(settle()).rejects.toThrow('unsupported x402Version 3')
  })

  it('narrows /supported to the networks it was given', async () => {
    const kind = (network: string) => ({ x402Version: 2, scheme: '4mica-credit', network })
    respondWith({
      kinds: [kind('eip155:84532'), kind('eip155:8453')],
      extensions: [],
      signers: {},
    })

    const client = new FourMicaFacilitatorClient({
      url: 'https://facilitator.example',
      networks: ['eip155:8453'],
    })

    expect((await client.getSupported()).kinds).toEqual([kind('eip155:8453')])
  })
})

describe('hostedFacilitatorClients', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('routes the Sepolias to the testnet facilitator and the mainnets to the mainnet one', () => {
    expect(FACILITATOR_URLS).toEqual({
      'eip155:84532': 'https://testnet.payment.4mica.io',
      'eip155:11155111': 'https://testnet.payment.4mica.io',
      'eip155:8453': 'https://payment.4mica.io',
      'eip155:1': 'https://payment.4mica.io',
    })
    const clients = hostedFacilitatorClients([
      'eip155:84532',
      'eip155:11155111',
      'eip155:8453',
      'eip155:1',
    ])

    expect(clients.map((client) => client.url)).toEqual([
      'https://testnet.payment.4mica.io',
      'https://testnet.payment.4mica.io',
      'https://payment.4mica.io',
      'https://payment.4mica.io',
    ])
  })
})
