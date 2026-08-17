/**
 * Build config for the host half.
 *
 * Transpiles `src/` without type checking or project references, so the build is
 * self-contained: a git install runs `prepare` in a directory that has this
 * package's devDependencies and nothing else — no sibling monorepo, and none of
 * the `@deepseek-ai/*` peers, whose types would be required to type-check here.
 * `turtle-ui` is the shipped precedent for this shape.
 *
 * `clean: false` is load-bearing: `lib/client.js` is the hand-written browser
 * artifact, and the default clean would delete it before this pass writes
 * `lib/index.js`.
 *
 * Plain JavaScript, not TypeScript, deliberately. tsdown loads a `.ts` config
 * through Node's native type stripping (22.18+) or else `unrun`, an optional peer
 * nobody installs — so a TypeScript config makes `prepare` fail on older Node
 * with `Failed to import module "unrun"`, and `prepare` is exactly what a git
 * install runs on a stranger's machine.
 */
import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['src/index.ts'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  // Types ship as source (`exports['.'].types` points at `src/index.ts`), so an
  // adopting plugin gets `ctx.configForm` and the declaration types without this
  // build needing the peer types a dts pass would demand.
  dts: false,
  clean: false,
  // Every harness package stays a runtime import: the host owns those module
  // instances, and inlining a copy would create a second one.
  deps: { neverBundle: [/^@deepseek-ai\//, /^node:/] },
})
