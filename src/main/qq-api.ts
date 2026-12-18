import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync, unlinkSync, renameSync, copyFileSync } from 'fs'
import { join } from 'path'
import { createServer } from 'net'

type QqApiModule = {
  server: import('http').Server | null
  configureAuthSessionRepository: (repository: { kind: string; load: () => unknown; save: (sessions: readonly any[]) => void }) => void
}

let api: QqApiModule | null = null
let baseUrl = ''
let sessionCookie = ''
// 登录状态可能落在多个目录：数据目录与 userData 根目录。只要一处写成功、一处能读回，
// 就不会因为可写目录变化而像是被退出登录。
const COOKIE_FILE = 'qq-cookie.bin'
const AUTH_FILE = 'qq-auth.bin'
let sessionRoots: string[] = []
let readyPromise: Promise<void> | null = null
let pendingLogin = false
let pendingQrImage = ''

function resolveSessionRoots(dataDir: string) {
  // 只写数据目录与 userData，开发模式下不再落到仓库根目录
  const roots = new Set<string>([dataDir, app.getPath('userData')])
  sessionRoots = [...roots].filter(root => {
    try { mkdirSync(root, { recursive: true }); return true } catch { return false }
  })
  if (!sessionRoots.length) sessionRoots = [dataDir]
}

function writeSessionFile(name: string, value: string) {
  if (!safeStorage.isEncryptionAvailable()) {
    console.warn('[QQ音乐] 系统安全存储不可用，登录状态无法持久化')
    return
  }
  const encrypted = safeStorage.encryptString(value)
  let saved = false
  for (const root of sessionRoots) {
    try {
      const file = join(root, name)
      const temp = `${file}.tmp`
      writeFileSync(temp, encrypted)
      renameSync(temp, file)
      saved = true
    }
    catch (error) { console.warn(`[QQ音乐] 写入 ${name} 失败:`, error) }
  }
  if (!saved) throw new Error('QQ 音乐登录凭据无法保存，请检查目录权限或安全软件设置')
}

function readSessionFile(name: string) {
  if (!safeStorage.isEncryptionAvailable()) return ''
  // 多目录都有文件时取最新的那份，避免读到上一次登录的旧凭据。
  const candidates = sessionRoots
    .map(root => join(root, name))
    .filter(existsSync)
    .map(file => {
      try { return { file, mtime: statSync(file).mtimeMs } } catch { return { file, mtime: 0 } }
    })
    .sort((a, b) => b.mtime - a.mtime)
  for (const { file } of candidates) {
    try {
      const value = safeStorage.decryptString(readFileSync(file))
      if (value) return value
    } catch { /* 这个目录的文件坏了，换下一个继续试 */ }
  }
  return ''
}

function removeSessionFile(name: string) {
  for (const root of sessionRoots) {
    try { unlinkSync(join(root, name)) } catch { /* 文件不存在或删不掉都不影响流程 */ }
  }
}

function clearSessionFiles() {
  removeSessionFile(COOKIE_FILE)
  removeSessionFile(AUTH_FILE)
}

function saveCookie() {
  if (!sessionCookie) return
  writeSessionFile(COOKIE_FILE, sessionCookie)
}

async function findAvailablePort() {
  const probe = createServer()
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => { probe.removeListener('error', reject); resolve() })
  })
  const address = probe.address()
  if (!address || typeof address === 'string') throw new Error('无法分配 QQ 音乐接口端口')
  await new Promise<void>((resolve, reject) => probe.close(error => error ? reject(error) : resolve()))
  return address.port
}

