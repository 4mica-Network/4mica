import { createServer, type IncomingMessage } from 'node:http'
import { NodeListener } from 'mppx/server'

import { resolveAsset } from './asset.js'
import { readConfig } from './config.js'
import { createFunder } from './funder.js'
import { createApp } from './server.js'

const MAX_BODY_BYTES = 4096

async function readBody(req: IncomingMessage): Promise<string | undefined> {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_BODY_BYTES) return ''
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function toHeaders(req: IncomingMessage): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item)
  }
  return headers
}

const config = readConfig(process.env)
const asset = await resolveAsset(config)
const app = createApp(config, { funder: createFunder(config, asset), asset })

const server = createServer(async (req, res) => {
  try {
    const request = new Request(new URL(req.url ?? '/', config.publicUrl), {
      method: req.method,
      headers: toHeaders(req),
      body: await readBody(req),
    })
    const response = await app(request, { ip: req.socket.remoteAddress })
    await NodeListener.sendResponse(res, response)
  } catch (err) {
    console.error(err)
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'application/json' })
    }
    res.end(JSON.stringify({ error: 'internal_error', message: 'the demo seller failed' }))
  }
})

server.listen(config.port, () => {
  console.log(
    `mpp demo seller on ${config.publicUrl} (${config.network}, ${config.price} ${asset.symbol} per request, pays ${config.payTo})`
  )
  console.log(`agent instructions: ${config.publicUrl}/try.md`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0))
  })
}
