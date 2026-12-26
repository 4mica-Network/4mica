import { describe, expect, it } from 'vitest'

import { commands, renderPage } from '../src/page.js'
import { config, ORIGIN } from './helpers.js'

describe('the page an agent follows', () => {
  it('gives each command with the seller URL and the CLI', () => {
    expect(commands(config())).toEqual({
      createWallet: 'npx -y @4mica/cli wallets create mpp-demo --use --json',
      useWallet: 'npx -y @4mica/cli wallets use mpp-demo --json',
      fund: `curl -sS -X POST ${ORIGIN}/fund -H 'content-type: application/json' -d '{"address":"<address>"}'`,
      deposit: 'npx -y @4mica/cli deposit 1 --asset USDC --yes --json',
      challenge: `curl -si ${ORIGIN}/paid`,
      pay: `npx -y @4mica/cli fetch ${ORIGIN}/paid --json`,
      balance: 'npx -y @4mica/cli balance --json',
    })
  })

  it('tells the agent what to read and how to go on after a rerun or a slow deposit', () => {
    const page = renderPage(config())
    expect(page).toContain('WALLET_EXISTS')
    expect(page).toContain('npx -y @4mica/cli wallets use mpp-demo --json')
    expect(page).toContain('"status": "pending"')
    expect(page).toContain('`payment.protocol` is `mpp`')
    expect(page).toContain('new, empty directory')
  })

  it('lets a second run on the same machine go on', () => {
    const page = renderPage(config())
    expect(page).toContain('`available` of at least 0.005')
    expect(page).toContain('skip steps 2 and 3 and go to step 4')
    expect(page).toContain('"alreadyFunded": true')
    expect(page).toContain('mpp-demo-2')
    expect(renderPage(config({ PRICE: '0.25', PAID_CALLS: '4' }))).toContain(
      '`available` of at least 1,'
    )
    expect(renderPage(config({ PRICE: '2', PAID_CALLS: '3' }))).toContain(
      '`available` of at least 6,'
    )
  })

  it('names the network the way it is told to', () => {
    expect(renderPage(config())).toContain('testnet demo (base-sepolia)')
    expect(renderPage(config({ NETWORK_LABEL: 'a local test chain' }))).toContain(
      'testnet demo (a local test chain)'
    )
  })

  it('names the network only when it is told to', () => {
    const run = commands(config({ CLI_NETWORK: 'base-sepolia' }))
    expect(run.deposit).toBe(
      'npx -y @4mica/cli deposit 1 --asset USDC --yes --json --network base-sepolia'
    )
    expect(run.pay).toBe(`npx -y @4mica/cli fetch ${ORIGIN}/paid --json --network base-sepolia`)
    expect(run.balance).toBe('npx -y @4mica/cli balance --json --network base-sepolia')
    expect(run.createWallet).not.toContain('--network')
    expect(renderPage(config())).not.toContain('--network')
  })

  it('uses the CLI command, asset, amounts and call count it is configured with', () => {
    const page = renderPage(
      config({
        CLI_COMMAND: '/tmp/4mica-local',
        ASSET: 'USDT',
        FUND_AMOUNT: '2',
        PRICE: '0.05',
        PAID_CALLS: '3',
      })
    )
    expect(page).toContain('/tmp/4mica-local wallets create mpp-demo --use --json')
    expect(page).toContain('/tmp/4mica-local deposit 2 --asset USDT --yes --json')
    expect(page).toContain('0.05 USDT')
    expect(page).toContain('until 3 requests are paid in total')
    expect(page).not.toContain('npx')
  })

  it('carries every command, in order, and what to report', () => {
    const page = renderPage(config())
    const run = commands(config())
    const positions = [run.createWallet, run.fund, run.deposit, run.challenge, run.pay].map(
      (text) => page.indexOf(text)
    )
    positions.push(page.lastIndexOf(run.balance), page.indexOf('## Tell the user'))
    expect(positions.every((at) => at >= 0)).toBe(true)
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
    expect(page).toContain('testnet')
    expect(page).toContain('No real funds are used')
    expect(page).toContain('new\nprivate key')
    expect(page).toContain('method="clearing"')
    expect(page).toContain('stop and report')
  })

  it('says where the JSON is, and what in the output to set aside or look up', () => {
    const page = renderPage(config())
    const run = commands(config())
    expect(page).toContain('one JSON document on standard output')
    expect(page.indexOf('`nextSteps`')).toBeGreaterThan(page.indexOf(run.createWallet))
    expect(page.indexOf('`nextSteps`')).toBeLessThan(page.indexOf(run.fund))
    expect(page).toContain('`transaction` hash of the mint')
    expect(page).toContain('`<cycle>:<request>`')
    expect(page).toContain('headers["payment-receipt"]')
    expect(page).toContain('`payment.receipt.guarantee`')
  })
})
