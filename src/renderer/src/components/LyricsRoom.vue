<template>
  <section class="lyrics-room" :class="{ immersive }" aria-label="沉浸歌词页">
    <div class="lyrics-backdrop" :style="{ backgroundImage: coverSrc ? `url('${coverSrc}')` : '' }"></div>
    <canvas ref="rainCanvas" class="lyrics-rain" aria-hidden="true"></canvas>
    <header class="lyrics-top">
      <button class="lyrics-back" @click="emit('close')"><ChevronLeft :size="14" /> 返回</button>
      <div class="lyrics-top-right">
        <button class="lyrics-full" :class="{ on: lyricBarOn }" @click="emit('toggle-lyric-bar')">
          <Subtitles :size="14" />
          {{ lyricBarOn ? '关闭桌面歌词' : '桌面歌词' }}
        </button>
        <button class="lyrics-full" @click="emit('toggle-fullscreen')">
          <Minimize2 v-if="fullscreen" :size="14" />
          <Maximize2 v-else :size="14" />
          {{ fullscreen ? '退出全屏' : '全屏' }}
        </button>
        <button class="lyrics-full" :class="{ on: immersive }" @click="emit('toggle-immersive')">
          <PanelRightOpen v-if="immersive" :size="14" />
          <PanelRightClose v-else :size="14" />
          {{ immersive ? '显示封面' : '只看歌词' }}
        </button>
      </div>
    </header>
    <div class="lyrics-layout">
      <div class="lyrics-column">
        <p class="lyrics-live"><AudioLines :size="13" class="live-glyph" :class="{ still: !playing }" aria-hidden="true" />正在播放</p>
        <h1>{{ trackName || '还没有歌在播放' }}</h1>
        <p class="lyrics-artist">{{ artist }}</p>
        <div class="lyrics-scroll" ref="lyricsScroll">
          <template v-if="lines.length">
            <button v-for="(line, index) in lines" :key="index" :ref="el => lyricElements[index] = el as HTMLElement" class="lyric-line" :class="{ current: index === activeIndex, passed: index < activeIndex }" @click="emit('seek', line.time)">
              <span class="lyric-text">
                <KaraokeLine v-if="index === activeIndex" :words="line.words" />
                <template v-else>{{ line.text }}</template>
              </span><small v-if="line.translation">{{ line.translation }}</small>
            </button>
          </template>
          <p v-else class="lyrics-placeholder">{{ trackName ? '这首歌暂时没有歌词' : '先去选一首歌吧' }}</p>
        </div>
      </div>
      <div class="lyrics-side">
        <div class="cover-stage">
          <div
            class="cover-deck"
            :class="{ dragging }"
            @pointerdown="onDeckPointerDown"
            @pointermove="onDeckPointerMove"
            @pointerup="onDeckPointerUp"
            @pointercancel="onDeckPointerUp"
          >
            <div class="deck-page cover-page" :style="deckPageStyle(0)">
              <div ref="coverRef" class="lyrics-cover" :class="{ spinning: playing && !squareCover }">
                <img v-if="coverSrc" :src="coverSrc" alt="" @error="fallbackCoverOnError" />
                <Music2 v-else :size="34" />
              </div>
            </div>
            <article ref="commentCardEl" class="deck-page comment-page" :style="deckPageStyle(1)">
              <canvas ref="cardRainCanvas" class="comment-rain" aria-hidden="true"></canvas>
              <div ref="cardDropLayer" class="comment-drop-layer" aria-hidden="true"></div>
              <div ref="commentContentEl" class="comment-content">
                <template v-if="cueComment">
                  <header class="comment-head">
                    <img v-if="cueComment.avatar" class="comment-avatar" :src="cueComment.avatar" alt="" />
                    <span v-else class="comment-avatar placeholder"><Music2 :size="15" /></span>
                    <span class="comment-name">{{ cueComment.nickname || '匿名用户' }}</span>
                    <button class="comment-like" @click.stop="emit('notify', '点赞功能暂未开放，敬请期待')"><ThumbsUp :size="13" />{{ formatCommentCount(cueComment.likedCount) }}</button>
                  </header>
                  <p class="comment-body">{{ cueComment.content }}</p>
                  <button class="comment-replies" @click.stop="emit('open-comments', cueComment)">
                    {{ platform === 'netease' && cueComment.replyCount > 0 ? `查看 ${cueComment.replyCount} 条回复` : '查看全部评论' }}
                    <ChevronRight :size="12" />
                  </button>
                </template>
                <!-- 评论还没到就先摆骨架，卡片位置不空着 -->
                <div v-else-if="commentsLoading" class="comment-skeleton" aria-hidden="true">
                  <div class="sk-head">
                    <span class="sk-avatar"></span>
                    <span class="sk-line sk-name"></span>
                    <span class="sk-line sk-like"></span>
                  </div>
                  <span class="sk-line"></span>
                  <span class="sk-line"></span>
                  <span class="sk-line sk-short"></span>
                  <span class="sk-pill"></span>
                </div>
                <p v-else class="comment-empty">暂时没有可展示的评论</p>
              </div>
            </article>
          </div>
          <div class="deck-dots">
            <button
              v-for="page in DECK_PAGES"
              :key="page"
              class="deck-dot"
              :class="{ on: deckIndex === page - 1 }"
              :aria-label="page === 1 ? '封面' : '热门评论'"
              @click="goDeck(page - 1)"
            ></button>
          </div>
          <!-- 加载动画只盖在封面页；翻到评论卡片时不要压在评论上 -->
          <span v-if="loading && deckIndex === 0" class="cover-loading" :class="{ spinning: playing && !squareCover }" role="status" aria-label="正在加载">
            <img :src="logoMark" alt="" />
          </span>
        </div>
        <div class="lyrics-progress">
          <span class="mono">{{ formatTime(currentTime) }}</span>
          <div class="lyrics-track">
            <input
              aria-label="播放进度"
              type="range"
              min="0"
              :max="duration || 100"
              step="0.5"
              :value="currentTime"
              :style="{ '--progress': progressPercent + '%' }"
              @input="onSeek"
            />
            <i v-if="trialPercent" class="trial-mark" :style="{ left: trialPercent + '%' }" aria-hidden="true"></i>
          </div>
          <span class="mono">{{ formatTime(duration) }}</span>
        </div>
        <div class="lyrics-controls">
          <button :aria-label="modeTitle" :title="modeTitle" @click="emit('cycle-mode')">
            <component :is="modeIconComponent" :size="16" />
          </button>
          <button class="fav-btn" :class="{ loved: favorite }" :title="favorite ? '取消收藏' : '收藏这首歌'" :aria-label="favorite ? '取消收藏' : '收藏这首歌'" @click="emit('toggle-favorite')">
            <Heart :size="15" :fill="favorite ? 'currentColor' : 'none'" />
          </button>
          <button aria-label="上一首" @click="emit('prev')"><SkipBack :size="18" /></button>
          <button class="lyrics-play" :aria-label="playing ? '暂停' : '播放'" @click="emit('toggle-play')">
            <TransportIcon :playing="playing" :size="19" />
          </button>
          <button aria-label="下一首" @click="emit('next')"><SkipForward :size="18" /></button>
          <div class="quality-wrap">
            <button
              class="quality-btn"
              :class="{ on: qualityOpen }"
              :title="`音质：${currentQualityLabel}`"
              :aria-label="`音质：${currentQualityLabel}`"
              :aria-expanded="qualityOpen"
              @click="qualityOpen = !qualityOpen"
            ><AudioLines :size="16" /></button>
            <transition name="quality-pop">
              <div v-if="qualityOpen" class="quality-menu" role="menu" :aria-label="`${platformLabel}音质`">
                <button
                  v-for="option in qualityOptions"
                  :key="option.value"
                  class="quality-menu-item"
                  :class="{ active: option.value === quality, 'with-icon': option.icon }"
                  role="menuitemradio"
                  :aria-checked="option.value === quality"
                  @click="chooseQuality(option.value)"
                >
                  <span v-if="option.icon" class="quality-icon" :class="`qi-${option.icon}`">
                    <Pyramid v-if="option.icon === 'vivid'" :size="13" />
                    <ChartNoAxesColumnIncreasing v-else-if="option.icon === 'spatial'" :size="13" />
                    <template v-else>{{ option.icon === 'sq' ? 'SQ' : option.icon === 'hq' ? 'HQ' : '标' }}</template>
                  </span>
                  <span v-else class="quality-icon quality-icon-empty" aria-hidden="true"></span>
                  <span class="quality-menu-text">
                    <span class="quality-menu-line">
                      <span class="quality-menu-name">{{ option.label }}</span>
                      <em v-if="option.alias" class="quality-menu-alias mono">{{ option.alias }}</em>
                      <i v-if="option.vip" class="quality-vip-badge mono" :class="{ soda: platform === 'soda', qq: platform === 'qq' }">{{ vipBadge(option.vip) }}</i>
                    </span>
                    <span v-if="option.hint" class="quality-menu-hint">{{ option.hint }}</span>
                  </span>
                  <Check v-if="option.value === quality" :size="13" class="quality-check" />
                </button>
              </div>
            </transition>
            <div v-if="qualityOpen" class="quality-veil" @click="qualityOpen = false"></div>
          </div>
          <div
            class="volume-wrap"
            @mouseenter="openVolume"
            @mouseleave="scheduleCloseVolume"
            @focusin="openVolume"
            @focusout="scheduleCloseVolume"
            @wheel.prevent="onVolumeWheel"
          >
            <button ref="volumeBtnEl" aria-label="静音" @click="emit('mute')">
              <Volume2 v-if="volume > 0" :size="16" />
              <VolumeX v-else :size="16" />
            </button>
          </div>
        </div>
      </div>
    </div>
    <canvas ref="impactCanvas" class="comment-impact" aria-hidden="true"></canvas>
    <Teleport to="body">
      <div
        class="volume-pop"
        :class="{ open: volumeOpen }"
        :style="volumeStyle"
        @mouseenter="openVolume"
        @mouseleave="scheduleCloseVolume"
        @focusin="openVolume"
        @focusout="scheduleCloseVolume"
        @wheel.prevent="onVolumeWheel"
      >
        <span class="volume-value mono">{{ volumePercent }}%</span>
        <input
          aria-label="音量"
          type="range"
          min="0"
          max="100"
          step="1"
          :value="volumePercent"
          :style="{ '--vol': volumePercent + '%' }"
          @input="onVolume"
          @pointerdown="volumeDragging = true"
          @change="volumeDragging = false"
        />
      </div>
    </Teleport>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type CSSProperties } from 'vue'
