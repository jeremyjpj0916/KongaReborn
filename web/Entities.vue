<script setup>
import { ref, computed, onMounted } from 'vue'
import { Plus, ChevronLeft, ChevronRight, Search, Trash2, Pencil, Eye, Copy, Check } from '@lucide/vue'
import { credentials } from '../api/entities.js'
import { display, labels, singular, pages } from './catalog.js'
import Editor from './Editor.vue'
const props = defineProps(['path', 'api', 'info', 'locked', 'node'])
const parts = props.path.split('/')
const type = parts.at(-1)
const name = singular[type] || 'credential'
const tag = ref(''),
  filter = ref(''),
  rows = ref([]),
  cursors = ref(['']),
  next = ref(null),
  busy = ref(false),
  error = ref(''),
  notice = ref('')
const editor = ref(null),
  copied = ref('')
const children = computed(() => {
  if (parts.length > 1) return []
  if (type === 'services') return ['routes', 'plugins']
  if (type === 'routes') return ['plugins']
  if (type === 'upstreams') return ['targets', 'health']
  if (type === 'consumers')
    return [
      'plugins',
      ...Object.keys(credentials).filter(
        (k) => k !== 'mtls-auth' || props.info.edition === 'enterprise',
      ),
    ]
  return []
})
const visible = computed(() =>
  rows.value.filter((row) =>
    [display(row), row.id, row.host, ...(row.tags ?? []), ...(row.paths ?? [])].some((v) =>
      v?.toLowerCase().includes(filter.value.trim().toLowerCase()),
    ),
  ),
)
const viewOnly = computed(() => props.locked || type === 'health')
const applied = ref('')
async function load(stack = cursors.value, tags = applied.value) {
  busy.value = true
  error.value = ''
  try {
    const params = new URLSearchParams({ size: '25' })
    if (stack.at(-1)) params.set('offset', stack.at(-1))
    if (tags) params.set('tags', tags)
    const page = await props.api(props.path + '?' + params)
    rows.value = page.data
    next.value = page.offset
    cursors.value = stack
    applied.value = tags
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
onMounted(() => load())
function details(row) {
  if (type === 'services') return row.protocol + '://' + row.host + ':' + row.port + (row.path || '')
  if (type === 'routes')
    return (
      row.expression ||
      [...(row.hosts || []), ...(row.paths || [])].join(' · ') ||
      row.protocols?.join(', ')
    )
  if (type === 'plugins')
    return (
      row.name +
      ' · ' +
      (['route', 'service', 'consumer', 'consumer_group'].filter((k) => row[k]).join(' + ') || 'global')
    )
  return (
    row.health ||
    row.algorithm ||
    row.custom_id ||
    row.certificate?.id ||
    row.cert_digest ||
    row.description ||
    (row.weight != null ? 'Weight ' + row.weight : '') ||
    row.client_id ||
    '—'
  )
}
async function copy(id) {
  try {
    await navigator.clipboard.writeText(id)
    copied.value = id
    setTimeout(() => (copied.value = ''), 1800)
  } catch {
    error.value = 'Copy unavailable. Select the ID to copy it manually.'
  }
}
async function mutate(row, action) {
  if (!window.confirm(action + ' ' + display(row) + ' on ' + props.node.name + '?')) return
  busy.value = true
  try {
    if (action === 'Delete') await props.api(props.path + '/' + row.id, 'DELETE')
    else
      await props.api(
        props.path.replace(/health$/, 'targets') + '/' + row.id + '/' + action.split(' ')[1],
        'PUT',
      )
    notice.value = action === 'Delete' ? 'Deleted successfully' : 'Target health updated'
    await load(
      rows.value.length === 1 && cursors.value.length > 1 ? cursors.value.slice(0, -1) : cursors.value,
    )
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
async function saved(result) {
  const created = !editor.value.row
  editor.value = null
  notice.value = created ? 'Created successfully' : 'Changes saved'
  if (created && Object.hasOwn(credentials, type)) editor.value = { row: result, inspect: true }
  await load(created ? [''] : cursors.value)
}
</script>
<template>
  <div>
    <div v-if="parts.length === 3" class="muted parent">
      Parent ID <code>{{ parts[1] }}</code>
    </div>
    <div class="toolbar">
      <label class="search"
        ><Search /><input aria-label="Filter page" placeholder="Filter this page" v-model="filter"
      /></label>
      <form class="tags" @submit.prevent="load([''], tag.trim())">
        <input v-model="tag" placeholder="Filter by tags" aria-label="Filter by tags" /><button
          :disabled="busy"
        >
          Apply
        </button>
      </form>
      <div class="grow"></div>
      <button v-if="!viewOnly" class="primary" @click="editor = {}" :disabled="busy">
        <Plus />Add {{ name }}
      </button>
    </div>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="notice" class="success" role="status">{{ notice }}</p>
    <div class="card table">
      <div class="scroll">
        <table>
          <thead>
            <tr>
              <th>Name / ID</th>
              <th>Details</th>
              <th>Tags</th>
              <th v-if="children.length">Related</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in visible" :key="row.id">
              <td>
                <button class="link" @click="editor = { row, inspect: true }">{{ display(row) }}</button>
                <div class="id">
                  <code>{{ row.id }}</code><button
                    class="icon"
                    title="Copy ID"
                    aria-label="Copy ID"
                    @click="copy(row.id)"
                  >
                    <Check v-if="copied === row.id" /><Copy v-else />
                  </button>
                </div>
              </td>
              <td><span v-if="row.enabled === false" class="pill">Disabled</span> {{ details(row) }}</td>
              <td>
                <span class="pill" v-for="t in row.tags" :key="t">{{ t }}</span><span
                  v-if="!row.tags?.length"
                  >—</span
                >
              </td>
              <td v-if="children.length">
                <div class="links">
                  <a
                    v-for="child in children"
                    :key="child"
                    :href="'#' + type + '/' + row.id + '/' + child"
                    >{{ labels[child] || pages[child]?.title }}</a
                  >
                </div>
              </td>
              <td>
                <div class="actions">
                  <button
                    class="icon"
                    title="Inspect"
                    aria-label="Inspect"
                    @click="editor = { row, inspect: true }"
                  >
                    <Eye />
                  </button>
                  <template v-if="!viewOnly"
                    ><button
                      class="icon"
                      title="Edit"
                      aria-label="Edit"
                      @click="editor = { row }"
                      :disabled="busy"
                    >
                      <Pencil />
                    </button>
                    <button
                      class="icon danger"
                      title="Delete"
                      aria-label="Delete"
                      :disabled="busy"
                      @click="mutate(row, 'Delete')"
                    >
                      <Trash2 /></button
                  ></template>
                  <template
                    v-if="
                      !locked &&
                      type === 'health' &&
                      info.role === 'traditional' &&
                      row.health !== 'HEALTHCHECKS_OFF'
                    "
                    ><button
                      v-for="action in ['Mark healthy', 'Mark unhealthy']"
                      :key="action"
                      :disabled="busy"
                      @click="mutate(row, action)"
                    >
                      {{ action }}
                    </button></template
                  >
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="!visible.length" class="empty">
        {{
          busy
            ? 'Loading…'
            : error
              ? 'Unable to load entries'
              : filter || applied
                ? 'No matching entries'
                : 'No entries yet'
        }}
      </div>
      <div class="pagination">
        <span>{{ visible.length }} shown · Page {{ cursors.length }}</span>
        <div class="grow"></div>
        <button :disabled="busy || cursors.length === 1" @click="load(cursors.slice(0, -1))">
          <ChevronLeft />Previous
        </button>
        <button :disabled="busy || !next" @click="load([...cursors, next])">Next<ChevronRight /></button>
      </div>
    </div>
    <Editor
      v-if="editor"
      :key="String(editor.inspect)"
      v-bind="editor"
      :locked="viewOnly"
      :path="path"
      :api="api"
      :info="info"
      :name="name"
      @close="editor = null"
      @saved="saved"
      @edit="editor = { row: editor.row }"
    />
  </div>
</template>
