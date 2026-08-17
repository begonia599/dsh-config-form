/**
 * Fail-closed audit of a namespace schema's secret positions.
 *
 * The settings seam strips `role('secret')` fields before a value crosses a
 * wire boundary, but its walker follows only `object`, `dict`, and `array`
 * containers: a secret reachable only through a `union`, `intersect`,
 * `transform`, or `lazy` node falls through the redactor's `default:` branch
 * and is returned verbatim, with nothing recording that it was missed
 * (`TODO(settings-wire-redaction)` in `dsh-settings/redact.ts`).
 *
 * The shipped web page tolerates that hole because it serves two schemas whose
 * shape its authors control. A page rendering ARBITRARY installed plugins
 * cannot, so this module re-walks the schema over every relation the redactor
 * skips and reports what redaction could not have removed. A namespace with
 * findings is served without values.
 *
 * The subject is the serialized envelope `SettingsDescriptor.schema` carries,
 * not a live schema: `Schema.prototype.toJSON` returns `{uid, refs}` and
 * replaces every nested schema position with its numeric `uid`, so `dict`,
 * `inner`, and `list` hold references this walker resolves through `refs`.
 * Sharing and recursion are why that indirection exists, so the walk is
 * cycle-guarded.
 *
 * @module dsh-config-form/redaction-guard
 */

/**
 * A reference to another node in the envelope. Schemastery assigns numeric
 * uids; a value that survived a JSON round-trip may arrive as the digit string,
 * so both are accepted and normalized before lookup.
 */
type Ref = number | string

/**
 * One node inside a serialized schema envelope. Only the relations this audit
 * walks are named; `dict` holds `object` properties, `inner` holds the
 * `dict`/`array` element and the `transform` source, and `list` holds `union`
 * and `intersect` members.
 */
interface EnvelopeNode {
  type?: string
  meta?: { role?: unknown }
  dict?: Record<string, Ref>
  inner?: Ref
  list?: Ref[]
}

/** A serialized schemastery schema as `toJSON()` emits it. */
interface SchemaEnvelope {
  root: string
  refs: Record<string, EnvelopeNode>
}

/** Container types whose children the settings redactor actually descends into. */
const REDACTED_CONTAINERS = new Set(['object', 'dict', 'array'])

/** One `role('secret')` declaration the redactor cannot reach. */
export interface UnstrippableSecret {
  /** Path from the section root, with `*` standing for an element position. */
  path: string[]
  /** Node type of the nearest ancestor where the redactor stops walking. */
  blockedBy: string
}

/** One node whose subtree cannot be resolved without evaluating it. */
export interface OpaqueNode {
  /** Path from the section root to the unresolvable node. */
  path: string[]
  /** Why the subtree is unknown. */
  reason: 'lazy-builder' | 'dangling-ref'
}

/** What a schema audit found; an empty result means redaction is provably complete. */
export interface RedactionAudit {
  /** Secret declarations the seam's walker never reaches, so their values ride the response. */
  unstrippable: UnstrippableSecret[]
  /** Nodes whose real subtree is unknown, so no claim about them can be proved. */
  opaque: OpaqueNode[]
  /** False when the input was not a schema envelope this walker understands. */
  understood: boolean
}

/** Whether a value is a plain object this walker may read relations from. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether a value can address another node in the envelope. */
function isRef(value: unknown): value is Ref {
  return typeof value === 'number' || typeof value === 'string'
}

/**
 * Recognize a `toJSON()` envelope.
 * @param value - the `SettingsDescriptor.schema` field.
 * @returns the narrowed envelope, or undefined when the shape is unfamiliar.
 */
function asEnvelope(value: unknown): SchemaEnvelope | undefined {
  if (!isRecord(value)) return undefined
  const { uid, refs } = value
  if (!isRef(uid) || !isRecord(refs)) return undefined
  return { root: String(uid), refs: refs as Record<string, EnvelopeNode> }
}

/** Walk state: a node reference plus whether redaction already lost the trail. */
interface Frame {
  ref: string
  path: string[]
  /** Node type that broke the redactor's descent, or undefined while it still follows. */
  blockedBy: string | undefined
}

/**
 * Walk the envelope from its root, recording findings.
 *
 * Iterative rather than recursive so a deeply nested or self-referential schema
 * cannot overflow the stack on a request path. A node is visited once per
 * distinct `(ref, blockedBy)` pairing, because the same shared subtree can be
 * reachable both through redacted containers and behind a union, and only the
 * latter is a finding.
 *
 * @param envelope - the serialized schema to audit.
 * @param audit - accumulator for both finding kinds.
 */
