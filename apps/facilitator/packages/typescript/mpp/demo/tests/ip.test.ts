import { describe, expect, it } from 'vitest'

import { clientIp } from '../src/ip.js'

describe('clientIp', () => {
  it('is the socket address when no proxy is trusted', () => {
    expect(clientIp('198.51.100.1', '203.0.113.7', 0)).toBe('203.0.113.7')
  })

  it('is the last entry behind one trusted proxy', () => {
    expect(clientIp('192.0.2.99, 198.51.100.1', '172.18.0.1', 1)).toBe('198.51.100.1')
  })

  it('counts back one entry per trusted proxy', () => {
    expect(clientIp('192.0.2.99, 198.51.100.1 , 10.0.0.2', '172.18.0.1', 2)).toBe('198.51.100.1')
  })

  it('falls back to the socket address when the header is missing or too short', () => {
    expect(clientIp(null, '172.18.0.1', 1)).toBe('172.18.0.1')
    expect(clientIp('198.51.100.1', '172.18.0.1', 2)).toBe('172.18.0.1')
    expect(clientIp(' , ', '172.18.0.1', 1)).toBe('172.18.0.1')
  })

  it('is "unknown" when there is no address at all', () => {
    expect(clientIp(null, undefined, 1)).toBe('unknown')
  })
})
