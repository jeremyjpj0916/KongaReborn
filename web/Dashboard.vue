<script setup>
import { computed, ref, onMounted, onUnmounted } from 'vue'
import {
  Activity,
  ArrowDownLeft,
  ArrowUpRight,
  Network,
  Database,
  Server,
  Puzzle,
  ChevronRight,
} from '@lucide/vue'
const props = defineProps(['api', 'info', 'node', 'locked', 'path'])
const status = ref(null),
  error = ref(''),
  updated = ref('')
const server = computed(() => status.value?.server ?? {})
const metrics = computed(() => [
  [Activity, 'Total requests', server.value.total_requests],
  [Network, 'Active connections', server.value.connections_active],
  [ArrowDownLeft, 'Accepted', server.value.connections_accepted],
  [ArrowUpRight, 'Handled', server.value.connections_handled],
])
const activity = computed(() =>
  ['reading', 'writing', 'waiting'].map((k) => [k, server.value['connections_' + k] ?? 0]),
)
const total = computed(() => activity.value.reduce((n, [, v]) => n + v, 0))
let busy = false
async function poll() {
  if (document.hidden || busy) return
  busy = true
  try {
    status.value = await props.api('status')
    updated.value = new Date().toLocaleTimeString()
    error.value = ''
  } catch (e) {
    error.value = e.message
  } finally {
    busy = false
  }
}
const timer = setInterval(poll, 10000)
onMounted(() => {
  poll()
  document.addEventListener('visibilitychange', poll)
})
onUnmounted(() => {
  clearInterval(timer)
  document.removeEventListener('visibilitychange', poll)
})
</script>
<template>
  <div class="dashboard">
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <div class="metrics">
      <article class="card metric" v-for="[Icon, label, value] in metrics" :key="label">
        <div><component :is="Icon" />{{ label }}</div>
        <strong>{{ value?.toLocaleString() ?? '—' }}</strong>
      </article>
    </div>
    <div class="two">
      <article class="card">
        <h2><Activity />Connection activity</h2>
        <div class="bars">
          <div v-for="([label, count], i) in activity" :key="label">
            <div class="line">
              <span>{{ label }}</span><strong>{{ count }}</strong>
            </div>
            <div class="track">
              <i :class="'bar' + i" :style="{ width: (total ? (count * 100) / total : 0) + '%' }"></i>
            </div>
          </div>
        </div>
        <div class="muted live">
          <span class="dot" v-if="!error"></span
          >{{ updated ? 'Updated ' + updated : 'Loading status…' }} · Every 10 seconds
        </div>
      </article>
      <article class="card">
        <h2><Server />Gateway details</h2>
        <dl>
          <template
            v-for="[label, value] in [
              ['Edition', info.edition],
              ['Role', info.role],
              ['Database', info.database === 'off' ? 'DB-less' : info.database],
              ['Router', info.router_flavor],
              ['Workspace', node.workspace || 'Default'],
            ]"
            :key="label"
            ><dt>{{ label }}</dt>
            <dd>{{ value?.replaceAll('_', ' ') || '—' }}</dd></template
          >
          <template v-if="status?.database?.reachable !== undefined"
            ><dt><Database /> Database status</dt>
            <dd>{{ status.database.reachable ? 'Reachable' : 'Unreachable' }}</dd></template
          >
        </dl>
      </article>
    </div>
    <article class="card">
      <h2>
        <Puzzle />Plugins <a class="text-link" href="#plugins">Manage plugins<ChevronRight /></a>
      </h2>
      <p class="muted">
        {{ info.enabled.length }} enabled in cluster · {{ info.plugins.length }} available on this
        gateway
      </p>
      <div class="chips">
        <span v-for="plugin in info.enabled" :key="plugin" class="pill">{{ plugin }}</span>
      </div>
    </article>
  </div>
</template>