// 旧版本在开发模式下把 QQ 凭据写在仓库根目录，启动时把最新的一份搬进数据目录
function migrateLegacySessionFiles(dataDir: string) {
  const legacyRoot = app.getAppPath()
  for (const name of [COOKIE_FILE, AUTH_FILE]) {
    const legacy = join(legacyRoot, name)
    if (!existsSync(legacy)) continue
    const target = join(dataDir, name)
    try {
      const legacyTime = statSync(legacy).mtimeMs
      const targetTime = existsSync(target) ? statSync(target).mtimeMs : 0
      if (legacyTime > targetTime) copyFileSync(legacy, target)
    } catch (error) {
      console.warn(`[QQ音乐] 迁移旧凭据 ${name} 失败:`, error)
    }
  }
}

async function bootQqApi(dataDir: string) {
  mkdirSync(dataDir, { recursive: true })
  // 第三方库的设备指纹（含会话字段）也收进数据目录，避免生成在仓库根目录 .auth-state
  const deviceStateFile = join(dataDir, 'qq-device.json')
  const legacyDeviceState = join(app.getAppPath(), '.auth-state', 'qq-device.json')
  if (!existsSync(deviceStateFile) && existsSync(legacyDeviceState)) {
    try { copyFileSync(legacyDeviceState, deviceStateFile) } catch (error) { console.warn('[QQ音乐] 迁移设备状态失败:', error) }
  }
  process.env.QQ_AUTH_STATE_PATH = deviceStateFile
  resolveSessionRoots(dataDir)
  migrateLegacySessionFiles(dataDir)
  sessionCookie = readSessionFile(COOKIE_FILE)

  // 第三方 API 的配置校验不接受 0 端口，先挑一个空闲端口再启动。
  process.env.PORT = String(await findAvailablePort())
  process.env.AUTO_OPEN_EXPLORER = 'false'
  const require = (await import('module')).createRequire(import.meta.url)
  api = require('@yakult-green-tea/qq-music-api') as QqApiModule
  api.configureAuthSessionRepository({
    kind: 'electron-safe-storage',
    load: () => {
      const raw = readSessionFile(AUTH_FILE)
      if (!raw) return []
      try {
        const parsed = JSON.parse(raw)
        return Array.isArray(parsed) ? parsed : []
      } catch { return [] }
    },
    save: (sessions) => writeSessionFile(AUTH_FILE, JSON.stringify(sessions))
  })
  const server = api.server
  if (!server) throw new Error('QQ 音乐接口服务未能启动')
  await new Promise<void>((resolve, reject) => {
    if (server.listening) return resolve()
    server.once('error', reject)
    server.once('listening', () => { server.removeListener('error', reject); resolve() })
  })
  // 第三方服务默认监听所有网卡；重绑到回环地址，令本机 API 不对局域网开放。
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(Number(process.env.PORT), '127.0.0.1', () => { server.removeListener('error', reject); resolve() })
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('无法获取 QQ 音乐接口端口')
  baseUrl = `http://127.0.0.1:${address.port}`
  console.info('[QQ音乐] 本地接口服务已启动')
}

export function startQqApi(dataDir: string) {
  if (!readyPromise) {
    readyPromise = bootQqApi(dataDir)
    // 启动失败时允许下次重试，避免一次失败把后续所有请求卡死
    readyPromise.catch(() => { readyPromise = null })
  }
  return readyPromise
}

async function request(path: string, authenticated = true, init?: RequestInit) {
  // 窗口可能比本地接口先就绪：等启动完成再发请求，避免误判为未登录
  if (readyPromise) await readyPromise
  if (!baseUrl) throw new Error('QQ 音乐接口尚未启动')
  const url = new URL(path, baseUrl)
  if (authenticated && sessionCookie) url.searchParams.set('cookie', sessionCookie)
  const response = await fetch(url, init)
  const data: any = await response.json()
  // 按 HTTP 状态判断请求失败：二维码轮询把 800–803 放在 JSON 的 code 字段里，
  // 801「Waiting for QR scan」是正常等待状态，不能当成 HTTP 错误抛出。
  if (!response.ok) {
    const error = new Error(data?.message || data?.error || `QQ 音乐请求失败（HTTP ${response.status}）`) as Error & { status?: number }
    error.status = response.status
    throw error
  }
  return data
}

