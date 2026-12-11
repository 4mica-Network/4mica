import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { expect, it } from 'vitest'

// The TypeScript samples on 4mica.io/developers. `apps/web` shows them as
// text and leaves them out of its own type-check, because its image is built
// without `apps/facilitator` and so it cannot depend on this package. They
// are checked here, against this package's source and the SDK it is built on.
const SNIPPETS = fileURLToPath(
  new URL('../../../../../web/app/(site)/developers/snippets/', import.meta.url)
)
const PACKAGE = fileURLToPath(new URL('..', import.meta.url))

it('the samples on 4mica.io/developers type-check', { timeout: 120_000 }, () => {
  const samples = readdirSync(SNIPPETS)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => join(SNIPPETS, name))
  expect(samples).not.toHaveLength(0)

  const program = ts.createProgram(samples, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.esnext.d.ts', 'lib.dom.d.ts'],
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    esModuleInterop: true,
    typeRoots: [join(PACKAGE, 'node_modules/@types')],
    types: ['node'],
    // A sample lives in apps/web, which installs none of what it imports.
    baseUrl: PACKAGE,
    paths: {
      '@4mica/x402/*': ['src/*'],
      // Types first: a package that ships none, such as express, would
      // otherwise resolve to its JavaScript.
      '*': ['node_modules/@types/*', 'node_modules/*'],
    },
  })

  // Only what a sample gets wrong: this package's own source is checked by
  // its build, under its own options.
  const problems = ts
    .getPreEmitDiagnostics(program)
    .filter((d) => !d.file || samples.includes(d.file.fileName))
    .map((d) => {
      const message = ts.flattenDiagnosticMessageText(d.messageText, '\n')
      if (!d.file || d.start === undefined) return message
      const { line } = d.file.getLineAndCharacterOfPosition(d.start)
      return `${d.file.fileName.slice(SNIPPETS.length)}:${line + 1} ${message}`
    })
  expect(problems).toEqual([])
})
