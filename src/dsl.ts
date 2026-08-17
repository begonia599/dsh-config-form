/**
 * The author-facing declaration language and its compiler.
 *
 * A declaration serves two consumers that must not be conflated:
 *
 * - **Persistence and validation** — the declaration compiles to a schemastery
 *   schema handed to `ctx.settings.register()`, so an adopting plugin inherits
 *   layered resolution (schema default → composition base → user), revision
 *   fencing, and external-edit reload without knowing the seam exists.
 * - **Rendering** — the declaration itself travels to the browser verbatim.
 *
 * Keeping those separate is the whole reason this works. The in-tree generic
 * renderer was built and then replaced because a schema carries field truth but
 * no visual hierarchy, and inferring hierarchy produced an unusable form
 * (`.agents/notes/implemented/architecture/2026-07-30-web-config-plane.md`).
 * An opt-in declaration does not infer: it REQUIRES the author to state groups,
 * labels, and what is advanced, so the renderer is handed the hierarchy.
 *
 * Secrets never enter the compiled schema. A `secret` field declares a
 * credential reference, and its value lives only in the credential store, so
 * the settings section this module produces contains no `role('secret')` node
 * at all — the incomplete-redaction hole cannot apply to it by construction.
 *
 * @module dsh-config-form/dsl
 */

/** Display text: one string, or per-locale strings keyed by locale id. */
export type Localized = string | Readonly<Record<string, string>>

/** Fields whose value lives in the settings section. */
export type ValueField =
  | {
    kind: 'text'
    key: string
    label: Localized
    description?: Localized
    default?: string
    placeholder?: string
    required?: boolean
    /** Anchored regular expression source the value must match. */
    pattern?: string
  }
  | {
    kind: 'number'
    key: string
    label: Localized
    description?: Localized
    default?: number
    min?: number
    max?: number
    /** Granularity for a stepper control; also validated. */
    step?: number
    required?: boolean
  }
  | {
    kind: 'boolean'
    key: string
    label: Localized
    description?: Localized
    default?: boolean
  }
  | {
    kind: 'select'
    key: string
    label: Localized
    description?: Localized
    options: readonly { value: string; label: Localized }[]
    default?: string
    required?: boolean
  }

/**
 * A write-only credential slot. The value is stored and resolved through
 * `ctx.credentials` under {@link SecretField.ref}, never in the settings
 * document, so a form can report whether one is configured without ever
 * receiving it.
 */
export interface SecretField {
  kind: 'secret'
  key: string
  label: Localized
  description?: Localized
  /** Credential reference name; must be a POSIX identifier, as the store requires. */
  ref: string
}

/** Any declared field. */
export type Field = ValueField | SecretField

/** One titled, independently collapsible group of fields. */
export interface FieldGroup {
  title: Localized
  description?: Localized
  /**
   * Render collapsed until the user opens it. This is the primary/advanced
   * distinction a bare schema cannot express, and its absence is what made the
   * inferred renderer unusable.
   */
  collapsed?: boolean
  fields: readonly Field[]
}

/** One plugin's complete configuration surface. */
export interface ConfigFormSpec {
  /**
   * Stable identity, reused verbatim as the settings namespace. Lowercase
   * kebab-case, as the namespace brand requires.
   */
  id: string
  title: Localized
  description?: Localized
  groups: readonly FieldGroup[]
}

/** Rejection of an invalid declaration; thrown at declare time, never deferred. */
export class ConfigFormSpecError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigFormSpecError'
  }
}

/** Namespace and credential-reference syntax, enforced by their owning stores. */
const KEBAB_CASE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const POSIX_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/
const FIELD_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Every field in a spec, in declaration order. */
export function fields(spec: ConfigFormSpec): Field[] {
  return spec.groups.flatMap(group => [...group.fields])
}

/** Only the fields whose values live in the settings section. */
export function valueFields(spec: ConfigFormSpec): ValueField[] {
  return fields(spec).filter((field): field is ValueField => field.kind !== 'secret')
}

/** Only the declared credential slots. */
export function secretFields(spec: ConfigFormSpec): SecretField[] {
  return fields(spec).filter((field): field is SecretField => field.kind === 'secret')
}

/**
 * Reject a declaration the renderer or the stores could not serve.
 *
 * Every check here is one a later stage would otherwise fail on obscurely: a
 * bad id at namespace construction, a duplicate key by silently shadowing a
 * sibling, an unusable credential reference at first write. Failing at declare
 * time makes the author's own plugin load fail with the reason.
 *
 * @param spec - the declaration to check.
 * @throws ConfigFormSpecError naming the offending position.
 */