function mapSong(song: any) {
  const mid = String(song?.mid || song?.songmid || song?.id || '')
  const pmid = String(song?.album?.pmid || song?.album?.mid || song?.albummid || '')
  return {
    songmid: mid,
    qqSongId: Number(song?.id || song?.songId || 0) || undefined,
    name: String(song?.title || song?.name || song?.songname || ''),
    singer: Array.isArray(song?.singer) ? song.singer.map((item: any) => item?.name).filter(Boolean).join(' / ') : String(song?.singer || song?.singername || ''),
    album: String(song?.album?.name || song?.albumname || song?.album_name || ''),
    duration: Number(song?.interval || song?.duration || 0),
    img: pmid ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${pmid}.jpg` : '',
    vip: Number(song?.pay?.pay_play) ? 'vip' : '',
    platform: 'qq'
  }
}

// QQ 的头像与部分封面只给 http 地址，统一升到 https 再交给渲染进程
function qqImageUrl(value: unknown) {
  const url = String(value ?? '').trim()
  if (!url) return ''
  if (url.startsWith('//')) return `https:${url}`
  if (/^http:\/\//i.test(url)) return `https://${url.slice('http://'.length)}`
  return url
}

function firstText(...values: unknown[]) {
  for (const value of values) {
    const text = String(value ?? '').trim()
    if (text) return text
  }
  return ''
}

function mapPlaylist(item: any, kind: 'mine' | 'platform') {
  const tid = firstText(item?.tid, item?.dissid, item?.disstid, item?.id)
  const dirId = firstText(item?.dirId, item?.dirid)
  // Folia 同时保留 tid 与 dirId；收藏的别人的歌单也可能带创建者 dirId，不能只拿 dirId 当歌单 ID。
  const id = tid && dirId
    ? `qqpl:${encodeURIComponent(tid)}:${encodeURIComponent(dirId)}`
    : tid || (dirId ? `dirid:${dirId}` : '')
  const rawName = firstText(item?.dirName, item?.dirname, item?.dissname, item?.diss_name, item?.name, item?.title)
  // QQ 把红心歌单叫「我喜欢」，其余平台都叫「我喜欢的音乐」，统一一下便于各处识别
  const name = kind === 'mine' && /^(我喜欢的(音乐|歌曲)|我喜欢)$/.test(rawName.trim()) ? '我喜欢的音乐' : rawName
  return {
    id,
    name,
    cover: qqImageUrl(firstText(item?.bigpicUrl, item?.picUrl, item?.picurl, item?.coverUrl, item?.cover_url_big, item?.cover_url_medium, item?.logo)),
    count: Number(item?.songNum || item?.songnum || item?.song_cnt || item?.song_count || 0),
    creator: String(item?.nickname || item?.creator?.nick || item?.creator?.name || 'QQ 音乐'),
    kind
  }
}

// 没设自定义封面的自建歌单，接口不给封面字段；QQ 客户端此时显示第一首歌的专辑图。
// 按同样的规则补一次（最多 20 个歌单，并行取），取不到就保留占位封面，不影响资料库加载。
const QQ_PLAYLIST_COVER_LIMIT = 20
async function fillPlaylistCovers(playlists: any[]) {
  let budget = QQ_PLAYLIST_COVER_LIMIT
  await Promise.all(playlists.map(async playlist => {
    if (playlist.cover || budget <= 0) return
    budget -= 1
    const id = String(playlist.id || '')
    const query = playlistQuery(id)
    if (!query) return
    try {
      const detail = await request(`/user/playlist-detail?${query}&limit=1`)
      const first = Array.isArray(detail?.songs) ? detail.songs[0] : null
      const cover = first ? mapSong(first).img : ''
      if (cover) playlist.cover = qqImageUrl(cover)
    } catch {
      // 单个歌单补封面失败就保持占位，不影响其余歌单
    }
  }))
}

export async function searchQq(keyword: string) {
  await requireQqLogin()
  const result = await request(`/search?keyword=${encodeURIComponent(keyword)}&type=song&limit=30`)
  return (Array.isArray(result?.data?.items) ? result.data.items : []).map(mapSong).filter((song: any) => song.songmid && song.name)
}

async function requireQqLogin() {
  if (!sessionCookie) throw new Error('QQ 音乐未登录，请先扫码登录后搜索和播放')
  const result = await request('/login/status')
  const profile = result?.data?.profile
  if (!profile || typeof profile !== 'object' || !Object.keys(profile).length) {
    sessionCookie = ''
    clearSessionFiles()
    throw new Error('QQ 音乐登录已失效，请重新扫码登录后搜索和播放')
  }
}

export async function getQqLibrary() {
  const status = await request('/login/status')
  const profile = status?.data?.profile || {}
  if (!profile || typeof profile !== 'object' || !Object.keys(profile).length) throw new Error('QQ 音乐登录已失效，请重新扫码')
  // 昵称与头像挂在凭据顶层时直接可读；凭据不带这两个字段时真实资料在 info / identify 里
  const info = profile.info && typeof profile.info === 'object' ? profile.info : {}
  const identify = profile.identify && typeof profile.identify === 'object' ? profile.identify : {}
  const accountId = profile.str_musicid || profile.musicid || profile.uin || profile.id || info.str_musicid || info.musicid || info.uin || ''
  // 按 Folia 的调用方式不传 uid：部分 QQ 登录凭据没有可直接使用的 musicid。
  const [raw, soundPower] = await Promise.all([getAllQqPlaylists(), request('/user/sound-power').catch(() => null)])
  const uniquePlaylists = new Map<string, any>()
  for (const item of raw) {
    const playlist = mapPlaylist(item, 'mine')
    if (playlist.id && playlist.name && !uniquePlaylists.has(playlist.id)) uniquePlaylists.set(playlist.id, playlist)
  }
  const playlists = [...uniquePlaylists.values()]
  await fillPlaylistCovers(playlists)
  return {
    profile: {
      name: firstText(
        profile.nickname, profile.nick, profile.name, profile.userName,
        info.nickname, info.nick, info.nickName, info.name, info.userName,
        identify.nickname, identify.nick, identify.nickName, identify.name,
        accountId, 'QQ 音乐用户'
      ),
      avatar: qqImageUrl(firstText(
        profile.avatarUrl, profile.avatar, profile.logo, profile.headpic, profile.headPic, profile.head_img,
        info.avatarUrl, info.avatar, info.logo, info.headpic, info.headPic, info.head_img,
        identify.avatarUrl, identify.avatar, identify.logo, identify.headpic, identify.headPic, identify.head_img
      )),
      level: Number(soundPower?.level) || 0,
      levelLabel: '音响力',
      vip: '',
      vipKnown: false
    },
    playlists
  }
}

// 歌单广场的推荐歌单；有登录态时按账号推荐，没有就匿名读，所以不强制登录。
// 上游推荐流只开放 limit、不支持可靠续页，实测多数账号只回 30 张左右（还要去掉无 tid 的条目），
// 不足时用歌单广场的分类歌单补齐到 60 张。
const QQ_RECOMMEND_TARGET = 60

async function qqPlaylistCategoryIds() {
  const result = await request('/recommend/categories').catch(() => null)
  const groups = Array.isArray(result?.groups) ? result.groups : []
  const ids: string[] = []
  for (const group of groups) {
    for (const category of Array.isArray(group?.categories) ? group.categories : []) {
      const id = Number(category?.id)
      if (!Number.isSafeInteger(id) || id <= 0 || ids.includes(String(id))) continue
      ids.push(String(id))
      if (ids.length >= 3) return ids
    }
  }
  return ids
}

export async function getQqRecommendedPlaylists() {
  const result = await request('/recommend/playlists?limit=60').catch(() => null)
  const list = Array.isArray(result?.playlists) ? result.playlists : []
  const playlists = list.map((item: any) => mapPlaylist(item, 'platform'))
    .filter((item: any) => item.id && item.name)
  if (playlists.length >= QQ_RECOMMEND_TARGET) return playlists.slice(0, QQ_RECOMMEND_TARGET)
  const seenIds = new Set(playlists.map((item: any) => item.id))
  const seenNames = new Set(playlists.map((item: any) => item.name))
  for (const categoryId of await qqPlaylistCategoryIds()) {
    for (let page = 1; page <= 2 && playlists.length < QQ_RECOMMEND_TARGET; page++) {
      const extra = await request(`/recommend/category-playlists?id=${categoryId}&page=${page}&limit=40`).catch(() => null)
      const items = Array.isArray(extra?.playlists) ? extra.playlists : []
      if (!items.length) break
      for (const item of items) {
        const playlist = mapPlaylist(item, 'platform')
        if (!playlist.id || !playlist.name || seenIds.has(playlist.id) || seenNames.has(playlist.name)) continue
        seenIds.add(playlist.id)
        seenNames.add(playlist.name)
        playlists.push(playlist)
        if (playlists.length >= QQ_RECOMMEND_TARGET) break
      }
    }
    if (playlists.length >= QQ_RECOMMEND_TARGET) break
  }
  return playlists
}

async function getAllQqPlaylists() {
  const all: any[] = []
  let favoriteOffset = 0
  // QQ API 首次返回自建歌单和一页收藏歌单；后续请求只补收藏歌单。
  for (let page = 0; page < 20; page++) {
    const suffix = favoriteOffset ? `?favoriteOffset=${favoriteOffset}` : ''
    const result = await request(`/user/playlist${suffix}`)
    if (Array.isArray(result?.playlist)) all.push(...result.playlist)
    const nextOffset = Number(result?.nextFavoriteOffset)
    if (result?.more !== true || !Number.isSafeInteger(nextOffset) || nextOffset <= favoriteOffset) break
    favoriteOffset = nextOffset
  }
  return all
}

function playlistQuery(id: string) {
  if (id.startsWith('qqpl:')) {
    const [, tid, dirId] = id.split(':')
    const params = new URLSearchParams()
    if (tid) params.set('tid', decodeURIComponent(tid))
    if (dirId) params.set('dirid', decodeURIComponent(dirId))
    return params.toString()
  }
  if (id.startsWith('dirid:')) return `dirid=${encodeURIComponent(id.slice('dirid:'.length))}`
  return id ? `tid=${encodeURIComponent(id)}` : ''
}

function mapTrackList(list: unknown) {
  return (Array.isArray(list) ? list : []).map(mapSong).filter((song: any) => song.songmid && song.name)
}

// 带 tid 的公开歌单（推荐、别人分享、收藏的）从 id 里取回 tid；自建歌单没有 tid 后缀。
function tidOfPlaylistId(id: string) {
  if (id.startsWith('qqpl:')) return decodeURIComponent(id.split(':')[1] || '')
  return id.startsWith('dirid:') ? '' : id
}

export async function getQqPlaylistTracks(id: string, liked = false) {
  if (liked) {
    const likedResult = await request('/user/playlist-detail?dirid=201&limit=100')
    return mapTrackList(likedResult?.songs)
  }
  const query = playlistQuery(id)
  if (!query) throw new Error('QQ 音乐歌单编号无效')
  const result = await request(`/user/playlist-detail?${query}&limit=100`)
  const songs = mapTrackList(result?.songs)
  if (songs.length) return songs
  // 登录态歌单详情读的是「自己的歌单」，推荐/公开歌单常回空壳；
  // 这时改走匿名歌单详情（算法歌单会由服务端自动带凭据重读一次）。
  const tid = tidOfPlaylistId(id)
  if (!tid) return songs
  const detail = await request(`/getSongListDetail/${encodeURIComponent(tid)}`)
  const cdlist = Array.isArray(detail?.response?.cdlist) ? detail.response.cdlist : []
  return mapTrackList(cdlist[0]?.songlist)
}

export async function getQqLikedSongs() {
  const result = await request('/user/liked-songs?offset=0&limit=100')
  return (Array.isArray(result?.songs) ? result.songs : []).map(mapSong).filter((song: any) => song.songmid && song.name)
}

export async function setQqLike(songId: number, songMid: string, liked: boolean) {
  return request('/user/song/like', true, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ song: { id: songId, mid: songMid, type: 0 }, liked })
  })
}

