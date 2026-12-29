import { FourMica, Client as FourMicaClient } from '@4mica/sdk'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Mppx, Transport } from 'mppx/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  chargeMethod,
  fakeClient,
  fakeFacilitator,
  GUARANTEE,
  KEY,
  REALM,
  SELLER,
  USDC,
} from './helpers.js'

let facilitator: ReturnType<typeof fakeFacilitator>
let payer: ReturnType<typeof fakeClient>
let mcp: Client

beforeEach(async () => {
  facilitator = fakeFacilitator()
  payer = fakeClient()
  vi.spyOn(FourMicaClient, 'connect').mockResolvedValue(payer.asClient)

  const mppx = Mppx.create({
    methods: [await chargeMethod(facilitator)],
    realm: REALM,
    secretKey: 'mpp-test-secret-key-that-is-long-enough-0123456789',
    transport: Transport.mcpSdk(),
  })
  const server = new McpServer({ name: 'seller', version: '1.0.0' })
  server.registerTool('scrape', { description: 'A paid tool' }, async (extra) => {
    const result = await mppx.charge({ amount: '0.01' })(extra)
    if (result.status === 402) throw result.challenge
    return result.withReceipt({ content: [{ type: 'text', text: 'scraped' }] })
  })

  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await server.connect(serverSide)
  mcp = new Client({ name: 'buyer', version: '1.0.0' })
  await mcp.connect(clientSide)
})

afterEach(async () => {
  await mcp.close()
  vi.restoreAllMocks()
})

const connect = () => FourMica.connect({ privateKey: KEY, network: 'base-sepolia' })

describe('a 4Mica buyer paying an mppx seller over MCP', () => {
  it('pays the tool and gets its result with a receipt', async () => {
    const buyer = await connect()

    const result = await buyer.callTool(mcp, { name: 'scrape' })

    expect(result.content).toEqual([{ type: 'text', text: 'scraped' }])
    expect(result._meta?.['org.paymentauth/receipt']).toMatchObject({
      method: 'clearing',
      status: 'success',
      guarantee: GUARANTEE,
    })
    expect(buyer.paymentFor(result)).toMatchObject({
      protocol: 'mpp',
      amount: '0.01',
      payTo: SELLER,
    })
    expect(facilitator.settled()).toHaveLength(1)
  })

  it('checkpoints and pays again when core asks', async () => {
    facilitator.settlements.push({
      success: false,
      errorReason: 'invalid_4mica_credit_checkpoint_required',
      extra: { retryable: true },
    })
    const buyer = await connect()

    const result = await buyer.callTool(mcp, { name: 'scrape' })

    expect(result.content).toEqual([{ type: 'text', text: 'scraped' }])
    expect(payer.client.payment.checkpointActiveCycle).toHaveBeenCalledWith(USDC)
    const [first, second] = facilitator.settled().map((call) => call.body.paymentPayload.payload)
    expect(second.payload.req_id).toBe(first.payload.req_id)
  })

  it('hands back a refusal the payer cannot fix', async () => {
    facilitator.settlements.push({
      success: false,
      errorReason: 'invalid_4mica_credit_insufficient_funds',
      errorMessage: 'not enough collateral',
    })
    const buyer = await connect()

    const result = await buyer.callTool(mcp, { name: 'scrape' })

    expect(result.isError).toBe(true)
    expect(result.content).toEqual([
      {
        type: 'text',
        text: 'MCP error -32043: Payment verification failed: invalid_4mica_credit_insufficient_funds: not enough collateral.',
      },
    ])
    expect(buyer.paymentFor(result)).toBeUndefined()
    expect(facilitator.settled()).toHaveLength(1)
  })
})
