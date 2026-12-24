import { RpcProxy } from '@4mica/sdk'
import { resolveToken } from '@4mica/sdk/amounts'
import { resolveNetwork } from '@4mica/sdk/networks'

import type { Address, Config } from './config.js'

export interface Asset {
  symbol: string
  address: Address
  decimals: number
}

export async function resolveAsset(config: Config, fetchFn?: typeof fetch): Promise<Asset> {
  const hosted = resolveNetwork(config.network)?.info
  const coreUrl = config.coreUrl ?? hosted?.rpcUrl
  if (!coreUrl) {
    throw new Error(`no core API URL known for ${config.network}; set CORE_URL`)
  }
  const { tokens } = await new RpcProxy(coreUrl, fetchFn).getSupportedTokens()
  const token = resolveToken(tokens, config.asset, {
    network: config.network,
    nativeSymbol: hosted?.nativeSymbol,
  })
  if (token.native) {
    throw new Error(
      `ASSET ${config.asset} is the network's native asset; the demo can only hand out a token it can mint`
    )
  }
  return {
    symbol: token.symbol,
    address: token.address as Address,
    decimals: token.decimals,
  }
}
