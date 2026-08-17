/**
 * The `ctx.configForm` service: one declaration in, a rendered settings page out.
 *
 * An adopting plugin declares fields and gets four things it would otherwise
 * hand-roll — the form, durable layered storage, the browser transport, and the
 * route's admission check. The surveyed baseline is that every third-party
 * plugin with a settings page hand-writes all four, and most get the admission
 * check partly or entirely wrong.
 *
 * Storage goes through `ctx.settings`, so an author inherits schema defaults,
 * the composition `base` layer, user overrides, revision fencing, and
 * external-edit reload without learning the seam. Secrets go through
 * `ctx.credentials` instead, so no declared secret ever enters the settings
 * document.
 *
 * The service is a plain class published with `ctx.provide()` rather than a
 * `Service` subclass ON PURPOSE. A subclass would bind this package to one
 * `@deepseek-ai/cordis` module instance, and an out-of-tree plugin cannot
 * guarantee it resolves the same copy the host loaded — the host may run its
 * source plane while an installed package resolves built `lib`. Every other
 * import here is a pure function or an erased type, which is why the shipped
 * third-party plugins survive declaring `@deepseek-ai/*` as `peerDependencies`
 * they never install.
 *
 * @module dsh-config-form/service
 */

import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { settingsNamespace } from '@deepseek-ai/dsh-settings'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import {
  assertValidSpec, compileSchema, secretFields, valueFields,
  type ConfigFormSpec, type SchemaFactory, type SecretField,
} from './dsl.ts'

/** When a namespace's changes take effect for its owner, as the seam defines it. */
export type Applies = 'live' | 'restart'

/** Options beyond the declaration itself. */
export interface DeclareOptions<T> {
  /**
   * Composition-layer values resolved below the user layer. An adopting plugin
   * with its own `cordis.yml` config passes it here, so a deployment value is
   * what a user's reset returns to.
   */
  base?: Partial<T>
  /** Effect timing surfaced to the page; defaults to `live`. */
  applies?: Applies
}

/** What an adopting plugin holds after declaring. */
export interface ConfigFormHandle<T> {
  /** Current resolved values: schema defaults, then composition `base`, then the user layer. */
  get(): T
  /**
   * Observe committed changes.
   * @param callback - invoked after each commit with the next and previous values.
   * @returns the disposer removing this observer.
   */
  watch(callback: (next: T, prev: T) => void | Promise<void>): () => void
  /**
   * Resolve one declared secret at the operation boundary, which is the only
   * place a credential value should exist.
   * @param key - the declared secret field's key.
   * @returns the value, or undefined while unconfigured.
   */
  secret(key: string): Promise<string | undefined>
}

/** One live declaration, as the HTTP face reads it. */
export interface RegisteredForm {
  spec: ConfigFormSpec
  applies: Applies
  /** Read the namespace's current resolved values. */
  values: () => unknown
}

/** Per-secret state a page needs to render a write-only control. */
export interface SecretState {
  key: string
  ref: string
  /** Whether a value would currently resolve. */
  configured: boolean
  /** Whether a write would currently succeed. */
  writable: boolean
  /** Source layer supplying the value; absent while unconfigured. */
  source?: string
}

/** Minimal settings-seam surface this service drives. */
interface SettingsLike {
  register(ns: unknown, schema: unknown, options?: unknown): {
    get(): unknown
    watch(callback: (next: never, prev: never) => void | Promise<void>): () => void
  }
  describe(options?: { redactSecrets?: boolean }): readonly { ns: unknown; revision: number }[]
  mutate(ns: unknown, ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<void>
}

/** One path-addressed edit, as the seam defines it. */
export type SettingsPathOp =
  | { op: 'set'; path: readonly string[]; value: unknown }
  | { op: 'unset'; path: readonly string[] }

/** Minimal credential-seam surface this service drives. */
interface CredentialsLike {
  resolve(ref: unknown): Promise<{ value: string } | undefined>
  describe(ref: unknown): Promise<{ configured: boolean; writable: boolean; source?: string }>
  set(ref: unknown, value: string): Promise<void>
  unset(ref: unknown): Promise<void>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    configForm: ConfigForm
  }
}

export class ConfigForm {
  /** Live declarations by id, each maintained by its own declarer's effect. */
  private readonly forms = new Map<string, RegisteredForm>()

  /**
   * @param selfCtx - this plugin's own context, used for reads that belong to
   *   the service rather than to any one declarer.
   */
  constructor(private readonly selfCtx: Context) {}

