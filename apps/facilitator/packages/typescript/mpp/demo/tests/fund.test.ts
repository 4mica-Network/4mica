import { describe, expect, it } from 'vitest'

import { OTHER_WALLET, startApp, WALLET } from './helpers.js'

const wallet = (n: number) => `0x${n.toString(16).padStart(40, '0')}`

describe('POST /fund', () => {
  it('mints the grant to the address and answers with the transaction', async () => {
    const { fund, funding } = startApp()

    const response = await fund({ address: WALLET.toLowerCase() })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      address: WALLET,
      amount: '1',
      asset: 'USDC',
      transaction: `0x${'1'.padStart(64, '0')}`,
    })
    expect(funding.minted).toEqual([WALLET])
  })

  it.each([
    ['no body', ''],
    ['not JSON', 'address=0x1'],
    ['no address', {}],
    ['a short address', { address: '0x1234' }],
    ['a number', { address: 7 }],
    ['an array', [WALLET]],
    ['an oversized body', { address: WALLET, padding: 'x'.repeat(2000) }],
  ])('refuses %s', async (_name, body) => {
    const { fund, funding } = startApp()

    const response = await fund(body)

    expect(response.status).toBe(400)
    expect((await response.json()).error).toBe('invalid_request')
    expect(funding.minted).toEqual([])
  })

  it('grants an address once, and answers a repeat with the first transaction', async () => {
    const { fund, funding } = startApp()
    const first = await (await fund({ address: WALLET })).json()

    const again = await fund({ address: WALLET.toLowerCase() }, '198.51.100.9')

    expect(again.status).toBe(200)
    expect(await again.json()).toEqual({ ...first, alreadyFunded: true })
    expect(funding.minted).toEqual([WALLET])
  })

  it('stops a network address at its hourly limit, and lets it back in after the hour', async () => {
    let now = Date.UTC(2026, 0, 1, 12)
    const { fund, funding } = startApp({ FUND_PER_IP: '2' }, { now: () => now })
    expect((await fund({ address: wallet(1) })).status).toBe(200)
    expect((await fund({ address: wallet(2) })).status).toBe(200)

    const limited = await fund({ address: wallet(3) })

    expect(limited.status).toBe(429)
    expect(limited.headers.get('Retry-After')).toBe('3600')
    expect(await limited.json()).toMatchObject({
      error: 'rate_limited',
      message: expect.stringContaining('2 grants for the hour'),
      retryAfterSeconds: 3600,
    })
    expect((await fund({ address: wallet(3) }, '198.51.100.9')).status).toBe(200)
    expect((await fund({ address: wallet(1) })).status).toBe(200)
    expect(funding.minted).toHaveLength(3)

    now += 60 * 60 * 1000
    expect((await fund({ address: wallet(4) })).status).toBe(200)
  })

  it('limits by the socket address and ignores X-Forwarded-For when no proxy is trusted', async () => {
    const { fund } = startApp({ FUND_PER_IP: '1' })
    expect((await fund({ address: wallet(1) }, '172.18.0.1', '198.51.100.1')).status).toBe(200)

    const limited = await fund({ address: wallet(2) }, '172.18.0.1', '198.51.100.2')

    expect(limited.status).toBe(429)
  })

  it('limits by the address the trusted proxy saw, not the one the caller claims', async () => {
    const { fund } = startApp({ FUND_PER_IP: '1', TRUST_PROXY_HOPS: '1' })
    expect((await fund({ address: wallet(1) }, '172.18.0.1', '198.51.100.1')).status).toBe(200)
    expect((await fund({ address: wallet(2) }, '172.18.0.1', '198.51.100.2')).status).toBe(200)

    const spoofed = await fund({ address: wallet(3) }, '172.18.0.1', '192.0.2.99, 198.51.100.2')

    expect(spoofed.status).toBe(429)
  })

  it('stops everyone at the daily cap, until the next day', async () => {
    let now = Date.UTC(2026, 0, 1, 23)
    const { fund, funding } = startApp({ FUND_DAILY_CAP: '2' }, { now: () => now })
    expect((await fund({ address: wallet(1) }, '198.51.100.1')).status).toBe(200)
    expect((await fund({ address: wallet(2) }, '198.51.100.2')).status).toBe(200)

    const limited = await fund({ address: wallet(3) }, '198.51.100.3')

    expect(limited.status).toBe(429)
    expect(await limited.json()).toMatchObject({
      error: 'rate_limited',
      message: expect.stringContaining('2 grants for today'),
      retryAfterSeconds: 3600,
    })
    expect(funding.minted).toHaveLength(2)

    now += 60 * 60 * 1000
    expect((await fund({ address: wallet(3) }, '198.51.100.3')).status).toBe(200)
  })

  it('says so when the mint fails, and does not count it', async () => {
    const { fund, funding } = startApp({ FUND_PER_IP: '1' })
    funding.failWith(new Error('insufficient funds for gas\n\nRequest Arguments:\n  from: 0x1'))

    const failed = await fund({ address: WALLET })

    expect(failed.status).toBe(502)
    expect(await failed.json()).toEqual({
      error: 'mint_failed',
      message: `could not mint 1 USDC to ${WALLET}: insufficient funds for gas`,
    })

    funding.failWith(undefined)
    const retried = await fund({ address: WALLET })
    expect(retried.status).toBe(200)
    expect((await retried.json()).alreadyFunded).toBeUndefined()
    expect(funding.minted).toEqual([WALLET])
  })

  it('mints one at a time, and once for an address asked for twice at once', async () => {
    const { fund, funding } = startApp()

    const responses = await Promise.all([
      fund({ address: WALLET }, '198.51.100.1'),
      fund({ address: OTHER_WALLET }, '198.51.100.2'),
      fund({ address: WALLET }, '198.51.100.3'),
      fund({ address: wallet(9) }, '198.51.100.4'),
    ])

    expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200])
    expect(funding.peak()).toBe(1)
    expect(funding.minted).toEqual([WALLET, OTHER_WALLET, wallet(9)])
    const [, , repeat] = await Promise.all(responses.map((response) => response.json()))
    expect(repeat.alreadyFunded).toBe(true)
  })
})
