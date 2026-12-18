<template>
<div class="settings-backdrop" @click.self="emit('close')">
    <section class="settings-window" role="dialog" aria-modal="true" aria-label="偏好设置">
      <header class="settings-header">
        <span class="settings-mark"><SlidersHorizontal :size="16" /></span>
        <h2 class="settings-heading">偏好设置</h2>
        <button class="settings-close" aria-label="关闭设置" @click="emit('close')"><X :size="15" /></button>
      </header>

      <div class="settings-body">
        <nav class="settings-nav" aria-label="设置分类">
          <button v-for="item in sections" :key="item.id" class="settings-nav-item" :class="{ active: activeSection === item.id }" :aria-current="activeSection === item.id ? 'location' : undefined" @click="selectSection(item.id)">{{ item.label }}</button>
        </nav>
        <main ref="settingsScroll" class="settings-scroll">
        <section id="settings-appearance" class="settings-section">
        <h3 class="settings-section-label">外观与歌词</h3>
        <div class="settings-group">
          <div class="setting-row">
            <div class="setting-copy">
              <strong>动态封面配色</strong>
              <span class="setting-help-wrap"><button class="setting-help" type="button" aria-label="动态封面配色说明"><CircleHelp :size="15" :stroke-width="1.8" /></button><span class="setting-help-tooltip">从当前歌曲封面提取界面主色</span></span>
            </div>
            <span class="setting-actions">
              <button class="toggle" :class="{ on: coverPalette }" role="switch" :aria-checked="coverPalette" aria-label="动态封面配色" @click="emit('update:cover-palette', !coverPalette)"><i></i></button>
            </span>
          </div>
          <div class="setting-row">
            <div class="setting-copy">
              <strong>歌词页方形封面</strong>
              <span class="setting-help-wrap"><button class="setting-help" type="button" aria-label="歌词页方形封面说明"><CircleHelp :size="15" :stroke-width="1.8" /></button><span class="setting-help-tooltip">歌词页封面改为方形静态展示，不再裁成圆形旋转</span></span>
            </div>
            <span class="setting-actions">
              <button class="toggle" :class="{ on: squareCover }" role="switch" :aria-checked="squareCover" aria-label="歌词页方形封面" @click="emit('update:square-cover', !squareCover)"><i></i></button>
            </span>
          </div>
          <div class="setting-row">
            <div class="setting-copy">
              <strong>只看歌词</strong>
              <span class="setting-help-wrap"><button class="setting-help" type="button" aria-label="只看歌词说明"><CircleHelp :size="15" :stroke-width="1.8" /></button><span class="setting-help-tooltip">隐藏封面、进度条与播放控制，只保留歌词</span></span>
            </div>
            <span class="setting-actions">
              <button class="toggle" :class="{ on: lyricImmersive }" role="switch" :aria-checked="lyricImmersive" aria-label="只看歌词" @click="emit('update:lyric-immersive', !lyricImmersive)"><i></i></button>
            </span>
          </div>
          <div class="setting-row">
            <div class="setting-copy">
              <strong>歌词页雨效</strong>
              <span class="setting-help-wrap"><button class="setting-help" type="button" aria-label="歌词页雨效说明"><CircleHelp :size="15" :stroke-width="1.8" /></button><span class="setting-help-tooltip">歌词页显示下雨，评论卡片上有凝雾、水珠与放大镜效果</span></span>
            </div>
            <span class="setting-actions">
              <button class="toggle" :class="{ on: lyricRain }" role="switch" :aria-checked="lyricRain" aria-label="歌词页雨效" @click="emit('update:lyric-rain', !lyricRain)"><i></i></button>
            </span>
          </div>
          <div class="setting-row">
            <div class="setting-copy">
              <strong>开屏动画</strong>
              <span class="setting-help-wrap"><button class="setting-help" type="button" aria-label="开屏动画说明"><CircleHelp :size="15" :stroke-width="1.8" /></button><span class="setting-help-tooltip">启动时的 Logo 动效方案，下次启动生效</span></span>
            </div>
            <span class="setting-actions">
            <select class="setting-select" :value="bootAnimation" aria-label="开屏动画" @change="emit('update:boot-animation', ($event.target as HTMLSelectElement).value as BootAnimation)">
              <option value="particle">粒子聚合</option>
              <option value="blinds">百叶切片</option>
              <option value="light">光绘描边</option>
            </select>
            </span>
          </div>
        </div>

        </section>
        <section id="settings-wall" class="settings-section">
        <h3 class="settings-section-label">照片墙</h3>
        <div class="settings-group">
          <div class="setting-row">
            <div class="setting-copy">
              <strong>开机照片墙排布</strong>
            <span class="setting-help-wrap"><button class="setting-help" type="button" aria-label="开机照片墙排布说明"><CircleHelp :size="15" :stroke-width="1.8" /></button><span class="setting-help-tooltip">启动时默认使用的歌单展示方式</span></span>
            </div>
            <span class="setting-actions">
            <select class="setting-select" :value="exploreLayout" aria-label="开机照片墙排布" @change="emit('update:explore-layout', ($event.target as HTMLSelectElement).value as 'grid' | 'rows' | 'tilt-left' | 'tilt-right')">
              <option value="grid">格阵</option>
              <option value="rows">行云</option>
              <option value="tilt-left">左倾</option>
              <option value="tilt-right">右倾</option>
            </select>
            </span>
          </div>
          <div class="setting-row">
            <div class="setting-copy">
              <strong>悬停时暂停所在行</strong>
              <span class="setting-help-wrap"><button class="setting-help" type="button" aria-label="悬停暂停说明"><CircleHelp :size="15" :stroke-width="1.8" /></button><span class="setting-help-tooltip">鼠标移入时只暂停当前行，移开后继续</span></span>
            </div>
            <span class="setting-actions">
              <button class="toggle" :class="{ on: pauseWallOnHover }" role="switch" :aria-checked="pauseWallOnHover" aria-label="悬停时暂停所在行" @click="emit('update:pause-wall-on-hover', !pauseWallOnHover)"><i></i></button>
            </span>
          </div>
          <div class="setting-row">
            <div class="setting-copy">
              <strong>歌单照片墙</strong>
              <span class="setting-help-wrap"><button class="setting-help" type="button" aria-label="歌单照片墙说明"><CircleHelp :size="15" :stroke-width="1.8" /></button><span class="setting-help-tooltip">歌单详情里的歌曲改用封面格阵展示</span></span>
            </div>
            <span class="setting-actions">
              <button class="toggle" :class="{ on: collectionWall }" role="switch" :aria-checked="collectionWall" aria-label="歌单照片墙" @click="emit('update:collection-wall', !collectionWall)"><i></i></button>
            </span>
          </div>
        </div>
        </section>

        <section id="settings-playback" class="settings-section">
        <h3 class="settings-section-label">播放与窗口</h3>
        <div class="settings-group">
          <div class="setting-row">
            <div class="setting-copy">
              <strong>开机自动播放</strong>
              <span class="setting-help-wrap"><button class="setting-help" type="button" aria-label="开机自动播放说明"><CircleHelp :size="15" :stroke-width="1.8" /></button><span class="setting-help-tooltip">启动后自动用心动模式 / 平台推荐开始放歌</span></span>
            </div>
            <span class="setting-actions">
              <button class="toggle" :class="{ on: autoPlay }" role="switch" :aria-checked="autoPlay" aria-label="开机自动播放" @click="emit('update:auto-play', !autoPlay)"><i></i></button>
            </span>
          </div>
          <div class="setting-row">
            <div class="setting-copy">
              <strong>窗口置顶</strong>
              <span class="setting-help-wrap"><button class="setting-help" type="button" aria-label="窗口置顶说明"><CircleHelp :size="15" :stroke-width="1.8" /></button><span class="setting-help-tooltip">让播放器始终显示在其他窗口上方</span></span>
            </div>
            <span class="setting-actions">
              <button class="toggle" :class="{ on: alwaysOnTop }" role="switch" :aria-checked="alwaysOnTop" aria-label="窗口置顶" @click="emit('update:always-on-top', !alwaysOnTop)"><i></i></button>
            </span>
          </div>
          <div class="setting-row power-row">
            <div class="setting-copy">
              <strong>节能模式</strong>
              <span class="setting-help-wrap"><button class="setting-help" type="button" aria-label="节能模式说明"><CircleHelp :size="15" :stroke-width="1.8" /></button><span class="setting-help-tooltip">切到其他应用时暂停常驻动画和歌词逐字刷新；回到窗口自动恢复，音频播放不受影响。最小化或收进托盘时始终暂停。</span></span>
            </div>
            <span class="setting-actions">
              <button class="toggle" :class="{ on: powerSave }" role="switch" :aria-checked="powerSave" aria-label="节能模式" @click="emit('update:power-save', !powerSave)"><i></i></button>
            </span>
          </div>
        </div>
        </section>

        <section id="settings-storage" class="settings-section">
        <h3 class="settings-section-label">数据与存储</h3>
        <div class="settings-group">
          <div class="setting-row">
            <div class="setting-copy">
              <strong>数据目录</strong>
              <span class="setting-value path" :title="dataDir">{{ dataDir || '正在读取…' }}</span>
            </div>
            <div class="dir-actions">
              <button class="ghost-btn" :disabled="!dataDir" @click="openDataDir">打开</button>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-copy">
              <strong>本地缓存</strong>
              <span class="setting-help-wrap"><button class="setting-help" type="button" aria-label="本地缓存说明"><CircleHelp :size="15" :stroke-width="1.8" /></button><span class="setting-help-tooltip">封面与网络请求的临时文件{{ cacheSize ? `，当前占用 ${cacheSize}` : '' }}</span></span>
            </div>
            <span class="setting-actions">
              <button class="ghost-btn cache-btn" :disabled="clearing" :aria-busy="clearing" @click="clearCache">
                <LoaderCircle v-if="clearing" class="cache-spin" :size="12" />
                <Trash2 v-else :size="12" />
                <span>{{ clearing ? '清理中' : cacheState || '清除' }}</span>
              </button>
            </span>
          </div>
        </div>
        </section>
        </main>
      </div>

      <footer class="settings-footer">
        <span>DaFen Radio</span>
      </footer>
    </section>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { CircleHelp, LoaderCircle, SlidersHorizontal, Trash2, X } from '@lucide/vue'

