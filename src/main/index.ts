import { app, BrowserWindow, ipcMain, Menu, nativeImage, screen, session, shell, Tray } from 'electron'
import { join, dirname } from 'path'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, utimesSync, writeFileSync } from 'fs'
import { mkdir, readdir, rename, rm, stat, writeFile } from 'fs/promises'

// 修复 Windows 下控制台日志中文乱码：强制 stdout/stderr 使用 UTF-8
if (process.platform === 'win32') {
  try {
    const { stdout, stderr } = process
    ;(stdout as any).setDefaultEncoding?.('utf8')
    ;(stderr as any).setDefaultEncoding?.('utf8')
  } catch {}
}
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { beginNeteaseLogin, getNeteaseCollectionTracks, getNeteaseCommentReplies, getNeteaseComments, getNeteaseHeartbeat, getNeteaseLibrary, getNeteaseLikedSongs, getNeteaseLoginState, getNeteaseLyrics, getNeteasePersonalFm, getNeteaseSessionInfo, getNeteaseSongUrl, hasNeteaseSession, logoutNetease, neteaseCacheDir, scrobbleNetease, searchNetease, searchNeteaseLyrics, setNeteaseLike, stopNeteaseApi } from './netease-api'
import { beginSodaLogin, getSodaComments, getSodaLyrics, getSodaPcLibrary, getSodaPcLikedTracks, getSodaPlaylistTracks, getSodaRecommendations, getSodaSongUrl, getSodaLoginState, hasSodaSession, logoutSoda, refreshSodaSessionInfo, searchSodaPlaylists, setSodaLike } from './soda-api'
import { closeAllSignerSessions, stopSignerAssets } from './soda-signer'
import { getQishuiAudio, getQishuiFeedTracks, getQishuiLyrics, getQishuiPlaylistTracks, getQishuiSearchPlaylists } from './qishui-api'
import { searchOnlineLyrics } from './lyrics'
import { beginQqLogin, getQqAutoplay, getQqComments, getQqLikedSongs, getQqLibrary, getQqPlaylistTracks, getQqRadar, getQqRecommendedPlaylists, getQqSessionInfo, getQqSongUrl, logoutQq, searchQq, setQqLike, startQqApi } from './qq-api'

// 汽水取流：车机协议优先（登录后按账号权限下发），失败回退分享页 H5（自带签名过期重试）
async function resolveSodaPlayback(songId: string, quality?: string, force?: boolean) {
  try {
    return await getQishuiAudio(songId, quality)
  } catch (error: any) {
    console.warn('[汽水] 车机音源取流失败，回退 H5:', error?.message || error)
    return getSodaSongUrl(songId, quality, Boolean(force))
  }
}

// 透明窗口默认退回灰度抗锯齿，强制 LCD 次像素渲染让小字号中文更清晰
if (process.platform === 'win32') {
  app.commandLine.appendSwitch('enable-lcd-text')
}
// 数据统一放在 userData/data：收藏、两个平台的登录态与缓存都在这里。
// 安装目录/工作目录在打包后可能无写权限（如 Program Files），不再允许自选目录
const DATA_DIR = join(app.getPath('userData'), 'data')
const SETTINGS_FILE = join(app.getPath('userData'), 'app-settings.json')

type AppSettings = {
  // 旧版允许自选数据目录，现在只作为一次性迁移的来源保留，不再提供修改入口
  dataDir?: string
  platform?: 'netease' | 'soda' | 'qq'
  onboardingDone?: boolean
  // 桌面歌词悬浮条最后一次拖到的位置
  lyricsPos?: { x: number; y: number }
}

