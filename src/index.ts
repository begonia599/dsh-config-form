/**
 * Host half: publishes `ctx.configForm` and serves the one page that lists every
 * adopting plugin and renders the selected one's form.
 *
 * The route is this plugin's own, not the built-in `settings.*` RPC. That is
 * deliberate on two counts. The built-in face serves only namespaces listed in
 * `WEB_SETTINGS_NAMESPACES` ∪ the LLM configurable-provider directory ∪
 * `PRODUCT_SETTINGS_NAMESPACES` (`packages/host/apiproxy/src/api-proxy.ts:126`),
 * whose comment records that a namespace absent from it answers
 * `settings-not-exposed` even when its owner registered it — so an adopting
 * third-party plugin could never appear there. And the ecosystem already
 * converged on own-route + `fetch` as the third-party browser bridge, so this
 * matches the established pattern rather than inventing one.
 *
 * What it does NOT inherit from the built-in face is that face's enforcement, so
 * {@link admit} repeats it. Of twelve surveyed third-party plugins, seven expose
 * their own route; two check same-origin, two check loopback, none check both.
 * Centralizing that check once is a reason this plugin exists.
 *
 * @module dsh-config-form
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { admit, type RefusalReason } from './admission.ts'
import { auditRedaction, isDisclosable, stripSecretDefaults, type RedactionAudit } from './redaction-guard.ts'
import { ConfigForm, ConfigWriteError, type ConfigWriteCode } from './service.ts'
import { secretFields, valueFields } from './dsl.ts'

export const name = 'config-form'

// Only the HTTP carrier is required. The settings seam is consulted lazily and
// only by a form that opted into it, so a composition whose plugins all bring
// their own stores needs no settings provider at all.
export const inject = ['webServer']

export * from './dsl.ts'
export { ConfigForm } from './service.ts'
export type { Applies, ConfigFormHandle, DeclareOptions, RegisteredForm, SecretState } from './service.ts'

/** Plugin config: where the endpoint mounts. */
export interface Config {
  /**
   * Absolute route prefix, no trailing slash. Configurable because a deployment
   * already serving something at one prefix must be able to move this one
   * without a code change.
   */
  route: string
}

export const Config: Schema<Config> = Schema.object({
  route: Schema.string().default('/config-form'),
})

/** HTTP status for a refused request; each refusal is a policy decision, not an error. */
const REFUSED = 403

/**
 * Largest request body accepted. A fixed cap rather than a config field: it is a
 * resource-exhaustion bound on an unauthenticated local socket, not a value two
 * deployments would reasonably set differently.
 */
const MAX_BODY_BYTES = 256 * 1024

/** HTTP status per write-refusal code. */
const WRITE_STATUS: Record<ConfigWriteCode, number> = {
  'no-such-form': 404,
  'undeclared-field': 400,
  conflict: 409,
  rejected: 400,
  unavailable: 503,
}

/** Human-readable refusal text, kept free of any configuration detail. */
const REFUSAL_MESSAGE: Record<RefusalReason, string> = {
  'peer-not-loopback': 'configuration is served to loopback clients only',
  'host-not-loopback': 'configuration requires a loopback Host header',
  'cross-origin': 'configuration writes require a same-origin request',
}

/** One namespace as the audit view reports it. */
interface NamespaceReport {
  ns: string
  applies: string
  revision: number
  disclosable: boolean
  audit: RedactionAudit
  schema?: unknown
  value?: unknown
  base?: unknown
  user?: unknown
  secrets?: { path: string[]; set: boolean }[]
}

/**
 * Answer with JSON and a no-store policy, since every response describes live
 * configuration and some of it names credential slots.
 * @param res - the response to write.
 * @param status - HTTP status.
 * @param body - the value to serialize.
 */
function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    // The payload is data for a same-origin fetch, never a document to render.
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify(body, undefined, 2))
}

