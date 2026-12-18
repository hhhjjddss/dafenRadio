import { app, safeStorage, webContents } from 'electron'
import { is } from '@electron-toolkit/utils'
import { Worker } from 'worker_threads'
import { join } from 'path'
import { existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync, unlinkSync, statSync } from 'fs'

const packageName = '@neteasecloudmusicapienhanced/api'
let storageRoot = ''
let sessionCookie = ''
let sessionLoaded = false
let qrKey = ''
let loginSeq = 0
let apiPort: number | null = null
let apiWorker: Worker | null = null
let starting: Promise<number> | null = null

export type NeteaseLoginPhase = 'idle' | 'waiting' | 'scanned' | 'success' | 'expired' | 'error'

export interface NeteaseLoginState {
  phase: NeteaseLoginPhase
  qrImage: string
  message: string
  error: string
  updatedAt: number
}

// 轮询放在主进程：登录浮层关掉、窗口被遮住或最小化时，扫码确认也不会丢
let loginState: NeteaseLoginState = { phase: 'idle', qrImage: '', message: '', error: '', updatedAt: 0 }
let loginPollTimer: ReturnType<typeof setTimeout> | null = null
let loginFailures = 0
let lastLoginCode = -1
let loginScannedAt = 0
// 已扫码后长时间没有确认就不再等待：网易云有时既不回 803 也不回 800
const LOGIN_CONFIRM_TIMEOUT = 60_000

function publishLoginState(patch: Partial<NeteaseLoginState>) {
  loginState = { ...loginState, ...patch, updatedAt: Date.now() }
  for (const contents of webContents.getAllWebContents()) {
    if (!contents.isDestroyed()) contents.send('netease:login-state', loginState)
  }
}

export function getNeteaseLoginState(): NeteaseLoginState {
  return { ...loginState }
}

export function stopNeteaseApi() {
  stopLoginPoll()
  void apiWorker?.terminate()
  apiWorker = null
  apiPort = null
}

// 某些 Windows 安全策略会拒绝 Electron 写入用户目录（EPERM），
// 因此先探测目录真实可写性，开发环境再回退到项目目录。
// 登录态与缓存统一放在 userData/data，旧位置仍参与登录恢复（见 sessionRoots）。
function neteaseDataDir() {
  return join(app.getPath('userData'), 'data')
}

function resolveStorageRoot() {
  if (storageRoot) return storageRoot
  const candidates = [neteaseDataDir()]
  if (is.dev) candidates.push(app.getAppPath())
  for (const dir of candidates) {
    try {
      mkdirSync(dir, { recursive: true })
      const cache = join(dir, 'netease-cache')
      mkdirSync(cache, { recursive: true })
      const probe = join(cache, '.write-test')
      writeFileSync(probe, '')
      try { unlinkSync(probe) } catch {}
      storageRoot = dir
      return dir
    } catch (error) {
      console.warn('[网易云] 数据目录不可写，尝试下一个', dir, error)
    }
  }
  throw new Error('无法创建网易云数据目录，请检查安全软件的文件夹保护设置')
}

export function neteaseCacheDir(): string {
  try {
    return join(resolveStorageRoot(), 'netease-cache')
  } catch {
    return join(neteaseDataDir(), 'netease-cache')
  }
}

function sessionFile() {
  return join(resolveStorageRoot(), 'netease-session.bin')
}

// 凭据可能落在多个目录：当前可写目录、开发期项目目录、userData。
// 只要其中一处有有效凭据就能恢复登录，避免可写目录变化后像是被退出登录。
function sessionRoots(): string[] {
  const roots = new Set<string>()
  try { roots.add(resolveStorageRoot()) } catch { /* 可写目录不可用时仍检查旧位置 */ }
  roots.add(neteaseDataDir())
  if (is.dev) roots.add(app.getAppPath())
  roots.add(app.getPath('userData'))
  return [...roots]
}

function sessionFiles(): string[] {
  return sessionRoots().map((dir) => join(dir, 'netease-session.bin'))
}

// 退出标记写在所有目录里：某些 Windows 策略下旧凭据删不掉，
// 下次启动读到任意一处标记就忽略这些残留，避免刚退出又被自动登录
function logoutMarkers(): string[] {
  return sessionRoots().map((dir) => join(dir, 'netease-session.logged-out'))
}

function newestLogoutMarker() {
  let newest = 0
  for (const marker of logoutMarkers()) {
    try {
      if (existsSync(marker)) newest = Math.max(newest, statSync(marker).mtimeMs)
    } catch { /* 标记读不到就当作没有 */ }
  }
  return newest
}

function clearLogoutMarkers() {
  for (const marker of logoutMarkers()) {
    try { if (existsSync(marker)) unlinkSync(marker) } catch (error) { console.warn('[网易云] 清除退出标记失败', marker, error) }
  }
}

function readSession() {
  if (!safeStorage.isEncryptionAvailable()) return ''
  // 只忽略退出之前保存的凭据：标记删不掉（EPERM）时，之后重新登录的凭据仍然有效。
  // 多目录都有文件时取最新的那份，避免切到旧目录时把已经退出的账号又读回来。
  const loggedOutAt = newestLogoutMarker()
  const candidates: Array<{ file: string; mtime: number }> = []
  for (const file of sessionFiles()) {
    try {
      const mtime = statSync(file).mtimeMs
      if (!loggedOutAt || mtime > loggedOutAt) candidates.push({ file, mtime })
    } catch { /* 文件不存在或不可读，跳过 */ }
  }
  candidates.sort((a, b) => b.mtime - a.mtime)
  for (const { file } of candidates) {
    try {
      return safeStorage.decryptString(readFileSync(file))
    } catch (error) {
      console.warn('[网易云] 读取登录状态失败', error)
    }
  }
  return ''
}

function loadSession() {
  if (sessionLoaded) return
  sessionLoaded = true
  sessionCookie = readSession()
}

function saveSession(cookie: string) {
  sessionCookie = cookie
  sessionLoaded = true
  if (!safeStorage.isEncryptionAvailable()) {
    console.warn('[网易云] 安全存储不可用，登录只在本次运行内有效')
    return
  }
  try {
    writeFileSync(sessionFile(), safeStorage.encryptString(cookie))
    clearLogoutMarkers()
  } catch (error: any) {
    // 落盘失败时回滚内存态，避免界面显示已登录、重启后又丢失
    sessionCookie = ''
    throw new Error(`登录凭据无法保存：${error?.message || error}`)
  }
}

