import { describe, expect, it } from 'vitest'

import { renderPage } from '../src/page.js'
import { config, ORIGIN, startApp } from './helpers.js'

describe('the open routes', () => {
  it('answers a health check', async () => {
    const response = await startApp().get('/health')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok' })
  })

  it('points a visitor at the instructions', async () => {
    const response = await startApp().get('/')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    const lines = (await response.text()).trimEnd().split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[1]).toContain(`${ORIGIN}/try.md`)
  })

  it('serves the instructions as markdown', async () => {
    const response = await startApp().get('/try.md')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
    expect(await response.text()).toBe(renderPage(config()))
  })

  it.each([
    ['GET', '/nothing'],
    ['GET', '/fund'],
    ['POST', '/paid'],
    ['POST', '/try.md'],
    ['DELETE', '/health'],
  ])('has nothing at %s %s', async (method, path) => {
    const response = await startApp().get(path, { method })
    expect(response.status).toBe(404)
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(await response.json()).toEqual({
      error: 'not_found',
      message: `nothing at ${method} ${path}`,
    })
  })
})