// 单曲详情按 songmid 缓存：整曲文件名要用 media_mid，评论接口要用数字歌曲 id，都从这里取。
const qqTrackDetailCache = new Map<string, any>()

async function qqTrackDetail(songId: string) {
  if (qqTrackDetailCache.has(songId)) return qqTrackDetailCache.get(songId)
  try {
    const detail = await request(`/getSongInfo/${encodeURIComponent(songId)}`)
    const track = detail?.response?.songinfo?.data?.track_info || detail?.response?.track_info || null
    if (qqTrackDetailCache.size > 300) qqTrackDetailCache.clear()
    qqTrackDetailCache.set(songId, track)
    return track
  } catch {
    return null
  }
}

async function qqMediaMid(songId: string) {
  const track = await qqTrackDetail(songId)
  const media = String(track?.file?.media_mid || '').trim()
  return /^[A-Za-z0-9]{14}$/.test(media) ? media : ''
}

export async function getQqSongUrl(songId: string, quality = '320') {
  await requireQqLogin()
  const mediaId = await qqMediaMid(songId)
  const mediaQuery = mediaId ? `&mediaId=${encodeURIComponent(mediaId)}` : ''
  const playUrlOf = (result: any) => {
    const map = result?.data?.playUrl
    const item = map?.[songId] || (map && typeof map === 'object' ? Object.values(map)[0] : null) || result?.data?.[songId]
    if (!item) return null
    if (typeof item === 'string') return { url: item, trialSeconds: 0 }
    const url = String((item as any)?.url || (item as any)?.playUrl || '')
    if (!url) return null
    const trialMs = Number((item as any)?.source?.trial?.durationMs || 0)
    return { url, trialSeconds: trialMs > 0 ? Math.round(trialMs / 1000) : ((item as any)?.preview ? 60 : 0) }
  }
  const resolve = async (level: string) => {
    try {
      const result = await request(`/getMusicPlay/${encodeURIComponent(songId)}?quality=${encodeURIComponent(level)}${mediaQuery}`)
      return playUrlOf(result)
    } catch (error: any) {
      if (Number(error?.status) === 401) throw error
      return null
    }
  }
  for (const level of quality === '128' ? ['128'] : [quality, '128']) {
    const hit = await resolve(level)
    if (hit?.url) return { url: hit.url, platform: 'qq', trialSeconds: hit.trialSeconds }
  }
  // 会员曲目拿不到整曲链接时回退官方试听片段（Folia 同策略），至少能放 60 秒而不是直接报错
  try {
    const preview = playUrlOf(await request(`/getMusicPlay/${encodeURIComponent(songId)}?preview=1${mediaQuery}`))
    if (preview?.url) return { url: preview.url, platform: 'qq', trialSeconds: preview.trialSeconds || 60 }
  } catch {
    /* 试听也拿不到就按无链接处理 */
  }
  throw new Error('QQ 音乐暂未提供这首歌的播放链接')
}

