<template>
  <section class="comments-sheet" role="dialog" aria-label="歌曲评论">
    <header class="comments-head">
      <!-- 关闭时面板向右收回窗口边缘，箭头也指向右侧 -->
      <button class="comments-back" aria-label="收起评论" @click="emit('close')"><ChevronRight :size="18" /></button>
      <strong class="comments-title">评论<span class="comments-count mono">（{{ total || comments.length }}）</span></strong>
      <span class="comments-head-side" aria-hidden="true"></span>
    </header>

    <div class="comments-list">
      <div v-if="loading" class="comments-skeleton" aria-hidden="true">
        <div v-for="row in 3" :key="row" class="sk-row">
          <span class="sk-avatar"></span>
          <div class="sk-main">
            <span class="sk-line sk-name"></span>
            <span class="sk-line"></span>
            <span class="sk-line"></span>
            <span class="sk-line sk-short"></span>
          </div>
        </div>
      </div>
      <p v-else-if="error" class="comments-hint error">{{ error }}</p>
      <p v-else-if="!comments.length" class="comments-hint">这首歌还没有评论</p>
      <template v-else>
        <article v-for="comment in displayComments" :key="comment.id" class="comment-item">
          <img v-if="comment.avatar" class="comment-avatar" :src="comment.avatar" alt="" loading="lazy" />
          <span v-else class="comment-avatar placeholder"><Music2 :size="16" /></span>
          <div class="comment-main">
            <span class="comment-name">{{ comment.nickname || '匿名用户' }}</span>
            <p class="comment-text">{{ textOpen[comment.id] ? comment.content : previewContent(comment.content) }}</p>
            <button v-if="isLong(comment.content)" class="text-toggle" @click="textOpen[comment.id] = !textOpen[comment.id]">
              {{ textOpen[comment.id] ? '收起' : '展开' }}
            </button>
            <div class="comment-foot">
              <span>{{ formatCommentTime(comment.time) }}</span>
              <span v-if="comment.location">· {{ comment.location }}</span>
              <button class="comment-reply-label" @click="notifyClosed">回复</button>
              <button class="comment-like" @click="notifyLike"><ThumbsUp :size="13" />{{ formatCount(comment.likedCount) }}</button>
            </div>

            <template v-if="platform === 'netease' && comment.replyCount > 0">
              <div v-if="expanded[comment.id]" class="reply-list">
                <div v-for="reply in replies[comment.id]" :key="reply.id" class="reply-item">
                  <img v-if="reply.avatar" class="reply-avatar" :src="reply.avatar" alt="" loading="lazy" />
                  <span v-else class="reply-avatar placeholder"><Music2 :size="11" /></span>
                  <div class="reply-main">
                    <span class="comment-name">{{ reply.nickname || '匿名用户' }}</span>
                    <p class="comment-text">{{ reply.content }}</p>
                    <div class="comment-foot">
                      <span>{{ formatCommentTime(reply.time) }}</span>
                      <button class="comment-like" @click="notifyLike"><ThumbsUp :size="12" />{{ formatCount(reply.likedCount) }}</button>
                    </div>
                  </div>
                </div>
                <button
                  v-if="replyHasMore[comment.id] && !replyLoading[comment.id]"
                  class="reply-more"
                  @click="fetchReplies(comment.id)"
                >加载更多回复</button>
                <p v-if="replyLoading[comment.id]" class="reply-hint">正在加载回复…</p>
                <p v-else-if="!replies[comment.id]?.length" class="reply-hint">暂无更多回复</p>
              </div>
              <!-- 收起放在回复列表下面，展开时按钮跟随到最底部 -->
              <button class="reply-toggle" @click="toggleReplies(comment.id)">
                <i class="reply-line" aria-hidden="true"></i>
                {{ expanded[comment.id] ? '收起回复' : `展开 ${comment.replyCount} 条回复` }}
                <ChevronDown :size="12" class="reply-chevron" :class="{ open: expanded[comment.id] }" />
              </button>
            </template>
          </div>
        </article>
        <button v-if="hasMore" class="comments-more" :disabled="loadingMore" @click="loadMore">
          {{ loadingMore ? '正在加载…' : '加载更多评论' }}
        </button>
      </template>
    </div>

    <footer class="comments-compose">
      <input
        v-model="draft"
        class="comments-input"
        type="text"
        maxlength="140"
        placeholder="留下你的故事"
        aria-label="评论内容"
        @keydown.enter.prevent="send"
      />
      <button class="comments-send" :disabled="!draft.trim()" @click="send">发送</button>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ChevronDown, ChevronRight, Music2, ThumbsUp } from '@lucide/vue'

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