function readAppSettings(): AppSettings {
  try {
    if (!existsSync(SETTINGS_FILE)) return {}
    const parsed = JSON.parse(readFileSync(SETTINGS_FILE, 'utf-8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch (e) {
    console.warn('[Data] 读取设置失败:', e)
    return {}
  }
}

// 平台选择由主进程落盘：渲染进程的 localStorage 按端口分域，开发时端口变化会丢
function saveAppSettings() {
  try {
    writeFileSync(SETTINGS_FILE, JSON.stringify(appSettings, null, 2), 'utf-8')
  } catch (e) {
    console.warn('[Data] 保存设置失败:', e)
  }
}

const appSettings = readAppSettings()
try { mkdirSync(DATA_DIR, { recursive: true }) } catch (e) { console.warn('[Data] 创建数据目录失败:', e) }

function favoritesFile(): string {
  return join(DATA_DIR, 'favorites.json')
}

// 旧版把数据分散在 userData 根目录、开发期项目目录和自选目录，
// 统一收进 userData/data；保留旧文件的修改时间，退出标记与登录态的先后关系不变
function copyPreservingTime(from: string, to: string, label: string) {
  mkdirSync(dirname(to), { recursive: true })
  // 先写临时文件再改名：复制中途失败（磁盘满、被杀进程）不会留下半个收藏或登录态
  const temp = `${to}.migrating`
  copyFileSync(from, temp)
  try {
    const { atime, mtime } = statSync(from)
    utimesSync(temp, atime, mtime)
  } catch { /* 时间戳保留失败不影响数据本身 */ }
  renameSync(temp, to)
  console.log('[Data] 已迁移' + label + ':', from, '→', to)
}

function migrateFile(from: string, to: string, label: string) {
  try {
    if (!existsSync(from) || existsSync(to)) return
    copyPreservingTime(from, to, label)
  } catch (e) {
    console.warn('[Data] 迁移' + label + '失败（不影响使用）:', e)
  }
}

// 登录态/退出标记可能同时存在于多处，取最新的一份迁入；
// 目标已经更新时跳过，避免旧副本覆盖新数据
function migrateNewest(froms: string[], to: string, label: string) {
  try {
    let best: { file: string; mtime: number } | null = null
    for (const file of froms) {
      try {
        const mtime = statSync(file).mtimeMs
        if (!best || mtime > best.mtime) best = { file, mtime }
      } catch { /* 该位置没有这份数据 */ }
    }
    if (!best) return
    try {
      if (statSync(to).mtimeMs >= best.mtime) return
    } catch { /* 目标还不存在 */ }
    copyPreservingTime(best.file, to, label)
  } catch (e) {
    console.warn('[Data] 迁移' + label + '失败（不影响使用）:', e)
  }
}

function migrateCacheDirFrom(root: string) {
  const from = join(root, 'netease-cache')
  const to = join(DATA_DIR, 'netease-cache')
  try {
    if (!existsSync(from) || existsSync(to)) return
    mkdirSync(DATA_DIR, { recursive: true })
    try {
      renameSync(from, to)
    } catch {
      // 跨盘或文件被占用时退回复制，旧目录留待系统清理
      cpSync(from, to, { recursive: true })
    }
    console.log('[Data] 已迁移网易云缓存:', from, '→', to)
  } catch (e) {
    console.warn('[Data] 迁移网易云缓存失败（不影响使用）:', e)
  }
}

try {
  const legacyAppDir = is.dev ? process.cwd() : dirname(app.getPath('exe'))
  const legacyRoots = new Set<string>([app.getPath('userData'), legacyAppDir])
  if (typeof appSettings.dataDir === 'string' && appSettings.dataDir) legacyRoots.add(appSettings.dataDir)
  const roots = [...legacyRoots].filter((root) => root && root !== DATA_DIR)

  for (const root of roots) {
    migrateFile(join(root, 'data', 'favorites.json'), favoritesFile(), '收藏数据')
    migrateFile(join(root, 'favorites.json'), favoritesFile(), '收藏数据')
  }
  migrateNewest(roots.map((root) => join(root, 'netease-session.bin')), join(DATA_DIR, 'netease-session.bin'), '网易云登录状态')
  migrateNewest(roots.map((root) => join(root, 'netease-session.logged-out')), join(DATA_DIR, 'netease-session.logged-out'), '网易云退出标记')
  migrateNewest(roots.map((root) => join(root, 'soda-session.bin')), join(DATA_DIR, 'soda-session.bin'), '汽水登录状态')
  migrateNewest(roots.map((root) => join(root, 'soda-session.logged-out')), join(DATA_DIR, 'soda-session.logged-out'), '汽水退出标记')
  for (const root of roots) migrateCacheDirFrom(root)
} catch (e) {
  console.warn('[Data] 旧数据迁移失败（不影响使用）:', e)
}

console.log('[Data] DATA_DIR:', DATA_DIR)
console.log('[Data] FAVORITES_FILE:', favoritesFile())

async function dirSize(dir: string): Promise<number> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    let total = 0
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        total += await dirSize(full)
      } else if (entry.isFile()) {
        try { total += (await stat(full)).size } catch { /* 文件刚好被删除 */ }
      }
    }
    return total
  } catch {
    return 0
  }
}

async function measureCacheBytes(): Promise<number> {
  let http = 0
  try { http = await session.defaultSession.getCacheSize() } catch (e) { console.warn('[Cache] 读取 HTTP 缓存失败:', e) }
  return http + await dirSize(neteaseCacheDir())
}

// 设置面板每次打开都会问一次，30 秒内直接复用上次结果，避免反复遍历整棵缓存目录
const CACHE_SIZE_TTL = 30_000
let cacheSizeCache: { bytes: number; at: number } | null = null
let cacheSizeProbe: Promise<number> | null = null

async function totalCacheBytes(): Promise<number> {
  if (cacheSizeCache && Date.now() - cacheSizeCache.at < CACHE_SIZE_TTL) return cacheSizeCache.bytes
  if (!cacheSizeProbe) {
    cacheSizeProbe = measureCacheBytes()
      .then((bytes) => {
        cacheSizeCache = { bytes, at: Date.now() }
        return bytes
      })
      .finally(() => { cacheSizeProbe = null })
  }
  return cacheSizeProbe
}

let mainWindow: BrowserWindow | null = null
// Windows 的透明窗口 setFullScreen() 后 Electron 不更新 isFullScreen()，也不会发
// enter/leave-full-screen 事件；全屏状态和全屏前的尺寸只能由主进程自己记
let windowFullscreen = false
let fullscreenWasMaximized = false

function sendMaximized(maximized: boolean) {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.send('window:maximized-change', maximized)
}

function sendFullscreen(fullscreen: boolean) {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.send('window:fullscreen-change', fullscreen)
}

function enterFullscreen(): boolean {
  if (!mainWindow || mainWindow.isDestroyed() || windowFullscreen) return Boolean(mainWindow)
  fullscreenWasMaximized = mainWindow.isMaximized()
  windowFullscreen = true
  mainWindow.setFullScreen(true)
  sendFullscreen(true)
  return true
}

function leaveFullscreen(): boolean {
  if (!mainWindow || mainWindow.isDestroyed() || !windowFullscreen) return false
  const wasMaximized = fullscreenWasMaximized
  windowFullscreen = false
  fullscreenWasMaximized = false
  // 透明窗口的原生退出全屏会自己把尺寸收回去；再 setBounds 反而每轮涨 2px
  mainWindow.setFullScreen(false)
  sendFullscreen(false)
  if (wasMaximized) {
    setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed() || windowFullscreen) return
      mainWindow.maximize()
      sendMaximized(true)
    }, 180)
  }
  return false
}

// 最大化 / 还原完全以窗口当前状态为准，不做额外补尺寸：
// 之前的“记住最大化前尺寸再 setBounds”会被伪全屏的尺寸污染，导致还原不回去
function toggleMainWindowMaximize() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (windowFullscreen) {
    leaveFullscreen()
    return
  }
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize()
    sendMaximized(false)
  } else {
    mainWindow.maximize()
    sendMaximized(true)
  }
}

// ---- 系统托盘：常驻图标 + 玻璃小面板 ----
type TrayPlayerState = {
  title: string
  artist: string
  cover: string
  playing: boolean
  // 切歌取流中：桌面歌词条据此显示 logo 跳动动画
  loading: boolean
  hasTrack: boolean
  platform: 'netease' | 'soda' | 'qq'
  vip: string
  // 桌面歌词悬浮条用：当前歌词行与收藏状态
  lyric: string
  favorite: boolean
}

