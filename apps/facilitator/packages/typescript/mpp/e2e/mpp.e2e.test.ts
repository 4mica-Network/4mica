import { GuaranteeReceipt } from '@4mica/sdk'
import { Mppx } from 'mppx/client'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { clearing } from '../src/client/index.js'
import {
  awaitNextCycle,
  connectBuyer,
  readStack,
  receiptOf,
  type Seller,
  startSeller,
} from './stack.js'

const stack = readStack()

describe('@4mica/mpp against the local stack', () => {
  let seller: Seller

  beforeAll(async () => {
    seller = await startSeller(stack)
  })

  afterAll(async () => {
    await seller?.close()
  })

  it('pays for a request and hands back a receipt that verifies', async () => {
    const buyer = await connectBuyer(stack, stack.payerKey)

    const response = await buyer.session.fetch(seller.url)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ paid: true })
    const receipt = receiptOf(response)
    expect(receipt).toMatchObject({ method: 'clearing', status: 'success' })

    const guarantee = await buyer.client.payment.verifyGuarantee(
      GuaranteeReceipt.fromRpc(receipt?.guarantee)
    )
    expect(guarantee.client.toLowerCase()).toBe(buyer.client.signerAddress.toLowerCase())
    expect(guarantee.recipient.toLowerCase()).toBe(stack.payTo.toLowerCase())
    expect(guarantee.amount).toBe(1n)
    expect(
      receipt?.reference.endsWith(`:0x${guarantee.reqId.toString(16).padStart(64, '0')}`)
    ).toBe(true)
    expect(buyer.session.paymentFor(response)?.protocol).toBe('mpp')
  })

  it('pays an mppx client carrying the clearing method', async () => {
    const buyer = await connectBuyer(stack, stack.payerKey)
    const mppx = Mppx.create({
      methods: [clearing.charge({ client: buyer.client })],
      polyfill: false,
    })

    const response = await mppx.fetch(seller.url)

    expect(response.status).toBe(200)
    expect(receiptOf(response)?.status).toBe('success')
  })

  it("hands the facilitator's refusal to the payer as a 402 problem", async () => {
    const key = generatePrivateKey()
    const stranger = await connectBuyer(stack, key)

    const response = await stranger.session.fetch(seller.url)

    expect(response.status).toBe(402)
    const problem = await response.json()
    expect(problem).toMatchObject({
      type: 'https://paymentauth.org/problems/verification-failed',
      details: {
        errorReason: 'invalid_4mica_credit_payer_not_registered',
        extra: { retryable: false },
      },
    })
    expect(problem.details.extra.details?.user?.toLowerCase()).toBe(
      privateKeyToAccount(key).address.toLowerCase()
    )
  })

  it('checkpoints when core asks for one, then pays on the retry', async () => {
    const buyer = await connectBuyer(stack, stack.payerKey)
    const limit = stack.maxUncheckpointed
    await awaitNextCycle(buyer.client, stack.asset)

    for (let i = 0; i < limit; i++) {
      expect((await buyer.session.fetch(seller.url)).status).toBe(200)
    }
    const before = await buyer.client.payment.checkpointBatch(stack.asset)
    expect(before.authorizations).toHaveLength(limit)

    const response = await buyer.session.fetch(seller.url)

    expect(response.status).toBe(200)
    expect(receiptOf(response)?.status).toBe('success')
    const after = await buyer.client.payment.checkpointBatch(stack.asset)
    expect(after.cycleId).toBe(before.cycleId)
    expect(after.previous).toBeDefined()
    expect(after.authorizations).toHaveLength(1)
  })
})
