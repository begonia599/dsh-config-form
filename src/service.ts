/**
 * The `ctx.configForm` service: a router and renderer for scattered plugin
 * configuration.
 *
 * The job is to take config that today lives behind a dozen unrelated pages,
 * buttons, and separate windows, and put it in ONE place with ONE renderer. That
 * is the whole claim. Authorization over the values, and the storage they live
 * in, stay with the declaring plugin.
 *
 * Storage is therefore a choice the author makes, not one this service imposes:
 *
 * - Pass a {@link ConfigStore} and this service touches no storage at all. It
 *   reads through your `read()`, routes saves to your `write()`, and renders. Your
 *   file, your database, your existing settings section — unchanged.
 * - Omit it and the values are kept in the `ctx.settings` seam for you, which is
 *   the convenient default for a plugin that has nowhere else to put them and
 *   brings layered resolution, revision fencing, and external-edit reload along.
 *
 * Either way the author writes no form, no route, and no browser code.
 *
 * The service is a plain class published with `ctx.provide()` rather than a
 * `Service` subclass ON PURPOSE. A subclass would bind this package to one
 * `@deepseek-ai/cordis` module instance, and an out-of-tree plugin cannot
 * guarantee it resolves the same copy the host loaded — the host may run its
 * source plane while an installed package resolves built `lib`. Every other
 * import here is a pure function or an erased type.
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

/**
 * An author-owned store this service routes through instead of keeping values
 * itself.
 *
 * `read` is synchronous because the values are already in the author's memory —
 * they loaded them at activation. `write` may be asynchronous, since committing
 * them usually is.
 */
export interface ConfigStore<T> {
  /**
   * Current values. Called on every page read, so it must be cheap and must not
   * perform I/O.
   * @returns the author's current values.
   */
  read(): T
  /**
   * Commit one edit.
   * @param set - values the user changed, keyed by declared field.
   * @param reset - declared fields the user cleared, to return to whatever the
   *   author treats as their unset state.
   */
  write(set: Partial<T>, reset: readonly string[]): void | Promise<void>
}

/** Options beyond the declaration itself. */
export interface DeclareOptions<T> {
  /**
   * Route reads and writes through your own storage. Given this, the service
   * registers nothing with the settings seam and stores nothing itself.
   */
  store?: ConfigStore<T>
  /**
   * Composition-layer values resolved below the user layer, so a reset returns
   * to your deployment value. Settings-seam mode only — with your own store,
   * layering is yours to define.
   */
  base?: Partial<T>
  /** Effect timing surfaced to the page; defaults to `live`. */
  applies?: Applies
}

/** What an adopting plugin holds after declaring. */
export interface ConfigFormHandle<T> {
  /**
   * Current values. In seam mode: schema defaults, then `base`, then the user
   * layer. With your own store: whatever `read()` returns.
   */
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

/**
 * How one declaration's values are read and written. Both modes present the same
 * face to the HTTP layer, so the page never needs to know which one it is talking
 * to — beyond `revision` and `layers`, which an author-owned store does not have.
 */
export interface FormBackend {
  /** Current values. */
  read(): unknown
  /**
   * Commit one edit.
   * @param set - changed values by declared key.
   * @param reset - declared keys to return to their unset state.
   * @param expectedRevision - fence the write; ignored by a store without revisions.
   */
  write(set: Record<string, unknown>, reset: readonly string[], expectedRevision?: number): Promise<void>
  /** Monotonic revision for concurrency fencing, or undefined when the store has none. */
  revision(): number | undefined
  /** Composition and user layers, when the store distinguishes them. */
  layers(): { base?: unknown; user?: unknown }
  /** Whether values pass through the settings seam, which decides if a redaction audit applies. */
  seamBacked: boolean
}

/** One live declaration, as the HTTP face reads it. */
export interface RegisteredForm {
  spec: ConfigFormSpec
  applies: Applies
  backend: FormBackend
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

/** One path-addressed edit, as the settings seam defines it. */
export type SettingsPathOp =
  | { op: 'set'; path: readonly string[]; value: unknown }
  | { op: 'unset'; path: readonly string[] }

/** Minimal settings-seam surface this service drives. */
interface SettingsLike {
  register(ns: unknown, schema: unknown, options?: unknown): {
    get(): unknown
    watch(callback: (next: never, prev: never) => void | Promise<void>): () => void
  }
  describe(options?: { redactSecrets?: boolean }): readonly {
    ns: unknown; revision: number; base?: unknown; user?: unknown
  }[]
  mutate(ns: unknown, ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<void>
}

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
   * @param selfCtx - this plugin's own context, used for reads that belong to the
   *   service rather than to any one declarer.
   */
  constructor(private readonly selfCtx: Context) {}

