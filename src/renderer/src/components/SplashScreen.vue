<template>
  <div
    v-if="visible"
    class="boot-splash"
    :class="`boot-splash--${variant}`"
    :style="rootStyle"
    aria-hidden="true"
  >
    <!-- 减少动效：静态 logo + 字标 -->
    <div v-if="reducedMotion" class="boot-static">
      <span class="boot-static-mark"></span>
      <div class="boot-word">dafen Radio</div>
    </div>

    <!-- 02 百叶切片 -->
    <div v-else-if="variant === 'blinds'" class="boot-scene boot-scene--blinds">
      <div class="boot-blinds">
        <span
          v-for="(slice, index) in slices"
          :key="index"
          class="boot-slice"
          :style="{ height: `${slice.height}px`, '--d': `${slice.delay}s` }"
        >
          <i class="boot-slice-mark" :style="{ top: `${slice.offset}px` }"></i>
        </span>
      </div>
      <div class="boot-word">dafen Radio</div>
    </div>

    <!-- 01 粒子聚合 / 03 光绘描边 -->
    <div v-else class="boot-scene boot-scene--canvas">
      <canvas ref="canvasEl" class="boot-canvas"></canvas>
      <div class="boot-word boot-word--overlay">dafen Radio</div>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 开屏启动页 —— 三种 Logo 动效
 * ------------------------------------------------------------
 * variant:
 *  - particle 粒子聚合：数百颗粒子从四周汇聚成 logo
 *  - blinds   百叶切片：logo 拆成 12 条横切片，自中心向外拼合
 *  - light    光绘描边：发光粒子沿轮廓点亮，再由蓝光填充成形
 * 配色固定蓝色 #3b82f6，不随平台主题变化；canvas 采样用内嵌 data URI，
 * 避免 file:// 下画布被污染导致 getImageData 失败。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { LOGO_MARK_DATA_URI } from '../assets/logo-mark-inline'

type BootVariant = 'particle' | 'blinds' | 'light'

const DEFAULT_DURATION: Record<BootVariant, number> = {
  particle: 3400,
  blinds: 2800,
  light: 3400
}

const props = withDefaults(
  defineProps<{
    variant?: BootVariant
    /** 总时长 (ms)；不传则按方案使用各自的默认时长 */
    durationMs?: number
  }>(),
  { variant: 'particle', durationMs: 0 }
)

const emit = defineEmits<{
  complete: []
}>()

const duration = computed(() =>
  props.durationMs > 0 ? props.durationMs : DEFAULT_DURATION[props.variant]
)

const visible = ref(true)
const reducedMotion =
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

const rootStyle = computed<Record<string, string>>(() => ({
  '--boot-dur': `${duration.value}ms`,
  '--boot-mark': `url("${LOGO_MARK_DATA_URI}")`
}))

/* ---------------- 百叶切片 ---------------- */
const SLICE_COUNT = 12
const BLINDS_SIZE = 112
const slices = Array.from({ length: SLICE_COUNT }, (_, index) => {
  const height = BLINDS_SIZE / SLICE_COUNT
  return {
    height,
    offset: -index * height,
    delay: 0.02 + Math.abs(index - (SLICE_COUNT - 1) / 2) * 0.055
  }
})

/* ---------------- logo 资源 ---------------- */
const logoImage = new Image()
let logoReady = false
const logoQueue: Array<() => void> = []
logoImage.onload = () => {
  logoReady = true
  logoQueue.splice(0).forEach((fn) => fn())
}
logoImage.src = LOGO_MARK_DATA_URI

function whenLogo(fn: () => void) {
  if (logoReady) fn()
  else logoQueue.push(fn)
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/**
 * 采样 logo 透明度，返回以图形中心为原点的点集
 * @param maxW 采样宽度
 * @param step 步长
 * @param edgeOnly 只取轮廓点
 */
function sampleGlyph(maxW: number, step: number, edgeOnly: boolean) {
  const w = maxW
  const h = Math.max(1, Math.round((w * logoImage.naturalHeight) / logoImage.naturalWidth))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return { points: [] as Array<{ x: number; y: number }>, w, h }
  ctx.drawImage(logoImage, 0, 0, w, h)
  const data = ctx.getImageData(0, 0, w, h).data
  const alpha = (x: number, y: number) =>
    x < 0 || y < 0 || x >= w || y >= h ? 0 : data[(y * w + x) * 4 + 3]

  const points: Array<{ x: number; y: number }> = []
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      if (alpha(x, y) <= 140) continue
      if (edgeOnly) {
        const isEdge =
          alpha(x + 3, y) < 80 ||
          alpha(x - 3, y) < 80 ||
          alpha(x, y + 3) < 80 ||
          alpha(x, y - 3) < 80
        if (!isEdge) continue
      }
      points.push({ x: x - w / 2, y: y - h / 2 })
    }
  }
  return { points, w, h }
}

