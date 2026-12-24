import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const source = (path: string) => fileURLToPath(new URL(`../src/${path}`, import.meta.url))

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@4mica\/mpp$/, replacement: source('index.ts') },
      { find: /^@4mica\/mpp\/server$/, replacement: source('server/index.ts') },
      { find: /^@4mica\/mpp\/client$/, replacement: source('client/index.ts') },
    ],
  },
  test: {
    include: ['tests/**/*.test.ts'],
  },
})
