import { describe, expect, it } from 'vitest'

import { KEY, SELLER } from '../../tests/helpers.js'
import { ConfigError, readConfig } from '../src/config.js'
import { ENV } from './helpers.js'

const REQUIRED = {
  PAY_TO: SELLER,
  MPP_SECRET_KEY: 'x'.repeat(32),
  FUND_RPC_URL: 'https://sepolia.base.org',
  FUND_KEY: KEY,
}

describe('readConfig', () => {
  it('fills in the defaults for a hosted testnet', () => {
    expect(readConfig(REQUIRED)).toEqual({
      port: 4020,
      publicUrl: 'http://localhost:4020',
      network: 'base-sepolia',
      networkLabel: 'base-sepolia',
      coreUrl: undefined,
      facilitatorUrl: undefined,
      asset: 'USDC',
      price: '0.001',
      payTo: SELLER,
      secretKey: 'x'.repeat(32),
      realm: 'localhost:4020',
      fundRpcUrl: 'https://sepolia.base.org',
      fundKey: KEY,
      fundAmount: '1',
      fundFaucet: undefined,
      fundPerIp: 5,
      fundDailyCap: 500,
      trustProxyHops: 0,
      cliCommand: 'npx -y @4mica/cli',
      cliNetwork: undefined,
      paidCalls: 5,
    })
  })

  it('reads every variable', () => {
    const config = readConfig({
      ...REQUIRED,
      PORT: '8088',
      PUBLIC_URL: 'https://mpp.example.com/',
      NETWORK: 'eip155:31337',
      CORE_URL: 'http://127.0.0.1:3000/',
      FACILITATOR_URL: 'http://127.0.0.1:8080',
      ASSET: 'USDT',
      PRICE: '0.25',
      REALM: 'demo',
      FUND_AMOUNT: '2.5',
      FUND_FAUCET: '0xD9145b5F45Ad4519c7ACcD6E0A4A82e83bB8A6Dc',
      FUND_PER_IP: '2',
      FUND_DAILY_CAP: '10',
      TRUST_PROXY_HOPS: '1',
      CLI_COMMAND: ' /tmp/4mica-local ',
      CLI_NETWORK: 'base-sepolia',
      PAID_CALLS: '3',
    })
    expect(config).toMatchObject({
      port: 8088,
      publicUrl: 'https://mpp.example.com',
      network: 'eip155:31337',
      coreUrl: 'http://127.0.0.1:3000',
      facilitatorUrl: 'http://127.0.0.1:8080',
      asset: 'USDT',
      price: '0.25',
      realm: 'demo',
      fundAmount: '2.5',
      fundFaucet: '0xD9145b5F45Ad4519c7ACcD6E0A4A82e83bB8A6Dc',
      fundPerIp: 2,
      fundDailyCap: 10,
      trustProxyHops: 1,
      cliCommand: '/tmp/4mica-local',
      cliNetwork: 'base-sepolia',
      paidCalls: 3,
    })
  })

  it('takes the realm and the default URL from the port', () => {
    expect(readConfig({ ...REQUIRED, PORT: '5000' })).toMatchObject({
      publicUrl: 'http://localhost:5000',
      realm: 'localhost:5000',
    })
    expect(readConfig({ ...REQUIRED, PUBLIC_URL: 'https://mpp.example.com' }).realm).toBe(
      'mpp.example.com'
    )
  })

  it.each([
    'PAY_TO',
    'MPP_SECRET_KEY',
    'FUND_RPC_URL',
    'FUND_KEY',
  ])('names %s when it is missing', (name) => {
    const env = { ...REQUIRED, [name]: undefined }
    expect(() => readConfig(env)).toThrow(new ConfigError(name, 'is required'))
    expect(() => readConfig({ ...env, [name]: '   ' })).toThrow(`${name} is required`)
  })

  it.each([
    ['PORT', '0'],
    ['PORT', '70000'],
    ['PORT', 'http'],
    ['PUBLIC_URL', 'mpp.example.com'],
    ['PUBLIC_URL', 'ftp://mpp.example.com'],
    ['NETWORK', 'nowhere'],
    ['CORE_URL', 'core'],
    ['FACILITATOR_URL', 'facilitator'],
    ['PRICE', '$0.01'],
    ['PRICE', '0'],
    ['PAY_TO', '0x1234'],
    ['MPP_SECRET_KEY', 'too-short'],
    ['FUND_RPC_URL', 'localhost:8545'],
    ['FUND_KEY', '0xabc'],
    ['FUND_AMOUNT', '-1'],
    ['FUND_FAUCET', 'faucet'],
    ['FUND_PER_IP', '0'],
    ['FUND_DAILY_CAP', '1.5'],
    ['TRUST_PROXY_HOPS', '-1'],
    ['TRUST_PROXY_HOPS', 'yes'],
    ['TRUST_PROXY_HOPS', '9'],
    ['PAID_CALLS', 'many'],
  ])('refuses %s=%s and names the variable', (name, value) => {
    expect(() => readConfig({ ...ENV, [name]: value })).toThrow(
      expect.objectContaining({ name: 'ConfigError', variable: name })
    )
  })

  it('needs a core and a facilitator for a network 4Mica does not host', () => {
    const env = { ...REQUIRED, NETWORK: 'eip155:31337' }
    expect(() => readConfig(env)).toThrow(/^CORE_URL is required/)
    expect(() => readConfig({ ...env, CORE_URL: 'http://127.0.0.1:3000' })).toThrow(
      /^FACILITATOR_URL is required/
    )
  })
})
