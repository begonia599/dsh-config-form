/**
 * Adoption with the plugin keeping its own storage.
 *
 * This is the router-and-renderer mode: `dsh-config-form` reads through `read()`,
 * routes saves to `write()`, and renders the form. It registers no settings
 * namespace and stores nothing — the values live in this plugin's own JSON file,
 * exactly as they would have without adopting.
 *
 * Compare `demo-git-plugin.ts`, which omits `store` and lets the settings seam keep
 * the values instead. Both are one `declare` call.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const name = 'demo-minimal'

export const inject = ['configForm']

/** Where this plugin keeps its own configuration, honouring DSH_HOME when set. */
function storePath() {
  return join(process.env['DSH_HOME'] ?? process.cwd(), 'demo-minimal.json')
}

export function apply(ctx) {
  const defaults = { greeting: 'hello', retries: 3 }

  /** In-memory copy, so `read()` never touches the disk on a page load. */
  let values = defaults
  try {
    values = { ...defaults, ...JSON.parse(readFileSync(storePath(), 'utf8')) }
  } catch {
    // No file yet, or an unreadable one: the defaults stand and the next save
    // writes a well-formed document.
  }

  const config = ctx.configForm.declare(ctx, {
    id: 'demo-minimal',
    title: { zh: '最小示例', en: 'Minimal' },
    description: { zh: '配置存在插件自己的文件里', en: 'Values live in the plugin\'s own file' },
    groups: [{
      title: { zh: '常规', en: 'General' },
      fields: [
        { kind: 'text', key: 'greeting', label: { zh: '问候语', en: 'Greeting' }, default: 'hello' },
        { kind: 'number', key: 'retries', label: { zh: '重试次数', en: 'Retries' }, default: 3, min: 0, step: 1 },
      ],
    }, {
      title: { zh: '凭据', en: 'Credentials' },
      fields: [
        { kind: 'secret', key: 'apiKey', label: { zh: '密钥', en: 'API key' }, ref: 'DEMO_MINIMAL_KEY' },
      ],
    }],
  }, {
    store: {
      read: () => values,
      write: (set, reset) => {
        values = { ...values, ...set }
        // A reset means "back to whatever this plugin calls unset"; here that is
        // the declared default, which is this plugin's decision to make.
        for (const key of reset) values[key] = defaults[key]
        const path = storePath()
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, `${JSON.stringify(values, undefined, 2)}\n`, 'utf8')
      },
    },
  })

  ctx.logger.info('demo-minimal: greeting is %s (stored in %s)', config.get().greeting, storePath())
  config.watch(next => ctx.logger.info('demo-minimal: greeting is now %s', next.greeting))
}