function walk(envelope: SchemaEnvelope, audit: RedactionAudit): void {
  const seen = new Set<string>()
  const queue: Frame[] = [{ ref: envelope.root, path: [], blockedBy: undefined }]

  while (queue.length > 0) {
    const frame = queue.pop()!
    const key = `${frame.ref} ${frame.blockedBy ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)

    const node = envelope.refs[frame.ref]
    if (node === undefined || !isRecord(node)) {
      audit.opaque.push({ path: frame.path, reason: 'dangling-ref' })
      continue
    }

    if (node.meta?.role === 'secret') {
      // The redactor treats a secret subtree as one opaque leaf, so this
      // declaration is the whole finding and its children are irrelevant.
      if (frame.blockedBy !== undefined) {
        audit.unstrippable.push({ path: frame.path, blockedBy: frame.blockedBy })
      }
      continue
    }

    const type = node.type ?? 'unknown'
    const followed = frame.blockedBy === undefined && REDACTED_CONTAINERS.has(type)

    if (followed && type === 'object') {
      for (const [property, ref] of Object.entries(node.dict ?? {})) {
        if (isRef(ref)) queue.push({ ref: String(ref), path: [...frame.path, property], blockedBy: undefined })
      }
      continue
    }
    if (followed) {
      // `dict` and `array` both descend through their element schema.
      if (isRef(node.inner)) {
        queue.push({ ref: String(node.inner), path: [...frame.path, '*'], blockedBy: undefined })
      }
      continue
    }

    // Past this point the redactor either stops here or stopped higher up, so
    // every secret found below rides the response verbatim.
    const blockedBy = frame.blockedBy ?? type
    let descended = false
    for (const [property, ref] of Object.entries(node.dict ?? {})) {
      if (!isRef(ref)) continue
      queue.push({ ref: String(ref), path: [...frame.path, property], blockedBy })
      descended = true
    }
    if (isRef(node.inner)) {
      queue.push({ ref: String(node.inner), path: frame.path, blockedBy })
      descended = true
    }
    for (const ref of node.list ?? []) {
      if (!isRef(ref)) continue
      queue.push({ ref: String(ref), path: frame.path, blockedBy })
      descended = true
    }

    // `Schema.lazy` defers its real schema to a builder and serializes with no
    // walkable relation, so an unwalkable one proves nothing about its contents.
    if (!descended && type === 'lazy') audit.opaque.push({ path: frame.path, reason: 'lazy-builder' })
  }
}

/**
 * Audit one namespace schema for secret positions the settings redactor cannot
 * strip.
 * @param schema - the serialized schema from `SettingsDescriptor.schema`.
 * @returns findings; `understood` with both lists empty means every
 *   `role('secret')` field sits on a path the redactor descends, so a redacted
 *   describe of this namespace is safe to serve.
 */
export function auditRedaction(schema: unknown): RedactionAudit {
  const audit: RedactionAudit = { unstrippable: [], opaque: [], understood: true }
  const envelope = asEnvelope(schema)
  if (envelope === undefined) {
    audit.understood = false
    return audit
  }
  walk(envelope, audit)
  return audit
}

/**
 * Whether an audit clears a namespace for value disclosure.
 * @param audit - the result of {@link auditRedaction}.
 * @returns true only when the schema was understood and redaction is provably
 *   complete; an unrecognized envelope withholds values rather than assuming.
 */
export function isDisclosable(audit: RedactionAudit): boolean {
  return audit.understood && audit.unstrippable.length === 0 && audit.opaque.length === 0
}

/**
 * Remove fallback values declared on `role('secret')` nodes from a schema
 * envelope.
 *
 * Value redaction strips a secret from `value`/`base`/`user`, but the schema
 * rides the same response and `toJSON()` carries each node's `default`
 * verbatim — so a secret declared with a literal fallback reaches the caller
 * through the schema even when every layer was redacted. That leak is recorded
 * as deferred work on the built-in face; a page serving arbitrary plugins
 * closes it here instead, because it cannot know which schemas declare one.
 *
 * Dropping the fallback is safe for a form: a secret control is write-only, so
 * it never renders a prefilled value, and `RedactedSecret.set` already reports
 * whether a value exists.
 *
 * @param schema - the serialized schema from `SettingsDescriptor.schema`.
 * @returns a detached copy with secret fallbacks removed, or the input
 *   unchanged when it is not an envelope this walker understands.
 */
export function stripSecretDefaults(schema: unknown): unknown {
  const envelope = asEnvelope(schema)
  if (envelope === undefined) return schema
  const refs: Record<string, EnvelopeNode> = {}
  for (const [ref, node] of Object.entries(envelope.refs)) {
    // Schemastery keeps a node's fallback under `meta.default`, beside `role`.
    if (isRecord(node) && node.meta?.role === 'secret' && isRecord(node.meta) && 'default' in node.meta) {
      const { default: _fallback, ...meta } = node.meta as Record<string, unknown>
      refs[ref] = { ...node, meta: meta as EnvelopeNode['meta'] }
      continue
    }
    refs[ref] = node
  }
  return { ...(schema as object), refs }
}
