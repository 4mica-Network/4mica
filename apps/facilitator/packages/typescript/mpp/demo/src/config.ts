import { resolveNetwork } from '@4mica/sdk/networks'

export type Address = `0x${string}`

export interface Config {
  port: number
  publicUrl: string
  network: string
  networkLabel: string
  coreUrl?: string
  facilitatorUrl?: string
  asset: string
  price: string
  payTo: Address
  secretKey: string
  realm: string
  fundRpcUrl: string
  fundKey: `0x${string}`
  fundAmount: string
  fundFaucet?: Address
  fundPerIp: number
  fundDailyCap: number
  trustProxyHops: number
  cliCommand: string
  cliNetwork?: string
  paidCalls: number
}

export type Env = Record<string, string | undefined>

const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const PRIVATE_KEY = /^0x[0-9a-fA-F]{64}$/
const DECIMAL = /^\d+(\.\d+)?$/
const CAIP2 = /^eip155:\d+$/

export class ConfigError extends Error {
  constructor(
    readonly variable: string,
    problem: string
  ) {
    super(`${variable} ${problem}`)
    this.name = 'ConfigError'
  }
}

function text(env: Env, name: string): string | undefined {
  const value = env[name]?.trim()
  return value ? value : undefined
}

function required(env: Env, name: string): string {
  const value = text(env, name)
  if (value === undefined) throw new ConfigError(name, 'is required')
  return value
}

function url(env: Env, name: string, fallback?: string): string | undefined {
  const value = text(env, name) ?? fallback
  if (value === undefined) return undefined
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new ConfigError(name, `must be a URL, got "${value}"`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ConfigError(name, `must be an http or https URL, got "${value}"`)
  }
  return value.replace(/\/+$/, '')
}

function positiveInteger(env: Env, name: string, fallback: number, max?: number): number {
  const value = text(env, name)
  if (value === undefined) return fallback
  const parsed = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < 1) {
    throw new ConfigError(name, `must be a positive whole number, got "${value}"`)
  }
  if (max !== undefined && parsed > max) {
    throw new ConfigError(name, `must be at most ${max}, got "${value}"`)
  }
  return parsed
}

function wholeNumber(env: Env, name: string, fallback: number, max: number): number {
  const value = text(env, name)
  if (value === undefined) return fallback
  const parsed = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed > max) {
    throw new ConfigError(name, `must be a whole number from 0 to ${max}, got "${value}"`)
  }
  return parsed
}

function amount(env: Env, name: string, fallback: string): string {
  const value = text(env, name) ?? fallback
  if (!DECIMAL.test(value) || Number(value) <= 0) {
    throw new ConfigError(name, `must be a positive decimal amount like "0.001", got "${value}"`)
  }
  return value
}

function address(name: string, value: string): Address {
  if (!ADDRESS.test(value)) {
    throw new ConfigError(name, `must be a 0x address of 40 hex characters, got "${value}"`)
  }
  return value as Address
}

export function readConfig(env: Env): Config {
  const port = positiveInteger(env, 'PORT', 4020, 65535)
  const publicUrl = url(env, 'PUBLIC_URL', `http://localhost:${port}`) as string

  const network = text(env, 'NETWORK') ?? 'base-sepolia'
  const hosted = resolveNetwork(network)
  if (!hosted && !CAIP2.test(network)) {
    throw new ConfigError(
      'NETWORK',
      `must be a hosted network such as base-sepolia or a CAIP-2 id such as eip155:84532, got "${network}"`
    )
  }
  const coreUrl = url(env, 'CORE_URL')
  const facilitatorUrl = url(env, 'FACILITATOR_URL')
  if (!hosted && !coreUrl) {
    throw new ConfigError('CORE_URL', `is required: 4Mica hosts no core for ${network}`)
  }
  if (!hosted && !facilitatorUrl) {
    throw new ConfigError(
      'FACILITATOR_URL',
      `is required: 4Mica hosts no facilitator for ${network}`
    )
  }

  const secretKey = required(env, 'MPP_SECRET_KEY')
  if (secretKey.length < 32) {
    throw new ConfigError('MPP_SECRET_KEY', 'must be at least 32 characters')
  }

  const fundKey = required(env, 'FUND_KEY')
  if (!PRIVATE_KEY.test(fundKey)) {
    throw new ConfigError('FUND_KEY', 'must be a 0x private key of 64 hex characters')
  }

  const fundFaucet = text(env, 'FUND_FAUCET')

  return {
    port,
    publicUrl,
    network,
    networkLabel: text(env, 'NETWORK_LABEL') ?? network,
    coreUrl,
    facilitatorUrl,
    asset: text(env, 'ASSET') ?? 'USDC',
    price: amount(env, 'PRICE', '0.001'),
    payTo: address('PAY_TO', required(env, 'PAY_TO')),
    secretKey,
    realm: text(env, 'REALM') ?? new URL(publicUrl).host,
    fundRpcUrl: url(env, 'FUND_RPC_URL', required(env, 'FUND_RPC_URL')) as string,
    fundKey: fundKey as `0x${string}`,
    fundAmount: amount(env, 'FUND_AMOUNT', '1'),
    fundFaucet: fundFaucet === undefined ? undefined : address('FUND_FAUCET', fundFaucet),
    fundPerIp: positiveInteger(env, 'FUND_PER_IP', 5),
    fundDailyCap: positiveInteger(env, 'FUND_DAILY_CAP', 500),
    trustProxyHops: wholeNumber(env, 'TRUST_PROXY_HOPS', 0, 8),
    cliCommand: text(env, 'CLI_COMMAND') ?? 'npx -y @4mica/cli',
    cliNetwork: text(env, 'CLI_NETWORK'),
    paidCalls: positiveInteger(env, 'PAID_CALLS', 5),
  }
}