  /**
   * Declare one plugin's configuration surface.
   *
   * Both the registration and the page listing are effects on the DECLARER's
   * fiber, so an author's plugin unloading takes its form off the page — which is
   * also what lets a hot reload re-declare the same id. The declarer's context is
   * explicit rather than inferred from a proxy, because ownership is the one thing
   * here that must not be ambiguous.
   *
   * An invalid declaration throws, so the author's own load fails with the reason
   * instead of degrading into a missing page.
   *
   * @param owner - the declaring plugin's context; owns the effects.
   * @param spec - the declaration; its `id` identifies the form.
   * @param options - your own store, or the composition `base` and effect timing
   *   for the settings-seam default.
   * @returns the handle for reads, observation, and secret resolution.
   * @throws ConfigFormSpecError when the declaration could not be served.
   */
  declare<T extends object>(owner: Context, spec: ConfigFormSpec, options: DeclareOptions<T> = {}): ConfigFormHandle<T> {
    assertValidSpec(spec)
    if (this.forms.has(spec.id)) {
      throw new Error(`config form "${spec.id}" is already declared; one id per plugin`)
    }

    const applies = options.applies ?? 'live'
    const schema = compileSchema(Schema as unknown as SchemaFactory, spec)
    const { backend, handle } = options.store === undefined
      ? this.seamBackend<T>(owner, spec, schema, options)
      : this.storeBackend<T>(spec, schema, options.store)

    owner.effect(() => {
      this.forms.set(spec.id, { spec, applies, backend })
      return () => {
        this.forms.delete(spec.id)
      }
    })

    return {
      ...handle,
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

  /**
   * Keep the values in the settings seam — the default for a plugin with nowhere
   * else to put them. The author inherits layered resolution, revision fencing,
   * and external-edit reload without knowing the seam exists.
   * @param owner - the declarer's context, which owns the registration.
   * @param spec - the validated declaration.
   * @param schema - the compiled schema the seam validates sections against.
   * @param options - the composition `base` and effect timing.
   * @returns the backend and the read/observe half of the author's handle.
   */
  private seamBackend<T extends object>(
    owner: Context,
    spec: ConfigFormSpec,
    schema: unknown,
    options: DeclareOptions<T>,
  ): { backend: FormBackend; handle: Omit<ConfigFormHandle<T>, 'secret'> } {
    const settings = owner.get('settings') as SettingsLike | undefined
    if (settings === undefined) {
      throw new Error(`config form "${spec.id}" has no store and no settings service; pass \`store\` or compose a settings provider`)
    }
    const scope = settings.register(
      settingsNamespace(spec.id),
      schema,
      { base: options.base, applies: options.applies ?? 'live' },
    )
    const descriptor = () => this.describe(spec.id)

    return {
      backend: {
        read: () => scope.get(),
        revision: () => descriptor()?.revision,
        layers: () => {
          const entry = descriptor()
          return {
            ...entry?.base === undefined ? {} : { base: entry.base },
            ...entry?.user === undefined ? {} : { user: entry.user },
          }
        },
        seamBacked: true,
        write: async (set, reset, expectedRevision) => {
          const ops: SettingsPathOp[] = [
            ...Object.entries(set).map(([key, value]): SettingsPathOp => ({ op: 'set', path: [key], value })),
            ...reset.map((key): SettingsPathOp => ({ op: 'unset', path: [key] })),
          ]
          if (ops.length === 0) return
          try {
            await settings.mutate(settingsNamespace(spec.id), ops, expectedRevision)
          } catch (error) {
            // The seam rejects a stale fence and a schema violation through the
            // same channel; the caller's remedy differs, so the codes stay apart.
            const message = error instanceof Error ? error.message : String(error)
            if (/revision|conflict/i.test(message)) throw new ConfigWriteError('conflict', message)
            throw new ConfigWriteError('rejected', message)
          }
        },
      },
      handle: {
        get: () => scope.get() as T,
        watch: callback => scope.watch(callback as (next: never, prev: never) => void),
      },
    }
  }

  /**
   * Route through the author's own store and keep nothing. This service becomes
   * exactly a router and a renderer: it reads what the author reports, hands
   * saves back to the author, and never registers a namespace.
   *
   * Revisions and layers are absent by design — an author-owned store defines its
   * own concurrency and its own notion of a default, and inventing either here
   * would be this service claiming ownership it does not have. The page renders
   * without the override badges and per-field resets those facts drive.
   *
   * @param spec - the validated declaration.
   * @param schema - the compiled schema, used to reject an invalid edit before it
   *   reaches the author's store.
   * @param store - the author's store.
   * @returns the backend and the read/observe half of the author's handle.
   */
  private storeBackend<T extends object>(
    spec: ConfigFormSpec,
    schema: unknown,
    store: ConfigStore<T>,
  ): { backend: FormBackend; handle: Omit<ConfigFormHandle<T>, 'secret'> } {
    const validate = schema as unknown as (value: unknown) => unknown
    const watchers = new Set<(next: T, prev: T) => void | Promise<void>>()

    return {
      backend: {
        read: () => store.read(),
        revision: () => undefined,
        layers: () => ({}),
        seamBacked: false,
        write: async (set, reset) => {
          if (Object.keys(set).length === 0 && reset.length === 0) return
          const previous = store.read()
          // The seam would validate for us; here nothing else will, and an author
          // should never receive a value their own declaration forbids.
          const candidate: Record<string, unknown> = { ...previous as Record<string, unknown>, ...set }
          for (const key of reset) delete candidate[key]
          try {
            validate(candidate)
          } catch (error) {
            throw new ConfigWriteError('rejected', error instanceof Error ? error.message : String(error))
          }
          try {
            await store.write(set as Partial<T>, reset)
          } catch (error) {
            throw new ConfigWriteError('rejected', error instanceof Error ? error.message : String(error))
          }
          // The seam publishes its own commit event; an author-owned store has no
          // such channel, so the observers this service handed out are notified here.
          const next = store.read()
          for (const watcher of watchers) {
            try {
              await watcher(next, previous)
            } catch {
              this.selfCtx.logger.warn('config-form: a "%s" watcher failed', spec.id)
            }
          }
        },
      },
      handle: {
        get: () => store.read(),
        watch: (callback) => {
          watchers.add(callback)
          return () => watchers.delete(callback)
        },
      },
    }
  }

  /** One namespace's descriptor, or undefined while the seam does not know it. */
  private describe(id: string): { revision: number; base?: unknown; user?: unknown } | undefined {
    const settings = this.selfCtx.get('settings') as SettingsLike | undefined
    return settings?.describe({ redactSecrets: true }).find(entry => String(entry.ns) === id)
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
   * Apply edits to one form, routed to whichever store backs it.
   *
   * Only keys the form declares as VALUE fields are accepted. An undeclared key
   * would reach a store that never asked for it, and a secret key would put a
   * credential where this design guarantees one never goes.
   *
   * @param id - the declared form id.
   * @param edits - keys to set and keys to return to their unset state.
   * @param expectedRevision - the revision the caller read; honoured by the
   *   settings seam and ignored by a store that has none.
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
    for (const key of [...Object.keys(edits.set ?? {}), ...(edits.unset ?? [])]) {
      if (!declared.has(key)) {
        throw new ConfigWriteError('undeclared-field', `form "${id}" declares no value field "${key}"`)
      }
    }
    await form.backend.write(edits.set ?? {}, edits.unset ?? [], expectedRevision)
  }

  /**
   * Store one declared secret through the credential store.
   *
   * A blank value is refused rather than treated as a removal: the page renders a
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

  /** Field keys whose values a form's store holds, for a page's value lookup. */
  valueKeys(spec: ConfigFormSpec): string[] {
    return valueFields(spec).map(field => field.key)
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
