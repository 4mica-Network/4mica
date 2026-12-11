import { type SupportedTokenInfo, SupportedTokensResponse } from '@4mica/sdk'
import { resolvePaymentFlow } from '@x402/core/server'
import type { Network, PaymentRequirements } from '@x402/core/types'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { FourMicaEvmScheme, SUPPORTED_NETWORKS } from '../src/server/scheme.js'

const USDC = '0x2222222222222222222222222222222222222222'
const OTHER = '0x3333333333333333333333333333333333333333'

const coreTokens = (...tokens: SupportedTokenInfo[]) => new SupportedTokensResponse(84532, tokens)

/** `loadSupportedTokens` is private static; widen the class so the spy is typed. */
function spyOnLoadSupportedTokens() {
  return vi.spyOn(
    FourMicaEvmScheme as unknown as {
      loadSupportedTokens: (coreUrl: string) => Promise<SupportedTokensResponse>
    },
    'loadSupportedTokens'
  )
}

describe('FourMicaEvmScheme default assets', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  // The advertised asset must be one core accepts a guarantee against, so it
  // comes from core's own token list rather than a table in this package.
  it('resolves a Money price to the stablecoin core lists for the network', async () => {
    const load = spyOnLoadSupportedTokens().mockResolvedValue(
      coreTokens(
        { symbol: 'WETH', address: OTHER, decimals: 18 },
        { symbol: 'usdc', address: USDC, decimals: 6 }
      )
    )

    const parsed = await new FourMicaEvmScheme().parsePrice('$1.50', 'eip155:84532')

    expect(parsed).toEqual({ amount: '1500000', asset: USDC, extra: {} })
    expect(load).toHaveBeenCalledTimes(1)
    expect(load).toHaveBeenCalledWith('https://base.sepolia.api.4mica.io/')
  })

  it('asks core once per network', async () => {
    const load = spyOnLoadSupportedTokens().mockResolvedValue(
      coreTokens({ symbol: 'USDC', address: USDC, decimals: 6 })
    )
    const scheme = new FourMicaEvmScheme()

    await scheme.parsePrice('$1.00', 'eip155:84532')
    await scheme.parsePrice(2, 'eip155:84532')
    await scheme.parsePrice('$1.00', 'eip155:8453')

    expect(load.mock.calls.map(([url]) => url)).toEqual([
      'https://base.sepolia.api.4mica.io/',
      'https://base.api.4mica.io/',
    ])
  })

  it('retries after a failed lookup instead of caching the failure', async () => {
    const load = spyOnLoadSupportedTokens()
      .mockRejectedValueOnce(new Error('core unreachable'))
      .mockResolvedValue(coreTokens({ symbol: 'USDC', address: USDC, decimals: 6 }))
    const scheme = new FourMicaEvmScheme()

    await expect(scheme.parsePrice('$1.00', 'eip155:84532')).rejects.toThrow('core unreachable')
    await expect(scheme.parsePrice('$1.00', 'eip155:84532')).resolves.toMatchObject({
      asset: USDC,
    })
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('honours a core URL override and a custom stablecoin symbol', async () => {
    const load = spyOnLoadSupportedTokens().mockResolvedValue(
      coreTokens(
        { symbol: 'USDC', address: USDC, decimals: 6 },
        { symbol: 'EURC', address: OTHER, decimals: 6 }
      )
    )
    const scheme = new FourMicaEvmScheme({
      coreUrls: { 'eip155:84532': 'http://localhost:3000/' },
      stablecoinSymbol: 'EURC',
    })

    const parsed = await scheme.parsePrice('$0.10', 'eip155:84532')

    expect(parsed).toEqual({ amount: '100000', asset: OTHER, extra: {} })
    expect(load).toHaveBeenCalledWith('http://localhost:3000/')
  })

  it('rejects a network with no known core without calling out', async () => {
    const load = spyOnLoadSupportedTokens()

    await expect(new FourMicaEvmScheme().parsePrice('$1.00', 'eip155:137')).rejects.toThrow(
      /No core API URL known for network eip155:137/
    )
    expect(load).not.toHaveBeenCalled()
  })

  it('rejects when core lists no such stablecoin', async () => {
    spyOnLoadSupportedTokens().mockResolvedValue(
      coreTokens({ symbol: 'WETH', address: OTHER, decimals: 18 })
    )

    await expect(new FourMicaEvmScheme().parsePrice('$1.00', 'eip155:84532')).rejects.toThrow(
      `USDC is not accepted on eip155:84532; accepted: WETH (${OTHER})`
    )
  })

  it('rejects when two tokens core lists report the stablecoin symbol', async () => {
    spyOnLoadSupportedTokens().mockResolvedValue(
      coreTokens(
        { symbol: 'USDC', address: USDC, decimals: 6 },
        { symbol: 'usdc', address: OTHER, decimals: 6 }
      )
    )

    await expect(new FourMicaEvmScheme().parsePrice('$1.00', 'eip155:84532')).rejects.toMatchObject(
      {
        name: 'AmbiguousTokenError',
        message: expect.stringContaining('USDC matches more than one accepted token'),
      }
    )
  })

  it('passes an explicit AssetAmount through without asking core', async () => {
    const load = spyOnLoadSupportedTokens()

    const parsed = await new FourMicaEvmScheme().parsePrice(
      { amount: '5', asset: USDC },
      'eip155:84532'
    )

    expect(parsed).toEqual({ amount: '5', asset: USDC, extra: {} })
    expect(load).not.toHaveBeenCalled()
  })

  it('has a hosted core for every supported network', async () => {
    spyOnLoadSupportedTokens().mockResolvedValue(
      coreTokens({ symbol: 'USDC', address: USDC, decimals: 6 })
    )
    const scheme = new FourMicaEvmScheme()

    for (const network of SUPPORTED_NETWORKS) {
      await expect(scheme.parsePrice('$1.00', network)).resolves.toMatchObject({ asset: USDC })
    }
  })
})

describe('FourMicaEvmScheme Money prices', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function parse(price: string | number) {
    spyOnLoadSupportedTokens().mockResolvedValue(
      coreTokens({ symbol: 'USDC', address: USDC, decimals: 6 })
    )
    return new FourMicaEvmScheme().parsePrice(price, 'eip155:84532')
  }

  it.each([
    ['$0.10', '100000'],
    [' $1.50 ', '1500000'],
    ['2', '2000000'],
    ['$0.000001', '1'],
    ['$0.0000010', '1'],
    [0.1, '100000'],
    [2, '2000000'],
    [1e-6, '1'],
  ])('converts %j to %s base units', async (price, amount) => {
    await expect(parse(price)).resolves.toEqual({ amount, asset: USDC, extra: {} })
  })

  it('rejects a price with more decimal places than the token has', async () => {
    await expect(parse('$0.0000015')).rejects.toMatchObject({
      name: 'AmountPrecisionError',
    })
  })

  it('rejects a price too small for the token instead of producing garbage', async () => {
    await expect(parse('$0.0000001')).rejects.toMatchObject({ name: 'AmountPrecisionError' })
    await expect(parse(1e-7)).rejects.toMatchObject({ name: 'AmountPrecisionError' })
  })

  it.each([
    '1.5abc',
    '$1,000.00',
    '1e-7',
    '-1',
    '$',
    '',
    '.5',
    '$$1',
  ])('rejects the malformed price %j', async (price) => {
    await expect(parse(price)).rejects.toMatchObject({ name: 'InvalidParamsError' })
  })

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -0.1])('rejects the number %s', async (price) => {
    await expect(parse(price)).rejects.toThrow(/Invalid money amount/)
  })

  it('hands custom money parsers the parsed number', async () => {
    const custom = vi.fn().mockResolvedValue({ amount: '7', asset: OTHER, extra: {} })
    const scheme = new FourMicaEvmScheme().registerMoneyParser(custom)

    await expect(scheme.parsePrice('$0.0000001', 'eip155:84532')).resolves.toEqual({
      amount: '7',
      asset: OTHER,
      extra: {},
    })
    expect(custom).toHaveBeenCalledWith(1e-7, 'eip155:84532')
  })
})

