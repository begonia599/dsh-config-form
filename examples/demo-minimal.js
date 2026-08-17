/**
 * A plain-JavaScript adopter, used to verify the packed artifact under a plain
 * Node launch (the `.ts` example only loads under the source launch) and to show
 * authors who do not use TypeScript what adoption looks like.
 *
 * Not shipped: `files` covers `src` and `lib` only.
 */

export const name = 'demo-minimal'

export const inject = ['configForm']

export function apply(ctx) {
  const config = ctx.configForm.declare(ctx, {
    id: 'demo-minimal',
    title: { zh: '最小示例', en: 'Minimal' },
    description: { zh: '一个纯 JS 的接入者', en: 'A plain-JavaScript adopter' },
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
  })

  ctx.logger.info('demo-minimal: greeting is %s', config.get().greeting)
}
