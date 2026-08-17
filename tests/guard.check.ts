/**
 * Behavior checks for the redaction audit.
 *
 * The audit's whole purpose is to refuse a namespace whose secrets the settings
 * seam cannot strip, so each case here pins one arrangement the seam's walker
 * either handles or silently passes through. Run with:
 *
 *   node --import tsx/esm dsh-config-form/tests/guard.check.ts
 *
 * Schemastery arrives from its built bundle because loading its TypeScript
 * source standalone trips a require cycle under this Node version.
 */

import Schema from '../../deepseek-harness/vendor/schemastery/lib/index.mjs'
import { auditRedaction, isDisclosable, stripSecretDefaults } from '../src/redaction-guard.ts'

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

// A secret on a plain object property is exactly what the seam's walker
// descends to, so redaction is provably complete and values may be served.
{
  const schema = Schema.object({
    endpoint: Schema.string(),
    apiKey: Schema.string().role('secret'),
    nested: Schema.object({ token: Schema.string().role('secret') }),
  })
  const audit = auditRedaction(schema.toJSON())
  expect('object-nested secrets are strippable', audit, { unstrippable: [], opaque: [], understood: true })
  expect('object-nested secrets disclose', isDisclosable(audit), true)
}

// A union is the redactor's `default:` branch: it returns the value verbatim,
// so a secret below one rides the response with nothing recording the miss.
{
  const schema = Schema.object({
    auth: Schema.union([
      Schema.object({ apiKey: Schema.string().role('secret') }),
      Schema.string(),
    ]),
  })
  const audit = auditRedaction(schema.toJSON())
  // The path names the secret itself; `blockedBy` names the ancestor node type
  // where the seam's walker stopped, which is what makes it unreachable.
  expect('secret behind a union is caught', audit.unstrippable, [{ path: ['auth', 'apiKey'], blockedBy: 'union' }])
  expect('secret behind a union withholds', isDisclosable(audit), false)
}

// A transform hides its source schema the same way.
{
  const schema = Schema.object({
    creds: Schema.transform(Schema.object({ apiKey: Schema.string().role('secret') }), value => value),
  })
  const audit = auditRedaction(schema.toJSON())
  expect('secret behind a transform is caught', audit.unstrippable.length, 1)
  expect('secret behind a transform withholds', isDisclosable(audit), false)
}

// A dict of secrets is reachable through a container the walker follows.
{
  const schema = Schema.object({ keys: Schema.dict(Schema.string().role('secret')) })
  const audit = auditRedaction(schema.toJSON())
  expect('dict of secrets is strippable', isDisclosable(audit), true)
}

// An unrecognized envelope must withhold rather than assume safety.
{
  const audit = auditRedaction({ type: 'object', dict: {} })
  expect('unknown schema shape is not understood', audit.understood, false)
  expect('unknown schema shape withholds', isDisclosable(audit), false)
}

// A secret's declared fallback rides the schema even after value redaction.
{
  const schema = Schema.object({ apiKey: Schema.string().role('secret').default('sk-leaked') })
  const raw = JSON.stringify(schema.toJSON())
  expect('the fallback is present before stripping', raw.includes('sk-leaked'), true)
  const stripped = JSON.stringify(stripSecretDefaults(schema.toJSON()))
  expect('the fallback is gone after stripping', stripped.includes('sk-leaked'), false)
}

// Stripping must not disturb a non-secret field's fallback.
{
  const schema = Schema.object({ endpoint: Schema.string().default('https://example.invalid') })
  const stripped = JSON.stringify(stripSecretDefaults(schema.toJSON()))
  expect('a non-secret fallback survives stripping', stripped.includes('https://example.invalid'), true)
}

console.log(failures === 0 ? '\nall checks passed' : `\n${String(failures)} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