const props = defineProps<{
  platform: 'netease' | 'soda' | 'qq'
  songId: string
  // QQ 评论接口只认数字歌曲 id，songId 是 songmid
  qqSongId?: number
  // 从封面评论卡片点进来时，直接展开这条评论的回复
  initialComment?: TrackComment | null
}>()

const emit = defineEmits<{
  close: []
  notify: [message: string]
}>()

const comments = ref<TrackComment[]>([])
const total = ref(0)
const loading = ref(true)
const error = ref('')
const draft = ref('')
const offset = ref(0)
// 汽水评论用 cursor 翻页，网易云用 offset
const cursor = ref('')
const hasMore = ref(false)
const loadingMore = ref(false)
const expanded = reactive<Record<string, boolean>>({})
const replies = reactive<Record<string, TrackComment[]>>({})
const replyLoading = reactive<Record<string, boolean>>({})
const replyCursor = reactive<Record<string, number>>({})
const replyHasMore = reactive<Record<string, boolean>>({})
// 每次展开只取 10 条，需要更多时再点「加载更多回复」
const REPLY_PAGE_SIZE = 10
// 评论一律按点赞数从高到低排列
const displayComments = computed(() => comments.value.slice().sort((a, b) => b.likedCount - a.likedCount))

// 每条评论最多显示 113 个字，超出用省略号收尾
const COMMENT_PREVIEW_CHARS = 113
const textOpen = reactive<Record<string, boolean>>({})

function isLong(text: string) {
  return String(text || '').length > COMMENT_PREVIEW_CHARS
}

function previewContent(text: string) {
  const value = String(text || '')
  return isLong(value) ? `${value.slice(0, COMMENT_PREVIEW_CHARS)}…` : value
}

function formatCount(value: number) {
  if (value >= 10000) return `${(value / 10000).toFixed(1).replace(/\.0$/, '')}w`
  return String(value)
}

// 与汽水评论区一致的日期样式：10-21
function formatCommentTime(ms: number) {
  if (!ms) return ''
  const date = new Date(ms)
  return `${date.getMonth() + 1}-${date.getDate()}`
}

function notifyClosed() {
  emit('notify', '在线评论功能暂未开放，敬请期待')
}

function notifyLike() {
  emit('notify', '点赞功能暂未开放，敬请期待')
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const result = props.platform === 'soda'
      ? await window.api.sodaComments(props.songId, '0', 20)
      : props.platform === 'qq'
        ? await window.api.qqComments(String(props.qqSongId || props.songId), 0, 50)
        : await window.api.neteaseComments(props.songId, 0, 50)
    if (!result?.success) throw new Error(result?.error || '评论加载失败')
    const data = result.data || {}
    const list: TrackComment[] = Array.isArray(data.comments) ? [...data.comments] : []
    // 热评单独放在 data.hot 里：合并进来并按点赞排序，才能看到所有高赞评论
    const merged: TrackComment[] = []
    const seen = new Set<string>()
    for (const item of [...(Array.isArray(data.hot) ? data.hot : []), ...list]) {
      if (!item.id || seen.has(item.id)) continue
      seen.add(item.id)
      merged.push(item)
    }
    list.splice(0, list.length, ...merged)
    // 从封面评论点进来时，热评可能不在普通列表里；在的话也要用它的回复数覆盖列表里的空值
    const initial = props.initialComment
    if (initial) {
      const index = list.findIndex(item => item.id === initial.id)
      if (index >= 0) list[index] = { ...list[index], replyCount: initial.replyCount || list[index].replyCount }
      else list.unshift(initial)
    }
    comments.value = list
    total.value = Number(data.total) || 0
    offset.value = Array.isArray(data.comments) ? data.comments.length : 0
    cursor.value = String(data.cursor || '')
    hasMore.value = Boolean(data.hasMore)
    const target = initial ? list.find(item => item.id === initial.id) : null
    if (target && props.platform === 'netease' && target.replyCount > 0) void toggleReplies(target.id)
  } catch (cause: any) {
    error.value = String(cause?.message || '评论加载失败')
  } finally {
    loading.value = false
  }
}

