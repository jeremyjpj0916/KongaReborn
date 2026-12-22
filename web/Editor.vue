<script setup>
import { computed, ref, onMounted, nextTick } from 'vue'
import { X, Pencil } from '@lucide/vue'
import { delta, fields, parseJSON } from './form.js'
import { draft, read, entries, unsupportedFields, controlPath } from './schema.js'
import { validate } from './validation.js'
import Field from './Field.vue'
const props = defineProps(['api', 'path', 'row', 'inspect', 'info', 'locked', 'name'])
const emit = defineEmits(['close', 'saved', 'edit'])
const type = props.path.split('/').at(-1)
const nested = props.path.includes('/')
const isPlugin = type === 'plugins'
const raw = ref(false),
  error = ref(''),
  busy = ref(false),
  dialog = ref()
const original = props.row || {}
const json = ref(''),
  schema = ref(null),
  tree = ref(null),
  plugin = ref(''),
  issue = ref('')
let base, extension
const parent = { consumers: 'consumer', upstreams: 'upstream', services: 'service', routes: 'route' }[
  props.path.split('/')[0]
]
const preferred = {
  routes: [
    'name',
    'service',
    'hosts',
    'paths',
    'methods',
    'protocols',
    'expression',
    'priority',
    'tags',
  ],
  services: ['name', 'host', 'protocol', 'port', 'path', 'tags', 'enabled'],
  plugins: ['instance_name', 'route', 'consumer', 'service', 'enabled', 'tags'],
  consumers: ['username', 'custom_id', 'tags'],
  upstreams: ['name', 'algorithm', 'tags'],
}
const visible = computed(() =>
  entries(schema.value).filter(([key]) => !isPlugin || !['name', 'config'].includes(key)),
)
const main = computed(() =>
  visible.value.filter(
    ([key, spec]) =>
      !preferred[type] || preferred[type].includes(key) || (spec.required && spec.default == null),
  ),
)
const advanced = computed(() => visible.value.filter((entry) => !main.value.includes(entry)))
const unknown = computed(() => (schema.value ? unsupportedFields(schema.value) : []))