type SectionId = 'appearance' | 'wall' | 'playback' | 'storage'
type BootAnimation = 'particle' | 'blinds' | 'light'
const sections: { id: SectionId; label: string }[] = [
  { id: 'appearance', label: '外观与歌词' },
  { id: 'wall', label: '照片墙' },
  { id: 'playback', label: '播放与窗口' },
  { id: 'storage', label: '数据与存储' }
]
const activeSection = ref<SectionId>('appearance')
const settingsScroll = ref<HTMLElement | null>(null)

function selectSection(id: SectionId) {
  activeSection.value = id
  settingsScroll.value?.querySelector(`#settings-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function syncActiveSection() {
  const container = settingsScroll.value
  if (!container) return
  const marker = container.getBoundingClientRect().top + 36
  let current: SectionId = 'appearance'
  for (const section of sections) {
    const element = container.querySelector(`#settings-${section.id}`)
    if (element && element.getBoundingClientRect().top <= marker) current = section.id
  }
  activeSection.value = current
}

defineProps<{
  coverPalette: boolean
  collectionWall: boolean
  alwaysOnTop: boolean
  autoPlay: boolean
  powerSave: boolean
  squareCover: boolean
  lyricRain: boolean
  lyricImmersive: boolean
  exploreLayout: 'grid' | 'rows' | 'tilt-left' | 'tilt-right'
  pauseWallOnHover: boolean
  bootAnimation: BootAnimation
}>()