let tintedCanvas: HTMLCanvasElement | null = null
function getTinted() {
  if (tintedCanvas) return tintedCanvas
  const w = 360
  const h = Math.round((w * logoImage.naturalHeight) / logoImage.naturalWidth)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.drawImage(logoImage, 0, 0, w, h)
    ctx.globalCompositeOperation = 'source-in'
    ctx.fillStyle = '#3b82f6'
    ctx.fillRect(0, 0, w, h)
  }
  tintedCanvas = canvas
  return canvas
}

/* ---------------- 01 粒子聚合 ---------------- */
interface SceneController {
  start: () => void
  dispose: () => void
}

function createParticleScene(canvas: HTMLCanvasElement): SceneController {
  const context = canvas.getContext('2d')
  if (!context) return { start: () => {}, dispose: () => {} }
  const ctx: CanvasRenderingContext2D = context

  let raf = 0
  let startedAt = 0
  let width = 0
  let height = 0
  let parts: Array<{
    tx: number
    ty: number
    sx: number
    sy: number
    d: number
    s: number
    ph: number
  }> = []

  function fit() {
    const rect = canvas.getBoundingClientRect()
    width = Math.max(1, rect.width)
    height = Math.max(1, rect.height)
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  }

  function build() {
    const sampled = sampleGlyph(150, 2, false)
    let points = sampled.points
    if (points.length > 900) points = points.filter((_, index) => index % 2 === 0)
    const targetW = Math.min(width * 0.3, height * 0.34, 132)
    const k = targetW / sampled.w
    const cx = width / 2
    const cy = height * 0.44
    parts = points.map((point) => {
      const angle = Math.random() * Math.PI * 2
      const dist = width * 0.32 + Math.random() * width * 0.4
      return {
        tx: cx + point.x * k,
        ty: cy + point.y * k,
        sx: cx + Math.cos(angle) * dist,
        sy: cy + Math.sin(angle) * dist,
        d: Math.random() * 0.4,
        s: 1.1 + Math.random() * 1.3,
        ph: Math.random() * Math.PI * 2
      }
    })
  }

  function step(now: number) {
    if (!startedAt) startedAt = now
    const t = (now - startedAt) / 1000
    ctx.clearRect(0, 0, width, height)

    if (t > 1.1) {
      const alpha = Math.min(1, (t - 1.1) / 0.9) * 0.16
      const cx = width / 2
      const cy = height * 0.44
      const gradient = ctx.createRadialGradient(cx, cy, 4, cx, cy, Math.max(width, height) * 0.34)
      gradient.addColorStop(0, `rgba(59,130,246,${alpha})`)
      gradient.addColorStop(1, 'rgba(59,130,246,0)')
      ctx.fillStyle = gradient
      ctx.fillRect(0, 0, width, height)
    }

    for (const p of parts) {
      const local = clamp((t - p.d) / 1.5, 0, 1)
      const eased = 1 - Math.pow(1 - local, 3)
      let x = p.sx + (p.tx - p.sx) * eased
      let y = p.sy + (p.ty - p.sy) * eased
      if (local >= 1) {
        x = p.tx + Math.cos(p.ph + t * 2.4) * 0.55
        y = p.ty + Math.sin(p.ph + t * 2.4) * 0.55
      }
      ctx.fillStyle = `rgba(59,130,246,${(0.18 + 0.82 * eased).toFixed(3)})`
      const size = p.s * (0.55 + 0.45 * eased)
      ctx.fillRect(x - size / 2, y - size / 2, size, size)
    }

    if (t < 4.6) raf = requestAnimationFrame(step)
  }

  return {
    start() {
      fit()
      build()
      raf = requestAnimationFrame(step)
    },
    dispose() {
      cancelAnimationFrame(raf)
    }
  }
}