// 两个平台都能继续翻页，按接口返回正常展示全部评论
async function loadMore() {
  if (loadingMore.value || !hasMore.value) return
  loadingMore.value = true
  try {
    const result = props.platform === 'soda'
      ? await window.api.sodaComments(props.songId, cursor.value, 20)
      : props.platform === 'qq'
        ? await window.api.qqComments(String(props.qqSongId || props.songId), offset.value, 50)
        : await window.api.neteaseComments(props.songId, offset.value, 50)
    if (!result?.success) return
    const data = result.data || {}
    const incoming: TrackComment[] = Array.isArray(data.comments) ? data.comments : []
    const seen = new Set(comments.value.map(item => item.id))
    for (const item of incoming) {
      if (seen.has(item.id)) continue
      comments.value.push(item)
      seen.add(item.id)
    }
    if (props.platform === 'soda') cursor.value = String(data.cursor || '')
    else offset.value += incoming.length
    hasMore.value = Boolean(data.hasMore)
  } finally {
    loadingMore.value = false
  }
}

async function toggleReplies(commentId: string) {
  if (expanded[commentId]) {
    expanded[commentId] = false
    return
  }
  expanded[commentId] = true
  if (replies[commentId]?.length || replyLoading[commentId]) return
  await fetchReplies(commentId, true)
}

// 楼层接口按 time 游标分页：每次取 10 条，最后一条回复的时间就是下一页游标
async function fetchReplies(commentId: string, reset = false) {
  if (replyLoading[commentId]) return
  replyLoading[commentId] = true
  const cursor = reset ? 0 : replyCursor[commentId] || 0
  try {
    const result = await window.api.neteaseCommentReplies(props.songId, commentId, REPLY_PAGE_SIZE, cursor)
    if (!result?.success) return
    const batch: TrackComment[] = result.data?.replies || []
    if (reset) {
      replies[commentId] = batch
    } else {
      const seen = new Set((replies[commentId] || []).map((item) => item.id))
      replies[commentId] = [...(replies[commentId] || []), ...batch.filter((item) => !seen.has(item.id))]
    }
    replyCursor[commentId] = Number(batch[batch.length - 1]?.time) || cursor
    replyHasMore[commentId] = Boolean(result.data?.hasMore) && batch.length > 0
  } catch {
    // 中途失败时保留已经加载的回复
  } finally {
    replyLoading[commentId] = false
  }
}

// 两个平台暂时都不开放线上发评论：发送后只给出提示并清空输入
function send() {
  const content = draft.value.trim()
  if (!content) return
  draft.value = ''
  notifyClosed()
}

onMounted(() => {
  void load()
})
</script>