export function assertValidSpec(spec: ConfigFormSpec): void {
  if (!KEBAB_CASE.test(spec.id)) {
    throw new ConfigFormSpecError(`config form id "${spec.id}" must be lowercase kebab-case`)
  }
  if (spec.groups.length === 0) {
    throw new ConfigFormSpecError(`config form "${spec.id}" declares no groups`)
  }

  const seen = new Set<string>()
  for (const field of fields(spec)) {
    if (!FIELD_KEY.test(field.key)) {
      throw new ConfigFormSpecError(`config form "${spec.id}" field key "${field.key}" is not a valid identifier`)
    }
    if (seen.has(field.key)) {
      // A duplicate would compile to one schema property, so the later
      // declaration would silently win and its sibling would never persist.
      throw new ConfigFormSpecError(`config form "${spec.id}" declares field "${field.key}" more than once`)
    }
    seen.add(field.key)

    if (field.kind === 'secret' && !POSIX_IDENTIFIER.test(field.ref)) {
      throw new ConfigFormSpecError(`config form "${spec.id}" secret "${field.key}" has a non-POSIX reference "${field.ref}"`)
    }
    if (field.kind === 'select') {
      if (field.options.length === 0) {
        throw new ConfigFormSpecError(`config form "${spec.id}" select "${field.key}" declares no options`)
      }
      const values = new Set(field.options.map(option => option.value))
      if (values.size !== field.options.length) {
        throw new ConfigFormSpecError(`config form "${spec.id}" select "${field.key}" repeats an option value`)
      }
      if (field.default !== undefined && !values.has(field.default)) {
        throw new ConfigFormSpecError(`config form "${spec.id}" select "${field.key}" defaults to an undeclared option`)
      }
    }
    if (field.kind === 'text' && field.pattern !== undefined) {
      try {
        new RegExp(field.pattern)
      } catch {
        throw new ConfigFormSpecError(`config form "${spec.id}" text "${field.key}" has an invalid pattern`)
      }
    }
  }
}

/**
 * Minimal schemastery surface this compiler uses. The real module arrives from
 * the host at runtime; naming only what is called keeps the compiler testable
 * against a stub and independent of schemastery's full type surface.
 */
export interface SchemaFactory {
  object(shape: Record<string, unknown>): SchemaNodeLike
  string(): SchemaNodeLike
  number(): SchemaNodeLike
  boolean(): SchemaNodeLike
  const(value: unknown): SchemaNodeLike
  union(list: readonly unknown[]): SchemaNodeLike
}

/** Chainable schemastery node, as far as this compiler drives it. */
export interface SchemaNodeLike {
  default(value: unknown): SchemaNodeLike
  required(value?: boolean): SchemaNodeLike
  min(value: number): SchemaNodeLike
  max(value: number): SchemaNodeLike
  step(value: number): SchemaNodeLike
  pattern(value: RegExp): SchemaNodeLike
  description(text: string): SchemaNodeLike
}

/**
 * Resolve display text for the schema's own description, which is not the
 * rendering path — the browser reads the localized declaration directly. This
 * exists so an externally edited `settings.yaml` still carries a human hint.
 * @param text - the declared display text.
 * @returns a single string, preferring English when several locales exist.
 */
function plainText(text: Localized): string {
  if (typeof text === 'string') return text
  return text['en'] ?? Object.values(text)[0] ?? ''
}

/**
 * Compile one value field into its schemastery node.
 * @param Schema - the schemastery factory.
 * @param field - the field to compile.
 * @returns the node for this field's section property.
 */
function compileField(Schema: SchemaFactory, field: ValueField): SchemaNodeLike {
  let node: SchemaNodeLike
  switch (field.kind) {
    case 'text': {
      node = Schema.string()
      if (field.pattern !== undefined) node = node.pattern(new RegExp(field.pattern))
      break
    }
    case 'number': {
      node = Schema.number()
      if (field.min !== undefined) node = node.min(field.min)
      if (field.max !== undefined) node = node.max(field.max)
      if (field.step !== undefined) node = node.step(field.step)
      break
    }
    case 'boolean': {
      node = Schema.boolean()
      break
    }
    case 'select': {
      node = Schema.union(field.options.map(option => Schema.const(option.value)))
      break
    }
    default:
      throw new ConfigFormSpecError(`unsupported field kind ${JSON.stringify((field as { kind: string }).kind)}`)
  }

  if (field.description !== undefined) node = node.description(plainText(field.description))
  // `default` after `required` would be contradictory; a declared default wins
  // and makes the property optional, matching the seam's layered resolution.
  if (field.default !== undefined) return node.default(field.default)
  if (field.required === true) return node.required()
  return node
}

/**
 * Compile a declaration into the schemastery schema for its settings section.
 *
 * Secret fields are deliberately absent: their values live in the credential
 * store, so the section this schema validates never holds one.
 *
 * @param Schema - the schemastery factory the host provides.
 * @param spec - the validated declaration.
 * @returns the object schema for this namespace's section.
 */
export function compileSchema(Schema: SchemaFactory, spec: ConfigFormSpec): SchemaNodeLike {
  const shape: Record<string, unknown> = {}
  for (const field of valueFields(spec)) shape[field.key] = compileField(Schema, field)
  return Schema.object(shape).default({})
}