import { AudioLines, ChartNoAxesColumnIncreasing, Check, ChevronLeft, ChevronRight, Heart, ListOrdered, Maximize2, Minimize2, Music2, PanelRightClose, PanelRightOpen, Pyramid, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Subtitles, ThumbsUp, Volume2, VolumeX } from '@lucide/vue'
import type { PlayMode } from '../composables/usePlayer'
import KaraokeLine from './KaraokeLine.vue'
import TransportIcon from './TransportIcon.vue'
import { fallbackCoverOnError, neteaseThumb } from '../utils/cover'
import logoMark from '../assets/logo-mark.png'
import { NETEASE_QUALITY_OPTIONS, QQ_QUALITY_OPTIONS, SODA_QUALITY_OPTIONS, qualityLabel, vipBadge } from '../utils/quality'

interface KaraokeWord { time: number; duration: number; text: string }
interface LyricLine { time: number; text: string; translation: string; words: KaraokeWord[] }
interface TrackComment {
  id: string
  content: string
  likedCount: number
  time: number
  location: string
  nickname: string
  avatar: string
  replyCount: number
}

const coverSrc = computed(() => neteaseThumb(props.coverUrl || '', '800y800'))
const props = defineProps<{
  lines: LyricLine[]
  activeIndex: number
  trackName: string
  artist: string
  coverUrl: string
  playing: boolean
  // 方形静态封面：不裁圆也不旋转
  squareCover?: boolean
  // 沉浸模式：隐藏封面、进度与控制区，只留居中的歌词
  immersive?: boolean
  loading: boolean
  favorite: boolean
  lyricBarOn: boolean
  fullscreen: boolean
  currentTime: number
  duration: number
  trialLimit: number
  volume: number
  mode: PlayMode
  modeTitle: string
  // 音质菜单只展示当前歌曲所属平台的档位
  platform: 'netease' | 'soda' | 'qq'
  quality: string
  // 封面位展示的高赞评论；为空时卡片位置显示骨架或空态
  hotComments?: TrackComment[]
  // 评论正在请求：卡片先显示骨架，不用等接口
  commentsLoading?: boolean
  // 歌词页雨效：评论卡片与背景的下雨效果，默认关闭
  lyricRain?: boolean
  // 切歌时用它重置封面与评论的滑动画
  trackKey?: string
}>()

const emit = defineEmits<{
  close: []
  'toggle-lyric-bar': []
  'toggle-fullscreen': []
  'toggle-immersive': []
  seek: [time: number]
  prev: []
  'toggle-play': []
  next: []
  'toggle-favorite': []
  'cycle-mode': []
  mute: []
  volume: [value: number]
  'select-quality': [value: string]
  'open-comments': [comment: TrackComment]
  // 滑到评论卡片时才通知外层去拉评论
  'need-comments': []
  notify: [message: string]
}>()

// 播放模式图标与播放条同一套映射
const modeIconComponent = computed(() => {
  if (props.mode === 'shuffle') return Shuffle
  if (props.mode === 'repeat-one') return Repeat1
  if (props.mode === 'repeat-all') return Repeat
  return ListOrdered
})

/* ---- 封面 / 高赞评论：同一块位置横向滑动切换 ---- */
// 封面占第 0 页，第 1 页只放最靠前的那条高赞评论，其余评论去评论页看
// 两页固定存在，这样评论没到也能先摆骨架，不会只剩一个封面
const DECK_PAGES = 2
// 卡片固定展示点赞数最高的那条评论
const deckComments = computed(() => {
  const list = props.hotComments || []
  if (!list.length) return []
  return [list.reduce((best, item) => (item.likedCount > best.likedCount ? item : best), list[0])]
})
const cueComment = computed(() => deckComments.value[0] || null)
const deckIndex = ref(0)
const dragOffset = ref(0)
const dragging = ref(false)
let dragStartX = 0
let deckTouched = false
let deckSeeded = false

function deckPageStyle(index: number): CSSProperties {
  const active = index === deckIndex.value
  // 叠放显示：前卡完整展示，后卡缩小并向右下错开露出边缘
  if (active) {
    const style: CSSProperties = {
      zIndex: 2,
      opacity: 1,
      pointerEvents: 'auto'
    }
    // 拖动时前卡跟随手指轻微移动，松手后归位或换页
    if (dragging.value && dragOffset.value !== 0) {
      style.transform = `translateX(${(dragOffset.value * 0.35).toFixed(2)}px)`
    }
    return style
  }
  return {
    zIndex: 1,
    opacity: 1,
    pointerEvents: 'none',
    transform: 'translate(16px, 13px) scale(0.95)'
  }
}

function goDeck(index: number) {
  deckIndex.value = Math.min(DECK_PAGES - 1, Math.max(0, index))
}

function onDeckPointerDown(event: PointerEvent) {
  if (event.button !== 0) return
  // 点卡片里的按钮不启动拖拽，否则松手时会把卡片带走
  if ((event.target as HTMLElement)?.closest('button')) return
  deckTouched = true
  dragging.value = true
  dragStartX = event.clientX
  dragOffset.value = 0
  ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
}

function onDeckPointerMove(event: PointerEvent) {
  if (!dragging.value) return
  const delta = event.clientX - dragStartX
  // 首尾之外加阻尼，拖到头不会一直跟着手走
  const atStart = deckIndex.value <= 0 && delta > 0
  const atEnd = deckIndex.value >= DECK_PAGES - 1 && delta < 0
  dragOffset.value = atStart || atEnd ? delta * 0.32 : delta
}

function onDeckPointerUp() {
  if (!dragging.value) return
  const threshold = 46
  if (dragOffset.value <= -threshold) goDeck(deckIndex.value + 1)
  else if (dragOffset.value >= threshold) goDeck(deckIndex.value - 1)
  dragging.value = false
  dragOffset.value = 0
}

// 打开播放详情页时随机落在封面或评论卡片上；用户已经手动滑动过就不再抢位置
function seedDeck() {
  if (deckSeeded || deckTouched) return
  deckSeeded = true
  deckIndex.value = Math.random() < 0.5 ? 0 : 1
}

// 滑到评论卡片再请求评论，封面页不预拉
watch(deckIndex, (index) => {
  if (index > 0) emit('need-comments')
})

// 打开详情页 / 切歌后重新随机落在封面或评论卡片
watch(() => props.trackKey, () => {
  deckSeeded = false
  deckTouched = false
  dragging.value = false
  dragOffset.value = 0
  deckIndex.value = 0
  seedDeck()
}, { immediate: true })

function formatCommentCount(value: number) {
  if (value >= 10000) return `${(value / 10000).toFixed(1).replace(/\.0$/, '')}w`
  return String(value)
}

/* ---- 音质：按当前歌曲所属平台给档位，选了才发事件，由 App 处理重载与 toast ---- */
const qualityOpen = ref(false)
const qualityOptions = computed(() => props.platform === 'soda' ? SODA_QUALITY_OPTIONS : props.platform === 'qq' ? QQ_QUALITY_OPTIONS : NETEASE_QUALITY_OPTIONS)
const platformLabel = computed(() => props.platform === 'soda' ? '汽水' : props.platform === 'qq' ? 'QQ 音乐' : '网易云')
const currentQualityLabel = computed(() => props.platform === 'soda'
  ? qualityLabel(SODA_QUALITY_OPTIONS, props.quality)
  : qualityLabel(props.platform === 'qq' ? QQ_QUALITY_OPTIONS : NETEASE_QUALITY_OPTIONS, props.quality))