<style scoped>
/* 评论页铺满窗口右侧整块区域：普通白底，不做模糊/半透明 */
.comments-sheet {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 50;
  width: 46vw;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  /* 不画硬分界线：左侧更透、向右逐渐变实，让面板融进歌词页的封面底色 */
  background: linear-gradient(
    90deg,
    rgba(255, 255, 255, 0.18) 0,
    rgba(255, 255, 255, 0.38) 56px,
    rgba(255, 255, 255, 0.55) 150px,
    rgba(255, 255, 255, 0.55) 100%
  );
  backdrop-filter: blur(30px) saturate(1.25);
  -webkit-backdrop-filter: blur(30px) saturate(1.25);
  color: var(--text-primary);
}
.comments-head {
  flex: none;
  display: grid;
  grid-template-columns: 44px 1fr 44px;
  align-items: center;
  padding: 14px 8px 10px;
  -webkit-app-region: drag;
}
.comments-back {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  margin-left: 8px;
  border-radius: 50%;
  color: #191722;
  -webkit-app-region: no-drag;
  transition:
    color var(--t-fast),
    background var(--t-fast),
    transform 0.26s cubic-bezier(0.3, 1.4, 0.5, 1);
}
/* 收起箭头朝右：悬停时整体向右靠、箭头再往右探，示意面板会缩回右边缘 */
.comments-back :deep(svg) {
  transition: transform 0.26s cubic-bezier(0.3, 1.4, 0.5, 1);
}
.comments-back:hover {
  color: #000;
  background: rgba(70, 55, 110, 0.06);
  transform: translateX(2px);
}
.comments-back:hover :deep(svg) { transform: translateX(2px) scale(1.08); }
.comments-back:active { transform: scale(0.9); }
.comments-back:active :deep(svg) { transform: translateX(4px) scale(0.96); }
.comments-title { color: var(--text-primary); font-size: 15px; font-weight: 600; letter-spacing: 0.02em; text-align: center; }
.comments-count { color: var(--text-muted); font-size: 12px; font-weight: 400; }
.comments-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  width: 100%;
  /* 底部留出悬浮输入框的高度，最后一条评论不会被挡住 */
  padding: 6px 18px 96px;
  /* 内容仍然可以滚动，但不显示右侧滚动条 */
  scrollbar-width: none;
  -ms-overflow-style: none;
}
.comments-list::-webkit-scrollbar { display: none; }
.comments-hint { padding: 44px 0; color: var(--text-ghost); font-size: 13.5px; text-align: center; }
.comments-hint.error { color: var(--rose); }
/* 评论页骨架：打开就有一个静态轮廓，数据到了再淡入内容 */
.comments-skeleton { padding: 8px 0; }
.sk-row { display: flex; gap: 10px; padding: 13px 0; }
.sk-avatar { flex: none; width: 36px; height: 36px; border-radius: 50%; }
.sk-main { flex: 1; display: flex; flex-direction: column; gap: 9px; padding-top: 2px; }
.sk-line { height: 12px; border-radius: 7px; }
.sk-main .sk-line.sk-name { width: 32%; height: 13px; }
.sk-main .sk-line:nth-of-type(2) { width: 96%; }
.sk-main .sk-line:nth-of-type(3) { width: 84%; }
.sk-main .sk-line.sk-short { width: 46%; }
.sk-avatar, .sk-line {
  background: rgba(70, 55, 110, 0.1);
  animation: sk-pulse 1.3s ease-in-out infinite;
}
@keyframes sk-pulse {
  0%, 100% { opacity: 0.5; }
  50% { opacity: 1; }
}
.comment-item { display: flex; gap: 10px; padding: 13px 0; }
.comment-avatar {
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  object-fit: cover;
  background: rgba(70, 55, 110, 0.08);
}
.reply-avatar {
  flex: none;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  object-fit: cover;
  background: rgba(70, 55, 110, 0.08);
}
.comment-avatar.placeholder, .reply-avatar.placeholder {
  display: grid;
  place-items: center;
  color: var(--text-ghost);
}
.comment-main { flex: 1; min-width: 0; }
.text-toggle {
  margin-top: 4px;
  color: var(--text-muted);
  font-size: 12px;
  transition: color var(--t-fast);
}
.text-toggle:hover { color: var(--text-primary); }
.comment-name { display: block; color: var(--text-secondary); font-size: 14px; font-weight: 500; }
.comment-text {
  margin-top: 5px;
  color: var(--text-primary);
  font-size: 14.5px;
  line-height: 1.66;
  white-space: pre-wrap;
  word-break: break-word;
}
.comment-foot {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-top: 8px;
  color: var(--text-ghost);
  font-size: 11.5px;
}
.comment-reply-label {
  padding: 0 2px;
  color: var(--text-muted);
  font-size: 11.5px;
  transition: color var(--t-fast);
}
.comment-reply-label:hover { color: var(--text-primary); }
.comment-like {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--text-muted);
  font-size: 11.5px;
  font-family: var(--font-mono);
  transition: color var(--t-fast);
}
.comment-like:hover { color: var(--text-primary); }
/* 「—— 展开 x 条回复」与汽水评论区同一形态 */
.reply-toggle {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  margin-top: 10px;
  color: #4d86dd;
  font-size: 12px;
  transition: color var(--t-fast);
}
.reply-toggle:hover { color: #3f74cf; }
.reply-line { width: 16px; height: 1px; background: rgba(96, 150, 240, 0.5); }
.reply-chevron { transition: transform 0.18s ease; }
.reply-chevron.open { transform: rotate(180deg); }
.reply-list { display: flex; flex-direction: column; gap: 12px; margin-top: 10px; }
.reply-item { display: flex; gap: 8px; }
.reply-main { flex: 1; min-width: 0; }
.reply-main .comment-text { font-size: 13px; margin-top: 3px; }
.reply-main .comment-foot { margin-top: 5px; }
.reply-hint { color: var(--text-ghost); font-size: 12px; }
.reply-more {
  align-self: flex-start;
  padding: 4px 12px;
  border-radius: 999px;
  background: rgba(96, 150, 240, 0.12);
  color: #4d86dd;
  font-size: 12.5px;
  transition: background var(--t-fast), color var(--t-fast);
}
.reply-more:hover { background: rgba(96, 150, 240, 0.2); color: #3f74cf; }
.comments-more {
  display: block;
  width: 100%;
  margin: 6px 0;
  padding: 9px 0;
  border-radius: 999px;
  background: rgba(96, 150, 240, 0.12);
  color: #4d86dd;
  font-size: 12.5px;
  transition: background var(--t-fast), color var(--t-fast);
}
.comments-more:hover { background: rgba(96, 150, 240, 0.2); color: #3f74cf; }
.comments-more:disabled { opacity: 0.5; }
/* 输入框与发送按钮整体做成悬浮胶囊，浮在评论列表之上 */
.comments-compose {
  position: absolute;
  left: 18px;
  right: 18px;
  bottom: 16px;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px;
  border: 1px solid rgba(70, 55, 110, 0.08);
  border-radius: 999px;
  background: #fff;
  box-shadow:
    0 14px 34px rgba(70, 55, 110, 0.16),
    0 2px 8px rgba(70, 55, 110, 0.08);
}
.comments-input {
  flex: 1;
  height: 38px;
  padding: 0 16px;
  border-radius: 999px;
  background: rgba(70, 55, 110, 0.05);
  color: var(--text-primary);
  font-size: 13.5px;
  transition: background var(--t-fast);
}
.comments-input::placeholder { color: var(--text-ghost); }
.comments-input:focus { outline: none; background: rgba(70, 55, 110, 0.08); }
.comments-send {
  flex: none;
  height: 38px;
  padding: 0 20px;
  border-radius: 999px;
  background: linear-gradient(160deg, var(--play-accent), var(--play-accent-deep));
  color: #fff;
  font-size: 13px;
  letter-spacing: 0.06em;
  box-shadow: 0 8px 20px rgba(70, 55, 110, 0.16), 0 0 16px var(--play-glow);
  transition: background var(--t-fast), color var(--t-fast), box-shadow var(--t-fast), transform var(--t-fast);
}
/* 未输入内容时用玫红底色白字，不发光 */
.comments-send:disabled {
  background: var(--play-accent);
  color: #fff;
  box-shadow: none;
}
.comments-send:not(:disabled):hover { transform: translateY(-1px); }
</style>
