<script setup>
import { computed, ref, onMounted } from 'vue'
import { X, Pencil } from '@lucide/vue'
import { delta, fields, parse, parseJSON, format } from './form.js'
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
const record = ref(delta(null, original))
const json = ref(''),
  schema = ref(null),
  config = ref([]),
  draft = ref({}),
  options = ref({})
// The active schema can come from the original row even if the draft omits name.
const plugin = ref('')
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
const main = computed(() =>
  (schema.value ?? []).filter(
    ([key, spec]) =>
      !preferred[type] || preferred[type].includes(key) || (spec.required && spec.default == null),
  ),
)
const advanced = computed(() => (schema.value ?? []).filter((entry) => !main.value.includes(entry)))
function fill(entries, row) {
  return Object.fromEntries(entries.map(([key, spec]) => [key, format(row?.[key], spec)]))
}
async function pluginFields(name) {
  if (!name) return []
  if (name === plugin.value) return config.value
  const data = await props.api('schemas/plugins/' + name)
  const spec = fields(data).find(([key]) => key === 'config')?.[1]
  if (!Array.isArray(spec?.fields)) throw new Error('Missing plugin configuration schema')
  return fields(spec)
}
async function showForm(data) {
  if (!schema.value) {
    const entries = fields(await props.api('schemas/' + type))
    if (!entries.length) throw new Error('Missing schema fields')
    schema.value = entries.filter(
      ([key]) => !(nested && key === parent) && !(isPlugin && ['name', 'config'].includes(key)),
    )
  }
  const name = isPlugin ? (data.name ?? original.name ?? '') : ''
  const entries = await pluginFields(name)
  const values = fill(schema.value, data)
  const settings = fill(entries, data.config)
  record.value = data
  draft.value = values
  plugin.value = name
  config.value = entries
  options.value = settings
  raw.value = false
}
async function changePlugin(event) {
  const name = event.target.value
  // Keep the previous selection and its settings together until the new schema loads.
  event.target.value = plugin.value
  busy.value = true
  error.value = ''
  try {
    const entries = await pluginFields(name)
    record.value = { ...record.value, name, config: {} }
    plugin.value = name
    config.value = entries
    options.value = fill(entries)
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
onMounted(async () => {
  dialog.value.showModal()
  if (props.inspect) return
  busy.value = true
  try {
    await showForm(record.value)
  } catch (e) {
    error.value = 'Schema unavailable. ' + e.message
    json.value = JSON.stringify(record.value, null, 2)
    raw.value = true
  } finally {
    busy.value = false
  }
})
function apply(entries, values, source) {
  let updated = source
  for (const [key, spec] of entries) {
    if (values[key] === format(source?.[key], spec)) continue
    if (values[key] === '' && !Object.hasOwn(source ?? {}, key)) continue
    if (updated === source) updated = { ...source }
    try {
      updated[key] = parse(values[key], spec)
    } catch {
      throw new Error('Check the JSON or number in ' + key)
    }
  }
  return updated
}
function readForm() {
  if (raw.value) {
    const obj = parseJSON(json.value)
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('Enter a JSON object')
    return obj
  }
  // An incomplete exponent exposes the same empty value as an intentional clear.
  const invalid = dialog.value.querySelector('input[type="number"]:invalid')
  if (invalid) {
    const details = invalid.closest('details')
    if (details) details.open = true
    invalid.focus()
    throw new Error('Check the number in ' + invalid.id)
  }
  const data = apply(schema.value, draft.value, record.value)
  if (isPlugin) {
    const settings = apply(config.value, options.value, record.value.config)
    if (settings !== record.value.config) return { ...data, config: settings }
  }
  return data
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
    error.value = e.message
  } finally {
    busy.value = false
  }
}
async function save() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const payload = delta(props.row, readForm(), isPlugin)
    if (props.row && !Object.keys(payload).length)
      throw new Error('No changes to save. To clear a field, set it to null.')
    const result = props.row
      ? await props.api(props.path + '/' + original.id, 'PATCH', payload)
      : await props.api(props.path, 'POST', payload)
    emit('saved', result)
  } catch (e) {
    error.value = e.message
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
            : 'Defaults are applied by Kong.'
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
        <div v-if="isPlugin" class="field">
          <label for="plugin">Plugin *</label>
          <select id="plugin" :value="plugin" :disabled="!!row || busy" @change="changePlugin">
            <option value="">Choose a plugin</option>
            <option v-if="plugin && !info.plugins.includes(plugin)" :value="plugin">{{ plugin }}</option>
            <option v-for="key in [...info.plugins].sort()" :key="key">{{ key }}</option>
          </select>
        </div>
        <Field
          v-for="[key, spec] in main"
          :key="key"
          :field="key"
          :spec="spec"
          :api="api"
          v-model="draft[key]"
        />
        <details v-if="advanced.length">
          <summary>Advanced fields</summary>
          <Field
            v-for="[key, spec] in advanced"
            :key="key"
            :field="key"
            :spec="spec"
            :api="api"
            v-model="draft[key]"
          />
        </details>
        <template v-if="isPlugin && plugin" :key="plugin"
          ><h3>Plugin configuration</h3>
          <Field
            v-for="[key, spec] in config"
            :key="key"
            :field="'config.' + key"
            :spec="spec"
            :api="api"
            v-model="options[key]"
        /></template>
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