const emit = defineEmits<{
  close: []
  'update:cover-palette': [enabled: boolean]
  'update:collection-wall': [enabled: boolean]
  'update:always-on-top': [enabled: boolean]
  'update:auto-play': [enabled: boolean]
  'update:power-save': [enabled: boolean]
  'update:square-cover': [enabled: boolean]
  'update:lyric-rain': [enabled: boolean]
  'update:lyric-immersive': [enabled: boolean]
  'update:explore-layout': [mode: 'grid' | 'rows' | 'tilt-left' | 'tilt-right']
  'update:pause-wall-on-hover': [enabled: boolean]
  'update:boot-animation': [mode: BootAnimation]
}>()

const dataDir = ref('')
const clearing = ref(false)
const cacheState = ref('')
const cacheSize = ref('')
let cacheTimer: ReturnType<typeof setTimeout> | null = null

async function openDataDir() {
  try { await window.api.openDataDir() } catch { /* 打开系统文件管理器失败时静默 */ }
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

async function loadCacheInfo() {
  try {
    const result = await window.api.cacheInfo()
    if (result?.success) cacheSize.value = formatBytes(Number(result.data?.bytes) || 0)
  } catch { /* 读取失败时不展示大小 */ }
}

async function clearCache() {
  if (clearing.value) return
  clearing.value = true
  cacheState.value = ''
  try {
    const result = await window.api.clearCache()
    if (result?.success) {
      const freed = formatBytes(Number(result.data?.freedBytes) || 0)
      cacheState.value = freed ? `已清理 ${freed}` : '已清理'
      cacheSize.value = formatBytes(Number(result.data?.bytes) || 0)
    } else {
      cacheState.value = '清理失败'
    }
  } catch {
    cacheState.value = '清理失败'
  } finally {
    clearing.value = false
    if (cacheTimer) clearTimeout(cacheTimer)
    cacheTimer = setTimeout(() => { cacheState.value = '' }, cacheState.value === '清理失败' ? 2600 : 2400)
  }
}

async function loadAppInfo() {
  try {
    const result = await window.api.appInfo()
    if (result?.success) {
      dataDir.value = result.data.dataDir
    }
  } catch { /* 读取失败时保留占位展示 */ }
}

onMounted(() => {
  void loadAppInfo()
  void loadCacheInfo()
  settingsScroll.value?.addEventListener('scroll', syncActiveSection, { passive: true })
})

onBeforeUnmount(() => {
  settingsScroll.value?.removeEventListener('scroll', syncActiveSection)
  if (cacheTimer) clearTimeout(cacheTimer)
})
</script>

<style scoped>
.settings-backdrop {
  position: fixed;
  inset: 0;
  z-index: 30;
  display: grid;
  place-items: center;
  padding: 72px 24px;
  overflow: hidden;
  background: rgba(43, 39, 56, 0.1);
}
.settings-window {
  width: min(760px, 100%);
  min-height: min(58vh, 480px);
  max-height: min(70vh, 600px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.6);
  border-radius: 24px;
  background: rgba(255, 255, 255, 0.34);
  color: var(--text-primary);
  box-shadow:
    0 18px 44px rgba(70, 55, 110, 0.14),
    inset 0 1px 0 rgba(255, 255, 255, 0.6);
  backdrop-filter: blur(34px) saturate(1.35);
  -webkit-backdrop-filter: blur(34px) saturate(1.35);
}
.settings-header {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  height: 62px;
  padding: 0 14px 0 20px;
  border-bottom: 1px solid var(--border-subtle);
}
.settings-mark {
  flex: none;
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  border: 1px solid var(--glass-border);
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.42);
  color: #191722;
}
.settings-heading {
  margin: 0;
  color: var(--text-primary);
  font: 300 16px/1 var(--font-display);
  letter-spacing: 0.05em;
}
.settings-close {
  flex: none;
  width: 28px;
  height: 28px;
  margin-left: auto;
  display: grid;
  place-items: center;
  border: 1px solid transparent;
  border-radius: 50%;
  background: transparent;
  color: #191722;
  transition: background var(--t-fast), color var(--t-fast), border-color var(--t-fast);
}
.settings-close:hover { background: rgba(255, 255, 255, 0.55); border-color: var(--glass-border); color: #000; }

.settings-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 12px 8px;
  scrollbar-width: none;
  scroll-behavior: smooth;
}
.settings-scroll::-webkit-scrollbar { display: none; }
.settings-body { display: flex; flex: 1; min-height: 0; }
.settings-nav {
  flex: none;
  width: 118px;
  padding: 12px 8px;
  border-right: 1px solid rgba(70, 55, 110, 0.08);
}
.settings-nav-item {
  width: 100%;
  min-height: 34px;
  margin-bottom: 4px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: 9px;
  color: #191722;
  text-align: left;
  font-size: 12px;
  transition: color var(--t-fast), background var(--t-fast), border-color var(--t-fast);
}
.settings-nav-item:hover { color: var(--text-primary); background: rgba(255, 255, 255, 0.42); }
.settings-nav-item.active {
  color: var(--text-primary);
  border-color: rgba(70, 55, 110, 0.1);
  background: rgba(255, 255, 255, 0.72);
  box-shadow: 0 3px 10px rgba(70, 55, 110, 0.06);
}
.settings-section { scroll-margin-top: 8px; }
.settings-section-label {
  margin: 12px 8px 4px;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}