class PluginScopeError extends Error {}
async function schemaFor(data) {
  if (!base) {
    const entity = await props.api('schemas/' + type)
    const editable = fields(entity).filter(
      ([key]) =>
        !(nested && key === parent) &&
        // Kong Enterprise lists this internal field but refuses it in a request.
        !(type === 'consumers' && key === 'type'),
    )
    if (!editable.length) throw new Error('Missing schema fields')
    base = { ...entity, type: 'record', fields: editable.map(([k, v]) => ({ [k]: v })) }
  }
  if (!isPlugin) return base
  const name = data.name ?? original.name
  if (!name) return base
  if (extension?.name !== name) {
    const pluginSchema = await props.api('schemas/plugins/' + encodeURIComponent(name))
    const config = entries(pluginSchema).find(([k]) => k === 'config')?.[1]
    if (!Array.isArray(config?.fields)) throw new Error('Missing plugin configuration schema')
    extension = { name, fields: fields(pluginSchema), checks: pluginSchema.entity_checks }
  }
  const byName = new Map(entries(base))
  for (const [key, spec] of extension.fields) {
    if (nested && key === parent) {
      if (spec.eq === null) throw new PluginScopeError('This plugin cannot be assigned to a ' + parent)
      continue
    }
    byName.set(key, key === 'config' ? spec : { ...byName.get(key), ...spec })
  }
  return {
    ...base,
    fields: Array.from(byName, ([key, spec]) => ({ [key]: spec })),
    entity_checks: [base.entity_checks, extension.checks].filter(Array.isArray).flat(),
  }
}
async function showForm(data) {
  const definition = await schemaFor(data)
  const next = draft(definition, data)
  schema.value = definition
  tree.value = next
  plugin.value = isPlugin ? (data.name ?? original.name ?? '') : ''
  raw.value = false
}
async function changePlugin(event) {
  const name = event.target.value
  event.target.value = plugin.value
  busy.value = true
  error.value = ''
  try {
    // Keep the previous selection intact if discovery fails.
    const current = readForm()
    await showForm({ ...current, name, config: {} })
  } catch (e) {
    report(e)
  } finally {
    busy.value = false
  }
}
onMounted(async () => {
  dialog.value.showModal()
  if (props.inspect) return
  const data = delta(null, original)
  busy.value = true
  try {
    await showForm(data)
  } catch (e) {
    error.value = 'Schema unavailable. ' + e.message
    json.value = JSON.stringify(data, null, 2)
    raw.value = true
  } finally {
    busy.value = false
  }
})
function report(e) {
  error.value = e.message
  issue.value = e.path ?? ''
  if (!issue.value || raw.value) return
  nextTick(() => {
    const target = issue.value === 'name' && isPlugin ? 'plugin' : issue.value
    const control =
      dialog.value?.querySelector('#' + CSS.escape(target)) ??
      dialog.value?.querySelector('[data-field="' + CSS.escape(target) + '"] summary')
    if (!control) return
    for (let parent = control.parentElement; parent; parent = parent.parentElement)
      if (parent.tagName === 'DETAILS') parent.open = true
    control.focus()
    control.scrollIntoView({ block: 'nearest' })
  })
}
function readForm() {
  issue.value = ''
  if (raw.value) {
    const data = parseJSON(json.value)
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Enter a JSON object')
    return data
  }
  const invalid = dialog.value.querySelector('input[type="number"]:invalid')
  if (invalid) throw Object.assign(new Error('Check the number in ' + invalid.id), { path: invalid.id })
  return read(tree.value)
}
async function toggle() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const data = readForm()
    if (raw.value) await showForm(data)
    else {
      json.value = JSON.stringify(data, null, 2)
      raw.value = true
    }
  } catch (e) {
    report(e)
  } finally {
    busy.value = false
  }
}
async function save() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const data = readForm()
    // Keep raw JSON available when schema discovery itself is unavailable.
    const definition = raw.value
      ? await schemaFor(data).catch((error) => {
          if (error instanceof PluginScopeError) throw error
          return null
        })
      : schema.value
    const payload = delta(props.row, data, isPlugin, definition)
    if (definition) {
      const [first] = validate(definition, payload, props.row)
      if (first)
        throw Object.assign(new Error([first.path, first.message].filter(Boolean).join(' · ')), {
          path: raw.value ? first.path : controlPath(tree.value, first),
        })
    }
    if (props.row && !Object.keys(payload).length)
      throw new Error('No changes to save. To clear a field, set it to null.')
    const result = props.row
      ? await props.api(props.path + '/' + original.id, 'PATCH', payload)
      : await props.api(props.path, 'POST', payload)
    emit('saved', result)
  } catch (e) {
    report(e)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <dialog ref="dialog" @cancel.prevent="!busy && emit('close')" aria-labelledby="editor-title">
    <div class="modalhead">
      <h2 id="editor-title">{{ inspect ? 'Inspect' : row ? 'Edit' : 'Add' }} {{ name }}</h2>
      <button class="icon" aria-label="Close" :disabled="busy" @click="emit('close')"><X /></button>
    </div>
    <pre v-if="inspect">{{ JSON.stringify(original, null, 2) }}</pre>
    <div v-else class="fields" :inert="busy">
      <div class="line">
        <small>{{
          raw
            ? 'Use null to clear fields. Omitted fields stay unchanged on edit.'
            : 'Kong ' + info.version + ' · Defaults apply when omitted.'
        }}</small><button type="button" :disabled="busy" @click="toggle">
          {{ raw ? 'Form' : 'JSON' }}
        </button>
      </div>
      <textarea
        v-if="raw"
        v-model="json"
        :disabled="busy"
        aria-label="JSON"
        rows="20"
        spellcheck="false"
      />
      <template v-else-if="schema">
        <p v-if="unknown.length" class="schema-note">
          JSON fields for this gateway · {{ unknown.join(', ') }}
        </p>
        <div v-if="isPlugin" class="field">
          <label for="plugin">Plugin *</label>
          <select id="plugin" :value="plugin" :disabled="!!row || busy" @change="changePlugin">
            <option value="">Choose a plugin</option>
            <option v-if="plugin && !info.plugins.includes(plugin)" :value="plugin">{{ plugin }}</option>
            <option v-for="key in [...info.plugins].sort()" :key="key">{{ key }}</option>
          </select>
        </div>
        <Field
          v-for="[key] in main"
          :key="key"
          :field="key"
          :node="tree.children[key]"
          :api="api"
          :issue="issue"
        />
        <details class="advanced" v-if="advanced.length">
          <summary>Advanced fields</summary>
          <Field
            v-for="[key] in advanced"
            :key="key"
            :field="key"
            :node="tree.children[key]"
            :api="api"
            :issue="issue"
          />
        </details>
        <template v-if="isPlugin && plugin" :key="plugin">
          <h3>Plugin configuration</h3>
          <Field
            v-for="(child, key) in tree.children.config?.children"
            :key="key"
            :field="'config.' + key"
            :node="child"
            :api="api"
            :issue="issue"
          />
          <Field
            v-if="tree.children.config?.kind === 'json'"
            field="config"
            :node="tree.children.config"
            :api="api"
            :issue="issue"
          />
        </template>
      </template>
    </div>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
    <footer>
      <button :disabled="busy" @click="emit('close')">{{ inspect ? 'Close' : 'Cancel' }}</button>
      <button v-if="!inspect" class="primary" :disabled="busy" @click="save">
        {{ busy ? 'Working…' : row ? 'Save changes' : 'Create ' + name }}
      </button>
      <button v-else-if="!locked" class="primary" @click="emit('edit')"><Pencil />Edit</button>
    </footer>
  </dialog>
</template>