// 评论接口只认数字歌曲 id；播放列表里传的是 songmid，必要时回查一次单曲详情。
async function qqNumericSongId(songId: string) {
  const direct = String(songId || '').trim()
  if (/^\d{1,15}$/.test(direct) && Number(direct) > 0) return direct
  const track = await qqTrackDetail(direct)
  const id = String(track?.id || '').trim()
  return /^\d{1,15}$/.test(id) && Number(id) > 0 ? id : ''
}

function mapQqComment(item: any) {
  const rawTime = Number(item?.time) || 0
  return {
    id: String(item?.id || ''),
    content: String(item?.content || ''),
    likedCount: Number(item?.praiseCount) || 0,
    // 上游 PubTime 既有秒级也有毫秒级，统一成毫秒
    time: rawTime > 0 && rawTime < 1e12 ? rawTime * 1000 : rawTime,
    location: String(item?.location || ''),
    nickname: String(item?.nick || ''),
    avatar: qqImageUrl(item?.avatar),
    replyCount: Number(item?.replyCount) || 0
  }
}

async function qqCommentPage(path: string) {
  try {
    const result = await request(path, false)
    const body = result?.data && typeof result.data === 'object' ? result.data : result
    return {
      comments: (Array.isArray(body?.comments) ? body.comments : []).map(mapQqComment).filter((item: any) => item.id && item.content),
      total: Number(body?.total) || 0,
      more: Boolean(body?.more)
    }
  } catch {
    // 422 表示这页没有评论，当作空页；其他失败也不影响评论区展示
    return { comments: [] as any[], total: 0, more: false }
  }
}

