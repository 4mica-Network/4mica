import { CORE, FACILITATOR, KEY, SELLER } from '../../tests/helpers.js'
import { type Config, type Env, readConfig } from '../src/config.js'
import type { Funder } from '../src/funder.js'
import { type App, createApp, type Deps } from '../src/server.js'

export const ORIGIN = 'https://seller.test'
export const WALLET = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
export const OTHER_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'

export const ENV: Env = {
  PUBLIC_URL: ORIGIN,
  CORE_URL: CORE,
  FACILITATOR_URL: FACILITATOR,
  PAY_TO: SELLER,
  MPP_SECRET_KEY: 'mpp-demo-secret-key-that-is-long-enough-0123456789',
  FUND_RPC_URL: 'https://rpc.test',
  FUND_KEY: KEY,
}

export function config(overrides: Env = {}): Config {
  return readConfig({ ...ENV, ...overrides })
}

export function fakeFunder() {
  const minted: string[] = []
  let failure: Error | undefined
  let active = 0
  let peak = 0
  const funder: Funder = {
    async mint(to) {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 1))
      active -= 1
      if (failure) throw failure
      minted.push(to)
      return { transaction: `0x${minted.length.toString(16).padStart(64, '0')}` }
    },
  }
  return {
    funder,
    minted,
    peak: () => peak,
    failWith(error: Error | undefined) {
      failure = error
    },
  }
}

export function startApp(overrides: Env = {}, deps: Partial<Deps> = {}) {
  const funding = fakeFunder()
  const app: App = createApp(config(overrides), { funder: funding.funder, ...deps })
  const get = (path: string, init?: RequestInit) => app(new Request(`${ORIGIN}${path}`, init))
  const fund = (body: unknown, ip = '203.0.113.7', forwardedFor?: string) =>
    app(
      new Request(`${ORIGIN}/fund`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(forwardedFor === undefined ? {} : { 'x-forwarded-for': forwardedFor }),
        },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
      { ip }
    )
  return { app, get, fund, funding }
}
