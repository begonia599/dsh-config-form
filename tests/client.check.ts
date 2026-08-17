/**
 * Render check for the browser half.
 *
 * The wiring checks prove the bundle is discovered and served; this proves the
 * page actually renders. The client artifact is a plain script that calls
 * `window.__ModuleLoader__.load({id, factory})`, so the check stubs that entry
 * point, runs the factory with a `require` mapping to real React, drives the
 * exported plugin with a stub context, and renders the registered component in
 * jsdom against a stubbed HTTP face.
 *
 * React and react-dom resolve from a client package that carries both, because
 * neither is hoisted to the repository root and the pair must be one instance.
 *
 *   node --import tsx/esm dsh-config-form/tests/client.check.ts
 */

import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'

const clientRequire = createRequire(new URL('../../deepseek-harness/packages/client/ui-directory-picker-browse/package.json', import.meta.url))
const React = clientRequire('react') as typeof import('react')
// Testing Library owns the event plumbing: React delivers `onChange` through its
// own synthetic system, and a raw jsdom `dispatchEvent` does not reach it in a
// hand-assembled environment (verified — the handler fires when called directly).
const { act, fireEvent, render, cleanup } = clientRequire('@testing-library/react') as {
  act: (fn: () => Promise<void> | void) => Promise<void>
  fireEvent: { change: (el: Element, init: { target: { value: string } }) => boolean; click: (el: Element) => boolean }
  render: (node: unknown) => { container: HTMLElement }
  cleanup: () => void
}

let failures = 0

/**
 * Assert one expectation, recording rather than throwing so every case reports.
 * @param label - what the case pins.
 * @param actual - the observed value.
 * @param expected - the required value.
 */
function expect(label: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `\n        expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`)
}

/** Canned responses for the routes the page reads, keyed by path. */
const FORMS = {
  forms: [
    { id: 'demo-git', title: { zh: 'Git', en: 'Git' }, description: { zh: '仓库设置', en: 'Repo settings' }, applies: 'live', groupCount: 2, fieldCount: 2, secretCount: 1 },
    { id: 'other', title: { zh: '另一个', en: 'Other' }, applies: 'restart', groupCount: 1, fieldCount: 1, secretCount: 0 },
  ],
}

const DETAIL = {
  spec: {
    id: 'demo-git',
    title: { zh: 'Git', en: 'Git' },
    groups: [
      {
        title: { zh: '常规', en: 'General' },
        fields: [
          { kind: 'text', key: 'defaultBranch', label: { zh: '默认分支', en: 'Default branch' }, default: 'main' },
          { kind: 'boolean', key: 'signCommits', label: { zh: '签名提交', en: 'Sign commits' }, default: false },
        ],
      },
      {
        title: { zh: '高级', en: 'Advanced' },
        collapsed: true,
        fields: [{ kind: 'select', key: 'style', label: { zh: '风格', en: 'Style' }, options: [{ value: 'merge', label: 'merge' }] }],
      },
      {
        title: { zh: '凭据', en: 'Credentials' },
        fields: [{ kind: 'secret', key: 'token', label: { zh: '令牌', en: 'Token' }, ref: 'DEMO_GIT_TOKEN' }],
      },
    ],
  },
  applies: 'live',
  disclosable: true,
  revision: 3,
  values: { defaultBranch: 'develop', signCommits: false, style: 'merge' },
  user: { defaultBranch: 'develop' },
  secrets: [{ key: 'token', ref: 'DEMO_GIT_TOKEN', configured: true, writable: true, source: 'file' }],
}

/** Requests the page issued, so the check can assert the write payload. */
const sent: { url: string; method: string; body: unknown }[] = []

const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:3080/' })
const win = dom.window as unknown as Record<string, unknown> & { document: Document }

// The artifact reads its route from the host's index.html tap.
win['__DSH_CONFIG_FORM_ROUTE__'] = '/config-form'

let factory: ((require: (id: string) => unknown) => { name: string; inject: string[]; apply: (ctx: unknown) => void }) | undefined
win['__ModuleLoader__'] = {
  load(entry: { id: string; factory: typeof factory }) {
    expect('the artifact registers under its package id', entry.id, 'dsh-config-form')
    factory = entry.factory
  },
}

win['fetch'] = async (input: string, init?: { method?: string; body?: string }) => {
  const method = init?.method ?? 'GET'
  sent.push({ url: input, method, body: init?.body === undefined ? undefined : JSON.parse(init.body) })
  const body = input.endsWith('/api/forms') ? FORMS : DETAIL
  return { ok: true, status: 200, json: async () => body }
}