async function ensureApi(): Promise<number> {
  if (apiPort) return apiPort
  if (starting) return starting
  starting = new Promise<number>((resolve, reject) => {
    const workerSource = `
      const fs = require('fs');
      const path = require('path');
      const { createRequire } = require('module');
      const { parentPort, workerData } = require('worker_threads');
      const appRequire = createRequire(path.join(workerData.appPath, 'package.json'));
      const packageRoot = path.dirname(appRequire.resolve('${packageName}'));
      // 依赖会把带 cookie 的完整请求 URL 打进控制台（cookie 参数恒在末尾），统一在出口抹掉凭据
      for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
        const original = console[level].bind(console);
        console[level] = (...args) => original(...args.map((value) =>
          typeof value === 'string' ? value.replace(/cookie=[\\s\\S]*$/gi, 'cookie=***') : value));
      }
      // 系统临时目录可能被安全软件锁住（EPERM），改用应用自己的缓存目录
      const tmp = workerData.cacheDir;
      fs.mkdirSync(tmp, { recursive: true });
      const tokenPath = path.join(tmp, 'anonymous_token');
      const publicKeyPath = path.join(tmp, 'xeapi_public_key');
      (async () => {
        if (!fs.existsSync(tokenPath)) fs.writeFileSync(tokenPath, '', 'utf8');
        const util = appRequire(path.join(packageRoot, 'util/index.js'));
        global.deviceId = util.generateDeviceId();
        global.cnIp = util.generateRandomChineseIP();
        const keyModule = appRequire(path.join(packageRoot, 'util/xeapiKey.js'));
        let currentKey = {};
        try { currentKey = JSON.parse(fs.readFileSync(publicKeyPath, 'utf8')); } catch {}
        const publicKey = await keyModule.getXeapiPublicKey(currentKey, global.deviceId);
        fs.writeFileSync(publicKeyPath, JSON.stringify(publicKey), 'utf8');
        // 上游会把本机 127.0.0.1 当作来源 IP 塞进 X-Real-IP，网易云会据此拒绝扫码确认；
        // 只有显式 randomCNIP 的请求保留伪造 IP，其余交给网易云按真实出口识别
        const requestPath = appRequire.resolve(path.join(packageRoot, 'util/request.js'));
        const upstreamRequest = appRequire(requestPath);
        require.cache[requestPath].exports = (uri, data, options = {}) =>
          upstreamRequest(uri, data, options.randomCNIP ? options : { ...options, ip: '' });
        const main = appRequire(path.join(packageRoot, 'main.js'));
        // 匿名注册只是给未登录请求兜底；失败时不能拖垮整个本地服务，
        // 否则已保存账号会被当成未登录，重开程序又要扫码
        try {
          const anonymous = await main.register_anonimous();
          const anonymousCookie = anonymous?.body?.cookie;
          if (anonymousCookie) {
            const values = util.cookieToJson(anonymousCookie);
            if (values.MUSIC_A) fs.writeFileSync(tokenPath, values.MUSIC_A, 'utf8');
          }
        } catch (error) {
          console.warn('[NeteaseAPI] 匿名注册失败，继续以已保存账号启动:', error?.message || error);
        }
        const server = appRequire(path.join(packageRoot, 'server.js'));
        const api = await server.serveNcmApi({ port: '0', host: '127.0.0.1', checkVersion: false });
        const announce = () => parentPort.postMessage({ type: 'ready', port: api.server.address().port });
        if (api.server.listening) announce(); else api.server.once('listening', announce);
      })().catch((error) => parentPort.postMessage({ type: 'error', error: error?.stack || String(error) }));
    `
    const cacheDir = join(resolveStorageRoot(), 'netease-cache')
    const worker = new Worker(workerSource, {
      eval: true,
      workerData: { appPath: app.getAppPath(), cacheDir },
      // 让依赖内部的 os.tmpdir() 也指向可写的应用缓存目录
      env: { ...process.env, TEMP: cacheDir, TMP: cacheDir, TMPDIR: cacheDir }
    })
    apiWorker = worker
    const timeout = setTimeout(() => {
      void worker.terminate()
      reject(new Error('网易云本地服务启动超时，请检查网络后重试'))
    }, 60000)
    worker.on('message', (message) => {
      if (message.type === 'ready') {
        clearTimeout(timeout)
        resolve(Number(message.port))
      } else if (message.type === 'error') {
        clearTimeout(timeout)
        void worker.terminate()
        reject(new Error(`网易云服务启动失败：${String(message.error).split('\n')[0]}`))
      }
    })
    worker.on('error', (error) => {
      clearTimeout(timeout)
      void worker.terminate()
      reject(new Error(`网易云服务线程启动失败：${error.message}`))
    })
    worker.on('exit', (code) => {
      if (apiWorker === worker) {
        apiWorker = null
        apiPort = null
      }
      if (code !== 0 && apiPort === null) reject(new Error('网易云本地服务已退出'))
    })
  }).then((port) => {
    apiPort = port
    return port
  }).finally(() => { starting = null })
  return starting
}

async function requestApi(path: string, cookie = ''): Promise<any> {
  const port = await ensureApi()
  const separator = path.includes('?') ? '&' : '?'
  const url = `http://127.0.0.1:${port}${path}${cookie ? `${separator}cookie=${encodeURIComponent(cookie)}` : ''}`
  // 本地服务默认把所有 GET 缓存 2 分钟：扫码轮询会一直读到旧的 801/802，刷新也会拿回同一张码
  const response = await fetch(url, {
    signal: AbortSignal.timeout(30000),
    headers: { 'x-apicache-bypass': '1' }
  })
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new Error(String(body?.msg || body?.message || `网易云接口请求失败（HTTP ${response.status}）`))
  return { body, response }
}

function stopLoginPoll() {
  if (loginPollTimer) clearTimeout(loginPollTimer)
  loginPollTimer = null
}

function scheduleLoginPoll(seq: number) {
  stopLoginPoll()
  if (!qrKey || seq !== loginSeq) return
  loginPollTimer = setTimeout(() => { void pollNeteaseLogin(seq) }, 2000)
}

