import { decodeFunctionData } from 'viem'
import { describe, expect, it } from 'vitest'

import { USDC } from '../../tests/helpers.js'
import { FAUCET_ABI, mintCall, TOKEN_ABI } from '../src/funder.js'
import { WALLET } from './helpers.js'

const FAUCET = '0xD9145b5F45Ad4519c7ACcD6E0A4A82e83bB8A6Dc'

describe('mintCall', () => {
  it('mints on the token itself when there is no faucet', () => {
    const call = mintCall({ token: USDC, to: WALLET, amount: 1_000_000n })
    expect(call.to).toBe(USDC)
    expect(decodeFunctionData({ abi: TOKEN_ABI, data: call.data })).toEqual({
      functionName: 'mint',
      args: [WALLET, 1_000_000n],
    })
  })

  it('asks the faucet to mint the token when one is set', () => {
    const call = mintCall({ faucet: FAUCET, token: USDC, to: WALLET, amount: 1_000_000n })
    expect(call.to).toBe(FAUCET)
    expect(decodeFunctionData({ abi: FAUCET_ABI, data: call.data })).toEqual({
      functionName: 'mint',
      args: [USDC, WALLET, 1_000_000n],
    })
  })
})
