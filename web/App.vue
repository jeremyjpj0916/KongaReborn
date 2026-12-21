<script setup>
import { ref, computed, onMounted, watch } from 'vue'
import {
  ChevronDown,
  Menu,
  RefreshCw,
  ChevronRight,
  ArrowLeft,
  Server,
  LockKeyhole,
  Sun,
  Moon,
} from '@lucide/vue'
import { gateway } from './api.js'
import { pages, sections, labels } from './catalog.js'
import Dashboard from './Dashboard.vue'
import Entities from './Entities.vue'
import Snapshots from './Snapshots.vue'

const themeKey = 'konga-reborn.theme'
const theme = ref('dark')
try {
  if (localStorage.getItem(themeKey) === 'light') theme.value = 'light'
} catch {
  // Browsers can deny access to site storage.
}
watch(
  theme,
  (value) => {
    document.documentElement.dataset.theme = value
  },
  { immediate: true },
)
const themeLabel = computed(() =>
  theme.value === 'dark' ? 'Switch to light theme' : 'Switch to dark theme',
)
function toggleTheme() {
  theme.value = theme.value === 'dark' ? 'light' : 'dark'
  try {
    localStorage.setItem(themeKey, theme.value)
  } catch {
    /* The theme still applies for this page. */
  }
}

const nodes = ref([]),
  user = ref({}),
  nodeId = ref(0),
  info = ref(null),
  error = ref(''),
  open = ref(false),
  busy = ref(false),
  epoch = ref(0)
const hash = ref(location.hash.slice(1) || 'overview')
window.addEventListener('hashchange', () => {
  hash.value = location.hash.slice(1) || 'overview'
  open.value = false
})
const root = computed(() =>
  Object.hasOwn(pages, hash.value.split('/')[0]) ? hash.value.split('/')[0] : 'overview',
)
const page = computed(() => pages[root.value])
const nested = computed(() => hash.value.split('/').length === 3)
const title = computed(() =>
  nested.value
    ? labels[hash.value.split('/')[2]] || pages[hash.value.split('/')[2]]?.title || 'Details'
    : page.value.title,
)
const node = computed(() => nodes.value[nodeId.value])
const api = computed(() => gateway(nodeId.value))
const locked = computed(() => node.value?.readOnly || info.value?.readOnly)
async function load() {
  busy.value = true
  error.value = ''
  try {
    if (!nodes.value.length) {
      const config = await gateway()()
      nodes.value = config.nodes
      user.value = config.user
    }
    info.value = await api.value('info')
    epoch.value++
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
onMounted(load)
watch(nodeId, () => {
  info.value = null
  location.hash = 'overview'
  load()
})
</script>
<template>
  <div class="shell">
    <div v-if="open" class="shade" @click="open = false"></div>
    <aside :class="{ open }">
      <a href="#overview" class="brand" @click="open = false">
        <img src="/gorilla.png" alt="" width="88" height="88" />
        <span>Konga<strong>Reborn</strong></span>
      </a>
      <nav v-for="[name, items] in sections" :key="name">
        <h3>{{ name }}</h3>
        <a
          v-for="[key, label, icon] in items"
          :key="key"
          :aria-current="root === key ? 'page' : undefined"
          :href="'#' + key"
          @click="open = false"
          ><component :is="icon" />{{ label }}</a
        >
      </nav>
      <div class="account">
        <b>{{ user.username?.[0]?.toUpperCase() }}</b>
        <div>
          {{ user.username }}<small>{{ user.readOnly ? 'Read only' : 'Administrator' }}</small>
        </div>
      </div>
    </aside>
    <main>
      <header>
        <button class="icon mobile" aria-label="Open navigation" @click="open = true"><Menu /></button>
        <a href="#overview" class="compact-brand" @click="open = false"
          ><img src="/gorilla.png" width="36" height="36" alt="Konga Reborn"
        /></a>
        <div class="crumb">
          <span>{{ page.section }}</span><ChevronRight /><a :href="'#' + root">{{ page.title }}</a>
        </div>
        <div class="grow"></div>
        <span v-if="locked" class="pill lock" aria-label="Read only" title="Read only"
          ><LockKeyhole /><span>Read only</span></span
        >
        <div class="node">
          <Server /><select v-model="nodeId" aria-label="Gateway" :disabled="busy">
            <option v-for="n in nodes" :key="n.id" :value="n.id">
              {{ n.name }}{{ n.workspace ? ' / ' + n.workspace : '' }}
            </option></select
          ><ChevronDown />
        </div>
        <button class="theme-switch" :aria-label="themeLabel" :title="themeLabel" @click="toggleTheme">
          <Sun v-if="theme === 'dark'" /><Moon v-else />
        </button>
      </header>
      <section class="content">
        <div class="heading">
          <div>
            <a v-if="nested" class="back" :href="'#' + root"><ArrowLeft /> {{ page.title }}</a>
            <h1>{{ title }}</h1>
            <div v-if="info" class="subtitle">
              <span class="dot"></span>Kong Gateway {{ info.version }} <span class="divider">/</span>
              {{ info.hostname || node.name }}
            </div>
          </div>
          <button :disabled="busy" @click="load"><RefreshCw :class="{ spin: busy }" />Refresh</button>
        </div>
        <p class="error" v-if="error" role="alert">{{ error }}</p>
        <p v-else-if="!info">Connecting to gateway…</p>
        <component
          v-else
          :is="root === 'overview' ? Dashboard : root === 'snapshots' ? Snapshots : Entities"
          :key="nodeId + '-' + hash + '-' + epoch"
          :api="api"
          :info="info"
          :node="node"
          :locked="locked"
          :path="hash"
        />
      </section>
    </main>
  </div>
</template>