async function pollNeteaseLogin(seq: number) {
  loginPollTimer = null
  const key = qrKey
  if (!key || seq !== loginSeq) return
  try {
    const { body, response } = await requestApi(`/login/qr/check?key=${encodeURIComponent(key)}`)
    if (seq !== loginSeq || key !== qrKey) return
    const code = Number(body?.code)
    if (code !== lastLoginCode) {
      lastLoginCode = code
      console.log('[网易云] 扫码状态', code, String(body?.message || ''))
    }
    if (Number.isFinite(code)) loginFailures = 0
    if (code === 803) {
      const cookie = String(body?.cookie || response.headers.get('set-cookie') || '')
      try {
        if (!cookie) throw new Error('网易云确认了扫码，但没有返回登录凭据，请刷新二维码重试')
        // 803 已经代表手机确认；立即落盘并通知界面，不能再等额外的状态校验，
        // 否则确认后要过几十秒界面才有反应（校验交给登录后的资料同步）
        saveSession(cookie)
      } catch (error: any) {
        qrKey = ''
        lastLoginCode = -1
        publishLoginState({ phase: 'error', qrImage: '', message: '', error: error?.message || '登录状态保存失败' })
        return
      }
      qrKey = ''
      loginScannedAt = 0
      loginState = { phase: 'success', qrImage: '', message: '扫码成功，正在同步歌单…', error: '', updatedAt: Date.now() }
      lastLoginCode = -1
      publishLoginState({})
      console.log('[网易云] 扫码登录成功，登录凭据已保存')
      return
    }
    if (code === 800) {
      qrKey = ''
      loginScannedAt = 0
      lastLoginCode = -1
      publishLoginState({ phase: 'expired', qrImage: '', message: '', error: '二维码已过期，请重新获取' })
      return
    }
    if (code === 802) {
      if (loginState.phase !== 'scanned') loginScannedAt = Date.now()
      publishLoginState({ phase: 'scanned', message: '已扫码，请在手机上确认登录' })
      if (loginScannedAt && Date.now() - loginScannedAt > LOGIN_CONFIRM_TIMEOUT) {
        qrKey = ''
        loginScannedAt = 0
        lastLoginCode = -1
        publishLoginState({ phase: 'expired', qrImage: '', message: '', error: '手机确认超时，请刷新二维码重试' })
        return
      }
      scheduleLoginPoll(seq)
      return
    }
    if (code === 801 || code === 200) {
      if (loginState.phase !== 'waiting') publishLoginState({ phase: 'waiting', message: '等待手机扫码…' })
      scheduleLoginPoll(seq)
      return
    }
    if (!Number.isFinite(code)) {
      // 本地服务偶尔会回一个空 body，重试几次再报错，避免一次抖动就作废二维码
      loginFailures++
      console.warn('[网易云] 扫码状态缺少状态码', String(body?.message || ''))
      if (loginFailures >= 3) {
        qrKey = ''
        lastLoginCode = -1
        publishLoginState({ phase: 'error', qrImage: '', message: '', error: '没有收到网易云的扫码状态，请刷新二维码重试' })
        return
      }
      scheduleLoginPoll(seq)
      return
    }
    // 8821 等风控码继续等下去只会让界面永远停在等待，直接报错让用户换一张码
    qrKey = ''
    loginScannedAt = 0
    lastLoginCode = -1
    publishLoginState({
      phase: 'error',
      qrImage: '',
      message: '',
      error: `网易云拒绝了这次登录（状态码 ${code}），请刷新二维码重试`
    })
  } catch (error: any) {
    if (seq !== loginSeq || key !== qrKey) return
    loginFailures++
    console.warn('[网易云] 查询扫码状态失败', error?.message || error)
    if (loginFailures >= 3) {
      qrKey = ''
      lastLoginCode = -1
      publishLoginState({ phase: 'error', qrImage: '', message: '', error: error?.message || '登录状态查询失败，请刷新二维码' })
      return
    }
    scheduleLoginPoll(seq)
  }
}

export async function beginNeteaseLogin() {
  const seq = ++loginSeq
  stopLoginPoll()
  qrKey = ''
  loginFailures = 0
  lastLoginCode = -1
  loginScannedAt = 0
  publishLoginState({ phase: 'waiting', qrImage: '', message: '正在获取二维码…', error: '' })
  try {
    const { body: keyResponse } = await requestApi('/login/qr/key')
    if (seq !== loginSeq) throw new Error('登录二维码已刷新，请使用最新的二维码')
    const key = String(keyResponse?.data?.unikey || '')
    if (!key) throw new Error(keyResponse?.msg || '网易云没有返回二维码密钥')
    const { body } = await requestApi(`/login/qr/create?key=${encodeURIComponent(key)}&qrimg=true`)
    if (seq !== loginSeq) throw new Error('登录二维码已刷新，请使用最新的二维码')
    const image = String(body?.data?.qrimg || '')
    if (!image.startsWith('data:image/')) throw new Error(body?.msg || '网易云没有返回二维码图片')
    qrKey = key
    publishLoginState({ phase: 'waiting', qrImage: image, message: '等待手机扫码…', error: '' })
    scheduleLoginPoll(seq)
    return image
  } catch (error: any) {
    if (seq === loginSeq) {
      qrKey = ''
      publishLoginState({ phase: 'error', qrImage: '', message: '', error: error?.message || '获取二维码失败' })
    }
    throw error
  }
}

export function logoutNetease() {
  loadSession()
  loginSeq++
  stopLoginPoll()
  loginFailures = 0
  lastLoginCode = -1
  loginScannedAt = 0
  const cookie = sessionCookie
  sessionCookie = ''
  sessionLoaded = true
  qrKey = ''
  publishLoginState({ phase: 'idle', qrImage: '', message: '', error: '' })
  const files = sessionFiles()
  for (const file of files) {
    try {
      if (existsSync(file)) unlinkSync(file)
    } catch (error) {
      // 删不掉也不能卡住退出：内存态已经清空，下一次登录会重新写入
      console.warn('[网易云] 删除登录凭据失败（已忽略）:', file, error)
    }
  }
  for (const marker of logoutMarkers()) {
    try {
      writeFileSync(marker, new Date().toISOString(), 'utf8')
    } catch (error) {
      console.warn('[网易云] 写入退出标记失败:', marker, error)
    }
  }
  // 本地状态已清除；若本地服务已启动，再顺手让它失效，不阻塞退出
  if (cookie && apiPort) {
    void requestApi('/logout', cookie).catch((error) => console.warn('[网易云] 服务端退出请求失败（忽略）', error))
  }
}

