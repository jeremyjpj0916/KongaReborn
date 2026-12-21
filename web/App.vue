<script setup>
import { ref, computed, nextTick, onMounted, onUnmounted, watch } from 'vue'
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
  X,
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
  info = ref(null),
  error = ref(''),
  busy = ref(false)
const open = ref(false),
  trigger = ref(),
  closeButton = ref()
const mobile = window.matchMedia('(max-width: 880px)')
function closeDrawer() {
  if (!open.value) return
  open.value = false
  if (mobile.matches) nextTick(() => trigger.value?.focus())
}
async function showDrawer() {
  open.value = true
  await nextTick()
  closeButton.value?.focus()
}

// The URL owns the selection. Relative hash links retain the same gateway in a new tab.
const nodeId = ref(new URL(location.href).searchParams.get('node'))
const hash = ref(location.hash.slice(1) || 'overview')
const operation = ref(false)
function selectGateway(event) {
  if (operation.value || busy.value) return
  const url = new URL(location.href)
  url.searchParams.set('node', event.target.value)
  url.hash = 'overview'
  location.assign(url)
}
function beforeUnload(event) {
  event.preventDefault()
  event.returnValue = true
}
function setOperation(active) {
  operation.value = active
  if (active) window.addEventListener('beforeunload', beforeUnload)
  else window.removeEventListener('beforeunload', beforeUnload)
}
function guardNavigation(event) {
  if (operation.value && event.target.closest('a[href]')) event.preventDefault()
}
function onHashChange() {
  if (operation.value) {
    history.replaceState(null, '', '#' + hash.value)
    return
  }
  hash.value = location.hash.slice(1) || 'overview'
  closeDrawer()
}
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
const node = computed(() => nodes.value.find((n) => n.id === nodeId.value))
const api = computed(() => gateway(nodeId.value))
const locked = computed(() => node.value?.readOnly || info.value?.readOnly)
let generation = 0
async function load(force = false) {
  if (busy.value || operation.value) return
  busy.value = true
  generation++
  metadataError.value = ''
  error.value = ''
  info.value = null
  try {
    const result = await gateway()()
    nodes.value = result.nodes
    user.value = result.user
    if (nodeId.value === null && nodes.value.length === 1) {
      nodeId.value = nodes.value[0].id
      const url = new URL(location.href)
      url.searchParams.set('node', nodeId.value)
      history.replaceState(null, '', url)
    }
    if (!node.value) {
      if (nodeId.value !== null)
        error.value = 'This connection has changed or is unavailable. Select a gateway to continue.'
      return
    }
    info.value = await api.value(force ? 'info?refresh=1' : 'info')
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
const metadataError = ref('')
let refreshing = false
async function refreshOverview() {
  if (busy.value || refreshing || document.hidden || root.value !== 'overview' || !info.value) return
  const request = generation
  refreshing = true
  try {
    const data = await api.value('info')
    if (request === generation) {
      info.value = data
      metadataError.value = ''
    }
  } catch (e) {
    if (request === generation) metadataError.value = e.message
  } finally {
    refreshing = false
  }
}
watch(root, refreshOverview)
let timer
onMounted(() => {
  window.addEventListener('hashchange', onHashChange)
  mobile.addEventListener('change', closeDrawer)
  document.addEventListener('visibilitychange', refreshOverview)
  timer = setInterval(refreshOverview, 30000)
  load()
})
onUnmounted(() => {
  clearInterval(timer)
  window.removeEventListener('hashchange', onHashChange)
  window.removeEventListener('beforeunload', beforeUnload)
  mobile.removeEventListener('change', closeDrawer)
  document.removeEventListener('visibilitychange', refreshOverview)
})
</script>
<template>
  <div class="shell" @click.capture="guardNavigation" @keydown.esc="closeDrawer">
    <div v-if="open" class="shade" @click="closeDrawer"></div>
    <aside id="navigation" :class="{ open }" aria-label="Main navigation">
      <button
        ref="closeButton"
        class="icon mobile close-drawer"
        aria-label="Close navigation"
        @click="closeDrawer"
      >
        <X />
      </button>
      <a href="#overview" class="brand" @click="closeDrawer">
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
          @click="closeDrawer"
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
    <main :inert="open">
      <header>
        <button
          class="icon mobile"
          ref="trigger"
          aria-label="Open navigation"
          aria-controls="navigation"
          :aria-expanded="open"
          @click="showDrawer"
        >
          <Menu />
        </button>
        <a href="#overview" class="compact-brand" @click="closeDrawer"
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
          <Server /><select
            :value="node?.id || ''"
            @change="selectGateway"
            aria-label="Gateway"
            :disabled="busy || operation"
          >
            <option v-if="!node" value="" disabled>Select gateway</option>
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
          <button :disabled="busy || operation" @click="load(true)">
            <RefreshCw :class="{ spin: busy }" />Refresh
          </button>
        </div>
        <p class="error" v-if="error" role="alert">{{ error }}</p>
        <p v-else-if="!busy && !node">Select a gateway to continue.</p>
        <p v-else-if="!info">Connecting to gateway…</p>
        <p v-if="metadataError && root === 'overview'" role="alert" class="error">
          Gateway details may be outdated. {{ metadataError }}
        </p>
        <component
          v-if="info && node && !error"
          :is="root === 'overview' ? Dashboard : root === 'snapshots' ? Snapshots : Entities"
          :key="nodeId + '-' + hash"
          @operation="setOperation"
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