export async function getQqComments(songId: string, offset = 0, limit = 20) {
  const id = await qqNumericSongId(songId)
  if (!id) return { hot: [], comments: [], total: 0, hasMore: false }
  // QQ 评论接口实测只接受 PageSize ≤ 20，超过直接回 502（一页都读不出来），必须卡在 20
  const size = Math.min(20, Math.max(1, Number(limit) || 20))
  const start = Math.max(0, Number(offset) || 0)
  const latest = await qqCommentPage(`/comment/new?id=${encodeURIComponent(id)}&offset=${start}&limit=${size}`)
  if (start > 0) return { hot: [], comments: latest.comments, total: latest.total, hasMore: latest.more }
  const hot = await qqCommentPage(`/comment/hot?id=${encodeURIComponent(id)}&limit=${size}`)
  const hotSorted = hot.comments.slice().sort((a: any, b: any) => b.likedCount - a.likedCount)
  return { hot: hotSorted, comments: latest.comments, total: latest.total, hasMore: latest.more }
}

export async function beginQqLogin() {
  if (pendingLogin && pendingQrImage) return { qrImage: pendingQrImage }
  pendingLogin = true
  try {
    const keyResult = await request('/login/qr/key?channel=qq', false)
    const key = String(keyResult?.data?.unikey || '')
    if (!key) throw new Error('QQ 音乐未返回登录二维码编号')
    const qrResult = await request(`/login/qr/create?key=${encodeURIComponent(key)}&qrimg=1`, false)
    pendingQrImage = String(qrResult?.data?.qrimg || '')
    if (!pendingQrImage) throw new Error('QQ 音乐未返回二维码')
    void pollQqLogin(key)
    return { qrImage: pendingQrImage }
  } catch (error) {
    pendingLogin = false
    pendingQrImage = ''
    throw error
  }
}

