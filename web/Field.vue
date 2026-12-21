<script setup>
import { computed, ref, nextTick } from 'vue'
import { ChevronUp, ChevronDown, Trash2, Plus, CircleHelp } from '@lucide/vue'
import { collections } from '../api/entities.js'
import { choices as choicesFor, item } from './schema.js'

const props = defineProps(['field', 'label', 'node', 'api', 'issue'])
const spec = computed(() => props.node.spec)
const title = computed(
  () =>
    props.label ??
    props.field
      .split('.')
      .at(-1)
      .replaceAll('_', ' ')
      .replace(/\b(http|https|tcp|tls|grpc|ip|dns|jwt|pem|sni)\b/g, (term) => term.toUpperCase()),
)
const description = computed(() =>
  typeof spec.value.description === 'string' ? spec.value.description : '',
)
const hint = computed(() => {
  const s = spec.value
  const parts = []
  if (s.default != null && typeof s.default !== 'object' && !s.encrypted)
    parts.push('Default ' + s.default)
  if (Array.isArray(s.between)) parts.push(s.between.join(' – '))
  if (s.len_min != null) parts.push('Minimum length ' + s.len_min)
  if (s.len_max != null) parts.push('Maximum length ' + s.len_max)
  return parts.join(' · ')
})
const list = ref([]),
  error = ref(''),
  section = ref()