const EMPTY_TRAY_STATE: TrayPlayerState = {
  title: '',
  artist: '',
  cover: '',
  playing: false,
  loading: false,
  hasTrack: false,
  platform: 'netease',
  vip: '',
  lyric: '',
  favorite: false
}
const TRAY_PANEL_WIDTH = 340
const TRAY_PANEL_HEIGHT = 172

let tray: Tray | null = null
let trayPanel: BrowserWindow | null = null
let trayState: TrayPlayerState = { ...EMPTY_TRAY_STATE }
let isQuitting = false
let trayPanelHiddenAt = 0
let lastTrayToggleAt = 0

// ---- 桌面歌词：独立置顶的细长悬浮条 ----
const LYRIC_BAR_WIDTH = 360
const LYRIC_BAR_HEIGHT = 82
const LYRIC_BAR_ACTIONS = new Set(['prev', 'toggle', 'next', 'like'])
let lyricBar: BrowserWindow | null = null
let lyricMoveTimer: ReturnType<typeof setTimeout> | null = null

function showMainWindow() {
  if (trayPanel && !trayPanel.isDestroyed()) trayPanel.hide()
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function sendTrayState(state: TrayPlayerState) {
  trayState = { ...EMPTY_TRAY_STATE, ...state }
  if (trayPanel && !trayPanel.isDestroyed()) trayPanel.webContents.send('tray:state', trayState)
  if (lyricBar && !lyricBar.isDestroyed()) lyricBar.webContents.send('lyric:state', trayState)
  tray?.setToolTip(trayState.hasTrack ? `${trayState.title} — ${trayState.artist}` : 'DaFen Radio')
}

function trayPanelAnchor() {
  const trayBounds = tray!.getBounds()
  const display = trayBounds.width > 0 && trayBounds.height > 0
    ? screen.getDisplayMatching(trayBounds)
    : screen.getPrimaryDisplay()
  return { trayBounds, workArea: display.workArea }
}

function positionTrayPanel() {
  if (!tray || !trayPanel || trayPanel.isDestroyed()) return
  const { trayBounds, workArea } = trayPanelAnchor()
  const hasTrayBounds = trayBounds.width > 0 && trayBounds.height > 0
  const centerX = hasTrayBounds ? trayBounds.x + trayBounds.width / 2 : workArea.x + workArea.width - TRAY_PANEL_WIDTH / 2 - 12
  let x = Math.round(centerX - TRAY_PANEL_WIDTH / 2)
  let y = hasTrayBounds ? trayBounds.y - TRAY_PANEL_HEIGHT - 8 : workArea.y + workArea.height - TRAY_PANEL_HEIGHT - 8
  // 托盘在屏幕顶部时翻到下方；上下都放不下时贴住工作区边缘
  if (hasTrayBounds && y < workArea.y) y = trayBounds.y + trayBounds.height + 8
  x = Math.max(workArea.x + 8, Math.min(x, workArea.x + workArea.width - TRAY_PANEL_WIDTH - 8))
  y = Math.max(workArea.y + 8, Math.min(y, workArea.y + workArea.height - TRAY_PANEL_HEIGHT - 8))
  trayPanel.setPosition(x, y, false)
}

function createTrayPanel() {
  const panel = new BrowserWindow({
    width: TRAY_PANEL_WIDTH,
    height: TRAY_PANEL_HEIGHT,
    show: false,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true
    }
  })

  panel.setAlwaysOnTop(true, 'pop-up-menu')
  panel.on('blur', () => {
    // 点托盘再点面板时，blur 会先于 click 触发；稍等一拍，让托盘 click 自己决定开合
    setTimeout(() => {
      if (!trayPanel || trayPanel.isDestroyed() || trayPanel.isFocused()) return
      if (!trayPanel.isVisible()) return
      trayPanel.hide()
      trayPanelHiddenAt = Date.now()
    }, 140)
  })
  panel.on('closed', () => {
    trayPanel = null
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    const url = new URL(process.env['ELECTRON_RENDERER_URL'])
    url.searchParams.set('tray', '1')
    panel.loadURL(url.toString())
  } else {
    panel.loadFile(join(__dirname, '../renderer/index.html'), { query: { tray: '1' } })
  }

  trayPanel = panel
}

function toggleTrayPanel() {
  if (!tray) return
  const now = Date.now()
  if (now - lastTrayToggleAt < 250) return
  lastTrayToggleAt = now

  if (trayPanel && !trayPanel.isDestroyed() && trayPanel.isVisible()) {
    trayPanel.hide()
    trayPanelHiddenAt = Date.now()
    return
  }
  if (now - trayPanelHiddenAt < 220) return

  if (!trayPanel || trayPanel.isDestroyed()) createTrayPanel()
  positionTrayPanel()
  trayPanel?.show()
  trayPanel?.focus()
  trayPanel?.webContents.send('tray:state', trayState)
}

// 桌面歌词条记住拖动位置；换显示器后夹回可见工作区
function clampLyricPos(x: number, y: number) {
  const { workArea } = screen.getDisplayNearestPoint({ x, y })
  return {
    x: Math.round(Math.min(Math.max(x, workArea.x), workArea.x + workArea.width - LYRIC_BAR_WIDTH)),
    y: Math.round(Math.min(Math.max(y, workArea.y), workArea.y + workArea.height - LYRIC_BAR_HEIGHT))
  }
}

function defaultLyricPos() {
  const { workArea } = screen.getPrimaryDisplay()
  return {
    x: Math.round(workArea.x + (workArea.width - LYRIC_BAR_WIDTH) / 2),
    y: workArea.y + workArea.height - LYRIC_BAR_HEIGHT - 24
  }
}

function sendLyricVisibility(visible: boolean) {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return
  mainWindow.webContents.send('lyric:visibility', visible)
}

function createLyricBar() {
  const saved = appSettings.lyricsPos
  const pos = saved ? clampLyricPos(saved.x, saved.y) : defaultLyricPos()
  const bar = new BrowserWindow({
    width: LYRIC_BAR_WIDTH,
    height: LYRIC_BAR_HEIGHT,
    x: pos.x,
    y: pos.y,
    show: false,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true
    }
  })

  bar.setAlwaysOnTop(true, 'floating')
  bar.webContents.on('did-finish-load', () => {
    if (!bar.isDestroyed()) bar.webContents.send('lyric:state', trayState)
  })
  bar.on('moved', () => {
    if (lyricMoveTimer) clearTimeout(lyricMoveTimer)
    lyricMoveTimer = setTimeout(() => {
      if (!lyricBar || lyricBar.isDestroyed()) return
      const [x, y] = lyricBar.getPosition()
      appSettings.lyricsPos = { x, y }
      saveAppSettings()
    }, 400)
  })
  bar.on('closed', () => {
    // Alt+F4 等系统方式关掉时，也要把主界面的开关状态改回来
    if (lyricMoveTimer) { clearTimeout(lyricMoveTimer); lyricMoveTimer = null }
    lyricBar = null
    sendLyricVisibility(false)
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    const url = new URL(process.env['ELECTRON_RENDERER_URL'])
    url.searchParams.set('lyric', '1')
    bar.loadURL(url.toString())
  } else {
    bar.loadFile(join(__dirname, '../renderer/index.html'), { query: { lyric: '1' } })
  }

  lyricBar = bar
}

function toggleLyricBar(): boolean {
  if (lyricBar && !lyricBar.isDestroyed() && lyricBar.isVisible()) {
    lyricBar.hide()
    sendLyricVisibility(false)
    return false
  }
  if (!lyricBar || lyricBar.isDestroyed()) createLyricBar()
  // 不抢焦点：用户正在别的窗口工作时点开歌词也只是浮在上面
  lyricBar!.showInactive()
  lyricBar!.webContents.send('lyric:state', trayState)
  sendLyricVisibility(true)
  return true
}

function hideLyricBar() {
  if (!lyricBar || lyricBar.isDestroyed()) return
  lyricBar.hide()
  sendLyricVisibility(false)
}

function createTray() {
  if (tray) return
  const iconPath = join(__dirname, '../../resources/icon.ico')
  const icon = nativeImage.createFromPath(iconPath)
  tray = new Tray(icon.isEmpty() ? join(__dirname, '../../resources/icon-32.png') : icon)
  tray.setToolTip('DaFen Radio')
  tray.on('click', () => toggleTrayPanel())
  tray.on('right-click', () => {
    tray?.popUpContextMenu(Menu.buildFromTemplate([
      { label: '显示主窗口', click: () => showMainWindow() },
      { type: 'separator' },
      { label: '退出 DaFen Radio', click: () => { isQuitting = true; app.quit() } }
    ]))
  })
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1162,
    height: 705,
    minWidth: 1162,
    minHeight: 705,
    maxHeight: 900,
    show: false,
    frame: false,
    titleBarStyle: 'hidden',
    transparent: true,
    backgroundColor: '#00000000',
    icon: join(__dirname, '../../resources/icon.ico'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true
    }
  })

  mainWindow.on('maximize', () => sendMaximized(true))
  mainWindow.on('unmaximize', () => sendMaximized(false))
  // 关闭按钮收进托盘：真正退出只走托盘菜单或 app.quit()
  mainWindow.on('close', (event) => {
    if (isQuitting || !tray) return
    event.preventDefault()
    if (windowFullscreen) leaveFullscreen()
    mainWindow?.hide()
    if (trayPanel && !trayPanel.isDestroyed() && trayPanel.isVisible()) trayPanel.hide()
  })
  mainWindow.on('closed', () => {
    mainWindow = null
    // 窗口重建后不能沿用上一轮的全屏标记，否则会把普通窗口当成全屏处理
    windowFullscreen = false
    fullscreenWasMaximized = false
    closeAllSignerSessions()
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
  })

  // 原生全屏事件只在部分平台/窗口类型下触发；透明窗口靠 enterFullscreen/leaveFullscreen 自己同步
  mainWindow.on('enter-full-screen', () => {
    windowFullscreen = true
    sendFullscreen(true)
  })
  mainWindow.on('leave-full-screen', () => {
    windowFullscreen = false
    sendFullscreen(false)
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// 单实例：关闭窗口只是收进托盘，再点启动图标应唤回原窗口而不是开第二个应用
// 开发模式不取锁：托盘里的安装版占用同一个 userData 锁时，开发版会立即退出看不到界面
const hasSingleInstanceLock = is.dev || app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => showMainWindow())
}