async function pollQqLogin(key: string) {
  try {
    for (let index = 0; index < 150; index++) {
      await new Promise(resolve => setTimeout(resolve, 2000))
      const result = await request(`/login/qr/check?key=${encodeURIComponent(key)}`, false)
      const body = result?.data || result
      if (Number(body?.code) === 803 && body?.cookie) {
        try {
          sessionCookie = String(body.cookie)
          saveCookie()
        } catch (error: any) {
          sessionCookie = ''
          throw error
        }
        pendingLogin = false
        pendingQrImage = ''
        const { BrowserWindow } = await import('electron')
        for (const window of BrowserWindow.getAllWindows()) window.webContents.send('qq:login-state', { phase: 'success', message: 'QQ 音乐登录成功' })
        return
      }
      if (Number(body?.code) === 800 || Number(body?.code) === 805 || Number(body?.code) === 806) {
        pendingLogin = false
        pendingQrImage = ''
        const { BrowserWindow } = await import('electron')
        for (const window of BrowserWindow.getAllWindows()) window.webContents.send('qq:login-state', { phase: 'expired', error: '二维码已过期，请刷新重试' })
        return
      }
      if (Number(body?.code) === 802) {
        const { BrowserWindow } = await import('electron')
        for (const window of BrowserWindow.getAllWindows()) window.webContents.send('qq:login-state', { phase: 'scanned', message: '已扫码，请在手机上确认' })
      }
      // 801 是正常待扫码状态，继续轮询，不要向界面发送登录失败。
      if (Number(body?.code) === 801) continue
    }
    throw new Error('QQ 音乐登录等待超时')
  } catch (error: any) {
    const { BrowserWindow } = await import('electron')
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('qq:login-state', { phase: 'error', error: error?.message || 'QQ 音乐登录失败' })
  } finally { pendingLogin = false; pendingQrImage = '' }
}

