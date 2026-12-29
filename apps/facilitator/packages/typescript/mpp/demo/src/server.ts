import { clearing } from '@4mica/mpp/server'
import { Mppx } from 'mppx/server'
import { getAddress, isAddress } from 'viem'

import { type Asset, resolveAsset } from './asset.js'
import type { Address, Config } from './config.js'
import type { Funder } from './funder.js'
import { Grants } from './grants.js'
import { clientIp } from './ip.js'
import { paymentHint, renderPage } from './page.js'

export interface Deps {
  funder: Funder
  asset?: Asset
  fetch?: typeof fetch
  now?: () => number
}

export type App = (request: Request, info?: { ip?: string }) => Promise<Response>

const MAX_BODY_BYTES = 1024
const PAYMENT_REQUIRED = 'https://paymentauth.org/problems/payment-required'

function json(status: number, body: Record<string, unknown>, headers?: HeadersInit): Response {
  return Response.json(body, { status, headers })
}

async function withHint(challenge: Response, hint: string): Promise<Response> {
  const problem: unknown = await challenge
    .clone()
    .json()
    .catch(() => undefined)
  if (typeof problem !== 'object' || problem === null) return challenge
  if ((problem as { type?: unknown }).type !== PAYMENT_REQUIRED) return challenge
  const headers = new Headers(challenge.headers)
  headers.delete('content-length')
  return new Response(JSON.stringify({ ...problem, hint }), {
    status: challenge.status,
    headers,
  })
}

async function readAddress(request: Request): Promise<Address | undefined> {
  const text = await request.text().catch(() => '')
  if (text.length === 0 || text.length > MAX_BODY_BYTES) return undefined
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof body !== 'object' || body === null) return undefined
  const { address } = body as { address?: unknown }
  if (typeof address !== 'string' || !isAddress(address, { strict: false })) return undefined
  return getAddress(address)
}

export function createApp(config: Config, deps: Deps): App {
  const now = deps.now ?? Date.now
  const page = renderPage(config)
  const hint = paymentHint(config)
  const grants = new Grants({
    funder: deps.funder,
    perIp: config.fundPerIp,
    dailyCap: config.fundDailyCap,
    now,
  })

  let charging: Promise<(request: Request) => Promise<Response>> | undefined

  async function buildCharge(): Promise<(request: Request) => Promise<Response>> {
    const asset = deps.asset ?? (await resolveAsset(config, deps.fetch))
    const mppx = Mppx.create({
      methods: [
        await clearing.charge({
          network: config.network,
          recipient: config.payTo,
          asset: { address: asset.address, decimals: asset.decimals },
          coreUrl: config.coreUrl,
          facilitatorUrl: config.facilitatorUrl,
          fetch: deps.fetch,
        }),
      ],
      realm: config.realm,
      secretKey: config.secretKey,
    })
    return async (request) => {
      const result = await mppx.charge({ amount: config.price })(request)
      if (result.status === 402) return withHint(result.challenge, hint)
      return result.withReceipt(
        Response.json({
          paid: true,
          method: 'clearing',
          servedAt: new Date(now()).toISOString(),
        })
      )
    }
  }

  function charge(): Promise<(request: Request) => Promise<Response>> {
    charging ??= buildCharge().catch((err) => {
      charging = undefined
      throw err
    })
    return charging
  }

  async function paid(request: Request): Promise<Response> {
    let handle: (request: Request) => Promise<Response>
    try {
      handle = await charge()
    } catch (err) {
      return json(503, {
        error: 'unavailable',
        message: `the seller could not start charging: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
    return handle(request)
  }

  async function fund(request: Request, ip: string): Promise<Response> {
    const address = await readAddress(request)
    if (!address) {
      return json(400, {
        error: 'invalid_request',
        message: 'send a JSON body like {"address":"0x…"} with a 40-hex-character wallet address',
      })
    }
    const funded = { address, amount: config.fundAmount, asset: config.asset }
    const grant = await grants.request(address, ip)
    switch (grant.kind) {
      case 'funded':
        return json(200, { ...funded, transaction: grant.transaction })
      case 'already':
        return json(200, { ...funded, transaction: grant.transaction, alreadyFunded: true })
      case 'limited':
        return json(
          429,
          {
            error: 'rate_limited',
            message:
              grant.scope === 'ip'
                ? `this network address has had its ${config.fundPerIp} grants for the hour; try again later`
                : `the demo has handed out its ${config.fundDailyCap} grants for today; try again tomorrow`,
            retryAfterSeconds: grant.retryAfterSeconds,
          },
          { 'Retry-After': String(grant.retryAfterSeconds) }
        )
      case 'failed':
        return json(502, {
          error: 'mint_failed',
          message: `could not mint ${config.fundAmount} ${config.asset} to ${address}: ${grant.message}`,
        })
    }
  }

  return async (request, info) => {
    const { pathname } = new URL(request.url)
    const route = `${request.method} ${pathname}`
    switch (route) {
      case 'GET /health':
        return json(200, { status: 'ok' })
      case 'GET /':
        return new Response(
          `A testnet MPP seller paid in 4Mica credit.\nAgents: follow ${config.publicUrl}/try.md\n`,
          { headers: { 'content-type': 'text/plain; charset=utf-8' } }
        )
      case 'GET /try.md':
        return new Response(page, { headers: { 'content-type': 'text/markdown; charset=utf-8' } })
      case 'POST /fund':
        return fund(
          request,
          clientIp(request.headers.get('x-forwarded-for'), info?.ip, config.trustProxyHops)
        )
      case 'GET /paid':
        return paid(request)
      default:
        return json(404, { error: 'not_found', message: `nothing at ${route}` })
    }
  }
}