/* ---------------- 03 光绘描边 ---------------- */
function createLightScene(canvas: HTMLCanvasElement): SceneController {
  const context = canvas.getContext('2d')
  if (!context) return { start: () => {}, dispose: () => {} }
  const ctx: CanvasRenderingContext2D = context

  let raf = 0
  let startedAt = 0
  let width = 0
  let height = 0
  let dots: Array<{ x: number; y: number; t: number }> = []
  let geometry = { targetW: 0, targetH: 0, cx: 0, cy: 0 }
  let sprite: HTMLCanvasElement | null = null

  function fit() {
    const rect = canvas.getBoundingClientRect()
    width = Math.max(1, rect.width)
    height = Math.max(1, rect.height)
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  }

  function buildSprite() {
    const size = 36
    const canvasSprite = document.createElement('canvas')
    canvasSprite.width = size
    canvasSprite.height = size
    const spriteCtx = canvasSprite.getContext('2d')
    if (spriteCtx) {
      const gradient = spriteCtx.createRadialGradient(18, 18, 0, 18, 18, 18)
      gradient.addColorStop(0, 'rgba(255,255,255,0.95)')
      gradient.addColorStop(0.22, 'rgba(191,219,254,0.9)')
      gradient.addColorStop(0.55, 'rgba(59,130,246,0.45)')
      gradient.addColorStop(1, 'rgba(59,130,246,0)')
      spriteCtx.fillStyle = gradient
      spriteCtx.fillRect(0, 0, size, size)
    }
    sprite = canvasSprite
  }

  function build() {
    const sampled = sampleGlyph(170, 2, true)
    const targetW = Math.min(width * 0.34, height * 0.4, 150)
    const k = targetW / sampled.w
    const cx = width / 2
    const cy = height * 0.44
    geometry = { targetW, targetH: targetW * (sampled.h / sampled.w), cx, cy }

    const points = sampled.points.map((point) => ({
      x: cx + point.x * k,
      y: cy + point.y * k,
      key: (point.y + sampled.h / 2) * 1.6 + (point.x + sampled.w / 2) * 0.55,
      lag: Math.random() * 0.18
    }))
    points.sort((a, b) => a.key - b.key)
    const total = points.length || 1
    dots = points.map((dot, index) => ({
      x: dot.x,
      y: dot.y,
      t: 0.18 + (index / total) * 1.05 + dot.lag
    }))
  }

  function step(now: number) {
    if (!startedAt) startedAt = now
    const t = (now - startedAt) / 1000
    ctx.clearRect(0, 0, width, height)

    if (t > 1.2) {
      const alpha = clamp((t - 1.2) / 0.8, 0, 1) * 0.14
      const gradient = ctx.createRadialGradient(
        geometry.cx,
        geometry.cy,
        4,
        geometry.cx,
        geometry.cy,
        Math.max(width, height) * 0.32
      )
      gradient.addColorStop(0, `rgba(59,130,246,${alpha})`)
      gradient.addColorStop(1, 'rgba(59,130,246,0)')
      ctx.fillStyle = gradient
      ctx.fillRect(0, 0, width, height)
    }

    const dotFade = 1 - clamp((t - 1.9) / 0.7, 0, 1)
    if (dotFade > 0 && sprite) {
      for (const dot of dots) {
        if (t < dot.t) continue
        const alpha = clamp((t - dot.t) / 0.18, 0, 1) * dotFade * 0.85
        if (alpha <= 0) continue
        ctx.globalAlpha = alpha
        const size = 7 + 4 * (1 - clamp((t - dot.t) / 0.6, 0, 1))
        ctx.drawImage(sprite, dot.x - size / 2, dot.y - size / 2, size, size)
      }
      ctx.globalAlpha = 1
    }

    if (t > 1.3) {
      ctx.globalAlpha = clamp((t - 1.3) / 0.8, 0, 1) * 0.95
      ctx.drawImage(
        getTinted(),
        geometry.cx - geometry.targetW / 2,
        geometry.cy - geometry.targetH / 2,
        geometry.targetW,
        geometry.targetH
      )
      ctx.globalAlpha = 1
    }

    if (t < 4.6) raf = requestAnimationFrame(step)
  }

  return {
    start() {
      fit()
      if (!sprite) buildSprite()
      build()
      raf = requestAnimationFrame(step)
    },
    dispose() {
      cancelAnimationFrame(raf)
    }
  }
}