// 只有服务端明确说“未登录”才算掉线。本地服务冷启动、限流和风控返回的都不是登录结论，
// 不能据此清掉已保存的账号，否则重开程序会莫名其妙回到扫码页。
function neteaseSessionState(body: any): 'ok' | 'anonymous' | 'unknown' {
  if (body?.data?.profile?.userId || body?.data?.account?.id) return 'ok'
  if (body?.profile?.userId || body?.account?.id) return 'ok'
  // 成功响应形如 { data: { code: 200, profile } }；失败时是裸的 { code: 301, msg }
  const data = body?.data && typeof body.data === 'object' && Number.isFinite(Number(body.data.code)) ? body.data : body
  const code = Number(data?.code)
  if (code === 301 || code === 302 || code === 401 || code === 403) return 'anonymous'
  if (code === 200) return 'anonymous'
  return 'unknown'
}

export async function hasNeteaseSession() {
  loadSession()
  if (!sessionCookie) return false
  try {
    const { body } = await requestApi('/login/status', sessionCookie)
    const state = neteaseSessionState(body)
    if (state === 'unknown') console.warn('[网易云] 登录状态接口返回异常码，保留已保存的登录态:', body?.code ?? body?.data?.code)
    return state !== 'anonymous'
  } catch (error: any) {
    console.warn('[网易云] 登录状态校验失败，保留已保存的登录态:', error?.message || error)
    return true
  }
}

// 区分「从未登录」和「凭据过期」：过期时界面要明确提示重新扫码，
// 而不是只显示未连接，让人误以为主界面的空数据是缓存问题。
export async function getNeteaseSessionInfo(): Promise<{ connected: boolean; expired: boolean }> {
  loadSession()
  if (!sessionCookie) return { connected: false, expired: false }
  try {
    const { body } = await requestApi('/login/status', sessionCookie)
    if (neteaseSessionState(body) === 'anonymous') return { connected: false, expired: true }
    return { connected: true, expired: false }
  } catch (error: any) {
    // 网络或本地服务异常不是登录结论，保留已保存的登录态
    console.warn('[网易云] 登录状态校验失败，保留已保存的登录态:', error?.message || error)
    return { connected: true, expired: false }
  }
}

// 会员标识：fee=1 才是会员专享；fee=8 仅高音质/下载需会员，普通音质可免费播放，不标记
function vipTag(song: any): '' | 'vip' | 'paid' {
  const fee = Number(song?.fee ?? song?.privilege?.fee ?? 0)
  if (fee === 4) return 'paid'
  if (fee === 1) return 'vip'
  return ''
}

// 下架/版权受限：privilege.st < 0（如 -200），歌曲上还会带 noCopyrightRcmd
function isUnavailable(song: any, privilege?: any) {
  const rights = privilege || song?.privilege
  return Number(rights?.st) < 0 || Boolean(song?.noCopyrightRcmd)
}

export async function searchNetease(keyword: string) {
  loadSession()
  const { body } = await requestApi(`/cloudsearch?keywords=${encodeURIComponent(keyword)}&type=1&limit=30&offset=0`, sessionCookie)
  const songs = body?.result?.songs
  if (!Array.isArray(songs)) throw new Error(body?.msg || '网易云搜索结果为空')
  return songs.map(mapSong).filter((song: any) => song.songmid && song.name)
}

function mapSong(song: any, privilege?: any) {
  return {
    songmid: String(song.id),
    name: String(song.name || ''),
    singer: (song.ar || song.artists || []).map((artist: any) => artist.name).filter(Boolean).join(' / '),
    album: String(song.al?.name || song.album?.name || ''),
    duration: Math.floor(Number(song.dt || song.duration || 0) / 1000),
    img: String(song.al?.picUrl || song.album?.picUrl || ''),
    vip: vipTag(song),
    unavailable: isUnavailable(song, privilege),
    platform: 'netease'
  }
}

// /playlist/track/all 把版权状态单独放在 privileges 数组里，需要按 id 合并
function privilegeMap(body: any) {
  const map = new Map<string, any>()
  if (Array.isArray(body?.privileges)) {
    for (const privilege of body.privileges) map.set(String(privilege.id), privilege)
  }
  return map
}

function mapRecommendation(item: any) {
  return {
    id: String(item.id || ''),
    name: String(item.name || ''),
    cover: String(item.coverImgUrl || item.picUrl || ''),
    count: Number(item.trackCount || 0),
    creator: String(item.copywriter || item.creator?.nickname || '网易云音乐'),
    kind: 'platform'
  }
}

// /top/playlist 在不同版本的接口里既可能返回 playlists，也可能包在 result/data 里
function topPlaylistList(body: any) {
  const candidates = [body?.playlists, body?.result?.playlists, body?.data?.playlists]
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate
  }
  return []
}

// 平台热榜里同名歌单很多（只是创建者不同），按名字去重再上墙
function normalizePlaylistName(name: string) {
  return String(name || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '')
}

// 探索墙只有 60 格（10×6），池子再大也只用前 60 个：容量压到 60，
// 既够铺满又不用为用不上的封面付翻页和解码的代价
const RECOMMEND_LIMIT = 60
// 热门歌单只留两个分类：多分类并行是本函数最大的并发来源（原来 6+2 个榜单请求）
const TOP_CATS = ['全部', '华语']
// 精品歌单与普通热榜重名度极高，对 60 格的墙没有增量，去掉减少并发
const TOP_HQ_CATS: string[] = []
// 上一次成功的推荐/专辑缓存：分类热榜接口偶发失败时兜底，探索墙不至于骤减到只剩幽灵盘
let homeFallback: { recommendations: any[]; albums: any[] } | null = null

// redplus.vipCode 300 是黑胶 SVIP；associator 是普通黑胶 VIP；
// musicPackage 只是音乐包，不代表会员，不能拿来点亮 VIP 标记。
function readNeteaseVip(info: any, fallbackVipType: unknown): '' | 'vip' | 'svip' {
  const now = Date.now()
  const active = (pack: any) => {
    if (!pack) return false
    const expire = Number(pack.expireTime)
    if (Number.isFinite(expire) && expire > 0) return expire > now
    return Boolean(pack.rights)
  }
  if (Number(info?.redplus?.vipCode) === 300 && active(info.redplus)) return 'svip'
  if (active(info?.associator) || Number(info?.redVipAnnualCount) >= 1) return 'vip'
  // vip/info 取不到时退回登录态里的 vipType，至少不把会员标成普通用户
  return Number(fallbackVipType) > 0 ? 'vip' : ''
}

