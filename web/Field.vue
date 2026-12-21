<script setup>
import { ref } from 'vue'
import { simpleList } from './form.js'
const props = defineProps(['field', 'spec', 'modelValue', 'api'])
const emit = defineEmits(['update:modelValue'])
const list = ref([]),
  error = ref('')
async function pick() {
  try {
    list.value = (await props.api(props.spec.reference + '?size=100')).data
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
        (!simpleList(spec) && ['map', 'record', 'array', 'set'].includes(spec.type)) ||
        ['cert', 'key', 'key_alt', 'cert_alt', 'rsa_public_key', 'jwk'].includes(field)
      "
      :id="field"
      :value="modelValue"
      @input="emit('update:modelValue', $event.target.value)"
      :placeholder="spec.type === 'string' ? '' : 'JSON'"
      spellcheck="false"
      rows="4"
    />
    <div v-else class="line">
      <input
        :id="field"
        :value="modelValue"
        @input="emit('update:modelValue', $event.target.value)"
        :type="['integer', 'number'].includes(spec.type) ? 'number' : 'text'"
        :placeholder="
          simpleList(spec)
            ? 'Comma-separated values'
            : spec.type === 'foreign'
              ? 'UUID'
              : String(spec.default ?? '')
        "
        autocomplete="off"
      />
      <button
        v-if="spec.type === 'foreign' && !list.length && spec.reference"
        type="button"
        @click="pick"
      >
        Browse
      </button>
    </div>
    <select
      v-if="list.length"
      :aria-label="'Select ' + field"
      @change="emit('update:modelValue', $event.target.value)"
    >
      <option value="">Choose from first 100…</option>
      <option v-for="entry of list" :key="entry.id" :value="entry.id">
        {{ entry.name || entry.username || entry.id }}
      </option>
    </select>
    <small v-if="error">{{ error }}</small>
    <small v-if="spec.description">{{ spec.description }}</small>
  </div>
</template>
