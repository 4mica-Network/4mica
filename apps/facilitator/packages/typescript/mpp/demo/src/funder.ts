import { toBaseUnits } from '@4mica/sdk/amounts'
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  type Hex,
  http,
  parseAbi,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

import type { Asset } from './asset.js'
import type { Address, Config } from './config.js'

export interface Funder {
  mint(to: Address): Promise<{ transaction: string }>
}

export const FAUCET_ABI = parseAbi(['function mint(address token, address to, uint256 amount)'])
export const TOKEN_ABI = parseAbi(['function mint(address to, uint256 amount)'])

export interface MintCall {
  to: Address
  data: Hex
}

export function mintCall(parameters: {
  faucet?: Address
  token: Address
  to: Address
  amount: bigint
}): MintCall {
  const { faucet, token, to, amount } = parameters
  if (faucet) {
    return {
      to: faucet,
      data: encodeFunctionData({
        abi: FAUCET_ABI,
        functionName: 'mint',
        args: [token, to, amount],
      }),
    }
  }
  return {
    to: token,
    data: encodeFunctionData({ abi: TOKEN_ABI, functionName: 'mint', args: [to, amount] }),
  }
}

export function createFunder(config: Config, asset: Asset): Funder {
  const account = privateKeyToAccount(config.fundKey)
  const transport = http(config.fundRpcUrl)
  const wallet = createWalletClient({ account, transport })
  const reader = createPublicClient({ transport })
  const amount = toBaseUnits(config.fundAmount, asset.decimals)

  return {
    async mint(to) {
      const call = mintCall({ faucet: config.fundFaucet, token: asset.address, to, amount })
      const hash = await wallet.sendTransaction({ to: call.to, data: call.data, chain: null })
      const receipt = await reader.waitForTransactionReceipt({ hash })
      if (receipt.status !== 'success') {
        throw new Error(`mint transaction ${hash} reverted`)
      }
      return { transaction: hash }
    },
  }
}