export async function getNeteaseLibrary() {
  loadSession()
  if (!sessionCookie) throw new Error('请先连接网易云音乐账号')
  const { body: status } = await requestApi('/login/status', sessionCookie)
  const profile = status?.data?.profile
  if (!profile?.userId) {
    if (neteaseSessionState(status) === 'anonymous') throw new Error('网易云登录已失效，请重新扫码')
    throw new Error('网易云账号状态暂时不可用，请稍后重试')
  }

  // 歌单榜单：普通热榜按 TOP_CATS 拉，精品榜单同理（默认已清空）
  const topListRequests = [
    ...TOP_CATS.map(cat => ({
      label: `热榜·${cat}`,
      promise: requestApi(`/top/playlist?limit=50&offset=0&cat=${encodeURIComponent(cat)}&order=hot`, sessionCookie)
    })),
    ...TOP_HQ_CATS.map(cat => ({
      label: `精品·${cat}`,
      promise: requestApi(`/top/playlist/highquality?limit=50&cat=${encodeURIComponent(cat)}`, sessionCookie)
    }))
  ]
  const [playlistResult, albumResult, recommendationResult, detailResult, vipResult, ...listResults] = await Promise.all([
    requestApi(`/user/playlist?uid=${encodeURIComponent(profile.userId)}&limit=50`, sessionCookie),
    requestApi('/album/newest?limit=24', sessionCookie).catch(() => ({ body: {} })),
    // 每日推荐只有 30 条，再混入多分类热门歌单，保证探索页有足够多的入口
    requestApi('/personalized?limit=30', sessionCookie).catch((error: any) => {
      console.warn('[网易云] 个性化推荐请求失败:', String(error?.message || error))
      return { body: {} }
    }),
    requestApi(`/user/detail?uid=${encodeURIComponent(profile.userId)}`, sessionCookie).catch(() => ({ body: {} })),
    requestApi(`/vip/info/v2?uid=${encodeURIComponent(profile.userId)}`, sessionCookie).catch(() => ({ body: {} })),
    ...topListRequests.map(({ label, promise }) =>
      promise.then((result: any) => ({ label, body: result.body })).catch((error: any) => {
        console.warn(`[网易云] 歌单榜单「${label}」请求失败:`, String(error?.message || error))
        return { label, body: {} }
      })
    )
  ])
  const level = Number(detailResult.body?.level) || 0
  const vipData = vipResult.body?.data
  const vip = readNeteaseVip(vipData, profile.vipType)
  // vip/info 可能被风控或超时；只有拿到了会员字段（或登录态明确给了 vipType）才敢判定非会员
  const vipKnown =
    Boolean(vipData && (vipData.redplus || vipData.associator || vipData.redVipAnnualCount != null || vipData.vipType != null)) ||
    Number.isFinite(Number(profile.vipType))

  const playlists = Array.isArray(playlistResult.body?.playlist)
    ? playlistResult.body.playlist.map((item: any) => ({
        id: String(item.id),
        name: String(item.name || ''),
        cover: String(item.coverImgUrl || ''),
        count: Number(item.trackCount || 0),
        creator: String(item.creator?.nickname || ''),
        specialType: Number(item.specialType || 0),
        kind: Number(item.userId) === Number(profile.userId) ? 'mine' : 'platform'
      }))
    : []
  const newestAlbums = Array.isArray(albumResult.body?.albums)
    ? albumResult.body.albums.map((item: any) => ({
        id: String(item.id),
        name: String(item.name || ''),
        artist: String(item.artist?.name || ''),
        cover: String(item.picUrl || ''),
        kind: 'album'
      }))
    : []
  // 专辑只留新碟这一路：墙上专辑只是补位，热门专辑那 50 张不值得多一次请求
  const albumSeen = new Set<string>()
  const albums: any[] = []
  for (const item of newestAlbums) {
    if (!item.id || albumSeen.has(item.id)) continue
    albumSeen.add(item.id)
    albums.push(item)
  }

  const personalized = Array.isArray(recommendationResult.body?.result)
    ? recommendationResult.body.result.map(mapRecommendation)
    : []
  const topPlaylists = listResults.flatMap((page: any) => {
    const list = topPlaylistList(page.body)
    // 每个榜单实际拿到多少条一目了然；接口“成功返回但 0 条”是最隐蔽的池子缩水原因
    console.log(`[网易云] 歌单榜单「${page.label}」返回 ${list.length} 条 (code=${page.body?.code})`)
    return list
  }).map(mapRecommendation)

  // 去重，并过滤掉已经出现在「我的歌单」里的条目
  const ownedIds = new Set(playlists.map((item: any) => item.id))
  const ownedNames = new Set(playlists.map((item: any) => normalizePlaylistName(item.name)))
  const seen = new Set<string>()
  const seenNames = new Set<string>()
  const recommendations: any[] = []
  // 两份来源交替排，推荐位截断时也不会整齐地只剩热门歌单
  const maxLength = Math.max(personalized.length, topPlaylists.length)
  for (let index = 0; index < maxLength; index++) {
    for (const item of [personalized[index], topPlaylists[index]]) {
      if (!item) continue
      const nameKey = normalizePlaylistName(item.name)
      if (!item.id || !nameKey || seen.has(item.id) || ownedIds.has(item.id) || ownedNames.has(nameKey) || seenNames.has(nameKey)) continue
      seen.add(item.id)
      seenNames.add(nameKey)
      recommendations.push(item)
    }
  }

  // 推荐池没截满时用上次成功的缓存补足：接口偶发失败不至于让探索墙掉到只剩幽灵盘
  let merged = recommendations.slice(0, RECOMMEND_LIMIT)
  if (merged.length < RECOMMEND_LIMIT && homeFallback) {
    const have = new Set(merged.map(item => item.id))
    for (const item of homeFallback.recommendations) {
      if (merged.length >= RECOMMEND_LIMIT) break
      if (!have.has(item.id)) {
        merged.push(item)
        have.add(item.id)
      }
    }
  }
  // 拉得足够满才刷新缓存，失败轮不会用残缺数据覆盖好数据
  if (merged.length >= RECOMMEND_LIMIT) {
    homeFallback = { recommendations: merged, albums }
  }
  if (albums.length < 12 && homeFallback) {
    const albumIds = new Set(albums.map(item => item.id))
    for (const item of homeFallback.albums) {
      if (!albumIds.has(item.id)) albums.push(item)
    }
  }

  return { profile: { name: String(profile.nickname || ''), avatar: String(profile.avatarUrl || ''), level, vip, vipKnown }, playlists, albums, recommendations: merged }
}

