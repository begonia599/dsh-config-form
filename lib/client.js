/*
 * Browser half of dsh-config-form — hand-written in the client loader's artifact
 * format rather than produced by a bundler.
 *
 * The loader consumes a closure factory: executing this file only REGISTERS a
 * factory, and every module body side effect runs at materialization, when the
 * injected `require` resolves externals from the loader's module table. Writing
 * that shape directly avoids reproducing the in-tree tsdown client preset
 * (closure wrapper + module-table externals + lightningcss CSS Modules) out of
 * tree, and `React.createElement` avoids needing JSX compilation. `react` is a
 * platform seed module, so it resolves through the same table.
 *
 * ONE tab, holding a list and a form. Not one card per adopting plugin: that
 * would re-scatter exactly what this exists to unify.
 *
 * Colors come only from tokens `ui-theme`'s design-platform.css DECLARES. Text
 * is `--dsw-alias-label-*`; there is no `--dsw-alias-text-*`, and naming an
 * undeclared token silently resolves to its light-mode fallback, which is how
 * the in-tree Models editor once shipped a light-only surface under the dark
 * theme.
 */
window.__ModuleLoader__.load({ id: 'dsh-config-form', factory: (require) => {
'use strict'
var module = { exports: {} }; var exports = module.exports

const React = require('react')
const h = React.createElement
const { useCallback, useEffect, useMemo, useState } = React

/** Dictionary namespace owned by this plugin. */
const NS = 'settings.configForm'

const zh = {
  tab: '插件配置',
  empty: '还没有插件接入。接入的插件会自动出现在这里。',
  emptyHint: '插件作者调用 ctx.configForm.declare() 即可接入。',
  loading: '加载中…',
  retry: '重试',
  failed: '读取失败',
  pick: '从左侧选择一个插件',
  save: '保存',
  discard: '放弃修改',
  saving: '保存中…',
  unsaved: '有未保存的修改',
  reset: '重置',
  willInherit: '将恢复为默认值',
  overridden: '已修改',
  restartHint: '此插件的设置需要重启后生效',
  secretSet: '已配置',
  secretUnset: '未配置',
  secretFrom: '来源',
  secretPlaceholder: '输入新值以替换',
  secretKeep: '留空则保留现有值',
  clear: '清除',
  withheld: '出于安全,此插件的配置值未被下发',
  conflict: '配置已被其他地方修改,请重新打开此页面',
}

const en = {
  tab: 'Plugin configuration',
  empty: 'No plugin has adopted this yet. Adopting plugins appear here automatically.',
  emptyHint: 'A plugin author adopts it by calling ctx.configForm.declare().',
  loading: 'Loading…',
  retry: 'Retry',
  failed: 'Could not load',
  pick: 'Select a plugin on the left',
  save: 'Save',
  discard: 'Discard',
  saving: 'Saving…',
  unsaved: 'Unsaved changes',
  reset: 'Reset',
  willInherit: 'will return to its default',
  overridden: 'changed',
  restartHint: 'Changes here take effect after a restart',
  secretSet: 'configured',
  secretUnset: 'not configured',
  secretFrom: 'from',
  secretPlaceholder: 'enter a new value to replace',
  secretKeep: 'leave blank to keep the stored value',
  clear: 'Clear',
  withheld: 'Values for this plugin were withheld for safety',
  conflict: 'The configuration changed elsewhere; reopen this page',
}

/** Route prefix published by the host through its index.html tap. */
const ROUTE = typeof window.__DSH_CONFIG_FORM_ROUTE__ === 'string' ? window.__DSH_CONFIG_FORM_ROUTE__ : '/config-form'

const STYLE_ID = 'dsh-config-form-styles'

/** Inject this plugin's stylesheet once; the loader removes plugin-owned tags on unload. */
function installStyles() {
  if (document.getElementById(STYLE_ID) !== null) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.setAttribute('data-plugin', 'dsh-config-form')
  style.textContent = `
.dcf-root { display: flex; gap: 16px; min-height: 320px; color: var(--dsw-alias-label-primary); }
.dcf-list { flex: 0 0 200px; display: flex; flex-direction: column; gap: 2px; border-right: 1px solid var(--dsw-alias-border-l2); padding-right: 12px; }
.dcf-row { text-align: left; border: 0; background: transparent; border-radius: 8px; padding: 8px 10px; cursor: pointer; color: inherit; font: inherit; }
.dcf-row:hover { background: var(--dsw-specific-sidebar-nav-item-hover); }
.dcf-row[aria-current="true"] { background: var(--dsw-specific-sidebar-nav-item-active); }
.dcf-row-title { display: block; font-weight: 500; }
.dcf-row-sub { display: block; margin-top: 2px; font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.dcf-detail { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 14px; }
.dcf-head { display: flex; align-items: baseline; gap: 8px; }
.dcf-head h3 { margin: 0; font-size: 15px; }
.dcf-head p { margin: 0; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dcf-group { border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; padding: 10px 12px; background: var(--dsw-alias-bg-layer-1); }
.dcf-group > summary { cursor: pointer; font-weight: 500; }
.dcf-group-title { font-weight: 500; margin-bottom: 8px; }
.dcf-field { display: flex; flex-direction: column; gap: 4px; padding: 8px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
.dcf-field:first-of-type { border-top: 0; }
.dcf-label { display: flex; align-items: center; gap: 8px; font-size: 13px; }
.dcf-desc { font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.dcf-badge { font-size: 11px; padding: 1px 6px; border-radius: 999px; background: var(--dsw-alias-state-business-tertiary); color: var(--dsw-alias-label-secondary); }
.dcf-input, .dcf-select { background: var(--dsw-specific-input-major); color: var(--dsw-alias-label-primary);
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; padding: 6px 8px; font: inherit; max-width: 380px; }
.dcf-input:focus, .dcf-select:focus { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -1px; }
.dcf-check { display: flex; align-items: center; gap: 8px; }
.dcf-actions { display: flex; align-items: center; gap: 8px; }
.dcf-btn { border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-button-elevated-fill);
  color: var(--dsw-alias-label-primary); border-radius: 8px; padding: 6px 12px; font: inherit; cursor: pointer; }
.dcf-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dcf-btn:disabled { opacity: 0.5; cursor: default; }
.dcf-btn-primary { border-color: transparent; background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-inverted); }
.dcf-btn-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
.dcf-link { border: 0; background: transparent; color: var(--dsw-alias-brand-text); font: inherit; font-size: 12px; cursor: pointer; padding: 0; }
.dcf-note { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dcf-warn { font-size: 12px; color: var(--dsw-alias-state-warn-label); }
.dcf-error { font-size: 12px; color: var(--dsw-alias-state-error-primary); }
.dcf-ok { font-size: 12px; color: var(--dsw-alias-state-success-primary); }
`
  document.head.appendChild(style)
}

/**
 * Resolve one declared display text for the active locale.
 * @param {string|Object} text - a plain string or a locale-keyed map.
 * @param {string} active - the active locale id.
 * @returns {string} the display text.
 */
function localized(text, active) {
  if (typeof text === 'string') return text
  if (text === null || typeof text !== 'object') return ''
  return text[active] ?? text['en'] ?? text['zh'] ?? Object.values(text)[0] ?? ''
}

/**
 * Read JSON from this plugin's own route, which is same-origin by construction.
 * @param {string} path - path under the route prefix.
 * @param {Object} [init] - fetch init.
 * @returns {Promise<Object>} the parsed body, with `ok` and `status` attached.
 */
async function api(path, init) {
  const response = await fetch(ROUTE + path, {
    cache: 'no-store',
    credentials: 'same-origin',
    ...init,
    headers: { 'content-type': 'application/json', ...(init && init.headers) },
  })
  let body = {}
  try {
    body = await response.json()
  } catch {
    // A refusal or a crash may answer without a JSON body; the status carries it.
  }
  return { ok: response.ok, status: response.status, body }
}

exports.name = 'config-form-client'

exports.inject = ['slots', 'locale']

exports.apply = function apply(ctx) {
  installStyles()
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-config-form: dictionaries')
  const t = ctx.locale.bind(NS)

  /** Active locale id, for resolving author-declared labels. */
  const activeLocale = () => {
    const snapshot = ctx.locale.snapshot
    return (snapshot && snapshot.active) || 'zh'
  }

  /** One value control, chosen by the declared field kind. */
  function Control({ field, value, disabled, onChange }) {
    const id = `dcf-${field.key}`
    if (field.kind === 'boolean') {
      return h('label', { className: 'dcf-check', htmlFor: id },
        h('input', {
          id, type: 'checkbox', disabled,
          checked: value === true,
          onChange: event => onChange(event.target.checked),
        }))
    }
    if (field.kind === 'select') {
      return h('select', {
        id, className: 'dcf-select', disabled,
        value: value === undefined ? '' : String(value),
        onChange: event => onChange(event.target.value),
      }, field.options.map(option => h('option', { key: option.value, value: option.value },
        localized(option.label, activeLocale()))))
    }
    if (field.kind === 'number') {
      return h('input', {
        id, className: 'dcf-input', type: 'number', disabled,
        min: field.min, max: field.max, step: field.step,
        value: value === undefined ? '' : String(value),
        // An empty box is "no value typed yet", not zero; sending NaN would be
        // refused by the schema with a message naming a field the user cleared.
        onChange: event => onChange(event.target.value === '' ? undefined : Number(event.target.value)),
      })
    }
    return h('input', {
      id, className: 'dcf-input', type: 'text', disabled,
      placeholder: field.placeholder,
      value: value === undefined ? '' : String(value),
      onChange: event => onChange(event.target.value),
    })
  }

  /** One write-only credential control; it never renders a stored value. */
  function SecretControl({ field, state, draft, disabled, onDraft, onClear }) {
    const locale = activeLocale()
    return h('div', { className: 'dcf-field' },
      h('label', { className: 'dcf-label', htmlFor: `dcf-secret-${field.key}` },
        h('span', null, localized(field.label, locale)),
        h('span', { className: state && state.configured ? 'dcf-ok' : 'dcf-note' },
          state && state.configured
            ? `${t('secretSet')}${state.source ? ` (${t('secretFrom')}: ${state.source})` : ''}`
            : t('secretUnset')),
      ),
      field.description === undefined
        ? null
        : h('span', { className: 'dcf-desc' }, localized(field.description, locale)),
      h('div', { className: 'dcf-actions' },
        h('input', {
          id: `dcf-secret-${field.key}`, className: 'dcf-input', type: 'password',
          autoComplete: 'new-password', disabled,
          placeholder: t('secretPlaceholder'),
          value: draft === undefined ? '' : draft,
          onChange: event => onDraft(event.target.value),
        }),
        state && state.configured
          ? h('button', { className: 'dcf-btn', type: 'button', disabled, onClick: onClear }, t('clear'))
          : null,
      ),
      h('span', { className: 'dcf-note' }, t('secretKeep')),
    )
  }

  /** The list-and-form tab. */
  function ConfigFormsTab() {
    const locale = activeLocale()
    const [list, setList] = useState(null)
    const [listError, setListError] = useState(null)
    const [selected, setSelected] = useState(null)
    const [detail, setDetail] = useState(null)
    const [detailError, setDetailError] = useState(null)
    const [drafts, setDrafts] = useState({})
    const [secretDrafts, setSecretDrafts] = useState({})
    const [busy, setBusy] = useState(false)
    const [notice, setNotice] = useState(null)

    const loadList = useCallback(async () => {
      setListError(null)
      const result = await api('/api/forms')
      if (!result.ok) {
        setListError(result.status)
        return
      }
      setList(result.body.forms || [])
    }, [])

    const loadDetail = useCallback(async (id) => {
      setDetailError(null)
      setDrafts({})
      setSecretDrafts({})
      setNotice(null)
      const result = await api(`/api/forms/${encodeURIComponent(id)}`)
      if (!result.ok) {
        setDetailError(result.status)
        setDetail(null)
        return
      }
      setDetail(result.body)
    }, [])

    useEffect(() => { void loadList() }, [loadList])
    useEffect(() => { if (selected !== null) void loadDetail(selected) }, [selected, loadDetail])

    // Pick the first plugin once the list arrives, so the pane is never blank
    // when there is something to show.
    useEffect(() => {
      if (selected === null && list !== null && list.length > 0) setSelected(list[0].id)
    }, [list, selected])

    const fields = useMemo(() => {
      if (detail === null || detail.spec === undefined) return []
      return detail.spec.groups.flatMap(group => group.fields)
    }, [detail])

    const dirty = Object.keys(drafts).length > 0
      || Object.values(secretDrafts).some(value => typeof value === 'string' && value.length > 0)

    /** Current on-screen value for one field: the staged draft, else stored. */
    const shown = (key) => {
      const draft = drafts[key]
      if (draft === undefined) return detail.values ? detail.values[key] : undefined
      return draft.unset === true ? undefined : draft.value
    }

    const stage = (key, value) => setDrafts(previous => ({ ...previous, [key]: { value } }))
    const stageReset = (key) => setDrafts(previous => ({ ...previous, [key]: { unset: true } }))
    const discard = () => { setDrafts({}); setSecretDrafts({}); setNotice(null) }

    const save = async () => {
      setBusy(true)
      setNotice(null)
      const set = {}
      const unset = []
      for (const [key, draft] of Object.entries(drafts)) {
        if (draft.unset === true) unset.push(key)
        else if (draft.value !== undefined) set[key] = draft.value
      }

      let landed = detail
      if (Object.keys(set).length > 0 || unset.length > 0) {
        const result = await api(`/api/forms/${encodeURIComponent(selected)}`, {
          method: 'POST',
          body: JSON.stringify({ revision: detail.revision, set, unset }),
        })
        if (!result.ok) {
          setBusy(false)
          setNotice({ kind: 'error', text: result.status === 409 ? t('conflict') : (result.body.message || t('failed')) })
          return
        }
        landed = result.body
      }

      // A blank secret box is "leave it alone", never a removal: submitting an
      // untouched form must not erase a stored credential.
      for (const [key, value] of Object.entries(secretDrafts)) {
        if (typeof value !== 'string' || value.length === 0) continue
        const result = await api(`/api/forms/${encodeURIComponent(selected)}/secret/${encodeURIComponent(key)}`, {
          method: 'PUT',
          body: JSON.stringify({ value }),
        })
        if (!result.ok) {
          setBusy(false)
          setNotice({ kind: 'error', text: result.body.message || t('failed') })
          return
        }
        landed = result.body
      }

      // The Host is the only authority on what was accepted, so the panel shows
      // what came back rather than the values this form sent.
      setDetail(landed)
      setDrafts({})
      setSecretDrafts({})
      setBusy(false)
    }

    const clearSecret = async (key) => {
      setBusy(true)
      const result = await api(`/api/forms/${encodeURIComponent(selected)}/secret/${encodeURIComponent(key)}`, { method: 'DELETE' })
      setBusy(false)
      if (!result.ok) {
        setNotice({ kind: 'error', text: result.body.message || t('failed') })
        return
      }
      setDetail(result.body)
    }

    if (listError !== null) {
      return h('div', { className: 'dcf-root' },
        h('div', null,
          h('p', { className: 'dcf-error' }, `${t('failed')} (${listError})`),
          h('button', { className: 'dcf-btn', type: 'button', onClick: () => void loadList() }, t('retry'))))
    }
    if (list === null) return h('p', { className: 'dcf-note' }, t('loading'))
    if (list.length === 0) {
      return h('div', null,
        h('p', { className: 'dcf-note' }, t('empty')),
        h('p', { className: 'dcf-desc' }, t('emptyHint')))
    }

    return h('div', { className: 'dcf-root' },
      h('div', { className: 'dcf-list', role: 'tablist' }, list.map(entry => h('button', {
        key: entry.id,
        type: 'button',
        className: 'dcf-row',
        role: 'tab',
        'aria-current': entry.id === selected,
        onClick: () => setSelected(entry.id),
      },
        h('span', { className: 'dcf-row-title' }, localized(entry.title, locale)),
        entry.description === undefined
          ? null
          : h('span', { className: 'dcf-row-sub' }, localized(entry.description, locale)),
      ))),

      h('div', { className: 'dcf-detail' }, (() => {
        if (detailError !== null) return h('p', { className: 'dcf-error' }, `${t('failed')} (${detailError})`)
        if (detail === null) return h('p', { className: 'dcf-note' }, t('pick'))
        if (detail.disclosable === false) return h('p', { className: 'dcf-warn' }, t('withheld'))

        const secretStates = {}
        for (const state of detail.secrets || []) secretStates[state.key] = state

        return [
          h('div', { className: 'dcf-head', key: 'head' },
            h('h3', null, localized(detail.spec.title, locale)),
            detail.spec.description === undefined
              ? null
              : h('p', null, localized(detail.spec.description, locale))),

          detail.applies === 'restart'
            ? h('p', { className: 'dcf-warn', key: 'restart' }, t('restartHint'))
            : null,

          ...detail.spec.groups.map((group, index) => {
            const body = group.fields.map((field) => {
              if (field.kind === 'secret') {
                return h(SecretControl, {
                  key: field.key,
                  field,
                  state: secretStates[field.key],
                  draft: secretDrafts[field.key],
                  disabled: busy,
                  onDraft: value => setSecretDrafts(previous => ({ ...previous, [field.key]: value })),
                  onClear: () => void clearSecret(field.key),
                })
              }
              const draft = drafts[field.key]
              // Presence in the raw user layer is what marks an override —
              // a user value equal to the inherited one is still an override.
              const overridden = detail.user !== undefined && Object.hasOwn(detail.user, field.key)
              return h('div', { className: 'dcf-field', key: field.key },
                h('label', { className: 'dcf-label', htmlFor: `dcf-${field.key}` },
                  h('span', null, localized(field.label, locale)),
                  overridden && draft === undefined ? h('span', { className: 'dcf-badge' }, t('overridden')) : null,
                  draft !== undefined && draft.unset === true
                    ? h('span', { className: 'dcf-badge' }, t('willInherit'))
                    : null,
                  overridden
                    ? h('button', { className: 'dcf-link', type: 'button', disabled: busy, onClick: () => stageReset(field.key) }, t('reset'))
                    : null),
                field.description === undefined
                  ? null
                  : h('span', { className: 'dcf-desc' }, localized(field.description, locale)),
                h(Control, {
                  field,
                  value: shown(field.key),
                  disabled: busy,
                  onChange: value => stage(field.key, value),
                }))
            })

            const title = localized(group.title, locale)
            if (group.collapsed === true) {
              return h('details', { className: 'dcf-group', key: `g${index}` },
                h('summary', null, title), body)
            }
            return h('div', { className: 'dcf-group', key: `g${index}` },
              h('div', { className: 'dcf-group-title' }, title), body)
          }),

          h('div', { className: 'dcf-actions', key: 'actions' },
            h('button', {
              className: 'dcf-btn dcf-btn-primary', type: 'button',
              disabled: busy || !dirty, onClick: () => void save(),
            }, busy ? t('saving') : t('save')),
            h('button', { className: 'dcf-btn', type: 'button', disabled: busy || !dirty, onClick: discard }, t('discard')),
            dirty ? h('span', { className: 'dcf-warn' }, t('unsaved')) : null,
            notice === null ? null : h('span', { className: notice.kind === 'error' ? 'dcf-error' : 'dcf-ok' }, notice.text)),
        ]
      })()))
  }

  // `slots.inject` waits for the Plugins section to declare the tab list, so
  // this follows late declaration and redeclaration without importing its owner.
  ctx.slots.inject('settings.plugins.tab', () => ctx.slots.register({
    name: 'settings.plugins.tab',
    id: 'declared',
    order: 20,
    label: () => t('tab'),
    locale: NS,
    inject: () => ({}),
  }, ConfigFormsTab))
}

return module.exports } })