// The artifact is a script, not a module; evaluate it against the stub window.
const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const globals = { window: win, document: win.document, fetch: win['fetch'] }
new Function(...Object.keys(globals), source)(...Object.values(globals))

if (factory === undefined) {
  console.log('FAIL  the artifact never registered a factory')
  process.exit(1)
}

const plugin = factory((id) => {
  if (id === 'react') return React
  throw new Error(`unexpected require(${JSON.stringify(id)})`)
})

expect('the plugin declares its client injections', plugin.inject, ['slots', 'locale'])

let Tab: React.ComponentType | undefined
let registered: { name: string; id: string; label: () => string } | undefined
const ctx = {
  effect: (run: () => unknown) => { run() },
  locale: {
    register: () => () => {},
    bind: () => (key: string) => key,
    snapshot: { active: 'zh', locales: [], revision: 1 },
  },
  slots: {
    inject: (_name: string, run: () => unknown) => { run() },
    register: (spec: { name: string; id: string; label: () => string }, component: React.ComponentType) => {
      registered = spec
      Tab = component
      return () => {}
    },
  },
}
plugin.apply(ctx)

expect('exactly one Plugins tab is registered', registered?.name, 'settings.plugins.tab')
expect('the tab has a stable id', registered?.id, 'declared')

if (Tab === undefined) {
  console.log('FAIL  no component was registered')
  process.exit(1)
}

// jsdom globals the renderer touches during commit. `navigator` is a getter-only
// property on the Node global, so it is redefined rather than assigned.
const g = globalThis as unknown as Record<string, unknown>
g['window'] = win
g['document'] = win.document
Object.defineProperty(globalThis, 'navigator', {
  value: (win as unknown as { navigator: unknown }).navigator,
  configurable: true,
  writable: true,
})
g['IS_REACT_ACT_ENVIRONMENT'] = true

let container!: HTMLElement
await act(async () => { container = render(React.createElement(Tab!)).container })

const html = container.innerHTML
expect('both adopting plugins appear in the list', [html.includes('Git'), html.includes('另一个')], [true, true])
expect('the selected plugin auto-selects the first row', html.includes('aria-current="true"'), true)
expect('a text field renders its stored value', html.includes('value="develop"') || html.includes('develop'), true)
expect('the collapsed group renders as a disclosure', html.includes('<details'), true)
expect('the secret renders write-only', html.includes('type="password"'), true)
// The API never returns a credential value, so the control must render with an
// empty box; a non-empty `value` here would mean one reached the page.
expect('the secret box renders empty', /type="password"[^>]*value="[^"]/.test(html), false)
expect('no credential reference leaks into the markup', html.includes('DEMO_GIT_TOKEN'), false)
expect('an overridden field is badged', html.includes('overridden'), true)
expect('the restart hint is absent for a live namespace', html.includes('restartHint'), false)

// Edit the text field, then save, and assert the fenced payload.
const input = container.querySelector('#dcf-defaultBranch') as HTMLInputElement
// Driven through the handler React itself calls, rather than a dispatched DOM
// event: raw jsdom dispatch and Testing Library's fireEvent both fail to reach
// React's synthetic system in this hand-assembled environment, and jsdom event
// plumbing is not what this check is for. The payload assertion below is.
const propsKey = Object.keys(input).find(key => key.startsWith('__reactProps'))!
const inputProps = (input as unknown as Record<string, { onChange: (e: unknown) => void }>)[propsKey]!
await act(async () => { inputProps.onChange({ target: { value: 'release' } }) })
const saveButton = [...container.querySelectorAll('button')].find(b => b.textContent === 'save') as HTMLButtonElement | undefined
expect('the save button is enabled once a field changed', saveButton?.disabled, false)
const saveKey = Object.keys(saveButton!).find(key => key.startsWith('__reactProps'))!
const saveProps = (saveButton as unknown as Record<string, { onClick: () => void }>)[saveKey]!
await act(async () => { saveProps.onClick() })

const write = sent.find(entry => entry.method === 'POST')
expect('the save posts a fenced path-op write', write?.body, { revision: 3, set: { defaultBranch: 'release' }, unset: [] })
expect('the save does not send a whole-section replace', Object.keys((write?.body ?? {}) as object).includes('values'), false)

cleanup()
console.log(failures === 0 ? '\nall checks passed' : `\n${String(failures)} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