/**
 * Read a JSON request body under a fixed cap.
 * @param req - the incoming request.
 * @returns the parsed body.
 * @throws Error when the body exceeds the cap or is not JSON; the caller answers 400.
 */
async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = chunk as Buffer
    size += buffer.byteLength
    if (size > MAX_BODY_BYTES) throw new Error('request body too large')
    chunks.push(buffer)
  }
  if (size === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function apply(ctx: Context, config: Config): void {
  const service = new ConfigForm(ctx)
  ctx.provide('configForm', service)

  /**
   * The left pane: every adopting plugin, with just enough to render a row.
   * Field detail stays out so opening the page costs one small response however
   * many plugins have adopted.
   */
  function formList(): unknown {
    return {
      forms: service.list().map(form => ({
        id: form.spec.id,
        title: form.spec.title,
        ...form.spec.description === undefined ? {} : { description: form.spec.description },
        applies: form.applies,
        groupCount: form.spec.groups.length,
        fieldCount: valueFields(form.spec).length,
        secretCount: secretFields(form.spec).length,
      })),
    }
  }

  /**
   * The right pane: the declaration to render, the current values, the revision a
   * later write must fence with, and each secret's state.
   *
   * A seam-backed form additionally reports its `base`/`user` layers, which drive
   * the override badges and per-field resets; a form routed through the author's
   * own store reports neither, because layering there is the author's to define
   * and inventing one here would claim ownership this service does not have.
   *
   * The redaction audit applies only to seam-backed values, since only those cross
   * the settings seam. It should never fire for a compiled declaration — secrets
   * are compiled out and live in the credential store — and stays as the guard for
   * a future escape hatch accepting a raw schema.
   *
   * @param id - the requested form id.
   * @returns the status and body to answer with.
   */
  async function formDetail(id: string): Promise<{ status: number; body: unknown }> {
    const form = service.read(id)
    if (form === undefined) return { status: 404, body: { error: 'no-such-form', id } }

    if (form.backend.seamBacked) {
      const descriptor = describeAll().find(entry => String(entry.ns) === id)
      const audit = auditRedaction(descriptor?.schema)
      if (!isDisclosable(audit)) {
        return { status: 200, body: { spec: form.spec, applies: form.applies, disclosable: false, audit } }
      }
    }

    const revision = form.backend.revision()
    return {
      status: 200,
      body: {
        spec: form.spec,
        applies: form.applies,
        disclosable: true,
        storage: form.backend.seamBacked ? 'settings' : 'plugin',
        ...revision === undefined ? {} : { revision },
        values: form.backend.read(),
        // Field presence in the user layer — not value inequality — is what marks
        // an override, mirroring the seam's own layering.
        ...form.backend.layers(),
        secrets: await service.secretStates(form.spec),
      },
    }
  }

  /**
   * Run one mutation, then answer with the form's re-read state.
   *
   * The Host is the only authority on whether a value was accepted — its
   * validators own the constraints no schema expresses — so the response carries
   * what actually landed rather than echoing the request. A page that assumed
   * its own optimistic value would silently disagree with storage.
   *
   * @param res - the response to write.
   * @param id - the form whose state to re-read after the mutation.
   * @param mutate - the write to attempt.
   */
  async function write(res: ServerResponse, id: string, mutate: () => Promise<void>): Promise<void> {
    try {
      await mutate()
    } catch (error) {
      if (error instanceof ConfigWriteError) {
        json(res, WRITE_STATUS[error.code], { error: error.code, message: error.message })
        return
      }
      json(res, 400, { error: 'bad-request', message: error instanceof Error ? error.message : String(error) })
      return
    }
    const { status, body } = await formDetail(id)
    json(res, status, body)
  }

  /**
   * Every namespace the settings seam knows, or nothing when no provider is
   * composed — which is legitimate for a tree whose plugins all bring their own
   * stores.
   * @returns the redacted descriptors.
   */
  function describeAll(): readonly {
    ns: unknown; schema: unknown; value: unknown; base?: unknown; user?: unknown
    applies: string; revision: number; secrets?: readonly { path: readonly string[]; set: boolean }[]
  }[] {
    const settings = ctx.get('settings')
    return settings === undefined ? [] : settings.describe({ redactSecrets: true })
  }

  /** The audit view over EVERY registered namespace, adopting or not. */
  function namespaces(): unknown {
    const reports = describeAll().map((descriptor): NamespaceReport => {
      const audit = auditRedaction(descriptor.schema)
      const base: NamespaceReport = {
        ns: String(descriptor.ns),
        applies: descriptor.applies,
        revision: descriptor.revision,
        disclosable: isDisclosable(audit),
        audit,
      }
      if (!base.disclosable) return base
      return {
        ...base,
        schema: stripSecretDefaults(descriptor.schema),
        value: descriptor.value,
        ...descriptor.base === undefined ? {} : { base: descriptor.base },
        ...descriptor.user === undefined ? {} : { user: descriptor.user },
        secrets: (descriptor.secrets ?? []).map(secret => ({ path: [...secret.path], set: secret.set })),
      }
    })
    const disclosable = reports.filter(entry => entry.disclosable).length
    return {
      summary: { total: reports.length, disclosable, withheld: reports.length - disclosable },
      namespaces: reports,
    }
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: config.route,    handler: async (req: IncomingMessage, res: ServerResponse) => {
      const admission = admit(req)
      if (!admission.admitted) {
        ctx.logger.warn('config-form: refused a request (%s)', admission.reason)
        json(res, REFUSED, { error: 'refused', reason: admission.reason, message: REFUSAL_MESSAGE[admission.reason] })
        return
      }

      const path = (req.url ?? '/').split('?')[0]!.slice(config.route.length)
      const method = req.method ?? 'GET'

      if (path === '/api/forms' || path === '/api/forms/') {
        json(res, 200, formList())
        return
      }
      if (path === '/api/namespaces' || path === '/api/namespaces/') {
        json(res, 200, namespaces())
        return
      }
      if (path.startsWith('/api/forms/')) {
        // `<id>` or `<id>/secret/<key>`; ids and keys are already syntax-checked
        // at declare time, so an unknown one is simply not found.
        const rest = path.slice('/api/forms/'.length).split('/').map(decodeURIComponent)
        const id = rest[0] ?? ''

        if (rest.length === 1) {
          if (method === 'GET') {
            const { status, body } = await formDetail(id)
            json(res, status, body)
            return
          }
          if (method === 'POST') {
            await write(res, id, async () => {
              const body = await readJson(req) as { revision?: number; set?: Record<string, unknown>; unset?: string[] }
              await service.write(id, { set: body.set, unset: body.unset }, body.revision)
            })
            return
          }
        }

        if (rest.length === 3 && rest[1] === 'secret') {
          const key = rest[2]!
          if (method === 'PUT') {
            await write(res, id, async () => {
              const body = await readJson(req) as { value?: unknown }
              if (typeof body.value !== 'string') throw new ConfigWriteError('rejected', 'value must be a string')
              await service.writeSecret(id, key, body.value)
            })
            return
          }
          if (method === 'DELETE') {
            await write(res, id, () => service.clearSecret(id, key))
            return
          }
        }
      }
      json(res, 404, { error: 'not-found', path })
    },
  }))

  ctx.logger.info('config-form: serving %s/api/forms', config.route)

  // The browser half must address the same prefix this deployment configured,
  // and it cannot read plugin config. `tapIndex` is the documented channel for
  // handing a composition-time fact to the page, so the route travels there
  // rather than being duplicated as a client-side constant.
  ctx.effect(() => ctx.webServer.tapIndex(html => html.replace(
    '</head>',
    `<script>window.__DSH_CONFIG_FORM_ROUTE__=${JSON.stringify(config.route)}</script></head>`,
  )))
}