.settings-group {
  padding: 10px 8px 2px;
  border-bottom: 1px solid rgba(70, 55, 110, 0.06);
}
.settings-group:last-child { border-bottom: 0; }
.setting-select {
  max-width: 122px;
  padding: 7px 24px 7px 10px;
  border: 1px solid var(--glass-border);
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.64);
  color: var(--text-primary);
  font: inherit;
  font-size: 12px;
}
.setting-row {
  min-height: 48px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
}
.setting-actions { flex: none; display: flex; align-items: center; gap: 9px; }
.setting-copy { min-width: 0; display: flex; align-items: center; gap: 7px; }
.setting-copy strong {
  display: block;
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 500;
}
.setting-copy small {
  display: block;
  margin-top: 3px;
  max-width: 340px;
  overflow: hidden;
  color: var(--text-muted);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.setting-help-wrap {
  position: relative;
  display: inline-flex;
  flex: none;
}
.setting-help {
  flex: none;
  width: 18px;
  height: 18px;
  padding: 0;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: 50%;
  color: rgba(70, 55, 110, 0.58);
  background: transparent;
  cursor: help;
}
.setting-help:hover,
.setting-help:focus-visible { color: var(--brand-accent); background: rgba(70, 55, 110, 0.07); outline: none; }
.setting-help-tooltip {
  position: absolute;
  z-index: 20;
  left: 50%;
  bottom: calc(100% + 5px);
  width: max-content;
  max-width: 250px;
  padding: 8px 10px;
  border: 1px solid var(--glass-border);
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.96);
  color: var(--text-primary);
  box-shadow: 0 8px 24px rgba(35, 28, 55, 0.16);
  font-size: 11px;
  font-weight: 400;
  line-height: 1.55;
  white-space: normal;
  opacity: 0;
  visibility: hidden;
  transform: translate(calc(-50% + 40px), 3px);
  transition: opacity 0.14s ease, transform 0.14s ease, visibility 0.14s;
  pointer-events: none;
}
.setting-help-wrap:hover .setting-help-tooltip,
.setting-help:focus-visible + .setting-help-tooltip {
  opacity: 1;
  visibility: visible;
  transform: translate(calc(-50% + 40px), 0);
}
.setting-value { display: block; margin-top: 3px; color: var(--text-muted); font-size: 11px; }
.setting-value.path { font-family: var(--font-mono); font-size: 10px; }
.setting-row.power-row { min-height: 48px; }

