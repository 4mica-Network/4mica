import { challengeFromObject, type FlowSigner, MppFlow } from '@4mica/sdk'
import { Credential, Method } from 'mppx'

import * as Methods from '../methods.js'

export interface ChargeParameters {
  client: FlowSigner
}

export type ChargeClient = Method.Client<typeof Methods.charge>

export function charge(parameters: ChargeParameters): ChargeClient {
  const flow = MppFlow.fromClient(parameters.client)
  return Method.toClient(Methods.charge, {
    async createCredential({ challenge }) {
      const parsed = challengeFromObject(challenge)
      if (!parsed) throw new Error('unreadable clearing/charge challenge')
      const { credential } = await flow.signCharge(parsed)
      return Credential.serialize(
        Credential.from({
          challenge,
          payload: credential.payload,
          source: credential.source,
        })
      )
    },
  })
}

export const clearing = { charge }
