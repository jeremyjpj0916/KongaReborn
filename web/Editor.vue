<script setup>
import { computed, ref, onMounted } from 'vue'
import { X, Pencil } from '@lucide/vue'
import { delta, fields, parse, format } from './form.js'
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
  schema = ref([]),
  config = ref([]),
  draft = ref({}),
  options = ref({})
const plugin = ref(original.name || '')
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
  schema.value.filter(
    ([key, spec]) =>
      !preferred[type] || preferred[type].includes(key) || (spec.required && spec.default == null),
  ),
)
const advanced = computed(() => schema.value.filter((entry) => !main.value.includes(entry)))
function fill(entries, row) {
  return Object.fromEntries(entries.map(([key, spec]) => [key, format(row?.[key], spec)]))
}
async function loadPlugin(name) {
  if (!name) return
  const data = await props.api('schemas/plugins/' + name)
  if (name !== plugin.value) return
  config.value = fields(fields(data).find(([key]) => key === 'config')?.[1])
  options.value = fill(config.value, record.value.config)
}
async function changePlugin() {
  busy.value = true
  error.value = ''
  delete record.value.config
  config.value = []
  options.value = {}
  try {
    await loadPlugin(plugin.value)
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
    schema.value = fields(await props.api('schemas/' + type)).filter(
      ([key]) => !(nested && key === parent) && !(isPlugin && ['name', 'config'].includes(key)),
    )
    draft.value = fill(schema.value, record.value)
    if (isPlugin) await loadPlugin(plugin.value)
  } catch (e) {
    error.value = 'Schema unavailable. ' + e.message
    json.value = JSON.stringify(record.value, null, 2)
    raw.value = true
  } finally {
    busy.value = false
  }
})
function apply(entries, values, source) {
  const updated = { ...source }
  for (const [key, spec] of entries) {
    if (values[key] === format(source?.[key], spec)) continue
    if (values[key] === '' && !Object.hasOwn(updated, key)) continue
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
    const obj = JSON.parse(json.value)
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('Enter a JSON object')
    return obj
  }
  const data = apply(schema.value, draft.value, record.value)
  if (isPlugin) {
    data.name = plugin.value
    data.config = apply(config.value, options.value, record.value.config)
  }
  return data
}
async function toggle() {
  error.value = ''
  try {
    record.value = readForm()
    if (!raw.value) json.value = JSON.stringify(record.value, null, 2)
    else {
      draft.value = fill(schema.value, record.value)
      if (isPlugin) {
        const name = record.value.name || ''
        if (name !== plugin.value) {
          plugin.value = name
          config.value = []
          await loadPlugin(name)
        }
        options.value = fill(config.value, record.value.config)
      }
    }
    raw.value = !raw.value
  } catch (e) {
    error.value = e.message
  }
}
async function save() {
  busy.value = true
  error.value = ''
  try {
    const payload = delta(props.row, readForm())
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
    <div v-else class="fields">
      <div class="line">
        <small>{{
          raw
            ? 'Use null to clear fields. Omitted fields stay unchanged on edit.'
            : 'Defaults are applied by Kong.'
        }}</small><button type="button" :disabled="busy || !schema.length" @click="toggle">
          {{ raw ? 'Form' : 'JSON' }}
        </button>
      </div>
      <textarea v-if="raw" v-model="json" aria-label="JSON" rows="20" spellcheck="false" />
      <template v-else>
        <div v-if="isPlugin" class="field">
          <label for="plugin">Plugin *</label>
          <select id="plugin" v-model="plugin" :disabled="!!row || busy" @change="changePlugin">
            <option value="">Choose a plugin</option>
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
        <template v-if="isPlugin && plugin"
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