export async function getNeteaseCollectionTracks(kind: string, collectionId: string) {
  loadSession()
  if (kind === 'album') {
    const { body } = await requestApi(`/album?id=${encodeURIComponent(collectionId)}`, sessionCookie)
    const songs = body?.songs
    if (!Array.isArray(songs)) throw new Error(body?.msg || '未能读取这张专辑或歌单')
    const privileges = privilegeMap(body)
    return songs
      .map((song: any) => mapSong(song, privileges.get(String(song.id))))
      .filter((song: any) => song.songmid && song.name)
  }

  // 歌单整表接口单页有限额（通常 50 首），按 offset 翻页直到取满 trackCount；
  // offset 用实际返回条数推进，这样服务端真的把 limit 压小了也不会漏歌
  let total = 0
  try {
    const detail = await requestApi(`/playlist/detail?id=${encodeURIComponent(collectionId)}`, sessionCookie)
    total = Number(detail.body?.playlist?.trackCount) || 0
  } catch {
    // 取不到总数就一直翻到空页为止
  }
  const privileges = privilegeMap({})
  const songs: any[] = []
  let offset = 0
  for (let page = 0; page < 80; page += 1) {
    const { body } = await requestApi(
      `/playlist/track/all?id=${encodeURIComponent(collectionId)}&limit=500&offset=${offset}`,
      sessionCookie
    )
    const batch = Array.isArray(body?.songs) ? body.songs : []
    if (!batch.length) break
    for (const [id, privilege] of privilegeMap(body)) privileges.set(id, privilege)
    songs.push(...batch)
    offset += batch.length
    if (total && songs.length >= total) break
  }
  if (!songs.length) throw new Error('未能读取这张专辑或歌单')
  return songs
    .map((song: any) => mapSong(song, privileges.get(String(song.id))))
    .filter((song: any) => song.songmid && song.name)
}

// 心动模式：以当前歌曲为种子，从所在歌单的偏好里续一批智能推荐
export async function getNeteaseHeartbeat(songId: string, playlistId: string, count = 30) {
  loadSession()
  if (!sessionCookie) throw new Error('请先连接网易云音乐账号')
  if (!songId) throw new Error('先播放一首歌，再开启心动模式')
  if (!playlistId) throw new Error('暂时找不到你的歌单，先收藏一首歌再试')
  const query = new URLSearchParams({
    id: songId,
    pid: playlistId,
    sid: songId,
    count: String(count)
  })
  const { body } = await requestApi(`/playmode/intelligence/list?${query.toString()}`, sessionCookie)
  const entries = Array.isArray(body?.data)
    ? body.data
    : Array.isArray(body?.data?.songs) ? body.data.songs : []
  // 心动模式的条目是 { id, alg, recommended, songInfo }，歌曲本体在 songInfo 里
  const songs = entries.map((entry: any) => entry?.songInfo || entry?.song || entry).filter(Boolean)
  if (!songs.length) throw new Error(body?.msg || '心动模式暂时没有返回歌曲')
  return songs
    .map((song: any) => mapSong(song, song?.privilege))
    .filter((song: any) => song.songmid && song.name)
    .slice(0, count)
}

// 私人FM：登录即可的个性化推荐流，不依赖当前播放歌曲；每次只回 3 首，连续取几轮攒够一屏
export async function getNeteasePersonalFm(count = 30) {
  loadSession()
  if (!sessionCookie) throw new Error('请先连接网易云音乐账号')
  const songs: any[] = []
  const seen = new Set<string>()
  let statusMessage = ''
  for (let round = 0; round < Math.ceil(count / 3) && songs.length < count; round += 1) {
    const { body } = await requestApi('/personal_fm', sessionCookie)
    if (body?.msg) statusMessage = String(body.msg)
    const items = Array.isArray(body?.data) ? body.data : []
    let fresh = 0
    for (const item of items) {
      const song = mapSong(item, item?.privilege)
      if (!song.songmid || !song.name || seen.has(song.songmid)) continue
      seen.add(song.songmid)
      songs.push(song)
      fresh += 1
    }
    // 连续重复说明这一轮推荐已经取完，继续请求也只会拿到旧歌
    if (!fresh) break
  }
  if (!songs.length) throw new Error(statusMessage || '私人FM暂时没有返回歌曲')
  return songs.slice(0, count)
}

// 账号的「我喜欢的音乐」：按歌单分页取全量
export async function getNeteaseLikedSongs() {
  loadSession()
  if (!sessionCookie) throw new Error('请先连接网易云音乐账号')
  const { body: status } = await requestApi('/login/status', sessionCookie)
  const profile = status?.data?.profile
  if (!profile?.userId) {
    if (neteaseSessionState(status) === 'anonymous') throw new Error('网易云登录已失效，请重新扫码')
    throw new Error('网易云账号状态暂时不可用，请稍后重试')
  }
  const { body: playlistBody } = await requestApi(`/user/playlist?uid=${encodeURIComponent(profile.userId)}&limit=1000`, sessionCookie)
  const lists = Array.isArray(playlistBody?.playlist) ? playlistBody.playlist : []
  const liked = lists.find((item: any) => Number(item.specialType) === 5)
    || lists.find((item: any) => item.name === `${profile.nickname}喜欢的音乐`)
  if (!liked?.id) return []
  const songs: any[] = []
  const pageSize = 200
  const maxPages = 80
  const seen = new Set<string>()
  // 服务端若忽略 offset 或持续返回满页，没有上限会无限请求并不断累积内存
  for (let page = 0; page < maxPages; page += 1) {
    const { body } = await requestApi(`/playlist/track/all?id=${encodeURIComponent(liked.id)}&limit=${pageSize}&offset=${page * pageSize}`, sessionCookie)
    const list = Array.isArray(body?.songs) ? body.songs : []
    const privileges = privilegeMap(body)
    for (const song of list) {
      const mapped = mapSong(song, privileges.get(String(song.id)))
      if (!mapped?.songmid || seen.has(mapped.songmid)) continue
      seen.add(mapped.songmid)
      songs.push(mapped)
    }
    if (list.length < pageSize) break
  }
  return songs.filter((song: any) => song.songmid && song.name)
}