function chooseQuality(value: string) {
  qualityOpen.value = false
  if (value !== props.quality) emit('select-quality', value)
}

// 菜单开着时 Esc 只收起菜单，不连带退出歌词页
function onQualityKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !qualityOpen.value) return
  event.stopImmediatePropagation()
  qualityOpen.value = false
}
onMounted(() => window.addEventListener('keydown', onQualityKeydown, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onQualityKeydown, true))

const progressPercent = computed(() => props.duration ? Math.min(100, props.currentTime / props.duration * 100) : 0)
// VIP 试听截止点与播放条一致，压在进度条上
const trialPercent = computed(() => {
  if (!props.trialLimit || !props.duration) return 0
  const percent = props.trialLimit / props.duration * 100
  return percent > 0 && percent < 99.5 ? percent : 0
})
const volumePercent = computed(() => Math.round(props.volume * 100))

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00'
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
}

function onSeek(event: Event) {
  emit('seek', Number((event.target as HTMLInputElement).value))
}

function onVolume(event: Event) {
  emit('volume', Number((event.target as HTMLInputElement).value) / 100)
}

function onVolumeWheel(event: WheelEvent) {
  if (!event.deltaY) return
  const step = event.deltaY < 0 ? 0.05 : -0.05
  const next = Math.round(Math.min(1, Math.max(0, props.volume + step)) * 100) / 100
  if (next !== props.volume) emit('volume', next)
}

// 音量悬浮面板与播放条同款：teleport 到 body，悬停即出、可拖动调节
const volumeOpen = ref(false)
const volumeDragging = ref(false)
const volumeBtnEl = ref<HTMLElement | null>(null)
const volumeStyle = ref<Record<string, string>>({})
let volumeCloseTimer: ReturnType<typeof setTimeout> | null = null

function openVolume() {
  if (volumeCloseTimer !== null) {
    clearTimeout(volumeCloseTimer)
    volumeCloseTimer = null
  }
  const rect = volumeBtnEl.value?.getBoundingClientRect()
  if (rect) {
    volumeStyle.value = {
      left: `${rect.left + rect.width / 2}px`,
      bottom: `${window.innerHeight - rect.top + 14}px`
    }
  }
  volumeOpen.value = true
}

function scheduleCloseVolume() {
  if (volumeDragging.value) return
  if (volumeCloseTimer !== null) clearTimeout(volumeCloseTimer)
  volumeCloseTimer = setTimeout(() => { volumeOpen.value = false }, 160)
}

onBeforeUnmount(() => {
  if (volumeCloseTimer !== null) clearTimeout(volumeCloseTimer)
})

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
const lyricsScroll = ref<HTMLElement | null>(null)
const lyricElements = ref<(HTMLElement | null)[]>([])
const coverRef = ref<HTMLElement | null>(null)

// 只滚歌词面板：scrollIntoView 会连带滚动外层，把封面一起顶上去
// 当前行对齐右侧封面中心，而不是歌词面板中心，两边视觉在同一水平线上
function scrollLyricIntoView(index: number, behavior: ScrollBehavior = 'smooth') {
  const container = lyricsScroll.value
  const line = lyricElements.value[index]
  if (!container || !line) return
  const box = container.getBoundingClientRect()
  const coverBox = coverRef.value?.getBoundingClientRect()
  // 沉浸模式没有封面：对齐到页面垂直中点；非沉浸对齐封面中心
  const centerY = coverBox && coverBox.height > 0
    ? coverBox.top + coverBox.height / 2 - box.top
    : window.innerHeight / 2 - box.top
  // 第一句保持在顶部不强行居中，随后逐行滚到封面中心；末尾留白保证最后几句也能滚到位
  container.style.paddingTop = ''
  container.style.paddingBottom = `${Math.max(30, box.height - centerY)}px`
  const rect = line.getBoundingClientRect()
  container.scrollTo({
    top: container.scrollTop + rect.top - box.top - centerY + rect.height / 2,
    behavior: reduceMotion ? 'auto' : behavior
  })
}

watch(() => props.activeIndex, async (index) => {
  if (index < 0) return
  await nextTick()
  scrollLyricIntoView(index)
})

// 切换沉浸模式后布局变窄，重新对齐当前行
watch(() => props.immersive, async () => {
  if (props.activeIndex < 0) return
  await nextTick()
  scrollLyricIntoView(props.activeIndex, 'auto')
})

// 窗口尺寸变化后封面位置会变，重新对齐当前行
function realignLyrics() {
  if (props.activeIndex < 0) return
  scrollLyricIntoView(props.activeIndex, 'auto')
}

onMounted(async () => {
  window.addEventListener('resize', realignLyrics)
  if (props.activeIndex < 0) return
  await nextTick()
  scrollLyricIntoView(props.activeIndex, 'auto')
})

onBeforeUnmount(() => window.removeEventListener('resize', realignLyrics))

/* ---- 下雨效果：垂直雨丝，垫在内容下方，不挡交互 ---- */
interface RainDrop {
  x: number
  y: number
  z: number
  speed: number
  length: number
  alpha: number
  width: number
}

const rainCanvas = ref<HTMLCanvasElement | null>(null)
let rainFrame = 0
let rainLast = 0
let rainWidth = 0
let rainHeight = 0
let rainDrops: RainDrop[] = []
const RAIN_COLOR = '104, 118, 144'

function createRainDrop(initial = true): RainDrop {
  const z = Math.random()
  const length = 10 + z * 22
  return {
    x: Math.random() * rainWidth,
    y: initial ? Math.random() * rainHeight : -length,
    z,
    speed: 260 + z * 480,
    length,
    alpha: 0.14 + z * 0.26,
    width: 0.7 + z * 0.9
  }
}

function resizeRain(initialize = false) {
  const canvas = rainCanvas.value
  if (!canvas) return
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const w = Math.max(1, window.innerWidth)
  const h = Math.max(1, window.innerHeight)
  const bitmapW = Math.round(w * dpr)
  const bitmapH = Math.round(h * dpr)
  if (!initialize && canvas.width === bitmapW && canvas.height === bitmapH) return
  rainWidth = w
  rainHeight = h
  canvas.width = bitmapW
  canvas.height = bitmapH
  canvas.getContext('2d')?.setTransform(dpr, 0, 0, dpr, 0, 0)
  const target = Math.max(60, Math.min(180, Math.round((w * h) / 11000)))
  if (initialize || !rainDrops.length) {
    rainDrops = Array.from({ length: target }, () => createRainDrop())
  } else if (rainDrops.length < target) {
    while (rainDrops.length < target) rainDrops.push(createRainDrop())
  } else if (rainDrops.length > target) {
    rainDrops.length = target
  }
}

function handleRainResize() {
  resizeRain()
}

function drawRain(now: number) {
  const canvas = rainCanvas.value
  const ctx = canvas?.getContext('2d')
  if (!canvas || !ctx) return
  if (!rainLast) rainLast = now
  const dt = Math.min(0.05, (now - rainLast) / 1000)
  rainLast = now
  ctx.clearRect(0, 0, rainWidth, rainHeight)

  for (const drop of rainDrops) {
    drop.y += drop.speed * dt
    if (drop.y - drop.length >= rainHeight) {
      Object.assign(drop, createRainDrop(false))
      continue
    }
    const tailY = drop.y - drop.length
    // 外圈柔光 + 内侧实线，模拟雨丝边缘模糊的细长质感
    ctx.strokeStyle = `rgba(${RAIN_COLOR}, ${drop.alpha * 0.16})`
    ctx.lineWidth = drop.width * 2.4
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(drop.x, tailY)
    ctx.lineTo(drop.x, drop.y)
    ctx.stroke()
    const gradient = ctx.createLinearGradient(drop.x, tailY, drop.x, drop.y)
    gradient.addColorStop(0, `rgba(${RAIN_COLOR}, 0)`)
    gradient.addColorStop(0.6, `rgba(${RAIN_COLOR}, ${drop.alpha * 0.45})`)
    gradient.addColorStop(1, `rgba(${RAIN_COLOR}, ${drop.alpha})`)
    ctx.strokeStyle = gradient
    ctx.lineWidth = drop.width
    ctx.beginPath()
    ctx.moveTo(drop.x, tailY)
    ctx.lineTo(drop.x, drop.y)
    ctx.stroke()
  }
}

function rainLoop(now: number) {
  rainFrame = requestAnimationFrame(rainLoop)
  drawRain(now)
}

/* ---- 评论卡片玻璃面：玻璃凝雨（凝雾 + 透明水珠 + 放大镜水珠） ---- */
interface GlassBead {
  x: number
  y: number
  r: number
  alive: boolean
  a: number
}

interface GlassDrop {
  x: number
  baseX: number
  y: number
  r: number
  rMax: number
  vy: number
  maxSpeed: number
  stick: number
  sliding: boolean
  slope: number
  seed: number
  el: HTMLDivElement | null
  ghost: HTMLElement | null
}