export async function getQqSessionInfo() {
  // 等本地接口就绪再判断，避免窗口比接口先加载时把「还没启动」误判成登录过期
  if (readyPromise) await readyPromise
  if (!sessionCookie) return { connected: false, expired: false }
  try {
    const result = await request('/login/status')
    const profile = result?.data?.profile || result?.data?.user || {}
    const connected = Boolean(profile && typeof profile === 'object' && Object.keys(profile).length)
      || Boolean(result?.data?.loggedIn)
    if (!connected) {
      // 官方接口以 HTTP 200 + 空资料表示凭据已失效；清掉两份本地会话，避免下次启动继续误读旧状态。
      sessionCookie = ''
      clearSessionFiles()
      return { connected: false, expired: true }
    }
    return { connected: true, expired: false, profile }
  } catch (error: any) {
    // 只有上游明确拒绝凭证才算登录过期；网络或本地接口异常交给调用方保留现有状态
    if (error?.status === 401) {
      sessionCookie = ''
      clearSessionFiles()
      return { connected: false, expired: true }
    }
    throw error
  }
}

export async function logoutQq() {
  try { await request('/logout') } catch { /* 本地退出仍需清掉会话 */ }
  sessionCookie = ''
  pendingLogin = false
  pendingQrImage = ''
  clearSessionFiles()
}

// QQ 心动模式：以当前歌曲（最多 5 首）为种子读官方 autoplay 相似队列，和客户端「接着听」同一上游。
// 需要登录态；未登录或种子无效时由渲染进程退回雷达流。
export async function getQqAutoplay(seedIds: number[], limit = 50) {
  if (!sessionCookie) throw new Error('QQ 音乐未登录，请先登录后使用心动模式')
  const seeds = (Array.isArray(seedIds) ? seedIds : [])
    .map(id => Number(id))
    .filter(id => Number.isSafeInteger(id) && id > 0)
    .slice(0, 5)
  if (!seeds.length) throw new Error('还没有可用的心动种子歌曲')
  const size = Math.min(50, Math.max(1, Math.trunc(Number(limit) || 50)))
  const data = await request(`/recommend/autoplay?songids=${seeds.join(',')}&limit=${size}`)
  return (Array.isArray(data?.songs) ? data.songs : [])
    .map(mapSong)
    .filter((song: any) => song.songmid && song.name)
}

// 官方雷达流：匿名可用，每页 10 首，用于没有登录态/种子时的兜底
export async function getQqRadar(page = 1) {
  const index = Math.min(100, Math.max(1, Math.trunc(Number(page) || 1)))
  const data = await request(`/recommend/radar?page=${index}`)
  return (Array.isArray(data?.songs) ? data.songs : [])
    .map(mapSong)
    .filter((song: any) => song.songmid && song.name)
}