const PAY_TO = '0x1111111111111111111111111111111111111111'

const requirements = (extra?: Record<string, unknown>): PaymentRequirements => ({
  scheme: '4mica-credit',
  network: 'eip155:84532',
  asset: USDC,
  amount: '1000',
  payTo: PAY_TO,
  maxTimeoutSeconds: 300,
  extra: extra ?? {},
})

const kind = { x402Version: 2, scheme: '4mica-credit', network: 'eip155:84532' as Network }

describe('FourMicaEvmScheme.enhancePaymentRequirements', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  // A payer reads core's EIP-712 domain from the core it signs the active
  // cycle against, so the requirements go out as built, with no call to core.
  it('returns the requirements unchanged, without asking core for anything', async () => {
    const load = spyOnLoadSupportedTokens()
    const validation = { validator: 'validator-id', subject: `0x${'42'.repeat(32)}` }
    const built = requirements({ validation, rpcUrl: 'http://localhost:3000/' })

    await expect(new FourMicaEvmScheme().enhancePaymentRequirements(built, kind, [])).resolves.toBe(
      built
    )
    expect(built.extra).toEqual({ validation, rpcUrl: 'http://localhost:3000/' })
    expect(load).not.toHaveBeenCalled()
  })
})

describe('FourMicaEvmScheme payment flows', () => {
  const scheme = new FourMicaEvmScheme()

  it('settles after the handler unless asked otherwise', () => {
    expect(resolvePaymentFlow(scheme, requirements({})).paymentFlow).toBe('authorization')
  })

  it('settles before the handler when the requirements ask for upfront', () => {
    const upfront = requirements({ paymentFlow: 'upfront' })
    expect(resolvePaymentFlow(scheme, upfront).paymentFlow).toBe('upfront')
  })

  it('refuses escrow, which needs a second settlement core has no use for', () => {
    expect(() => resolvePaymentFlow(scheme, requirements({ paymentFlow: 'escrow' }))).toThrow(
      /does not support paymentFlow "escrow"/
    )
  })
})
