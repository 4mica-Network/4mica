import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { type Client, FourMica, type MppReceipt, parseReceipt } from '@4mica/sdk'
import { Mppx, NodeListener } from 'mppx/server'

import { clearing } from '../src/server/index.js'

export interface Stack {
  coreUrl: string
  facilitatorUrl: string
  network: string
  asset: string
  payTo: string
  payerKey: `0x${string}`
  maxUncheckpointed: number
}

export function readStack(): Stack {
  const vars = [
    'E2E_CORE_URL',
    'E2E_FACILITATOR_URL',
    'E2E_NETWORK',
    'E2E_ASSET',
    'E2E_PAY_TO',
    'E2E_MPP_PAYER_KEY',
    'E2E_MAX_UNCHECKPOINTED',
  ] as const
  const missing = vars.filter((name) => !process.env[name])
  if (missing.length > 0) {
    throw new Error(
      `missing ${missing.join(', ')}; run the e2e tests through apps/facilitator/packages/e2e/stack.sh test mpp`
    )
  }
  const env = process.env as Record<(typeof vars)[number], string>
  return {
    coreUrl: env.E2E_CORE_URL,
    facilitatorUrl: env.E2E_FACILITATOR_URL,
    network: env.E2E_NETWORK,
    asset: env.E2E_ASSET,
    payTo: env.E2E_PAY_TO,
    payerKey: env.E2E_MPP_PAYER_KEY as `0x${string}`,
    maxUncheckpointed: Number(env.E2E_MAX_UNCHECKPOINTED),
  }
}

export interface Seller {
  url: string
  close: () => Promise<void>
}

export async function startSeller(stack: Stack): Promise<Seller> {
  const mppx = Mppx.create({
    methods: [
      await clearing.charge({
        network: stack.network,
        recipient: stack.payTo,
        asset: { address: stack.asset, decimals: 18 },
        coreUrl: stack.coreUrl,
        facilitatorUrl: stack.facilitatorUrl,
      }),
    ],
    realm: 'mpp-e2e.local',
    secretKey: 'mpp-e2e-secret-key-that-is-long-enough-0123456789',
  })

  const server = createServer(async (req, res) => {
    const request = new Request(`http://${req.headers.host}${req.url}`, {
      method: req.method,
      headers: req.headers as Record<string, string>,
    })
    const result = await mppx.charge({ amount: '0.000000000000000001' })(request)
    const response =
      result.status === 402 ? result.challenge : result.withReceipt(Response.json({ paid: true }))
    await NodeListener.sendResponse(res, response)
  })
  server.listen(0, '127.0.0.1')
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/paid`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  }
}

export interface Buyer {
  session: FourMica
  client: Client
}

export async function connectBuyer(stack: Stack, key: `0x${string}`): Promise<Buyer> {
  const session = await FourMica.connect({
    privateKey: key,
    rpcUrl: stack.coreUrl,
    facilitatorUrl: stack.facilitatorUrl,
    protocols: ['mpp'],
    spend: { perPayment: '0.001 ETH' },
  })
  return { session, client: await session.lowLevel() }
}

export function receiptOf(response: Response): MppReceipt | undefined {
  const header = response.headers.get('Payment-Receipt')
  return header ? parseReceipt(header) : undefined
}

export async function awaitNextCycle(client: Client, asset: string) {
  const cycle = await client.payment.activeCycle(asset)
  await new Promise((resolve) =>
    setTimeout(resolve, (cycle.periodEnd - cycle.serverTime + 1) * 1000)
  )
}
