import type { Config } from './config.js'

export interface Commands {
  createWallet: string
  useWallet: string
  fund: string
  deposit: string
  challenge: string
  pay: string
  balance: string
}

export function commands(config: Config): Commands {
  const cli = config.cliCommand
  const url = config.publicUrl
  const network = config.cliNetwork ? ` --network ${config.cliNetwork}` : ''
  return {
    createWallet: `${cli} wallets create mpp-demo --use --json`,
    useWallet: `${cli} wallets use mpp-demo --json`,
    fund: `curl -sS -X POST ${url}/fund -H 'content-type: application/json' -d '{"address":"<address>"}'`,
    deposit: `${cli} deposit ${config.fundAmount} --asset ${config.asset} --yes --json${network}`,
    challenge: `curl -si ${url}/paid`,
    pay: `${cli} fetch ${url}/paid --json${network}`,
    balance: `${cli} balance --json${network}`,
  }
}

function times(amount: string, count: number): string {
  const [whole = '0', fraction = ''] = amount.split('.')
  const total = (BigInt(`${whole}${fraction}`) * BigInt(count)).toString()
  if (fraction.length === 0) return total
  const padded = total.padStart(fraction.length + 1, '0')
  const cut = padded.length - fraction.length
  const tail = padded.slice(cut).replace(/0+$/, '')
  return tail ? `${padded.slice(0, cut)}.${tail}` : padded.slice(0, cut)
}

function block(command: string): string {
  return ['   ```bash', `   ${command}`, '   ```'].join('\n')
}

export function paymentHint(config: Config): string {
  const { asset, price, publicUrl } = config
  return `This request costs ${price} ${asset} of testnet 4Mica credit (method "clearing"). Pay by running: ${commands(config).pay}. The wallet needs collateral first: follow ${publicUrl}/try.md`
}

export function renderPage(config: Config): string {
  const run = commands(config)
  const { asset, fundAmount, paidCalls, price } = config
  const requests = paidCalls === 1 ? '1 request is' : `${paidCalls} requests are`
  const needed = times(price, paidCalls)

  return `# Pay an MPP seller with 4Mica credit

This is a testnet demo (${config.networkLabel}). No real funds are used. Step 1 creates a new
private key in a file on this machine; it only ever holds test tokens.

The seller at ${config.publicUrl}/paid speaks the Machine Payments Protocol (MPP) and
accepts the \`clearing\` payment method: each request is paid with a signed 4Mica guarantee
against collateral you deposit once, and nothing is sent on-chain per request.

You need Node.js 22 or later and curl. Work in a new, empty directory. Run the steps in
order, exactly as written. If a step fails, stop and report the command and its error to
the user; do not work around it.

Every command with \`--json\` prints one JSON document on standard output. Progress lines
and notices go to standard error and are not part of the result.

## Steps

1. Create a wallet. Its address is the \`address\` field of the JSON output.

${block(run.createWallet)}

   The output also lists \`nextSteps\`. They are the CLI's general advice for a new wallet
   and do not apply to this demo: steps 2 and 3 below replace them.

   If the answer is the error \`WALLET_EXISTS\`, this demo ran here before and that is
   fine. Select the wallet with the first command below, which prints the same \`address\`
   field, then read its collateral with the second.

${block(run.useWallet)}

${block(run.balance)}

   If the balance lists ${asset} with \`available\` of at least ${needed}, the collateral of the
   earlier run is enough: skip steps 2 and 3 and go to step 4. Otherwise go on with step 2.

2. Get test funds. Replace \`<address>\` with the address from step 1. This mints
   ${fundAmount} ${asset} of test tokens to it and answers once the transaction is mined.

${block(run.fund)}

   The answer carries the \`transaction\` hash of the mint. \`"alreadyFunded": true\` means
   the address got its test tokens in an earlier run. That is not an error: go on.

3. Deposit the ${fundAmount} ${asset} as collateral. The deposit needs no gas from the wallet,
   and the command returns once the collateral can be spent, which can take a minute.

${block(run.deposit)}

   \`"status": "spendable"\` means it is ready. \`"status": "pending"\` means the deposit is
   mined but not counted yet: do not deposit again, run the command of step 7 every few
   seconds until it lists ${asset}, then go on. The error \`NOT_READY\` saying the wallet holds
   0 ${asset} means an earlier run deposited the tokens and spent the collateral: start again
   at step 1 with a new wallet name, such as \`mpp-demo-2\`, in the commands of step 1.

4. See what the seller asks for, without paying. The answer is \`402 Payment Required\`.
   Show the user its \`WWW-Authenticate\` header: a \`Payment\` challenge with
   \`method="clearing"\` and \`intent="charge"\`.

${block(run.challenge)}

5. Pay for the request. This signs a ${price} ${asset} payment against the collateral and
   sends the request again.

${block(run.pay)}

   In the JSON output, \`status\` is 200 and \`body\` is the seller's answer. \`payment\`
   describes what was paid: \`payment.protocol\` is \`mpp\`, and \`payment.receipt\` is the
   seller's receipt, with \`method\` \`clearing\` and \`status\` \`success\`. \`payment.settled\`
   being true means the seller accepted the payment.

   \`payment.receipt.reference\` is \`<cycle>:<request>\`: the settlement cycle the payment
   belongs to, then an id that is different for every payment. The signed guarantee
   behind the receipt is the \`guarantee\` field of the base64url JSON in
   \`headers["payment-receipt"]\` of the same output. From version 0.9.1 the CLI also
   prints it as \`payment.receipt.guarantee\`.

6. Repeat step 5 until ${requests} paid in total.

7. Check the collateral that is left.

${block(run.balance)}

   \`locked\` is what the payments of the current settlement cycle hold. When a cycle
   settles, its payments leave \`total\`, so a later reading shows a lower \`total\` and
   \`locked\` back at 0.

## Tell the user

- the \`WWW-Authenticate\` header from step 4
- how many requests were paid, and that each cost ${price} ${asset}
- the \`payment\` object the last \`fetch\` printed, receipt included
- the collateral from step 7: \`total\`, \`locked\` and \`available\`
- whether steps 2 and 3 were skipped because the wallet already had collateral
`
}