  /**
   * Declare one plugin's configuration surface.
   *
   * Both the settings registration and the page listing are effects on the
   * DECLARER's fiber, so an author's plugin unloading takes its form off the
   * page and releases its namespace — which is also what lets a hot reload
   * re-declare the same id. The declarer's context is explicit rather than
   * inferred from a proxy, because ownership is the one thing here that must
   * not be ambiguous.
   *
   * An invalid declaration throws, so the author's own load fails with the
   * reason instead of degrading into a missing page.
   *
   * @param owner - the declaring plugin's context; owns both effects.
   * @param spec - the declaration; its `id` becomes the settings namespace.
   * @param options - composition `base` layer and effect timing.
   * @returns the handle for reads, observation, and secret resolution.
   * @throws ConfigFormSpecError when the declaration could not be served.
   */
  declare<T extends object>(owner: Context, spec: ConfigFormSpec, options: DeclareOptions<T> = {}): ConfigFormHandle<T> {
    assertValidSpec(spec)
    if (this.forms.has(spec.id)) {
      throw new Error(`config form "${spec.id}" is already declared; one id per plugin`)
    }

    const settings = owner.get('settings') as SettingsLike | undefined
    if (settings === undefined) {
      throw new Error(`config form "${spec.id}" needs the settings service; compose a settings provider`)
    }

    const applies = options.applies ?? 'live'
    const schema = compileSchema(Schema as unknown as SchemaFactory, spec)
    const scope = settings.register(
      settingsNamespace(spec.id),
      schema,
      { base: options.base, applies },
    )

    owner.effect(() => {
      this.forms.set(spec.id, { spec, applies, values: () => scope.get() })
      return () => {
        this.forms.delete(spec.id)
      }
    })

    return {
      get: () => scope.get() as T,
      watch: callback => scope.watch(callback as (next: never, prev: never) => void),
      secret: async (key) => {
        const field = secretFields(spec).find(entry => entry.key === key)
        if (field === undefined) throw new Error(`config form "${spec.id}" declares no secret "${key}"`)
        const credentials = this.credentials()
        if (credentials === undefined) {
          throw new Error(`config form "${spec.id}" needs a credentials provider to resolve "${key}"`)
        }
        return (await credentials.resolve(credentialRef(field.ref)))?.value
      },
    }
  }

  /** The composed credential provider, or undefined when none is. */
  private credentials(): CredentialsLike | undefined {
    return this.selfCtx.get('credentials') as CredentialsLike | undefined
  }

  /**
   * Every live declaration, in id order so the page's list is stable across
   * restarts rather than following plugin activation order.
   * @returns the registered forms.
   */
  list(): RegisteredForm[] {
    return [...this.forms.values()].sort((a, b) => a.spec.id.localeCompare(b.spec.id))
  }

  /**
   * One live declaration.
   * @param id - the declared form id.
   * @returns the form, or undefined when no plugin declares it.
   */
  read(id: string): RegisteredForm | undefined {
    return this.forms.get(id)
  }

  /**
   * Current revision of one namespace's raw section, for a fenced write.
   * Read per request rather than cached, because every write moves it.
   * @param id - the declared form id, which is its namespace.
   * @returns the revision, or 0 while the namespace has no descriptor.
   */
  revisionOf(id: string): number {
    const settings = this.selfCtx.get('settings') as SettingsLike | undefined
    const descriptor = settings?.describe({ redactSecrets: true }).find(entry => String(entry.ns) === id)
    return descriptor?.revision ?? 0
  }

  /**
   * Report each declared secret's state without disclosing any value.
   * @param spec - the declaration whose secrets to describe.
   * @returns one entry per declared secret; unconfigured and unwritable when no
   *   credentials provider is composed, because nothing could resolve or store it.
   */
  async secretStates(spec: ConfigFormSpec): Promise<SecretState[]> {
    const declared: SecretField[] = secretFields(spec)
    const credentials = this.credentials()
    if (credentials === undefined) {
      return declared.map(field => ({ key: field.key, ref: field.ref, configured: false, writable: false }))
    }
    return Promise.all(declared.map(async (field) => {
      const info = await credentials.describe(credentialRef(field.ref))
      return {
        key: field.key,
        ref: field.ref,
        configured: info.configured,
        writable: info.writable,
        ...info.source === undefined ? {} : { source: info.source },
      }
    }))
  }

  /** Field keys whose values the settings section holds, for a page's value lookup. */
  valueKeys(spec: ConfigFormSpec): string[] {
    return valueFields(spec).map(field => field.key)
  }

