/**
 * A worked example of adopting `ctx.configForm`, and the end-to-end check for
 * the service.
 *
 * This is everything an adopting plugin writes to get a settings page: one
 * declaration. No React, no HTTP route, no storage, no admission check, and no
 * knowledge of the settings or credentials seams.
 *
 * @module dsh-config-form/examples/demo-git-plugin
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ConfigFormHandle } from '../src/service.ts'

export const name = 'demo-git-plugin'

/** A hard dependency: without the base plugin there is nowhere to render. */
export const inject = ['configForm']

/** The values this plugin reads back, mirroring its declared value fields. */
interface GitSettings {
  defaultBranch: string
  remote: string
  fetchDepth: number
  signCommits: boolean
  conflictStyle: string
}

export function apply(ctx: Context): void {
  // The context is passed explicitly because it decides ownership: both the
  // settings registration and this form's row on the page unwind with THIS
  // plugin's fiber, so a hot reload can re-declare the same id.
  const config: ConfigFormHandle<GitSettings> = ctx.configForm.declare<GitSettings>(ctx, {
    id: 'demo-git',
    title: { zh: 'Git', en: 'Git' },
    description: { zh: '仓库与凭据设置', en: 'Repository and credential settings' },
    groups: [
      {
        title: { zh: '常规', en: 'General' },
        fields: [
          {
            kind: 'text',
            key: 'defaultBranch',
            label: { zh: '默认分支', en: 'Default branch' },
            description: { zh: '新建仓库时使用的分支名', en: 'Branch used for a fresh repository' },
            default: 'main',
            pattern: '^[^\\s]+$',
          },
          {
            kind: 'text',
            key: 'remote',
            label: { zh: '远端名', en: 'Remote name' },
            default: 'origin',
          },
          {
            kind: 'boolean',
            key: 'signCommits',
            label: { zh: '签名提交', en: 'Sign commits' },
            description: { zh: '对每个提交附加 GPG 签名', en: 'Attach a GPG signature to every commit' },
            default: false,
          },
        ],
      },
      {
        // Collapsed by default: the hierarchy a bare schema cannot express, and
        // whose absence made the in-tree inferred renderer unusable.
        title: { zh: '高级', en: 'Advanced' },
        collapsed: true,
        fields: [
          {
            kind: 'number',
            key: 'fetchDepth',
            label: { zh: '抓取深度', en: 'Fetch depth' },
            description: { zh: '0 表示完整历史', en: 'Zero means full history' },
            default: 0,
            min: 0,
            step: 1,
          },
          {
            kind: 'select',
            key: 'conflictStyle',
            label: { zh: '冲突标记风格', en: 'Conflict style' },
            options: [
              { value: 'merge', label: { zh: '标准', en: 'merge' } },
              { value: 'diff3', label: { zh: '带共同祖先', en: 'diff3' } },
              { value: 'zdiff3', label: { zh: '压缩 diff3', en: 'zdiff3' } },
            ],
            default: 'merge',
          },
        ],
      },
      {
        title: { zh: '凭据', en: 'Credentials' },
        fields: [
          {
            // Write-only: the value never enters settings.yaml and never rides a
            // response; the page learns only whether one is configured.
            kind: 'secret',
            key: 'token',
            label: { zh: '访问令牌', en: 'Access token' },
            description: { zh: '用于私有仓库', en: 'Used for private repositories' },
            ref: 'DEMO_GIT_TOKEN',
          },
        ],
      },
    ],
  })

  ctx.logger.info('demo-git-plugin: default branch is %s', config.get().defaultBranch)
  config.watch((next, prev) => {
    ctx.logger.info('demo-git-plugin: branch %s -> %s', prev.defaultBranch, next.defaultBranch)
  })
}