const collection = computed(() =>
  Object.keys(collections).find(
    (path) => collections[path] === spec.value.reference || path === spec.value.reference,
  ),
)
const selected = computed(() =>
  list.value.some(({ id }) => id === props.node.text) ? props.node.text : '',
)
async function pick() {
  error.value = ''
  try {
    list.value = (await props.api(collection.value + '?size=100')).data
    if (!list.value.length) error.value = 'No entries found'
  } catch (e) {
    error.value = e.message
  }
}
const group = computed(() => props.node.kind === 'record' || !!props.node.items)
const preview = computed(() => {
  const { items, kind, spec } = props.node
  if (!items || spec.encrypted) return ''
  if (kind === 'map')
    return items
      .slice(0, 3)
      .map((entry) => entry.key)
      .join(', ')
  if (spec.elements.type === 'string' && !spec.elements.encrypted)
    return items
      .slice(0, 3)
      .map((entry) => entry.node.text)
      .join(', ')
  return ''
})
const choices = computed(() => choicesFor(spec.value))
// A stored null is not the default, even when the schema has one.
const emptyChoice = computed(() =>
  props.node.original === null ? 'Unset' : (spec.value.default ?? 'Unset') + ' (default)',
)
const multiline = computed(
  () =>
    props.node.kind === 'json' ||
    [
      'cert',
      'key',
      'key_alt',
      'cert_alt',
      'rsa_public_key',
      'public_key',
      'private_key',
      'jwk',
    ].includes(props.field.split('.').at(-1)) ||
    props.node.text?.includes('\n'),
)
function move(index, delta) {
  const rows = props.node.items
  rows.splice(index + delta, 0, ...rows.splice(index, 1))
}
async function add() {
  const node = props.node
  node.items.push(item(spec.value, undefined))
  node.edited = true
  await nextTick()
  section.value.querySelector('.collection-row:last-child :is(input,select,textarea,summary)')?.focus()
}
function remove(index) {
  props.node.items.splice(index, 1)
  props.node.edited = true
}
</script>
<template>
  <div class="field" :class="{ invalid: issue === field }" :data-field="field">
    <component
      :is="group ? 'details' : 'div'"
      ref="section"
      :class="{ 'field-group': group }"
      :data-path="field"
    >
      <component
        :is="group ? 'summary' : 'label'"
        :for="group ? undefined : field"
        :title="description || undefined"
      >
        {{ title }}<span v-if="spec.required && spec.default == null" class="required"> *</span>
        <CircleHelp v-if="description" class="help" aria-hidden="true" />
        <span v-if="preview && !node.cleared" class="field-preview">{{ preview }}</span>
        <span v-if="group" class="group-type">{{
          node.cleared ? 'Cleared' : node.items ? node.items.length + ' · ' + spec.type : 'Record'
        }}</span>
      </component>
      <small v-if="description" class="guide" :id="field + '-help'">{{ description }}</small>
      <small v-if="hint" class="guide">{{ hint }}</small>
      <template v-if="group">
        <template v-if="!node.cleared">
          <template v-if="node.children">
            <Field
              v-for="(child, key) in node.children"
              :key="key"
              :field="field + '.' + key"
              :node="child"
              :api="api"
              :issue="issue"
            />
          </template>
          <template v-else>
            <div class="collection">
              <div class="collection-row" v-for="(entry, i) in node.items" :key="entry.uid">
                <div class="row-controls">
                  <span>{{ node.kind === 'map' ? 'Entry' : 'Item' }} {{ i + 1 }}</span>
                  <button
                    type="button"
                    class="icon"
                    :aria-label="'Move ' + field + ' ' + (i + 1) + ' up'"
                    title="Move up"
                    :disabled="!i"
                    @click="move(i, -1)"
                  >
                    <ChevronUp />
                  </button>
                  <button
                    type="button"
                    class="icon"
                    :aria-label="'Move ' + field + ' ' + (i + 1) + ' down'"
                    title="Move down"
                    :disabled="i === node.items.length - 1"
                    @click="move(i, 1)"
                  >
                    <ChevronDown />
                  </button>
                  <button
                    type="button"
                    class="icon danger"
                    :aria-label="'Remove ' + field + ' ' + (i + 1)"
                    title="Remove"
                    @click="remove(i)"
                  >
                    <Trash2 />
                  </button>
                </div>
                <template v-if="node.kind === 'map'">
                  <label :for="'map-key:' + field + '.' + i">Key</label>
                  <input :id="'map-key:' + field + '.' + i" v-model="entry.key" autocomplete="off" />
                </template>
                <Field
                  :field="field + '.' + i"
                  label="Value"
                  :node="entry.node"
                  :api="api"
                  :issue="issue"
                />
              </div>
            </div>
            <button class="add-entry" type="button" :aria-label="'Add to ' + field" @click="add">
              <Plus />Add {{ node.kind === 'map' ? 'entry' : 'item' }}
            </button>
          </template>
        </template>
        <button
          type="button"
          v-if="node.original != null && !spec.required"
          class="clear-entry"
          @click="node.cleared = !node.cleared"
        >
          {{ node.cleared ? 'Undo clear' : 'Clear to null' }}
        </button>
      </template>
      <select
        v-else-if="node.kind === 'scalar' && choices"
        :id="field"
        :value="node.text"
        @change="node.text = $event.target.value"
      >
        <option value="">{{ emptyChoice }}</option>
        <option v-for="option in choices" :key="String(option)" :value="String(option)">
          {{ option }}
        </option>
        <option v-if="node.text && !choices.some((v) => String(v) === node.text)" :value="node.text">
          {{ node.text }} (current)
        </option>
      </select>
      <template v-else-if="multiline">
        <small v-if="node.kind === 'json'" class="guide">JSON · {{ spec.type }} field</small>
        <textarea :id="field" v-model="node.text" spellcheck="false" rows="4" />
      </template>
      <div v-else class="line">
        <input
          :id="field"
          :value="node.text"
          @input="node.text = $event.target.value"
          :type="['integer', 'number'].includes(spec.type) ? 'number' : 'text'"
          :step="spec.type === 'number' ? 'any' : spec.type === 'integer' ? 1 : undefined"
          :placeholder="spec.type === 'foreign' ? 'UUID' : String(spec.default ?? '')"
          autocomplete="off"
        />
        <button v-if="spec.type === 'foreign' && !list.length && collection" type="button" @click="pick">
          Browse
        </button>
      </div>
      <select
        v-if="list.length"
        :aria-label="'Select ' + field"
        :value="selected"
        @change="node.text = $event.target.value"
      >
        <option value="">Choose from first 100…</option>
        <option v-for="entry in list" :key="entry.id" :value="entry.id">
          {{ entry.name || entry.username || entry.id }}
        </option>
      </select>
      <small v-if="error">{{ error }}</small>
    </component>
  </div>
</template>