  /**
   * Apply edits to one form's user layer under a revision fence.
   *
   * Edits travel as path ops, never as a whole-section replace. A page holds a
   * partial view by construction, and rebuilding a section from it deletes what
   * the response never carried — the defect that removed a stored `apiKey` when
   * an editor saved `{baseURL, reasoning}`
   * (`.agents/notes/implemented/architecture/2026-07-30-config-plane-boundaries.md`).
   * Naming only the touched fields makes untouched ones survive by construction.
   *
   * Only keys the form declares as VALUE fields are accepted. An undeclared key
   * would persist into a section the schema does not describe, and a secret key
   * would put a credential in the settings document — the one place this design
   * guarantees it never appears.
   *
   * @param id - the declared form id.
   * @param edits - keys to set and keys to reset to their inherited value.
   * @param expectedRevision - the revision the caller read; a namespace that
   *   moved past it rejects rather than overwriting a concurrent change.
   * @throws ConfigWriteError with a code the HTTP face maps to a status.
   */
  async write(
    id: string,
    edits: { set?: Readonly<Record<string, unknown>>; unset?: readonly string[] },
    expectedRevision?: number,
  ): Promise<void> {
    const form = this.forms.get(id)
    if (form === undefined) throw new ConfigWriteError('no-such-form', `no form "${id}" is declared`)

    const declared = new Set(this.valueKeys(form.spec))
    const ops: SettingsPathOp[] = []
    for (const [key, value] of Object.entries(edits.set ?? {})) {
      if (!declared.has(key)) throw new ConfigWriteError('undeclared-field', `form "${id}" declares no value field "${key}"`)
      ops.push({ op: 'set', path: [key], value })
    }
    for (const key of edits.unset ?? []) {
      if (!declared.has(key)) throw new ConfigWriteError('undeclared-field', `form "${id}" declares no value field "${key}"`)
      ops.push({ op: 'unset', path: [key] })
    }
    if (ops.length === 0) return

    const settings = this.selfCtx.get('settings') as SettingsLike | undefined
    if (settings === undefined) throw new ConfigWriteError('unavailable', 'the settings service is unavailable')
    try {
      await settings.mutate(settingsNamespace(id), ops, expectedRevision)
    } catch (error) {
      // The seam rejects a stale fence and a schema violation through the same
      // channel; the caller's remedy differs, so they stay distinct codes.
      const message = error instanceof Error ? error.message : String(error)
      if (/revision|conflict/i.test(message)) throw new ConfigWriteError('conflict', message)
      throw new ConfigWriteError('rejected', message)
    }
  }

  /**
   * Store one declared secret through the credential store.
   *
   * A blank value is refused rather than treated as a removal: a page renders a
   * write-only control that starts empty, so submitting an untouched form would
   * otherwise erase a stored credential. Removal is {@link clearSecret}.
   *
   * @param id - the declared form id.
   * @param key - the declared secret field's key.
   * @param value - the credential value; must be non-empty.
   * @throws ConfigWriteError with a code the HTTP face maps to a status.
   */
  async writeSecret(id: string, key: string, value: string): Promise<void> {
    const field = this.secretField(id, key)
    if (value.length === 0) throw new ConfigWriteError('rejected', 'a blank secret is not a removal; use clear')
    const credentials = this.credentials()
    if (credentials === undefined) throw new ConfigWriteError('unavailable', 'no credentials provider is composed')
    try {
      await credentials.set(credentialRef(field.ref), value)
    } catch (error) {
      throw new ConfigWriteError('rejected', error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * Remove one declared secret from the credential store.
   * @param id - the declared form id.
   * @param key - the declared secret field's key.
   * @throws ConfigWriteError with a code the HTTP face maps to a status.
   */
  async clearSecret(id: string, key: string): Promise<void> {
    const field = this.secretField(id, key)
    const credentials = this.credentials()
    if (credentials === undefined) throw new ConfigWriteError('unavailable', 'no credentials provider is composed')
    try {
      await credentials.unset(credentialRef(field.ref))
    } catch (error) {
      throw new ConfigWriteError('rejected', error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * Resolve one declared secret field, rejecting an undeclared reference so a
   * request can never address a credential this form does not own.
   * @param id - the declared form id.
   * @param key - the secret field's key.
   * @returns the declared field.
   */
  private secretField(id: string, key: string): SecretField {
    const form = this.forms.get(id)
    if (form === undefined) throw new ConfigWriteError('no-such-form', `no form "${id}" is declared`)
    const field = secretFields(form.spec).find(entry => entry.key === key)
    if (field === undefined) throw new ConfigWriteError('undeclared-field', `form "${id}" declares no secret "${key}"`)
    return field
  }
}

/** Why a write was refused; the HTTP face maps each code to a status. */
export type ConfigWriteCode = 'no-such-form' | 'undeclared-field' | 'conflict' | 'rejected' | 'unavailable'

/** A refused write, carrying the code its HTTP status derives from. */
export class ConfigWriteError extends Error {
  constructor(readonly code: ConfigWriteCode, message: string) {
    super(message)
    this.name = 'ConfigWriteError'
  }
}
