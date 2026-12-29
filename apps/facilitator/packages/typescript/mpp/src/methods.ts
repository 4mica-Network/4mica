import { toBaseUnits } from '@4mica/sdk/amounts'
import { Method, z } from 'mppx'

export const METHOD = 'clearing'
export const INTENT = 'charge'
export const SCHEME = '4mica-credit'

export function receiptReference(cycleId: string, reqId: bigint): string {
  return `${cycleId}:0x${reqId.toString(16).padStart(64, '0')}`
}

const validation = z.object({
  validator: z.address(),
  subject: z.hash(),
  deadline: z.optional(z.number()),
  params: z.optional(z.string().check(z.regex(/^0x[0-9a-fA-F]*$/, 'Invalid params'))),
})

export const charge = Method.from({
  name: METHOD,
  intent: INTENT,
  schema: {
    credential: {
      payload: z.object({
        payment: z.record(z.string(), z.unknown()),
        signature: z.signature(),
      }),
    },
    request: z.pipe(
      z.object({
        amount: z.amount(),
        chainId: z.number(),
        currency: z.address(),
        decimals: z.number(),
        description: z.optional(z.string()),
        externalId: z.optional(z.string()),
        recipient: z.address(),
        validation: z.optional(validation),
      }),
      z.transform(({ amount, chainId, currency, decimals, recipient, validation, ...request }) => ({
        ...request,
        amount: toBaseUnits(amount, decimals).toString(),
        currency,
        methodDetails: {
          chainId,
          ...(validation ? { validation } : {}),
        },
        recipient,
      }))
    ),
  },
})

export type ChargeRequest = z.output<typeof charge.schema.request>
export type ChargePayload = z.output<typeof charge.schema.credential.payload>