export async function setNeteaseLike(songId: string, like: boolean) {
  loadSession()
  if (!sessionCookie) throw new Error('请先连接网易云音乐账号')
  const { body } = await requestApi(`/like?id=${encodeURIComponent(songId)}&like=${like ? 'true' : 'false'}`, sessionCookie)
  if (Number(body?.code) !== 200) throw new Error(body?.msg || '网易云收藏操作失败，请稍后重试')
  return true
}

// 听歌打卡：把真实播放秒数写进最近播放与听歌排行，网易云据此累计听歌时长/等级
// 优先用桌面客户端 PLV/PLD 日志格式（/scrobble/v1），失败再回退旧版 weblog 打卡
function logScrobble(message: string) {
  // 打包版没有控制台，结果同时写入数据目录，方便直接确认是否真的上报成功
  console.log('[网易云]', message)
  try {
    const file = join(resolveStorageRoot(), 'netease-scrobble.log')
    if (existsSync(file) && statSync(file).size > 1024 * 1024) writeFileSync(file, '')
    appendFileSync(file, `${new Date().toISOString()} ${message}\n`, 'utf8')
  } catch {
    // 写日志失败不影响打卡本身
  }
}

export async function scrobbleNetease(songId: string, playedSeconds: number, sourceId = '', totalSeconds = 0, name = '', artist = '') {
  loadSession()
  if (!sessionCookie || !songId) {
    logScrobble('跳过打卡：未登录或歌曲 id 为空')
    return false
  }
  const time = Math.max(1, Math.min(3600, Math.round(playedSeconds)))
  const total = Math.max(time, Math.round(totalSeconds || 0))
  const query = new URLSearchParams({ id: songId, time: String(time), total: String(total), sourceid: sourceId || songId })
  if (name) query.set('name', name)
  if (artist) query.set('artist', artist)
  try {
    const { body } = await requestApi(`/scrobble/v1?${query.toString()}`, sessionCookie)
    if (Number(body?.code) === 200) {
      logScrobble(`打卡成功（PLV/PLD）song=${songId} time=${time}s total=${total}s`)
      return true
    }
    logScrobble(`打卡（PLV/PLD）未通过，回退旧接口：${String(body?.msg || body?.code || '未知原因')}`)
  } catch (error: any) {
    logScrobble(`打卡（PLV/PLD）请求异常，回退旧接口：${error?.message || error}`)
  }
  const legacyQuery = new URLSearchParams({ id: songId, time: String(time), sourceid: sourceId || songId })
  const { body } = await requestApi(`/scrobble?${legacyQuery.toString()}`, sessionCookie)
  // 旧接口无论内部成功与否都会把 code 固定成 200，只能看 play 日志的真实返回
  const playCode = Number(body?.details?.play?.code)
  if (playCode !== 200) {
    logScrobble(`打卡失败：${JSON.stringify(body?.details || body).slice(0, 300)}`)
    return false
  }
  logScrobble(`打卡成功（旧接口）song=${songId} time=${time}s`)
  return true
}

function readLyricPayload(body: any) {
  return {
    lyric: String(body?.lrc?.lyric || ''),
    translation: String(body?.tlyric?.lyric || ''),
    // 逐字歌词：[行开始, 行长](字开始, 字长, 0)字…
    yrc: String(body?.yrc?.lyric || ''),
    ytlyric: String(body?.ytlyric?.lyric || '')
  }
}

// /lyric/new 带逐字时间轴；老接口没有逐字数据，作为兜底
async function fetchLyrics(songId: string) {
  let payload = { lyric: '', translation: '', yrc: '', ytlyric: '' }
  try {
    const { body } = await requestApi(`/lyric/new?id=${encodeURIComponent(songId)}`, sessionCookie)
    payload = readLyricPayload(body)
  } catch {
    // 逐字接口不可用时回退到普通歌词
  }
  if (!payload.lyric.trim()) {
    const { body } = await requestApi(`/lyric?id=${encodeURIComponent(songId)}`, sessionCookie)
    const legacy = readLyricPayload(body)
    payload = { ...legacy, yrc: payload.yrc, ytlyric: payload.ytlyric }
  }
  return payload
}

export async function getNeteaseLyrics(songId: string) {
  loadSession()
  return fetchLyrics(songId)
}

export interface TrackComment {
  id: string
  content: string
  likedCount: number
  time: number
  location: string
  nickname: string
  avatar: string
  replyCount: number
}

function mapComment(comment: any): TrackComment {
  return {
    id: String(comment?.commentId ?? comment?.id ?? ''),
    content: String(comment?.content || ''),
    likedCount: Number(comment?.likedCount) || 0,
    time: Number(comment?.time) || 0,
    // ipLocation 有时是字符串，有时是 { location, userId } 对象，直接 String() 会变成 [object Object]
    location: typeof comment?.ipLocation === 'string'
      ? comment.ipLocation
      : String(comment?.ipLocation?.location || ''),
    nickname: String(comment?.user?.nickname || ''),
    avatar: String(comment?.user?.avatarUrl || ''),
    replyCount: Number(comment?.replyCount ?? comment?.showFloorComment?.replyCount) || 0
  }
}

// 列表接口不返回每条评论的回复数：逐条补一次楼层总数，才有「查看 x 条回复」入口。
// 并发控制在 6 个，避免一次翻页同时压几十个请求。
async function fillReplyCounts(songId: string, items: TrackComment[]) {
  const pending: TrackComment[] = []
  const seen = new Set<string>()
  for (const item of items) {
    if (!item.id || item.replyCount || seen.has(item.id)) continue
    seen.add(item.id)
    pending.push(item)
  }
  let index = 0
  const workers = Array.from({ length: Math.min(6, pending.length) }, async () => {
    while (index < pending.length) {
      const item = pending[index++]
      try {
        const { body: floor } = await requestApi(`/comment/floor?parentCommentId=${encodeURIComponent(item.id)}&id=${encodeURIComponent(songId)}&type=0&limit=1`, sessionCookie)
        const count = Number(floor?.data?.totalCount ?? floor?.totalCount)
        if (Number.isFinite(count) && count > 0) item.replyCount = count
      } catch { /* 补不到回复数就不显示入口 */ }
    }
  })
  await Promise.all(workers)
}