interface GlassLayer {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
}

const CARD_PADDING = 20
const cardRainCanvas = ref<HTMLCanvasElement | null>(null)
const cardDropLayer = ref<HTMLDivElement | null>(null)
const commentContentEl = ref<HTMLElement | null>(null)
let cardRainFrame = 0
let cardRainLast = 0
let cardRainObserver: ResizeObserver | null = null
let cardRainWidth = 0
let cardRainHeight = 0
let cardRainDpr = 1
let cardFog: GlassLayer | null = null
let cardMicro: GlassLayer | null = null
let cardBeads: GlassBead[] = []
let cardDrops: GlassDrop[] = []
let cardDropSpawn = 0.4
let cardRainPrimed = false

function makeGlassLayer(): GlassLayer | null {
  if (cardRainWidth < 1 || cardRainHeight < 1) return null
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(cardRainWidth * cardRainDpr)
  canvas.height = Math.round(cardRainHeight * cardRainDpr)
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.setTransform(cardRainDpr, 0, 0, cardRainDpr, 0, 0)
  return { canvas, ctx }
}

// 水珠从卡片顶边凝结，走走停停地滑落
function spawnGlassDrop() {
  if (cardRainWidth < 1) return
  let x = 20 + Math.random() * Math.max(1, cardRainWidth - 40)
  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = 20 + Math.random() * Math.max(1, cardRainWidth - 40)
    if (!cardDrops.some(drop => Math.abs(drop.baseX - candidate) < 26)) { x = candidate; break }
  }
  const r = 2.1 + Math.random() * 1.5
  cardDrops.push({
    x,
    baseX: x,
    y: 1,
    r,
    rMax: r * 1.35,
    vy: 0,
    maxSpeed: 46 + Math.random() * 60,
    stick: 0.12 + Math.random() * 0.42,
    sliding: false,
    slope: (Math.random() - 0.5) * 0.06,
    seed: Math.random() * Math.PI * 2,
    el: null,
    ghost: null
  })
}

// 水珠本体是独立的 DOM 元素：内部放一份放大后的卡片内容克隆，形成放大镜效果
function ensureCardDropEl(drop: GlassDrop): HTMLDivElement | null {
  if (drop.el) return drop.el
  const layer = cardDropLayer.value
  if (!layer) return null
  const el = document.createElement('div')
  el.className = 'comment-drop'
  const content = commentContentEl.value
  if (content) {
    const ghost = content.cloneNode(true) as HTMLElement
    ghost.classList.add('comment-content-ghost')
    ghost.setAttribute('aria-hidden', 'true')
    ghost.style.width = `${content.clientWidth}px`
    ghost.style.height = `${content.clientHeight}px`
    el.appendChild(ghost)
    drop.ghost = ghost
  }
  layer.appendChild(el)
  drop.el = el
  return el
}

function removeCardDropEl(drop: GlassDrop) {
  drop.el?.remove()
  drop.el = null
  drop.ghost = null
}

function clearCardDrops() {
  for (const drop of cardDrops) removeCardDropEl(drop)
  cardDrops = []
  cardDropLayer.value?.replaceChildren()
}