.dir-actions { flex: none; display: flex; align-items: center; gap: 6px; }

.toggle {
  flex: none;
  width: 36px;
  height: 20px;
  padding: 2px;
  border-radius: 999px;
  background: rgba(70, 55, 110, 0.16);
  transition: background var(--t-fast);
}
.toggle i {
  display: block;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 4px rgba(70, 55, 110, 0.22);
  transition: transform var(--t-fast);
}
.toggle.on { background: var(--play-accent); }
.toggle.on i { transform: translateX(16px); }

.ghost-btn {
  flex: none;
  height: 28px;
  padding: 0 13px;
  border: 1px solid var(--glass-border);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.4);
  color: #191722;
  font-size: 12px;
  transition: background var(--t-fast), border-color var(--t-fast), color var(--t-fast);
}
.ghost-btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.8); border-color: var(--glass-border-hover); color: #000; }
.ghost-btn:disabled { opacity: 0.5; }
.cache-btn { min-width: 104px; display: inline-flex; align-items: center; justify-content: center; gap: 5px; font-variant-numeric: tabular-nums; }
.cache-btn span { white-space: nowrap; }
.cache-spin { animation: cache-spin 0.85s linear infinite; }
@keyframes cache-spin { to { transform: rotate(360deg); } }

.settings-footer {
  flex: none;
  display: flex;
  align-items: center;
  padding: 4px 22px 12px;
  color: var(--text-ghost);
  font-size: 9px;
}

@media (max-width: 820px) {
  .settings-nav { width: 102px; padding-inline: 5px; }
  .settings-nav-item { padding-inline: 6px; font-size: 11px; }
  .settings-header { padding: 0 10px 0 14px; gap: 8px; }
  .setting-copy small { max-width: 200px; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; }
}
</style>