// 歌曲评论：第一页附带热评，热评与普通评论都会补齐回复数。
// preview 给详情页封面卡片用：只要一条高赞评论，跳过整批楼层请求，避免进页面时干等。
export async function getNeteaseComments(songId: string, offset = 0, limit = 30, preview = false) {
  loadSession()
  const { body } = await requestApi(`/comment/music?id=${encodeURIComponent(songId)}&limit=${limit}&offset=${offset}`, sessionCookie)
  const hotMap = new Map<string, TrackComment>()
  for (const raw of Array.isArray(body?.hotComments) ? body.hotComments : []) {
    const item = mapComment(raw)
    if (item.id) hotMap.set(item.id, item)
  }
  // /comment/music 的热评只有十几条；首屏再取一次热评接口（最多 50 条），
  // 合并去重后按点赞数展示，避免高赞评论只出现一条。
  if (offset === 0 && !preview) {
    try {
      const { body: hotBody } = await requestApi(`/comment/hot?type=0&id=${encodeURIComponent(songId)}&limit=50`, sessionCookie)
      for (const raw of Array.isArray(hotBody?.hotComments) ? hotBody.hotComments : []) {
        const item = mapComment(raw)
        if (item.id && !hotMap.has(item.id)) hotMap.set(item.id, item)
      }
    } catch { /* 热评补取失败就沿用评论列表自带的 */ }
  }
  const hot = [...hotMap.values()].sort((a, b) => b.likedCount - a.likedCount)
  const comments = (Array.isArray(body?.comments) ? body.comments : []).map(mapComment)
  await fillReplyCounts(songId, preview ? hot.slice(0, 1) : [...hot, ...comments])
  return {
    total: Number(body?.total) || 0,
    hot,
    comments,
    hasMore: Boolean(body?.more)
  }
}

export async function getNeteaseCommentReplies(songId: string, parentCommentId: string, limit = 20, time = 0) {
  loadSession()
  // 楼层分页用 time 作为游标（第一页传 0），接口把列表放在 data 下
  const cursor = Number(time) > 0 ? `&time=${Math.floor(Number(time))}` : ''
  const { body } = await requestApi(`/comment/floor?parentCommentId=${encodeURIComponent(parentCommentId)}&id=${encodeURIComponent(songId)}&type=0&limit=${limit}${cursor}`, sessionCookie)
  const data = body?.data || body || {}
  const replies = (Array.isArray(data.comments) ? data.comments : []).map(mapComment)
  return {
    replies,
    total: Number(data.totalCount) || 0,
    hasMore: Boolean(data.hasMore),
    // 下一页游标：优先用接口返回的 time，否则取本条最后一条回复的时间
    time: Number(data.time) || (replies.length ? replies[replies.length - 1].time : 0)
  }
}

// 按「歌名 + 歌手」搜索最匹配的歌曲，再取歌词
function normalizeMatch(value: string) {
  return String(value || '')
    .toLowerCase()
    .replace(/[（(【\[].*?[）)】\]]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

export async function searchNeteaseLyrics(name: string, singer = '', duration = 0) {
  loadSession()
  const title = String(name || '').trim()
  if (!title) throw new Error('缺少歌曲名，无法搜索歌词')
  const keyword = [title, singer].filter(Boolean).join(' ').trim()
  const { body } = await requestApi(`/cloudsearch?keywords=${encodeURIComponent(keyword)}&type=1&limit=10`, sessionCookie)
  const songs = Array.isArray(body?.result?.songs) ? body.result.songs : []
  if (!songs.length) throw new Error('没有找到匹配的歌词')

  const targetTitle = normalizeMatch(title)
  const targetArtist = normalizeMatch(singer)
  const targetDuration = Number(duration) || 0
  const coverHints = /(cover|翻唱|原唱|伴奏|纯音乐|钢琴|吉他|dj|remix|女声|男声|深情|片段|铃声|加速|降速)/i
  const ranked = songs.map((song: any) => {
    const songTitle = normalizeMatch(song.name)
    const artist = normalizeMatch((song.ar || song.artists || []).map((item: any) => item.name).join(' '))
    let score = 0
    if (songTitle && songTitle === targetTitle) score += 6
    else if (songTitle && targetTitle && (songTitle.includes(targetTitle) || targetTitle.includes(songTitle))) score += 3
    if (targetArtist && artist.includes(targetArtist)) score += 4
    // 时长匹配能有效排除翻唱、Live、剪辑版
    if (targetDuration > 0) {
      const songDuration = Number(song.dt || song.duration || 0) / 1000
      if (songDuration > 0) {
        const diff = Math.abs(songDuration - targetDuration)
        if (diff <= 3) score += 5
        else if (diff <= 8) score += 2
        else if (diff > 25) score -= 3
      }
    }
    if (coverHints.test(String(song.name || ''))) score -= 4
    return { song, score }
  }).sort((a: any, b: any) => b.score - a.score)

  const candidates = ranked.filter((item: any) => item.score > 0).slice(0, 4)
  if (!candidates.length) candidates.push(...ranked.slice(0, 3))
  for (const item of candidates) {
    try {
      const payload = await fetchLyrics(item.song.id)
      if (payload.lyric.trim()) return payload
    } catch {
      // 换下一首候选继续找
    }
  }
  throw new Error('没有找到匹配的歌词')
}

// 与官方客户端一致的音质档位；歌曲没有该档位时服务端会自动降级
const SONG_LEVELS = ['standard', 'higher', 'exhigh', 'lossless', 'hires', 'jyeffect', 'vivid']

export async function getNeteaseSongUrl(songId: string, level = 'exhigh') {
  loadSession()
  const safeLevel = SONG_LEVELS.includes(level) ? level : 'exhigh'
  const { body } = await requestApi(`/song/url/v1?id=${encodeURIComponent(songId)}&level=${safeLevel}&randomCNIP=true&https=true`, sessionCookie)
  const song = body?.data?.[0]
  const url = String(song?.url || '')
  if (Number(body?.code) !== 200 || !url) throw new Error(body?.msg || '这首歌暂时无法播放（可能需要会员或版权受限）')
  const trialStart = Number(song?.freeTrialInfo?.start)
  const trialEnd = Number(song?.freeTrialInfo?.end)
  const trialSeconds = Number.isFinite(trialEnd) && trialEnd > 0
    ? Math.max(1, Math.round(trialEnd - (Number.isFinite(trialStart) ? trialStart : 0)))
    : 0
  return {
    url: url.replace(/^http:/, 'https:'),
    trialSeconds,
    // 服务端可能降级，回传实际档位与码率供界面提示
    quality: { level: String(song?.level || safeLevel), bitrate: Number(song?.br) || 0 }
  }
}