// 封面取色用的色彩换算：先按色相归类，再压回适合浅色界面的明度区间
function rgbToHsl(r: number, g: number, b: number) {
  const red = r / 255, green = g / 255, blue = b / 255
  const max = Math.max(red, green, blue), min = Math.min(red, green, blue)
  const l = (max + min) / 2
  if (max === min) return { h: 0, s: 0, l }
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h: number
  if (max === red) h = (green - blue) / d + (green < blue ? 6 : 0)
  else if (max === green) h = (blue - red) / d + 2
  else h = (red - green) / d + 4
  return { h: h * 60, s, l }
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = l - c / 2
  let rgb: [number, number, number]
  if (hue < 60) rgb = [c, x, 0]
  else if (hue < 120) rgb = [x, c, 0]
  else if (hue < 180) rgb = [0, c, x]
  else if (hue < 240) rgb = [0, x, c]
  else if (hue < 300) rgb = [x, 0, c]
  else rgb = [c, 0, x]
  return [
    Math.round((rgb[0] + m) * 255),
    Math.round((rgb[1] + m) * 255),
    Math.round((rgb[2] + m) * 255)
  ]
}

app.whenReady().then(() => {
  if (!hasSingleInstanceLock) return
  electronApp.setAppUserModelId('com.dafen.radio')
  void startQqApi(DATA_DIR).catch(error => console.error('[QQ音乐] 本地接口启动失败:', error))

  // 汽水音源放在抖音 CDN：请求只要带 Referer 就回 403 HTML，媒体元素又无法用
  // referrerPolicy 关掉它，只能在网络层剥掉，否则 <audio> 会报 Format error。
  // 车机协议下发的地址还会落在 365yg / bytefcdn 等同类 CDN 上。
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: [
      '*://*.douyinvod.com/*',
      '*://*.365yg.com/*',
      '*://*.douyinscdn.com/*',
      '*://*.bytefcdn.com/*',
      '*://*.byteicdn.com/*',
      '*://*.ibytedtos.com/*'
    ] },
    (details, callback) => {
      const headers: Record<string, string> = { ...details.requestHeaders }
      for (const key of Object.keys(headers)) {
        const name = key.toLowerCase()
        if (name === 'referer' || name === 'sec-fetch-site') delete headers[key]
      }
      callback({ requestHeaders: headers })
    }
  )

  // 记住上次选择的平台：同步读取，首帧就能套用正确主题
  ipcMain.on('settings:platform-sync', (event) => {
    event.returnValue = appSettings.platform || ''
  })
  const persistPlatform = (platform: string) => {
    if (platform !== 'netease' && platform !== 'soda' && platform !== 'qq') return
    if (appSettings.platform === platform) return
    appSettings.platform = platform
    saveAppSettings()
  }
  ipcMain.on('settings:set-platform', (_, platform: string) => persistPlatform(platform))
  // 同步版本：切完平台立刻退出应用也不会丢，重启后仍然是刚选的平台
  ipcMain.on('settings:set-platform-sync', (event, platform: string) => {
    persistPlatform(platform)
    event.returnValue = true
  })

  // 引导是否看完也存在主进程：localStorage 跟着页面来源走，开发换端口或多开会丢
  ipcMain.on('settings:onboarding-sync', (event) => {
    event.returnValue = Boolean(appSettings.onboardingDone)
  })
  ipcMain.on('settings:set-onboarding-done', () => {
    if (appSettings.onboardingDone) return
    appSettings.onboardingDone = true
    saveAppSettings()
  })

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  // 窗口控制
  ipcMain.on('window:minimize', () => mainWindow?.minimize())
  ipcMain.on('window:maximize', () => toggleMainWindowMaximize())
  ipcMain.on('window:restore', () => {
    if (windowFullscreen) {
      leaveFullscreen()
      return
    }
    mainWindow?.unmaximize()
    sendMaximized(false)
  })
  ipcMain.handle('window:isMaximized', () => Boolean(mainWindow?.isMaximized()))
  ipcMain.handle('window:isFullscreen', () => windowFullscreen || Boolean(mainWindow?.isFullScreen()))
  ipcMain.on('window:close', () => mainWindow?.close())

  // 托盘面板：渲染进程同步播放状态，面板按钮回传给主窗口执行
  ipcMain.on('tray:state', (_, state: TrayPlayerState) => sendTrayState(state))
  ipcMain.handle('tray:get-state', () => trayState)
  ipcMain.on('tray:control', (_, action: string) => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (action !== 'prev' && action !== 'toggle' && action !== 'next' && action !== 'like') return
    mainWindow.webContents.send('tray:command', action)
  })
  ipcMain.on('tray:show-main', () => showMainWindow())

  // 桌面歌词条：开关、状态、控制回传
  ipcMain.handle('lyric:toggle', () => toggleLyricBar())
  ipcMain.handle('lyric:is-visible', () => Boolean(lyricBar && !lyricBar.isDestroyed() && lyricBar.isVisible()))
  ipcMain.handle('lyric:get-state', () => trayState)
  ipcMain.on('lyric:hide', () => hideLyricBar())
  ipcMain.on('lyric:show-main', () => showMainWindow())
  ipcMain.on('lyric:control', (_, action: string) => {
    if (!LYRIC_BAR_ACTIONS.has(action)) return
    if (!mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send('lyric:command', action)
  })

  // 全屏控制：以主进程记录的状态为准，避免透明窗口 isFullScreen() 失真
  ipcMain.handle('window:exitFullscreen', () => leaveFullscreen())
  ipcMain.handle('window:toggleFullscreen', () => {
    return windowFullscreen ? leaveFullscreen() : enterFullscreen()
  })

  // 窗口置顶
  ipcMain.handle('window:setAlwaysOnTop', (_, enable: boolean) => {
    mainWindow?.setAlwaysOnTop(Boolean(enable))
    return { success: true, data: Boolean(mainWindow?.isAlwaysOnTop()) }
  })

  // 设置页：数据目录与缓存
  ipcMain.handle('app:info', () => ({
    success: true,
    data: { version: app.getVersion(), dataDir: DATA_DIR }
  }))
  ipcMain.handle('app:openDataDir', async () => {
    try {
      mkdirSync(DATA_DIR, { recursive: true })
      const error = await shell.openPath(DATA_DIR)
      return error ? { success: false, error } : { success: true }
    } catch (error: any) {
      return { success: false, error: error?.message || '打开数据目录失败' }
    }
  })
  // 缓存 = Chromium 的 HTTP 缓存 + 网易云接口的 netease-cache（同时充当 worker 临时目录）
  ipcMain.handle('app:cacheInfo', async () => {
    try {
      return { success: true, data: { bytes: await totalCacheBytes() } }
    } catch (error: any) {
      return { success: false, error: error?.message || '读取缓存大小失败' }
    }
  })
  ipcMain.handle('app:clearCache', async () => {
    try {
      // 清理前后都强制实测，不能拿 TTL 缓存算释放量
      const before = await measureCacheBytes()
      try { await session.defaultSession.clearCache() } catch (e) { console.warn('[Cache] 清理 HTTP 缓存失败:', e) }
      const cacheDir = neteaseCacheDir()
      try { await rm(cacheDir, { recursive: true, force: true }) } catch (e) { console.warn('[Cache] 删除网易云缓存失败:', e) }
      try { await mkdir(cacheDir, { recursive: true }) } catch (e) { console.warn('[Cache] 重建网易云缓存目录失败:', e) }
      const after = await measureCacheBytes()
      cacheSizeCache = { bytes: after, at: Date.now() }
      return { success: true, data: { freedBytes: Math.max(0, before - after), bytes: after } }
    } catch (error: any) {
      return { success: false, error: error?.message || '清理缓存失败' }
    }
  })

  // 搜索
  ipcMain.handle('netease:search', async (_, keyword: string) => {
    try {
      const status = await getNeteaseSessionInfo()
      if (!status.connected) throw new Error('网易云音乐未登录，请先扫码登录后再搜索')
      return { success: true, data: await searchNetease(keyword) }
    }
    catch (error: any) { return { success: false, error: error.message } }
  })
  ipcMain.handle('qq:search', async (_, keyword: string) => {
    try { return { success: true, data: await searchQq(keyword) } }
    catch (error: any) { return { success: false, error: error?.message || 'QQ 音乐搜索失败' } }
  })
  ipcMain.handle('qq:library', async () => {
    try { return { success: true, data: await getQqLibrary() } }
    catch (error: any) { return { success: false, error: error?.message || 'QQ 音乐歌单读取失败' } }
  })
  ipcMain.handle('qq:recommend', async () => {
    try { return { success: true, data: await getQqRecommendedPlaylists() } }
    catch (error: any) { return { success: false, error: error?.message || 'QQ 音乐推荐歌单读取失败' } }
  })
  ipcMain.handle('qq:playlist', async (_, id: string, liked = false) => {
    try { return { success: true, data: await getQqPlaylistTracks(id, Boolean(liked)) } }
    catch (error: any) { return { success: false, error: error?.message || 'QQ 音乐歌单读取失败' } }
  })
  ipcMain.handle('qq:liked', async () => {
    try { return { success: true, data: await getQqLikedSongs() } }
    catch (error: any) { return { success: false, error: error?.message || 'QQ 音乐收藏读取失败' } }
  })
  ipcMain.handle('qq:autoplay', async (_, seedIds: number[], limit?: number) => {
    try { return { success: true, data: await getQqAutoplay(seedIds, limit) } }
    catch (error: any) { return { success: false, error: error?.message || 'QQ 音乐心动队列读取失败' } }
  })
  ipcMain.handle('qq:radar', async (_, page = 1) => {
    try { return { success: true, data: await getQqRadar(page) } }
    catch (error: any) { return { success: false, error: error?.message || 'QQ 音乐推荐播放加载失败' } }
  })
  ipcMain.handle('qq:comments', async (_, songId: string, offset = 0, limit = 50) => {
    try { return { success: true, data: await getQqComments(songId, offset, limit) } }
    catch (error: any) { return { success: false, error: error?.message || 'QQ 音乐评论读取失败' } }
  })
  ipcMain.handle('qq:like', async (_, songId: number, songMid: string, liked: boolean) => {
    try { return { success: true, data: await setQqLike(songId, songMid, Boolean(liked)) } }
    catch (error: any) { return { success: false, error: error?.message || 'QQ 音乐收藏同步失败' } }
  })
  ipcMain.handle('qq:loginQr', async () => {
    try { return { success: true, data: await beginQqLogin() } }
    catch (error: any) { return { success: false, error: error?.message || 'QQ 音乐二维码获取失败' } }
  })
  ipcMain.handle('qq:sessionInfo', async () => ({ success: true, data: await getQqSessionInfo() }))
  ipcMain.handle('qq:logout', async () => {
    try { await logoutQq(); return { success: true } }
    catch (error: any) { return { success: false, error: error?.message || 'QQ 音乐退出登录失败' } }
  })
  ipcMain.handle('netease:library', async () => {
    try { return { success: true, data: await getNeteaseLibrary() } }
    catch (error: any) { return { success: false, error: error.message } }
  })
  ipcMain.handle('netease:collection', async (_, kind: string, collectionId: string) => {
    try { return { success: true, data: await getNeteaseCollectionTracks(kind, collectionId) } }
    catch (error: any) { return { success: false, error: error.message } }
  })
  ipcMain.handle('netease:liked', async () => {
    try { return { success: true, data: await getNeteaseLikedSongs() } }
    catch (error: any) { return { success: false, error: error.message } }
  })
  ipcMain.handle('netease:heartbeat', async (_, songId: string, playlistId: string, count?: number) => {
    try { return { success: true, data: await getNeteaseHeartbeat(songId, playlistId, count) } }
    catch (error: any) { return { success: false, error: error.message } }
  })
  ipcMain.handle('netease:personal-fm', async (_, count?: number) => {
    try { return { success: true, data: await getNeteasePersonalFm(count) } }
    catch (error: any) { return { success: false, error: error.message } }
  })
  ipcMain.handle('netease:like', async (_, songId: string, like: boolean) => {
    try { return { success: true, data: await setNeteaseLike(songId, like) } }
    catch (error: any) { return { success: false, error: error.message } }
  })
  ipcMain.handle('netease:scrobble', async (_, songId: string, playedSeconds: number, sourceId?: string, totalSeconds?: number, name?: string, artist?: string) => {
    try { return { success: true, data: await scrobbleNetease(songId, playedSeconds, sourceId, totalSeconds, name, artist) } }
    catch (error: any) { return { success: false, error: error.message } }
  })
  ipcMain.handle('netease:lyrics', async (_, songId: string) => {
    try { return { success: true, data: await getNeteaseLyrics(songId) } }
    catch (error: any) { return { success: false, error: error.message } }
  })
  ipcMain.handle('netease:lyricsSearch', async (_, name: string, singer: string, duration: number) => {
    try {
      const online = await searchOnlineLyrics(name, singer, duration)
      if (online?.lyric) return { success: true, data: online }
      return { success: true, data: await searchNeteaseLyrics(name, singer, duration) }
    } catch (error: any) {
      return { success: false, error: error.message }
    }
  })
  ipcMain.handle('netease:comments', async (_, songId: string, offset?: number, limit?: number, preview?: boolean) => {
    try { return { success: true, data: await getNeteaseComments(songId, offset, limit, preview) } }
    catch (error: any) { return { success: false, error: error.message } }
  })
  ipcMain.handle('netease:commentReplies', async (_, songId: string, parentCommentId: string, limit?: number, time?: number) => {
    try { return { success: true, data: await getNeteaseCommentReplies(songId, parentCommentId, limit, time) } }
    catch (error: any) { return { success: false, error: error.message } }
  })
  ipcMain.handle('netease:configured', async () => ({ success: true, data: await hasNeteaseSession() }))
  ipcMain.handle('netease:sessionInfo', async () => ({ success: true, data: await getNeteaseSessionInfo() }))
  ipcMain.handle('netease:loginQr', async () => {
    try { return { success: true, data: await beginNeteaseLogin() } }
    catch (error: any) { return { success: false, error: error.message } }
  })
  ipcMain.handle('netease:loginState', () => ({ success: true, data: getNeteaseLoginState() }))
  ipcMain.handle('netease:logout', async () => {
    try { await logoutNetease(); return { success: true } }
    catch (error: any) { return { success: false, error: error.message } }
  })
  // 播放地址按平台分流；音质偏好由渲染进程传入，平台缺该档位时会自动降级
  // force 表示绕过缓存重新取地址（汽水签名链接失效后播放器会重试一次）
  ipcMain.handle('player:play', async (_, songId: string, platform: string, quality?: string, force?: boolean) => {
    try {
      if (platform === 'soda') {
        const status = await refreshSodaSessionInfo()
        if (!status.connected) throw new Error('汽水音乐未登录，请先扫码登录后再播放')
      } else if (platform === 'qq') {
        const status = await getQqSessionInfo()
        if (!status.connected) throw new Error('QQ 音乐未登录，请先扫码登录后再播放')
      } else {
        const status = await getNeteaseSessionInfo()
        if (!status.connected) throw new Error('网易云音乐未登录，请先扫码登录后再播放')
      }
      const data = platform === 'soda'
        ? await resolveSodaPlayback(songId, quality, Boolean(force))
        : platform === 'qq'
          ? await getQqSongUrl(songId, quality || '320')
          : await getNeteaseSongUrl(songId, quality)
      return { success: true, data }
    } catch (error: any) { return { success: false, error: error.message } }
  })

  // 汽水音乐：账号、歌单与推荐走车机协议，公开内容失败时回退 H5 分享页
  ipcMain.handle('soda:recommend', async (_, force?: boolean) => {
    try { return { success: true, data: await getSodaRecommendations(60, Boolean(force)) } }
    catch (error: any) { return { success: false, error: error.message } }
  })
  ipcMain.handle('soda:feed', async (_, count = 50) => {
    try { return { success: true, data: await getQishuiFeedTracks(count) } }
    catch (error: any) { return { success: false, error: error.message } }
  })
  ipcMain.handle('soda:loginQr', async () => {
    try { return { success: true, data: await beginSodaLogin() } }
    catch (error: any) {
      console.warn('[汽水] 登录接口 soda:loginQr 失败:', String(error?.message || error))
      return { success: false, error: error.message }
    }
  })
  ipcMain.handle('soda:loginState', () => ({ success: true, data: getSodaLoginState() }))
  ipcMain.handle('soda:configured', () => ({ success: true, data: hasSodaSession() }))
  ipcMain.handle('soda:sessionInfo', async () => ({ success: true, data: await refreshSodaSessionInfo() }))
  ipcMain.handle('soda:logout', async () => {
    try { logoutSoda(); return { success: true } }
    catch (error: any) { return { success: false, error: error.message } }
  })
  ipcMain.handle('soda:library', async () => {
    try { return { success: true, data: await getSodaPcLibrary() } }
    catch (error: any) { return { success: false, error: error.message } }
  })
  ipcMain.handle('soda:liked', async () => {
    try { return { success: true, data: await getSodaPcLikedTracks() } }
    catch (error: any) { return { success: false, error: error.message } }
  })
  ipcMain.handle('soda:like', async (_, songId: string, liked: boolean) => {
    // 收藏走 PC 账号写入，和手机端同一套红心数据；失败时把错误交回前端回滚本地收藏。
    try {
      await setSodaLike(songId, liked)
      return { success: true }
    } catch (error: any) {
      return { success: false, error: String(error?.message || error || '在线红心写入失败') }
    }
  })
  ipcMain.handle('soda:playlist', async (_, playlistId: string) => {
    // 手机 App 接口与客户端看到的歌单条目一致（含只在 App 下可见的曲目），作为主路径。
    // 车机协议可见曲目更少，只在 App 接口失败时兜底。
    try { return { success: true, data: await getSodaPlaylistTracks(playlistId) } }
    catch (error: any) {
      console.warn('[汽水] App 歌单读取失败，回退车机:', error?.message || error)
      try { return { success: true, data: await getQishuiPlaylistTracks(playlistId) } }
      catch (fallback: any) { return { success: false, error: fallback.message || error.message } }
    }
  })
  ipcMain.handle('soda:searchPlaylists', async (_, keyword: string) => {
    try {
      const status = await refreshSodaSessionInfo()
      if (!status.connected) throw new Error('汽水音乐未登录，请先扫码登录后再搜索')
      return { success: true, data: await getQishuiSearchPlaylists(keyword) }
    }
    catch (error: any) {
      console.warn('[汽水] 车机歌单搜索失败，回退 H5:', error?.message || error)
      try { return { success: true, data: await searchSodaPlaylists(keyword) } }
      catch (fallback: any) { return { success: false, error: fallback.message || error.message } }
    }
  })
  ipcMain.handle('soda:lyrics', async (_, songId: string) => {
    try {
      const data = await getQishuiLyrics(songId)
      if (data) return { success: true, data }
    } catch (error: any) {
      console.warn('[汽水] 车机歌词读取失败，回退 H5:', error?.message || error)
    }
    try { return { success: true, data: await getSodaLyrics(songId) } }
    catch (error: any) { return { success: false, error: error.message } }
  })
  ipcMain.handle('soda:comments', async (_, songId: string, cursor = '0', count = 20) => {
    try { return { success: true, data: await getSodaComments(songId, cursor, count) } }
    catch (error: any) { return { success: false, error: error.message } }
  })

  // 封面取色：主进程解码图片，避免渲染进程的跨域限制
  ipcMain.handle('theme:palette', async (_, url: string) => {
    try {
      // 只允许公网 http(s) 图片，避免渲染进程借主进程访问本机/内网服务
      let parsed: URL
      try { parsed = new URL(String(url)) } catch { throw new Error('封面地址无效') }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('封面地址无效')
      const host = parsed.hostname.toLowerCase()
      if (
        host === 'localhost' || host.endsWith('.localhost') || host === '0.0.0.0'
        || /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host)
        || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
        || host === '::1' || host === '[::1]'
      ) throw new Error('封面地址无效')
      const response = await fetch(parsed.toString(), { signal: AbortSignal.timeout(15000) })
      if (!response.ok) throw new Error(`图片请求失败（HTTP ${response.status}）`)
      const MAX_BYTES = 5 * 1024 * 1024
      const length = Number(response.headers.get('content-length') || 0)
      if (length > MAX_BYTES) throw new Error('封面图片过大')
      const buffer = Buffer.from(await response.arrayBuffer())
      if (buffer.length > MAX_BYTES) throw new Error('封面图片过大')
      const image = nativeImage.createFromBuffer(buffer)
      if (image.isEmpty()) throw new Error('图片解码失败')
      const small = image.resize({ width: 32, height: 32, quality: 'good' })
      const bitmap = small.toBitmap() // BGRA
      // 直接对全图求平均会得到一块浑浊的中间色：改成按色相分桶，
      // 取「占比最大且够鲜艳」的那一族，再把明度/饱和度收进浅色界面好看的区间
      const buckets = new Map<number, { weight: number; red: number; green: number; blue: number }>()
      for (let i = 0; i < bitmap.length; i += 4) {
        const b = bitmap[i], g = bitmap[i + 1], r = bitmap[i + 2]
        const hsl = rgbToHsl(r, g, b)
        // 近白、近黑和灰调像素不参与主色：它们只会把颜色拉灰
        if (hsl.s < 0.16 || hsl.l < 0.12 || hsl.l > 0.93) continue
        const key = Math.floor(hsl.h / 20)
        const weight = hsl.s * (1 - Math.abs(hsl.l - 0.55))
        const bucket = buckets.get(key) || { weight: 0, red: 0, green: 0, blue: 0 }
        bucket.weight += weight
        bucket.red += r * weight
        bucket.green += g * weight
        bucket.blue += b * weight
        buckets.set(key, bucket)
      }
      let best: { weight: number; red: number; green: number; blue: number } | null = null
      for (const bucket of buckets.values()) {
        if (!best || bucket.weight > best.weight) best = bucket
      }
      if (!best || best.weight <= 0) throw new Error('封面没有可用的主色')
      const baseHsl = rgbToHsl(best.red / best.weight, best.green / best.weight, best.blue / best.weight)
      const accentHsl = {
        h: baseHsl.h,
        s: Math.min(0.72, Math.max(0.46, baseHsl.s)),
        l: Math.min(0.56, Math.max(0.44, baseHsl.l))
      }
      const [ar, ag, ab] = hslToRgb(accentHsl.h, accentHsl.s, accentHsl.l)
      const accent = `rgb(${ar}, ${ag}, ${ab})`
      return { success: true, data: { accent, glow: `rgba(${ar}, ${ag}, ${ab}, 0.26)` } }
    } catch (error: any) {
      return { success: false, error: error.message }
    }
  })
  // 收藏数据存储（存到当前数据目录的 favorites.json）
  ipcMain.handle('favorites:load', () => {
    try {
      const file = favoritesFile()
      console.log('[Favorites] 加载:', file)
      if (!existsSync(file)) return []
      const raw = readFileSync(file, 'utf-8')
      const data = JSON.parse(raw)
      if (!Array.isArray(data)) return []
      // 清掉早期 LX 音源时期留下的 kuwo/qq 等本地歌曲记录，它们已经无法播放
      const legacySources = new Set(['kuwo', 'kugou', 'qq', 'migu', 'baidu', 'xiami', 'joox'])
      const cleaned = data.filter((item: any) => !item?.source || !legacySources.has(String(item.source)))
      if (cleaned.length !== data.length) {
        writeFileSync(file, JSON.stringify(cleaned, null, 2), 'utf-8')
        console.log('[Favorites] 已清理旧音源记录:', data.length - cleaned.length, '首')
      }
      console.log('[Favorites] 已加载', cleaned.length, '首歌曲')
      return cleaned
    } catch (e: any) {
      console.warn('[Favorites] 加载失败:', e.message)
      return []
    }
  })

  // 异步落盘：登录后同步上千首收藏时，避免阻塞主进程把窗口卡住
  ipcMain.handle('favorites:save', async (_, data: any[]) => {
    try {
      await mkdir(DATA_DIR, { recursive: true })
      const file = favoritesFile()
      const temp = `${file}.tmp`
      // 先写临时文件再改名：写入中途失败不会留下截断的收藏文件
      await writeFile(temp, JSON.stringify(data), 'utf-8')
      await rename(temp, file)
      console.log('[Favorites] 已保存', data.length, '首歌曲到', file)
      return true
    } catch (e: any) {
      console.warn('[Favorites] 保存失败:', e.message)
      return false
    }
  })

  createWindow()
  createTray()

  app.on('activate', () => showMainWindow())
})

app.on('window-all-closed', () => {
  // 托盘常驻时窗口只是隐藏；只有真正退出（托盘菜单）或托盘不可用才结束进程
  if (process.platform !== 'darwin' && (!tray || isQuitting)) {
    app.quit()
  }
})

app.on('before-quit', () => {
  isQuitting = true
  tray?.destroy()
  tray = null
  stopNeteaseApi()
  stopSignerAssets()
})
