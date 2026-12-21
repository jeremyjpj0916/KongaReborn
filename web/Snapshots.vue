<script setup>
import { computed, ref, shallowRef } from 'vue'
import { parseJSON } from './form.js'
import { snapshot, plan, restore } from '../api/services/SnapshotsService.js'
import { Download, Upload } from '@lucide/vue'
const props = defineProps(['node', 'info', 'api', 'locked', 'path'])
const emit = defineEmits(['operation'])
const destination = computed(() => {
  const { name, workspace, id } = props.node
  return name + ' / ' + (workspace || 'Default workspace') + ' (connection ' + id + ')'
})
const busy = ref(false),
  message = ref(''),
  error = ref(''),
  source = ref(''),
  actions = shallowRef([]),
  fileInput = ref(null)
async function run(status, fn) {
  if (busy.value) return
  busy.value = true
  emit('operation', true)
  error.value = ''
  message.value = status
  try {
    await fn()
  } catch (e) {
    error.value = e.message
    message.value = ''
  } finally {
    busy.value = false
    emit('operation', false)
  }
}
function download() {
  run('Exporting from ' + destination.value + '…', async () => {
    const file = await snapshot(props.api, props.node, props.info.version)
    const count = plan(file).length
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' })
    const link = document.createElement('a')
    link.download = 'konga-' + Date.now() + '.json'
    link.href = URL.createObjectURL(blob)
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    message.value = 'Exported ' + count + ' entries'
  })
}
function select(event) {
  if (busy.value) return
  actions.value = []
  const file = event.target.files[0]
  if (file)
    run('Checking snapshot…', async () => {
      const text = await file.text()
      let data
      try {
        data = parseJSON(text)
      } catch (e) {
        throw new Error(e instanceof SyntaxError ? 'Choose a valid JSON snapshot.' : e.message)
      }
      actions.value = plan(data)
      const origin = typeof data.kong_node_name === 'string' ? data.kong_node_name : file.name
      source.value =
        origin +
        (typeof data.kong_workspace === 'string'
          ? ' / ' + (data.kong_workspace || 'Default workspace')
          : '')
      message.value = actions.value.length + ' entries from ' + source.value
    })
}
function importFile() {
  const entries = actions.value
  const total = entries.length
  if (busy.value || props.locked || !total) return
  const target = destination.value
  const api = props.api
  if (
    !window.confirm(
      'Create ' +
        total +
        ' entries from ' +
        source.value +
        ' on ' +
        target +
        '? There is no automatic rollback.',
    )
  )
    return
  const progress = (n) => 'Created ' + n + ' of ' + total + ' on ' + target + '.'
  run(progress(0), async () => {
    // Require a fresh selection before retrying a potentially partial import.
    actions.value = []
    fileInput.value.value = ''
    try {
      await restore(api, entries, (n) => {
        message.value = progress(n)
      })
      message.value = 'Import complete. ' + progress(total)
    } catch (e) {
      throw new Error(message.value + ' ' + e.message + ' No writes were rolled back.')
    }
  })
}
</script>
<template>
  <div class="snapshots">
    <article class="card">
      <h2><Download />Export configuration</h2>
      <p>
        Download this workspace’s gateway entities and upstream targets. Consumer credentials and ACL
        memberships are excluded. The file can contain private keys and plugin secrets. Store it
        securely.
      </p>
      <button class="primary" :disabled="busy" @click="download">Download snapshot</button>
    </article>
    <article v-if="!locked" class="card">
      <h2><Upload />Import snapshot</h2>
      <p>
        Choose a trusted Konga Reborn snapshot for an empty gateway. This creates entries in order and
        stops at the first conflict or error. Completed writes remain in place. Stay on this page until
        the import finishes.
      </p>
      <p>
        Destination <strong>{{ destination }}</strong>
      </p>
      <input
        ref="fileInput"
        aria-label="Snapshot file"
        type="file"
        accept=".json"
        :disabled="busy"
        @change="select"
      />
      <button :disabled="busy || !actions.length" @click="importFile">
        Import into {{ node.name }}
      </button>
    </article>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
    <p v-else-if="message" role="status" :class="{ success: !busy }">{{ message }}</p>
  </div>
</template>
<style scoped>
.snapshots {
  overflow-wrap: anywhere;
}
</style>
