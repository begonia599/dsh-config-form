/**
 * Behavior checks for the declaration language and its compiler.
 *
 * Two properties carry the design and are pinned here. Every rejection fires at
 * declare time, so an author's own plugin fails to load with the reason rather
 * than producing a half-rendered page. And a compiled schema never contains a
 * secret, which is what makes the settings seam's incomplete redaction
 * inapplicable to anything declared through this API.
 *
 *   node --import tsx/esm dsh-config-form/tests/dsl.check.ts
 */

import Schema from '../../deepseek-harness/vendor/schemastery/lib/index.mjs'
import {
  assertValidSpec, ConfigFormSpecError, compileSchema, secretFields, valueFields,
  type ConfigFormSpec, type SchemaFactory,
} from '../src/dsl.ts'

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

/**
 * Assert that a declaration is rejected at declare time.
 * @param label - what the case pins.
 * @param spec - the declaration under test.
 */
function expectRejected(label: string, spec: ConfigFormSpec): void {
  try {
    assertValidSpec(spec)
    failures += 1
    console.log(`FAIL  ${label}\n        expected a ConfigFormSpecError, got none`)
  } catch (error) {
    const ok = error instanceof ConfigFormSpecError
    if (!ok) failures += 1
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `\n        expected ConfigFormSpecError, got ${String(error)}`}`)
  }
}

/** A minimal well-formed declaration each case varies from. */
function base(overrides: Partial<ConfigFormSpec> = {}): ConfigFormSpec {
  return {
    id: 'demo',
    title: 'Demo',
    groups: [{ title: 'General', fields: [{ kind: 'text', key: 'branch', label: 'Branch', default: 'main' }] }],
    ...overrides,
  }
}

const factory = Schema as unknown as SchemaFactory

// ── Acceptance ───────────────────────────────────────────────────────────────

{
  let threw: unknown
  try {
    assertValidSpec(base())
  } catch (error) {
    threw = error
  }
  expect('a well-formed declaration is accepted', threw, undefined)
}

// ── Rejections, each at declare time ─────────────────────────────────────────

expectRejected('an id that is not kebab-case is rejected', base({ id: 'Demo_Plugin' }))
expectRejected('an empty group list is rejected', base({ groups: [] }))

expectRejected('a duplicate field key across groups is rejected', base({
  groups: [
    { title: 'A', fields: [{ kind: 'text', key: 'dup', label: 'A' }] },
    { title: 'B', fields: [{ kind: 'number', key: 'dup', label: 'B' }] },
  ],
}))

expectRejected('a field key that is not an identifier is rejected', base({
  groups: [{ title: 'A', fields: [{ kind: 'text', key: 'not-a-key', label: 'X' }] }],
}))

expectRejected('a non-POSIX credential reference is rejected', base({
  groups: [{ title: 'A', fields: [{ kind: 'secret', key: 'token', label: 'T', ref: 'not-posix!' }] }],
}))

expectRejected('a select with no options is rejected', base({
  groups: [{ title: 'A', fields: [{ kind: 'select', key: 'mode', label: 'M', options: [] }] }],
}))

expectRejected('a select repeating an option value is rejected', base({
  groups: [{ title: 'A', fields: [{ kind: 'select', key: 'mode', label: 'M', options: [
    { value: 'a', label: 'A' }, { value: 'a', label: 'A again' },
  ] }] }],
}))

expectRejected('a select defaulting outside its options is rejected', base({
  groups: [{ title: 'A', fields: [{ kind: 'select', key: 'mode', label: 'M', default: 'z', options: [
    { value: 'a', label: 'A' },
  ] }] }],
}))

expectRejected('an unparseable text pattern is rejected', base({
  groups: [{ title: 'A', fields: [{ kind: 'text', key: 'x', label: 'X', pattern: '([' }] }],
}))

// ── Field partitioning ───────────────────────────────────────────────────────

{
  const spec = base({
    groups: [{ title: 'A', fields: [
      { kind: 'text', key: 'branch', label: 'B', default: 'main' },
      { kind: 'secret', key: 'token', label: 'T', ref: 'DEMO_TOKEN' },
    ] }],
  })
  expect('value fields exclude secrets', valueFields(spec).map(f => f.key), ['branch'])
  expect('secret fields are collected', secretFields(spec).map(f => f.ref), ['DEMO_TOKEN'])
}

// ── Compilation: secrets never enter the schema ───────────────────────────────

{
  const spec = base({
    groups: [{ title: 'A', fields: [
      { kind: 'text', key: 'branch', label: 'B', default: 'main' },
      { kind: 'secret', key: 'token', label: 'T', ref: 'DEMO_TOKEN' },
    ] }],
  })
  const schema = compileSchema(factory, spec) as unknown as { toJSON(): unknown }
  const serialized = JSON.stringify(schema.toJSON())
  expect('the compiled schema declares no secret role', serialized.includes('"secret"'), false)
  expect('the compiled schema omits the secret key', serialized.includes('token'), false)
  expect('the compiled schema keeps the value key', serialized.includes('branch'), true)
}

// ── Compilation: the schema actually validates ───────────────────────────────

{
  const spec = base({
    groups: [{ title: 'A', fields: [
      { kind: 'text', key: 'branch', label: 'B', default: 'main' },
      { kind: 'number', key: 'depth', label: 'D', default: 0, min: 0, step: 1 },
      { kind: 'boolean', key: 'sign', label: 'S', default: false },
      { kind: 'select', key: 'style', label: 'St', default: 'merge', options: [
        { value: 'merge', label: 'merge' }, { value: 'diff3', label: 'diff3' },
      ] },
    ] }],
  })
  const validate = compileSchema(factory, spec) as unknown as (value: unknown) => unknown

  expect('defaults resolve from an empty section', validate({}), {
    branch: 'main', depth: 0, sign: false, style: 'merge',
  })

  let belowMin: unknown
  try {
    validate({ depth: -1 })
  } catch (error) {
    belowMin = error
  }
  expect('a number below its minimum is refused', belowMin !== undefined, true)

  let badOption: unknown
  try {
    validate({ style: 'nope' })
  } catch (error) {
    badOption = error
  }
  expect('a select value outside its options is refused', badOption !== undefined, true)

  let badPattern: unknown
  try {
    const patterned = compileSchema(factory, base({
      groups: [{ title: 'A', fields: [{ kind: 'text', key: 'branch', label: 'B', default: 'main', pattern: '^\\S+$' }] }],
    })) as unknown as (value: unknown) => unknown
    patterned({ branch: 'has space' })
  } catch (error) {
    badPattern = error
  }
  expect('a text value failing its pattern is refused', badPattern !== undefined, true)
}

console.log(failures === 0 ? '\nall checks passed' : `\n${String(failures)} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
