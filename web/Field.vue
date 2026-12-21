<script setup>
import { computed, ref } from 'vue'
import { collections } from '../api/entities.js'
import { simpleList } from './form.js'
const props = defineProps(['field', 'spec', 'modelValue', 'api'])
const emit = defineEmits(['update:modelValue'])
const list = ref([]),
  error = ref('')
const collection = computed(() =>
  Object.keys(collections).find(
    (path) => collections[path] === props.spec.reference || path === props.spec.reference,
  ),
)
const selected = computed(() =>
  list.value.some(({ id }) => id === props.modelValue) ? props.modelValue : '',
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
</script>
<template>
  <div class="field">
    <label :for="field"
      >{{ field.replaceAll('_', ' ')
      }}<span v-if="spec.required && spec.default == null"> *</span></label
    >
    <select
      v-if="spec.type === 'boolean' || spec.one_of"
      :id="field"
      :value="modelValue"
      @change="emit('update:modelValue', $event.target.value)"
    >
      <option value="">{{ spec.default ?? 'Unset' }} (default)</option>
      <option
        v-for="option in spec.one_of || [true, false]"
        :key="String(option)"
        :value="String(option)"
      >
        {{ option }}
      </option>
    </select>
    <textarea
      v-else-if="
        ['map', 'record', 'array', 'set'].includes(spec.type) ||
        ['cert', 'key', 'key_alt', 'cert_alt', 'rsa_public_key', 'jwk'].includes(field)
      "
      :id="field"
      :value="modelValue"
      @input="emit('update:modelValue', $event.target.value)"
      :placeholder="
        simpleList(spec)
          ? 'Comma-separated values or a JSON array'
          : spec.type === 'string'
            ? ''
            : 'JSON'
      "
      spellcheck="false"
      :rows="simpleList(spec) ? 2 : 4"
    />
    <div v-else class="line">
      <input
        :id="field"
        :value="modelValue"
        @input="emit('update:modelValue', $event.target.value)"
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
      @change="emit('update:modelValue', $event.target.value)"
    >
      <option value="">Choose from first 100…</option>
      <option v-for="entry of list" :key="entry.id" :value="entry.id">
        {{ entry.name || entry.username || entry.id }}
      </option>
    </select>
    <small v-if="simpleList(spec)">Use a JSON array for values containing commas.</small>
    <small v-if="error">{{ error }}</small>
    <small v-if="spec.description">{{ spec.description }}</small>
  </div>
</template>
