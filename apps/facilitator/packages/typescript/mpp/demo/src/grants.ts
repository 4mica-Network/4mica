import type { Address } from './config.js'
import type { Funder } from './funder.js'

export type Grant =
  | { kind: 'funded'; transaction: string }
  | { kind: 'already'; transaction: string }
  | { kind: 'limited'; scope: 'ip' | 'day'; retryAfterSeconds: number }
  | { kind: 'failed'; message: string }

export interface GrantsOptions {
  funder: Funder
  perIp: number
  dailyCap: number
  now?: () => number
}

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

export class Grants {
  private readonly funded = new Map<string, string>()
  private readonly byIp = new Map<string, number[]>()
  private day = { start: 0, count: 0 }
  private queue: Promise<unknown> = Promise.resolve()
  private readonly now: () => number

  constructor(private readonly options: GrantsOptions) {
    this.now = options.now ?? Date.now
  }

  request(address: Address, ip: string): Promise<Grant> {
    const run = this.queue.then(() => this.grant(address, ip))
    this.queue = run.catch(() => undefined)
    return run
  }

  private async grant(address: Address, ip: string): Promise<Grant> {
    const key = address.toLowerCase()
    const earlier = this.funded.get(key)
    if (earlier !== undefined) return { kind: 'already', transaction: earlier }

    const now = this.now()
    const dayStart = Math.floor(now / DAY_MS) * DAY_MS
    if (this.day.start !== dayStart) this.day = { start: dayStart, count: 0 }
    if (this.day.count >= this.options.dailyCap) {
      return {
        kind: 'limited',
        scope: 'day',
        retryAfterSeconds: Math.ceil((dayStart + DAY_MS - now) / 1000),
      }
    }

    const recent = (this.byIp.get(ip) ?? []).filter((at) => now - at < HOUR_MS)
    if (recent.length >= this.options.perIp) {
      this.byIp.set(ip, recent)
      const oldest = recent[0] ?? now
      return {
        kind: 'limited',
        scope: 'ip',
        retryAfterSeconds: Math.ceil((oldest + HOUR_MS - now) / 1000),
      }
    }

    let minted: { transaction: string }
    try {
      minted = await this.options.funder.mint(address)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return { kind: 'failed', message: message.split('\n')[0] ?? message }
    }
    this.funded.set(key, minted.transaction)
    this.byIp.set(ip, [...recent, now])
    this.day.count += 1
    return { kind: 'funded', transaction: minted.transaction }
  }
}
