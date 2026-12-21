<script setup>
import { ref } from 'vue'
import { snapshot, plan, restore } from '../api/services/SnapshotsService.js'
import { Download, Upload } from '@lucide/vue'
const props = defineProps(['node', 'info', 'api', 'locked', 'path'])
const busy = ref(false),
  message = ref(''),
  error = ref(''),
  actions = ref([]),
  source = ref('')
async function run(fn) {
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    await fn()
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
function download() {
  run(async () => {
    const file = await snapshot(props.api, props.node, props.info.version)
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' })
    const link = document.createElement('a')
    link.download = 'konga-' + Date.now() + '.json'
    link.href = URL.createObjectURL(blob)
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    message.value = 'Exported ' + plan(file).length + ' entries'
  })
}
function select(event) {
  actions.value = []
  const file = event.target.files[0]
  if (file)
    run(async () => {
      const data = JSON.parse(await file.text())
      source.value = data.kong_node_name
      actions.value = plan(data)
      message.value = actions.value.length + ' entries from ' + source.value
    })
}
function importFile() {
  if (
    !window.confirm(
      'Create ' +
        actions.value.length +
        ' entries on ' +
        props.node.name +
        '? There is no automatic rollback.',
    )
  )
    return
  run(async () => {
    await restore(props.api, actions.value, (n) => {
      message.value = 'Created ' + n + ' of ' + actions.value.length
    })
    actions.value = []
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
      <input type="file" accept=".json" :disabled="busy" @change="select" /><button
        :disabled="busy || !actions.length"
        @click="importFile"
      >
        Import into {{ node.name }}
      </button>
    </article>
    <p v-if="busy">Working…</p>
    <p v-if="error" class="error">{{ error }}</p>
    <p v-else-if="message" class="success">{{ message }}</p>
  </div>
</template>