/* ---------------- 生命周期 ---------------- */
const canvasEl = ref<HTMLCanvasElement | null>(null)
let controller: SceneController | null = null
let exitTimer: ReturnType<typeof setTimeout> | undefined
let destroyed = false

onMounted(() => {
  exitTimer = setTimeout(() => {
    visible.value = false
    emit('complete')
  }, duration.value)

  if (reducedMotion || props.variant === 'blinds') return
  const canvas = canvasEl.value
  if (!canvas) return
  whenLogo(() => {
    if (destroyed) return
    controller =
      props.variant === 'light' ? createLightScene(canvas) : createParticleScene(canvas)
    controller.start()
  })
})

onBeforeUnmount(() => {
  destroyed = true
  if (exitTimer) clearTimeout(exitTimer)
  controller?.dispose()
})
</script>

<style scoped>
.boot-splash {
  --boot-dur: 3400ms;
  /* 开屏配色固定，不随平台主题变化 */
  --accent: #3b82f6;
  --fg: #2b2738;
  --bg: #fbf9ff;
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: grid;
  place-items: center;
  overflow: hidden;
  background:
    radial-gradient(
      46% 34% at 50% 46%,
      color-mix(in srgb, var(--accent) 6%, transparent) 0%,
      transparent 72%
    ),
    var(--bg);
  cursor: default;
  user-select: none;
  animation: bootExit var(--boot-dur) cubic-bezier(0.4, 0, 0.2, 1) both;
}

.boot-scene {
  will-change: transform, opacity;
}

.boot-scene--blinds {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 20px;
}

.boot-scene--canvas {
  position: relative;
  width: min(520px, 80vw);
  height: min(400px, 60vh);
}

.boot-canvas {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
}

/* ---- 品牌字标 ---- */
.boot-word {
  font-family: var(--font-mono, 'JetBrains Mono', monospace);
  font-size: 14px;
  font-weight: 500;
  letter-spacing: 0.24em;
  text-indent: 0.12em;
  text-transform: uppercase;
  line-height: 1;
  color: var(--fg);
  white-space: nowrap;
}

.boot-word--overlay {
  position: absolute;
  left: 0;
  right: 0;
  top: 66%;
  text-align: center;
  animation: fadeUp 0.9s both;
}

.boot-splash--particle .boot-word--overlay {
  animation-delay: 1.85s;
}

.boot-splash--light .boot-word--overlay {
  animation-delay: 1.45s;
}

.boot-scene--blinds .boot-word {
  animation: fadeUp 0.7s 0.5s both;
}

/* ---- 02 百叶切片 ---- */
.boot-blinds {
  position: relative;
  width: 112px;
  height: 112px;
  perspective: 720px;
}

.boot-slice {
  position: relative;
  display: block;
  width: 112px;
  overflow: hidden;
  backface-visibility: hidden;
  animation: sliceIn 0.8s cubic-bezier(0.16, 1, 0.3, 1) both;
  animation-delay: var(--d);
}

.boot-slice:nth-child(odd) {
  --tx: -86px;
  --ry: 42deg;
}

.boot-slice:nth-child(even) {
  --tx: 86px;
  --ry: -42deg;
}

.boot-slice-mark {
  position: absolute;
  left: 0;
  display: block;
  width: 112px;
  height: 112px;
  background-color: var(--fg);
  -webkit-mask-image: var(--boot-mark);
  mask-image: var(--boot-mark);
  -webkit-mask-position: center;
  mask-position: center;
  -webkit-mask-size: contain;
  mask-size: contain;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
}

/* ---- 减少动效：静态展示 ---- */
.boot-static {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 20px;
}

.boot-static-mark {
  width: 112px;
  height: 112px;
  background-color: var(--fg);
  -webkit-mask-image: var(--boot-mark);
  mask-image: var(--boot-mark);
  -webkit-mask-position: center;
  mask-position: center;
  -webkit-mask-size: contain;
  mask-size: contain;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
}

/* ========== 关键帧 ========== */
@keyframes fadeUp {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@keyframes sliceIn {
  from {
    opacity: 0;
    transform: translateX(var(--tx)) rotateY(var(--ry));
    filter: blur(5px);
  }
  to {
    opacity: 1;
    transform: none;
    filter: blur(0);
  }
}

@keyframes bootExit {
  0%,
  86% {
    opacity: 1;
  }
  100% {
    opacity: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .boot-splash,
  .boot-word,
  .boot-slice {
    animation: none;
  }
}
</style>