// 微水珠：透明小水珠，中心几乎全透，只留高光与暗边
function drawCardMicro() {
  if (!cardMicro) return
  const ctx = cardMicro.ctx
  ctx.clearRect(0, 0, cardRainWidth, cardRainHeight)
  for (const bead of cardBeads) {
    if (!bead.alive) continue
    const { x, y, r, a } = bead
    const g = ctx.createRadialGradient(x - r * 0.32, y - r * 0.38, r * 0.05, x, y, r * 1.05)
    g.addColorStop(0, `rgba(255,255,255,${0.8 * a})`)
    g.addColorStop(0.28, `rgba(255,255,255,${0.12 * a})`)
    g.addColorStop(0.72, `rgba(255,255,255,${0.03 * a})`)
    g.addColorStop(0.86, `rgba(60,76,104,${0.18 * a})`)
    g.addColorStop(1, `rgba(30,42,64,${0.38 * a})`)
    ctx.fillStyle = g
    ctx.beginPath()
    ctx.arc(x, y, r * 1.05, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = `rgba(255,255,255,${0.8 * a})`
    ctx.beginPath()
    ctx.arc(x - r * 0.3, y - r * 0.34, Math.max(0.3, r * 0.22), 0, Math.PI * 2)
    ctx.fill()
  }
}

function initCardRain() {
  if (cardRainWidth < 1 || cardRainHeight < 1) return
  cardFog = makeGlassLayer()
  cardMicro = makeGlassLayer()
  clearCardDrops()
  cardDropSpawn = 0.4
  cardBeads = []
  cardRainPrimed = true
  const W = cardRainWidth
  const H = cardRainHeight

  if (cardFog) {
    const fctx = cardFog.ctx
    const fg = fctx.createLinearGradient(0, 0, 0, H)
    fg.addColorStop(0, 'rgba(255,255,255,0.16)')
    fg.addColorStop(0.18, 'rgba(255,255,255,0.075)')
    fg.addColorStop(0.55, 'rgba(255,255,255,0.035)')
    fg.addColorStop(0.88, 'rgba(255,255,255,0.07)')
    fg.addColorStop(1, 'rgba(255,255,255,0.11)')
    fctx.fillStyle = fg
    fctx.fillRect(0, 0, W, H)
    for (let i = 0; i < 110; i++) {
      const x = Math.random() * W
      const y = Math.random() * H
      const r = 1 + Math.random() * 4
      const rg = fctx.createRadialGradient(x, y, 0, x, y, r)
      rg.addColorStop(0, 'rgba(255,255,255,0.05)')
      rg.addColorStop(1, 'rgba(255,255,255,0)')
      fctx.fillStyle = rg
      fctx.fillRect(x - r, y - r, r * 2, r * 2)
    }
  }

  const count = Math.round((W * H) / 820)
  for (let i = 0; i < count; i++) {
    const big = Math.random() < 0.16
    cardBeads.push({
      x: 5 + Math.random() * Math.max(1, W - 10),
      y: 4 + Math.random() * Math.max(1, H - 9),
      r: big ? 1.4 + Math.random() * 1.1 : 0.5 + Math.random() * 0.8,
      alive: true,
      a: 0.55 + Math.random() * 0.4
    })
  }
  drawCardMicro()

  // 预热：进入评论页时已有正在滑落的水珠
  for (let i = 0; i < 200; i++) updateCardRain(1 / 60)
}

// 水珠滑过吞并路径上的微水珠，体积略微变大
function absorbCardBeads(drop: GlassDrop) {
  if (!cardMicro) return
  const mx = cardMicro.ctx
  for (const bead of cardBeads) {
    if (!bead.alive) continue
    const dx = bead.x - drop.x
    const dy = bead.y - drop.y
    if (dx * dx + dy * dy < (drop.r + bead.r + 2.5) ** 2) {
      bead.alive = false
      mx.save()
      mx.globalCompositeOperation = 'destination-out'
      const g = mx.createRadialGradient(bead.x, bead.y, 0, bead.x, bead.y, bead.r * 2.4)
      g.addColorStop(0, 'rgba(0,0,0,0.9)')
      g.addColorStop(1, 'rgba(0,0,0,0)')
      mx.fillStyle = g
      mx.beginPath()
      mx.arc(bead.x, bead.y, bead.r * 2.4, 0, Math.PI * 2)
      mx.fill()
      mx.restore()
      drop.r = Math.min(drop.rMax, drop.r + bead.r * 0.14)
    }
  }
}

function updateCardRain(dt: number) {
  cardDropSpawn -= dt
  if (cardDropSpawn <= 0 && cardDrops.length < 12) {
    spawnGlassDrop()
    cardDropSpawn = 0.22 + Math.random() * 0.5
  }
  for (let i = cardDrops.length - 1; i >= 0; i--) {
    const drop = cardDrops[i]
    if (!drop.sliding) {
      drop.stick -= dt
      if (drop.stick <= 0) drop.sliding = true
      continue
    }
    // 走走停停：速度随位置起伏，偶尔几乎停住
    const slip = 0.5 + 0.5 * Math.sin(drop.seed + drop.y * 0.052)
    const target = drop.maxSpeed * (0.18 + 0.82 * slip * slip)
    drop.vy += (target - drop.vy) * Math.min(1, dt * 3.2)
    drop.y += drop.vy * dt
    drop.x = drop.baseX + Math.sin(drop.y * 0.042 + drop.seed) * 2.2 + drop.y * drop.slope
    if (drop.y > cardRainHeight + drop.r * 2) {
      removeCardDropEl(drop)
      cardDrops.splice(i, 1)
      continue
    }
    absorbCardBeads(drop)
  }
}

// 透明水珠：中心几乎全透，只保留薄亮边、球面暗边与底部焦散
function drawGlassDrop(ctx: CanvasRenderingContext2D, drop: GlassDrop) {
  const rx = drop.r * 0.94
  const ry = drop.r * (drop.sliding ? 1.26 : 1.08)
  // 轻微投影，让透明水珠有体积感
  ctx.beginPath()
  ctx.ellipse(drop.x + 0.6, drop.y + 0.9, rx * 1.02, ry * 1.02, 0, 0, Math.PI * 2)
  ctx.fillStyle = 'rgba(42,54,84,0.10)'
  ctx.fill()

  ctx.save()
  ctx.beginPath()
  ctx.ellipse(drop.x, drop.y, rx, ry, 0, 0, Math.PI * 2)
  ctx.clip()
  const rim = ctx.createRadialGradient(drop.x - rx * 0.22, drop.y - ry * 0.28, rx * 0.1, drop.x, drop.y, Math.max(rx, ry) * 1.06)
  rim.addColorStop(0, 'rgba(255,255,255,0.05)')
  rim.addColorStop(0.55, 'rgba(255,255,255,0.02)')
  rim.addColorStop(0.84, 'rgba(46,58,86,0.14)')
  rim.addColorStop(1, 'rgba(24,34,56,0.4)')
  ctx.fillStyle = rim
  ctx.fillRect(drop.x - rx - 1, drop.y - ry - 1, rx * 2 + 2, ry * 2 + 2)
  const ca = ctx.createRadialGradient(drop.x + rx * 0.04, drop.y + ry * 0.52, 0, drop.x + rx * 0.04, drop.y + ry * 0.52, rx * 0.8)
  ca.addColorStop(0, 'rgba(255,255,255,0.55)')
  ca.addColorStop(0.5, 'rgba(255,255,255,0.14)')
  ca.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = ca
  ctx.fillRect(drop.x - rx - 1, drop.y - ry - 1, rx * 2 + 2, ry * 2 + 2)
  ctx.restore()

  // 顶部高光
  ctx.beginPath()
  ctx.ellipse(drop.x - rx * 0.34, drop.y - ry * 0.4, rx * 0.22, ry * 0.15, -0.55, 0, Math.PI * 2)
  ctx.fillStyle = 'rgba(255,255,255,0.85)'
  ctx.fill()
}

function resizeCardRain() {
  const canvas = cardRainCanvas.value
  if (!canvas) return
  const w = Math.max(1, canvas.clientWidth)
  const h = Math.max(1, canvas.clientHeight)
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const bitmapW = Math.round(w * dpr)
  const bitmapH = Math.round(h * dpr)
  if (canvas.width === bitmapW && canvas.height === bitmapH && cardRainPrimed) return
  cardRainWidth = w
  cardRainHeight = h
  cardRainDpr = dpr
  canvas.width = bitmapW
  canvas.height = bitmapH
  canvas.getContext('2d')?.setTransform(dpr, 0, 0, dpr, 0, 0)
  cardRainPrimed = false
}

function drawCardRain(now: number) {
  const canvas = cardRainCanvas.value
  const ctx = canvas?.getContext('2d')
  if (!canvas || !ctx) return
  if (!cardRainWidth || !cardRainHeight) resizeCardRain()
  if (!cardRainLast) cardRainLast = now
  const dt = Math.min(0.05, (now - cardRainLast) / 1000)
  cardRainLast = now
  ctx.clearRect(0, 0, cardRainWidth, cardRainHeight)
  if (deckIndex.value !== 1) {
    if (cardRainPrimed) {
      clearCardDrops()
      cardRainPrimed = false
    }
    return
  }
  if (!cardRainPrimed) initCardRain()
  const fogLayer = cardFog
  const microLayer = cardMicro
  if (!fogLayer || !microLayer) return

  updateCardRain(dt)
  ctx.drawImage(fogLayer.canvas, 0, 0, cardRainWidth, cardRainHeight)
  ctx.drawImage(microLayer.canvas, 0, 0, cardRainWidth, cardRainHeight)

  for (const drop of cardDrops) {
    const el = ensureCardDropEl(drop)
    if (el) {
      const rx = drop.r * 0.94
      const ry = drop.r * (drop.sliding ? 1.26 : 1.08)
      const sx = rx / 8
      const sy = ry / 8
      el.style.transform = `translate(${(drop.x - 8).toFixed(2)}px, ${(drop.y - 8).toFixed(2)}px) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`
      if (drop.ghost) {
        // 以水珠中心为放大焦点：卡片内容放大 2 倍，原位置 (x,y) 映射到水珠中心
        const k = 2
        const gx = 8 + (CARD_PADDING - drop.x) * k / sx
        const gy = 8 + (CARD_PADDING - drop.y) * k / sy
        drop.ghost.style.transform = `translate(${gx.toFixed(2)}px, ${gy.toFixed(2)}px) scale(${(k / sx).toFixed(3)}, ${(k / sy).toFixed(3)})`
      }
    }
    drawGlassDrop(ctx, drop)
  }

  // 顶边水线
  const glint = ctx.createLinearGradient(0, 0, cardRainWidth, 0)
  glint.addColorStop(0, 'rgba(255,255,255,0)')
  glint.addColorStop(0.25, 'rgba(255,255,255,0.55)')
  glint.addColorStop(0.7, 'rgba(255,255,255,0.35)')
  glint.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = glint
  ctx.fillRect(0, 0, cardRainWidth, 1.2)
}

function cardRainLoop(now: number) {
  cardRainFrame = requestAnimationFrame(cardRainLoop)
  drawCardRain(now)
}

/* ---- 评论卡片顶边当作地面：雨丝落到顶边后弹起水珠 ---- */
interface ImpactDrop {
  x: number
  y: number
  speed: number
  len: number
  alpha: number
  width: number
  hit: boolean
}

interface ImpactBounce {
  x: number
  y: number
  vx: number
  vy: number
  r: number
  bounces: number
  age: number
}

interface ImpactRing {
  x: number
  y: number
  age: number
  life: number
  maxRadius: number
}

const impactCanvas = ref<HTMLCanvasElement | null>(null)
const commentCardEl = ref<HTMLElement | null>(null)
let impactFrame = 0
let impactLast = 0
let impactWidth = 0
let impactHeight = 0
let impactDrops: ImpactDrop[] = []
let impactBounces: ImpactBounce[] = []
let impactRings: ImpactRing[] = []
let impactSpawn = 0
let impactDirty = false
const IMPACT_GRAVITY = 420

function resizeImpact() {
  const canvas = impactCanvas.value
  if (!canvas) return
  const w = Math.max(1, window.innerWidth)
  const h = Math.max(1, window.innerHeight)
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const bitmapW = Math.round(w * dpr)
  const bitmapH = Math.round(h * dpr)
  if (canvas.width === bitmapW && canvas.height === bitmapH) return
  impactWidth = w
  impactHeight = h
  canvas.width = bitmapW
  canvas.height = bitmapH
  canvas.getContext('2d')?.setTransform(dpr, 0, 0, dpr, 0, 0)
}

function handleImpactResize() {
  resizeImpact()
}

function spawnImpactDrop(topY: number, left: number, right: number) {
  const len = 13 + Math.random() * 12
  impactDrops.push({
    x: left + Math.random() * Math.max(1, right - left),
    // 从画面上方一路落下来，到卡片顶边被挡住并溅起水花
    y: -20 + Math.random() * Math.max(1, topY - 20),
    speed: 300 + Math.random() * 240,
    len,
    alpha: 0.22 + Math.random() * 0.26,
    width: 0.8 + Math.random() * 0.7,
    hit: false
  })
}

function spawnImpactBurst(x: number, topY: number) {
  impactRings.push({
    x,
    y: topY + 1,
    age: 0,
    life: 0.36 + Math.random() * 0.12,
    maxRadius: 3.5 + Math.random() * 3
  })
  const count = 1 + Math.floor(Math.random() * 2)
  for (let i = 0; i < count; i++) {
    const dir = Math.random() < 0.5 ? -1 : 1
    impactBounces.push({
      x: x + (Math.random() - 0.5) * 3,
      y: topY,
      vx: dir * (4 + Math.random() * 11),
      vy: -(30 + Math.random() * 38),
      r: 0.7 + Math.random() * 0.7,
      bounces: Math.random() < 0.25 ? 2 : 1,
      age: 0
    })
  }
}

function drawImpactRain(now: number) {
  const canvas = impactCanvas.value
  const ctx = canvas?.getContext('2d')
  if (!canvas || !ctx) return
  if (!impactWidth || !impactHeight) resizeImpact()
  if (!impactLast) impactLast = now
  const dt = Math.min(0.05, (now - impactLast) / 1000)
  impactLast = now
  const card = commentCardEl.value
  if (!card || deckIndex.value !== 1) {
    if (impactDirty) {
      ctx.clearRect(0, 0, impactWidth, impactHeight)
      impactDirty = false
    }
    impactDrops.length = 0
    impactBounces.length = 0
    impactRings.length = 0
    return
  }
  const rect = card.getBoundingClientRect()
  if (rect.width < 1) {
    // 只看歌词时卡片被隐藏，清掉画布上的水花，避免残留画面被冻住
    if (impactDirty) {
      ctx.clearRect(0, 0, impactWidth, impactHeight)
      impactDirty = false
    }
    impactDrops.length = 0
    impactBounces.length = 0
    impactRings.length = 0
    return
  }
  const left = rect.left + 12
  const right = rect.right - 12
  const topY = rect.top
  ctx.clearRect(0, 0, impactWidth, impactHeight)
  impactDirty = true

  impactSpawn += dt * 28
  while (impactSpawn >= 1) {
    impactSpawn -= 1
    spawnImpactDrop(topY, left, right)
  }

  for (let i = impactDrops.length - 1; i >= 0; i--) {
    const drop = impactDrops[i]
    drop.y += drop.speed * dt
    // 落到卡片顶边时溅起水花，但雨丝继续从卡片前方落下去，不被卡片遮住
    if (!drop.hit && drop.y >= topY) {
      drop.hit = true
      spawnImpactBurst(drop.x, topY)
    }
    if (drop.y - drop.len > impactHeight) {
      impactDrops.splice(i, 1)
      continue
    }
    const tailY = drop.y - drop.len
    const gradient = ctx.createLinearGradient(drop.x, tailY, drop.x, drop.y)
    gradient.addColorStop(0, `rgba(${RAIN_COLOR}, 0)`)
    gradient.addColorStop(0.6, `rgba(${RAIN_COLOR}, ${drop.alpha * 0.5})`)
    gradient.addColorStop(1, `rgba(${RAIN_COLOR}, ${drop.alpha})`)
    ctx.strokeStyle = gradient
    ctx.lineWidth = drop.width
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(drop.x, tailY)
    ctx.lineTo(drop.x, drop.y)
    ctx.stroke()
  }

  for (let i = impactRings.length - 1; i >= 0; i--) {
    const ring = impactRings[i]
    ring.age += dt
    const t = ring.age / ring.life
    if (t >= 1) {
      impactRings.splice(i, 1)
      continue
    }
    const radius = 1.5 + ring.maxRadius * (1 - (1 - t) ** 2)
    ctx.strokeStyle = `rgba(${RAIN_COLOR}, ${(1 - t) * 0.3})`
    ctx.lineWidth = 0.8
    ctx.beginPath()
    ctx.ellipse(ring.x, ring.y, radius, radius * 0.26, 0, 0, Math.PI * 2)
    ctx.stroke()
  }

  for (let i = impactBounces.length - 1; i >= 0; i--) {
    const drop = impactBounces[i]
    drop.age += dt
    drop.vy += IMPACT_GRAVITY * dt
    drop.x += drop.vx * dt
    drop.y += drop.vy * dt
    if (drop.y >= topY && drop.vy > 0) {
      if (drop.bounces > 0 && drop.age < 0.9) {
        drop.y = topY
        drop.vy *= -(0.34 + Math.random() * 0.08)
        drop.vx *= 0.7
        drop.bounces -= 1
      } else {
        impactBounces.splice(i, 1)
        continue
      }
    }
    const fade = Math.max(0, 1 - drop.age / 1.1)
    if (fade <= 0) {
      impactBounces.splice(i, 1)
      continue
    }
    const body = ctx.createRadialGradient(
      drop.x - drop.r * 0.3,
      drop.y - drop.r * 0.35,
      drop.r * 0.1,
      drop.x,
      drop.y,
      drop.r
    )
    body.addColorStop(0, `rgba(255, 255, 255, ${0.75 * fade})`)
    body.addColorStop(0.6, `rgba(${RAIN_COLOR}, ${0.32 * fade})`)
    body.addColorStop(1, `rgba(${RAIN_COLOR}, ${0.48 * fade})`)
    ctx.fillStyle = body
    ctx.beginPath()
    ctx.arc(drop.x, drop.y, drop.r, 0, Math.PI * 2)
    ctx.fill()
  }
}

function impactRainLoop(now: number) {
  impactFrame = requestAnimationFrame(impactRainLoop)
  drawImpactRain(now)
}

// 评论内容变化时重建水珠，保证放大镜里的内容与卡片一致
watch([cueComment, () => props.commentsLoading], () => {
  cardRainPrimed = false
  clearCardDrops()
})

let lyricRainOn = false

function clearCanvasBitmap(canvas: HTMLCanvasElement | null) {
  const ctx = canvas?.getContext('2d')
  if (!canvas || !ctx) return
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.restore()
}

function startLyricRain() {
  if (lyricRainOn) return
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  lyricRainOn = true
  resizeRain(true)
  window.addEventListener('resize', handleRainResize)
  rainLast = 0
  rainFrame = requestAnimationFrame(rainLoop)
  resizeCardRain()
  if (cardRainCanvas.value) {
    cardRainObserver = new ResizeObserver(resizeCardRain)
    cardRainObserver.observe(cardRainCanvas.value)
  }
  cardRainLast = 0
  cardRainFrame = requestAnimationFrame(cardRainLoop)
  resizeImpact()
  window.addEventListener('resize', handleImpactResize)
  impactLast = 0
  impactFrame = requestAnimationFrame(impactRainLoop)
}

function stopLyricRain() {
  if (!lyricRainOn) return
  lyricRainOn = false
  cancelAnimationFrame(rainFrame)
  rainFrame = 0
  window.removeEventListener('resize', handleRainResize)
  cancelAnimationFrame(cardRainFrame)
  cardRainFrame = 0
  cardRainObserver?.disconnect()
  cardRainObserver = null
  clearCardDrops()
  cardRainPrimed = false
  clearCanvasBitmap(cardRainCanvas.value)
  cancelAnimationFrame(impactFrame)
  impactFrame = 0
  window.removeEventListener('resize', handleImpactResize)
  impactDrops.length = 0
  impactBounces.length = 0
  impactRings.length = 0
  clearCanvasBitmap(impactCanvas.value)
  impactDirty = false
  rainDrops = []
  clearCanvasBitmap(rainCanvas.value)
}

onMounted(() => {
  if (props.lyricRain) startLyricRain()
})

watch(() => props.lyricRain, (on) => {
  if (on) startLyricRain()
  else stopLyricRain()
})

onBeforeUnmount(() => {
  stopLyricRain()
})
</script>

<style scoped>
/* ---- 沉浸歌词页 ---- */
.lyrics-room { position: fixed; inset: 0; z-index: 26; display: flex; flex-direction: column; overflow: clip; background: var(--bg-abyss); }
.lyrics-backdrop { position: absolute; inset: -40px; z-index: -1; background-position: center; background-size: cover; filter: blur(52px) brightness(1.05) saturate(0.92); opacity: 0.24; transform: scale(1.1); }
.lyrics-room::before { content: ''; position: absolute; inset: 0; z-index: -1; background: linear-gradient(180deg, rgba(252, 250, 255, 0.82), rgba(242, 238, 248, 0.95)); }
/* 雨丝画布垫在虚化封面与渐变罩之上、页面内容之下 */
.lyrics-rain { position: absolute; inset: 0; z-index: -1; width: 100%; height: 100%; pointer-events: none; }
/* 落在评论卡片顶边并弹起的雨滴覆盖层，只在卡片顶边附近绘制 */
.comment-impact { position: absolute; inset: 0; z-index: 3; width: 100%; height: 100%; pointer-events: none; }
.lyrics-top { height: 56px; flex: none; display: flex; align-items: center; justify-content: space-between; padding: 0 26px; -webkit-app-region: drag; }
.lyrics-top-right { display: flex; align-items: center; gap: 18px; -webkit-app-region: no-drag; }
.lyrics-back, .lyrics-full { display: inline-flex; align-items: center; gap: 5px; padding: 5px 10px; border: 1px solid transparent; border-radius: 999px; -webkit-app-region: no-drag; color: #191722; font-size: 12px; letter-spacing: 0.06em; transition: color var(--t-fast), border-color var(--t-fast), background var(--t-fast); }
/* 与格阵按钮同款悬停：白底提亮 + 边框加深，浅色页面上有明确反馈 */
.lyrics-back:hover, .lyrics-full:hover { color: #000; border-color: var(--glass-border-hover); background: rgba(255, 255, 255, 0.6); }
/* 开启态用中性白底加深，不用平台强调色，避免看起来像报错红字 */
.lyrics-full.on { color: #191722; border-color: var(--glass-border-hover); background: rgba(255, 255, 255, 0.6); }
.lyrics-layout {
  flex: 1; min-height: 0;
  display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(240px, 0.85fr);
  grid-template-rows: minmax(0, 1fr);
  align-items: center;
  width: min(1080px, 100%);
  margin: 0 auto;
  padding: 0 6vw 5vh;
  gap: 5vw;
}
.lyrics-column { min-width: 0; display: flex; flex-direction: column; max-height: 100%; }
/* 沉浸模式：隐藏封面与播放控制；标题保持左侧原位，歌词块居中且整行文字居中 */
.lyrics-room.immersive .lyrics-layout { grid-template-columns: minmax(0, 1fr); }
.lyrics-room.immersive .lyrics-side { display: none; }
.lyrics-room.immersive .lyrics-scroll { width: min(680px, 100%); margin-left: auto; margin-right: auto; }
.lyrics-room.immersive .lyric-line { text-align: center; }
.lyrics-room.immersive .lyric-line.current { transform: none; }
.lyrics-live { display: flex; align-items: center; gap: 9px; color: var(--text-muted); font-size: 10.5px; letter-spacing: 0.2em; }
.live-glyph { flex: none; color: var(--play-accent); opacity: 0.7; }
.live-glyph:not(.still) { animation: lyric-breathe 1.8s ease-in-out infinite; }
@keyframes lyric-breathe { 0%, 100% { opacity: 0.55; } 50% { opacity: 1; } }
.lyrics-column h1 { margin-top: 14px; color: var(--text-primary); font: 300 34px/1.3 var(--font-display); letter-spacing: 0.03em; }
.lyrics-artist { margin-top: 6px; color: var(--text-muted); font-size: 12px; letter-spacing: 0.14em; }
.lyrics-scroll {
  flex: 1; min-height: 0;
  overflow-y: auto;
  margin-top: 4vh;
  padding: 24px 18px 30px 0;
  scrollbar-width: none;
  mask-image: linear-gradient(transparent 0%, #000 12%, #000 88%, transparent 100%);
  -webkit-mask-image: linear-gradient(transparent 0%, #000 12%, #000 88%, transparent 100%);
}
.lyrics-scroll::-webkit-scrollbar { display: none; }
.lyric-line { display: block; width: 100%; padding: 10px 0; color: #000; text-align: left; font: 300 20px/1.5 var(--font-display); letter-spacing: 0.03em; transition: color 0.4s, transform 0.4s; transform-origin: left center; }
.lyric-line.current { color: #000; font-size: 25px; transform: translateX(6px); }
.lyric-line.passed { color: rgba(43, 39, 56, 0.22); }
.lyric-text { white-space: pre-wrap; }
.lyric-line small { display: block; margin-top: 4px; color: var(--text-ghost); font: 10.5px/1.5 var(--font-body); }
.lyrics-placeholder { padding-top: 20px; color: var(--text-ghost); font-size: 13px; }
/* 行间距收紧；封面与进度条之间用 margin 拉开，形成“封面 / 控制区”两组 */
/* 右栏：封面在右栏垂直居中，进度与控制区贴底 */
.lyrics-side { position: relative; display: flex; flex-direction: column; align-items: center; justify-content: flex-end; gap: 12px; align-self: stretch; padding-bottom: 30px; }
.cover-stage { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); display: grid; place-items: center; }
/* 封面与高赞评论共用一块位置：左右拖动切换，底部圆点标记页数 */
.cover-deck { position: relative; width: min(24vw, 270px); aspect-ratio: 1; cursor: grab; touch-action: pan-y; user-select: none; }
.cover-deck.dragging { cursor: grabbing; }
/* 不加 will-change：常驻合成层会让小字号文字在部分缩放下发虚 */
.deck-page { position: absolute; inset: 0; transition: transform 0.42s cubic-bezier(0.22, 0.61, 0.36, 1), opacity 0.28s ease; }
.cover-deck.dragging .deck-page { transition: none; }
.cover-page { display: grid; place-items: center; }
.cover-page .lyrics-cover { width: 100%; height: 100%; }
/* 高赞评论卡片：与应用里的玻璃控件同一套观感，直接透出后面的封面模糊层 */
.comment-page {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 20px;
  border: 1px solid rgba(255, 255, 255, 0.55);
  border-radius: var(--r-xl);
  background: rgba(255, 255, 255, 0.42);
  box-shadow:
    0 24px 56px rgba(70, 55, 110, 0.16),
    inset 0 1px 0 rgba(255, 255, 255, 0.65);
  backdrop-filter: blur(28px) saturate(1.2);
  -webkit-backdrop-filter: blur(28px) saturate(1.2);
  color: var(--text-primary);
  /* 跟随全局字体，不再单独指定 */
  font-family: inherit;
}
.comment-content { position: relative; z-index: 1; display: flex; flex-direction: column; flex: 1; min-height: 0; }
.comment-head, .comment-body, .comment-replies { position: relative; z-index: 1; }
/* 水珠本体：盖在文字上方，内部是放大后的卡片内容克隆，像放大镜一样 */
.comment-drop-layer { position: absolute; inset: 0; z-index: 2; overflow: hidden; border-radius: inherit; pointer-events: none; }
.comment-drop-layer :deep(.comment-drop) {
  position: absolute;
  left: 0;
  top: 0;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  overflow: hidden;
  pointer-events: none;
  background: rgba(251, 249, 254, 0.92);
  backdrop-filter: blur(6px) brightness(1.05) saturate(1.12);
  -webkit-backdrop-filter: blur(6px) brightness(1.05) saturate(1.12);
  will-change: transform;
}
.comment-drop-layer :deep(.comment-content-ghost) {
  position: absolute;
  left: 0;
  top: 0;
  display: flex;
  flex-direction: column;
  flex: none;
  min-height: 0;
  pointer-events: none;
  transform-origin: 0 0;
  will-change: transform;
}
/* 凝雾、微水珠与高光画布：盖在文字与水珠之上，不挡交互 */
.comment-rain { position: absolute; inset: 0; z-index: 3; width: 100%; height: 100%; pointer-events: none; }
.comment-page > :not(.comment-rain):not(.comment-drop-layer) { position: relative; z-index: 1; }
.comment-head { display: flex; align-items: center; gap: 10px; }
.comment-avatar { flex: none; width: 40px; height: 40px; border-radius: 50%; object-fit: cover; background: rgba(70, 55, 110, 0.1); }
.comment-avatar.placeholder { display: grid; place-items: center; color: var(--text-muted); }
.comment-name { flex: 1; min-width: 0; overflow: hidden; color: var(--text-secondary); font-size: 15px; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
.comment-like { flex: none; display: inline-flex; align-items: center; gap: 4px; padding: 0; border: 0; background: none; color: var(--text-muted); font-size: 13px; font-family: var(--font-mono); cursor: pointer; transition: color var(--t-fast); }
.comment-like:hover { color: var(--text-secondary); }
.comment-body {
  flex: 1;
  min-height: 0;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 5;
  line-clamp: 5;
  margin-top: 11px;
  overflow: hidden;
  color: var(--text-primary);
  font-size: 16.5px;
  font-weight: 400;
  line-height: 1.6;
  letter-spacing: 0.01em;
}
.comment-replies {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 4px;
  margin-top: 11px;
  padding: 7px 14px;
  border: 1px solid var(--glass-border);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.55);
  color: var(--text-primary);
  font-size: 13.5px;
  font-weight: 500;
  transition: background var(--t-fast), border-color var(--t-fast);
}
.comment-replies:hover { background: rgba(255, 255, 255, 0.78); border-color: var(--glass-border-hover); }
/* 评论骨架：请求中先占住卡片位置，到位后直接换成内容 */
.comment-skeleton { display: flex; flex-direction: column; gap: 12px; }
.sk-head { display: flex; align-items: center; gap: 10px; }
.sk-avatar { flex: none; width: 40px; height: 40px; border-radius: 50%; }
.sk-line { height: 12px; border-radius: 8px; }
.sk-head .sk-line.sk-name { flex: 1; max-width: 42%; height: 14px; }
.sk-head .sk-line.sk-like { flex: none; width: 34px; }
.comment-skeleton > .sk-line { width: 94%; }
.comment-skeleton > .sk-line:nth-of-type(2) { width: 82%; }
.comment-skeleton > .sk-line.sk-short { width: 58%; }
.sk-pill { width: 106px; height: 30px; margin-top: 2px; border-radius: 999px; }
.sk-avatar, .sk-line, .sk-pill {
  background: rgba(70, 55, 110, 0.12);
  animation: sk-pulse 1.3s ease-in-out infinite;
}
@keyframes sk-pulse {
  0%, 100% { opacity: 0.55; }
  50% { opacity: 1; }
}
.comment-empty { flex: 1; display: grid; place-items: center; color: var(--text-muted); font-size: 14px; }
.deck-dots { position: absolute; left: 50%; bottom: -20px; transform: translateX(-50%); display: flex; align-items: center; gap: 6px; }
.deck-dot { width: 6px; height: 6px; border-radius: 50%; background: rgba(70, 55, 110, 0.2); transition: background var(--t-fast), transform var(--t-fast); }
.deck-dot.on { background: var(--play-accent); transform: scale(1.15); }
/* 切歌等待：logo 在封面上上下跳动，替代没有反馈的空白期 */
.cover-loading {
  position: absolute;
  inset: 0;
  z-index: 3;
  display: grid;
  place-items: center;
  border-radius: var(--r-xl);
  background: rgba(16, 12, 24, 0.46);
  pointer-events: none;
}
.cover-loading.spinning { border-radius: 50%; }
.cover-loading img {
  width: 22%;
  max-width: 60px;
  object-fit: contain;
  animation: logo-bounce 0.72s ease-in-out infinite alternate;
}
@keyframes logo-bounce {
  from { transform: translateY(-5px); }
  to { transform: translateY(5px); }
}
@media (prefers-reduced-motion: reduce) {
  .cover-loading img { animation: none; }
}
.lyrics-cover {
  width: min(24vw, 270px); aspect-ratio: 1;
  display: grid; place-items: center;
  overflow: hidden;
  border-radius: var(--r-xl);
  border: 1px solid var(--glass-border);
  background: var(--bg-elevated);
  box-shadow: 0 26px 70px rgba(70, 55, 110, 0.18);
  color: #191722;
  transition: border-radius 0.45s ease;
}
.lyrics-cover img { width: 100%; height: 100%; object-fit: cover; }
/* 旋转的是整个封面：圆形裁切后四个角不会被削掉 */
.lyrics-cover.spinning { border-radius: 50%; animation: cover-spin 26s linear infinite; }
@keyframes cover-spin { to { transform: rotate(360deg); } }
/* 与进度条同宽并两端撑满：上（进度）下（控制）两块边缘严格对齐 */
.lyrics-controls { display: flex; align-items: center; justify-content: space-between; width: min(24vw, 270px); }
/* 收藏心形：选中态与播放条同一语言（玫红 + 光晕） */
.fav-btn.loved { color: var(--rose); }
.fav-btn.loved svg { fill: currentColor; filter: drop-shadow(0 0 5px var(--rose-glow)); }
.lyrics-controls button { display: grid; place-items: center; color: #191722; transition: color var(--t-fast), transform var(--t-fast); }
.lyrics-controls button:hover { color: #000; transform: scale(1.1); }
.lyrics-play {
  width: 50px; height: 50px;
  display: grid; place-items: center;
  border-radius: 50%;
  background: linear-gradient(160deg, var(--play-accent), var(--play-accent-deep));
  color: #fff !important;
  box-shadow: 0 10px 26px rgba(70, 55, 110, 0.2), 0 0 22px var(--play-glow);
}

/* ---- 音质菜单：占据原播放队列按钮的位置，向上展开 ---- */
.quality-wrap { position: relative; display: grid; place-items: center; }
.quality-btn.on { color: var(--amber); }
.quality-veil { position: fixed; inset: 0; z-index: 40; }
.quality-menu {
  position: absolute;
  right: -12px;
  bottom: calc(100% + 14px);
  z-index: 41;
  width: 272px;
  padding: 8px;
  border: 1px solid rgba(255, 255, 255, 0.6);
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.34);
  box-shadow: 0 18px 44px rgba(70, 55, 110, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.6);
  backdrop-filter: blur(34px) saturate(1.35);
  -webkit-backdrop-filter: blur(34px) saturate(1.35);
}
.lyrics-controls .quality-menu-item {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 9px 10px;
  border-radius: 9px;
  color: var(--text-muted);
  font-size: 13px;
  letter-spacing: 0.02em;
  text-align: left;
  transition: background var(--t-fast), color var(--t-fast);
}
.lyrics-controls .quality-menu-item.with-icon { padding: 7px 10px; }
.lyrics-controls .quality-menu-item:hover {
  background: rgba(255, 255, 255, 0.62);
  color: #191722;
  transform: none;
}
.lyrics-controls .quality-menu-item.active { color: var(--accent-live); }
.quality-menu-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.quality-menu-line { display: flex; align-items: center; gap: 6px; min-width: 0; }
.quality-menu-name { font-size: 13px; white-space: nowrap; }
.quality-menu-alias {
  color: var(--text-ghost);
  font-size: 9px;
  font-style: normal;
  letter-spacing: 0.02em;
  white-space: nowrap;
}
.quality-menu-hint {
  overflow: hidden;
  color: var(--text-ghost);
  font-size: 9.5px;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.quality-check { flex-shrink: 0; }
.quality-icon {
  display: grid;
  flex-shrink: 0;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 8px;
  font-family: var(--font-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0;
}
.qi-vivid { background: rgba(212, 168, 83, 0.22); color: #9a6a08; }
.qi-spatial { background: rgba(229, 140, 157, 0.18); color: #b96278; }
.qi-sq { background: rgba(207, 46, 63, 0.12); color: #cf2e3f; }
.qi-hq { background: rgba(70, 55, 110, 0.1); color: #6f6884; }
.qi-std { background: rgba(70, 55, 110, 0.08); color: #8a8499; }
.quality-icon-empty { background: transparent; }
.quality-vip-badge {
  padding: 1px 4px;
  border-radius: 4px;
  background: #2b2320;
  color: #f3e2c2;
  font-size: 8px;
  font-style: normal;
  font-weight: 600;
  letter-spacing: 0.04em;
  line-height: 1.3;
}
/* 汽水官方会员标：深绿胶囊 + 荧光绿斜体字，尺寸与网易云标签对齐 */
.quality-vip-badge.soda {
  padding: 1px 4px;
  border-radius: 999px;
  background: linear-gradient(180deg, #02803f, #187f4c 58%, #3d9e6f);
  color: #51f53c;
  font-weight: 700;
   
}
/* QQ 音乐会员标：浅绿底 + 白字 */
.quality-vip-badge.qq {
  padding: 1px 4px;
  border-radius: 4px;
  background: #56ca8e;
  color: #fff;
  font-weight: 700;
}
.quality-pop-enter-active, .quality-pop-leave-active { transition: opacity 0.16s ease, transform 0.16s ease; }
.quality-pop-enter-from, .quality-pop-leave-to { opacity: 0; transform: translateY(6px); }

/* ---- 进度条：与播放条同款填充滑轨，尺寸放大匹配沉浸页 ---- */
/* 数字贴近滑轨：间距收紧后滑轨自然更长 */
.lyrics-progress { display: flex; align-items: center; gap: 0px; width: min(24vw, 270px); margin-top: auto; }
.lyrics-progress .mono { width: 34px; color: var(--text-primary); font-size: 11px; letter-spacing: 0; white-space: nowrap; }
.lyrics-progress .mono:last-of-type { text-align: right; }
.lyrics-track { position: relative; flex: 1; min-width: 0; display: flex; align-items: center; }
.lyrics-track input {
  width: 100%;
  min-width: 0;
  height: 4px;
  appearance: none;
  -webkit-appearance: none;
  border-radius: 999px;
  background: linear-gradient(to right, var(--play-accent) 0 var(--progress), rgba(70, 55, 110, 0.14) var(--progress) 100%);
  cursor: pointer;
  transition: height 0.18s;
}
.lyrics-track input:hover { height: 5px; }
.lyrics-track input::-webkit-slider-thumb {
  appearance: none;
  -webkit-appearance: none;
  width: 12px; height: 12px;
  border-radius: 50%;
  background: var(--play-accent);
  border: 2px solid #fff;
  box-shadow: 0 1px 6px var(--play-glow);
}
.trial-mark {
  position: absolute;
  top: 50%;
  width: 6px;
  height: 6px;
  margin-left: -3px;
  border-radius: 50%;
  background: var(--play-accent);
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.92), 0 0 7px var(--play-glow);
  transform: translateY(-50%);
  pointer-events: none;
}

/* ---- 音量：与播放条同款悬停弹出竖向滑条 ---- */
.volume-wrap { display: grid; place-items: center; }
.volume-pop {
  position: fixed;
  translate: -50% 0;
  z-index: 60;
  width: 50px;
  padding: 10px 0 11px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.6);
  background: rgba(255, 255, 255, 0.34);
  box-shadow: 0 18px 44px rgba(70, 55, 110, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.6);
  backdrop-filter: blur(34px) saturate(1.35);
  -webkit-backdrop-filter: blur(34px) saturate(1.35);
  opacity: 0;
  visibility: hidden;
  transform: translateY(4px) scale(0.98);
  transform-origin: bottom center;
  transition: opacity 0.18s ease, transform 0.18s ease, visibility 0.18s;
  pointer-events: none;
}
.volume-pop.open { opacity: 1; visibility: visible; transform: translateY(0) scale(1); pointer-events: auto; }
.volume-value { color: var(--text-primary); font-size: 10px; letter-spacing: 0; }
.volume-pop input {
  writing-mode: vertical-lr;
  direction: rtl;
  width: 14px;
  height: 92px;
  appearance: none;
  -webkit-appearance: none;
  border-radius: 999px;
  background: linear-gradient(to top, var(--amber) 0 var(--vol), rgba(70, 55, 110, 0.14) var(--vol) 100%) center / 4px 100% no-repeat;
  cursor: pointer;
}
.volume-pop input::-webkit-slider-thumb {
  appearance: none;
  -webkit-appearance: none;
  width: 10px; height: 10px;
  border-radius: 50%;
  background: var(--amber);
  border: 2px solid #fff;
  box-shadow: 0 1px 6px var(--accent-live-glow);
}

@media (max-width: 860px) {
  .lyrics-layout { grid-template-columns: 1fr; gap: 4vh; align-content: start; padding-top: 2vh; }
  .lyrics-side { display: none; }
}
</style>
