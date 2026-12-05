/*
preload.js 说明
- 运行于 Electron 预加载环境（preload），可使用：Node.js API、Electron 渲染进程 API、Web API、第三方 Node.js 库。
- 通过 window.services 向前端 UI 暴露最小权限、固定用途的服务接口。

安全约束：
- 禁止向前端暴露 fs、child_process、require 等原生模块或接受任意路径的通用读写接口。
- 文件导入与导出统一在本模块内部调用系统文件对话框（showOpenDialog / showSaveDialog），校验扩展名与大小后通过 fs.promises 异步读写。
*/

const fs = require('fs')
const path = require('path')

const ALLOWED_IMPORT_EXTENSIONS = new Set(['json', 'csv', 'txt', 'md', 'tsv', 'yaml', 'yml', 'xml'])
const ALLOWED_EXPORT_EXTENSIONS = new Set(['json', 'csv'])
const MAX_IMPORT_FILE_BYTES = 32 * 1024 * 1024
const MAX_EXPORT_CHARS = 32 * 1024 * 1024

function preloadError(code, i18nKey, message) {
  const error = new Error(message || i18nKey)
  error.code = code
  error.i18nKey = i18nKey
  return error
}

function getUtoolsApi() {
  if (typeof window !== 'undefined' && window.utools) return window.utools
  if (typeof globalThis !== 'undefined' && globalThis.utools) return globalThis.utools
  return null
}

function restoreMainWindowAfterDialog() {
  const api = getUtoolsApi()
  if (!api || typeof api.showMainWindow !== 'function') return
  let windowType = 'main'
  try {
    windowType = api.getWindowType?.() || 'main'
  } catch {}
  if (windowType === 'main') {
    try {
      api.showMainWindow()
    } catch {}
  }
}

function normalizeDialogExtensions(rawExtensions, allowedSet, fallbackExtension) {
  const list = Array.isArray(rawExtensions) ? rawExtensions : []
  const valid = []
  const seen = new Set()
  list.forEach(item => {
    const ext = String(item || '').trim().replace(/^\.+/, '').toLowerCase()
    if (ext && allowedSet.has(ext) && !seen.has(ext)) {
      seen.add(ext)
      valid.push(ext)
    }
  })
  return valid.length > 0 ? valid : [fallbackExtension]
}

function sanitizeDefaultFilename(filename, defaultExtension) {
  const rawBase = path.basename(String(filename || ''))
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/^\.+/, '')
    .trim()
  const fallback = `phrase-backup.${defaultExtension}`
  if (!rawBase) return fallback
  const ext = path.extname(rawBase).replace(/^\./, '').toLowerCase()
  return ext === defaultExtension ? rawBase : `${rawBase}.${defaultExtension}`
}

function encodeExportContent(content, encoding) {
  const text = String(content ?? '')
  if (text.length > MAX_EXPORT_CHARS) {
    throw preloadError('EXPORT_TOO_LARGE', 'error.fileWriteUnavailable', 'Export content exceeds size limit')
  }
  const normalizedEncoding = String(encoding || '').toLowerCase().replace(/[-_]/g, '')
  if (!normalizedEncoding || normalizedEncoding === 'utf8') {
    return Buffer.from(text, 'utf8')
  }
  if (normalizedEncoding === 'gbk' || normalizedEncoding === 'gb18030') {
    const iconv = require('iconv-lite')
    const targetEncoding = normalizedEncoding === 'gb18030' ? 'gb18030' : 'gbk'
    return iconv.encode(text, targetEncoding)
  }
  return Buffer.from(text, 'utf8')
}

async function pickImportFile(options = {}) {
  const api = getUtoolsApi()
  if (typeof api?.showOpenDialog !== 'function') {
    throw preloadError('DIALOG_UNAVAILABLE', 'error.fileReadUnavailable', 'Native open dialog is unavailable')
  }
  const extensions = normalizeDialogExtensions(options?.extensions, ALLOWED_IMPORT_EXTENSIONS, 'json')
  const title = typeof options?.title === 'string' && options.title.trim()
    ? options.title.trim().slice(0, 120)
    : undefined
  const filterName = typeof options?.filterName === 'string' && options.filterName.trim()
    ? options.filterName.trim().slice(0, 120)
    : extensions.map(ext => ext.toUpperCase()).join(', ')

  const selectedPaths = api.showOpenDialog({
    ...(title ? { title } : {}),
    filters: [{ name: filterName, extensions }],
    properties: ['openFile']
  })
  restoreMainWindowAfterDialog()

  const selectedPath = Array.isArray(selectedPaths) && typeof selectedPaths[0] === 'string'
    ? selectedPaths[0].trim()
    : ''
  if (!selectedPath) return null

  const resolvedPath = path.resolve(selectedPath)
  const ext = path.extname(resolvedPath).replace(/^\./, '').toLowerCase()
  if (!ALLOWED_IMPORT_EXTENSIONS.has(ext)) {
    throw preloadError('UNSUPPORTED_EXTENSION', 'error.nonStandardImportFormat', 'Unsupported import file extension')
  }

  const stats = await fs.promises.stat(resolvedPath)
  if (!stats.isFile()) {
    throw preloadError('NOT_A_FILE', 'error.fileReadUnavailable', 'Selected path is not a regular file')
  }
  if (stats.size > MAX_IMPORT_FILE_BYTES) {
    throw preloadError('FILE_TOO_LARGE', 'error.fileReadUnavailable', 'Selected import file exceeds 32 MB limit')
  }

  const fileBuffer = await fs.promises.readFile(resolvedPath)
  return {
    name: path.basename(resolvedPath),
    buffer: new Uint8Array(fileBuffer.buffer, fileBuffer.byteOffset, fileBuffer.byteLength)
  }
}

async function saveExportFile(options = {}) {
  const api = getUtoolsApi()
  if (typeof api?.showSaveDialog !== 'function') {
    throw preloadError('DIALOG_UNAVAILABLE', 'error.fileWriteUnavailable', 'Native save dialog is unavailable')
  }
  const extensions = normalizeDialogExtensions(options?.extensions, ALLOWED_EXPORT_EXTENSIONS, 'json')
  const primaryExt = extensions[0]
  const safeFilename = sanitizeDefaultFilename(options?.filename, primaryExt)
  const title = typeof options?.title === 'string' && options.title.trim()
    ? options.title.trim().slice(0, 120)
    : undefined
  const filterName = typeof options?.filterName === 'string' && options.filterName.trim()
    ? options.filterName.trim().slice(0, 120)
    : extensions.map(ext => ext.toUpperCase()).join(', ')
  const payloadBuffer = encodeExportContent(options?.content, options?.encoding)

  let defaultPath = safeFilename
  try {
    const downloadsDir = api.getPath?.('downloads')
    if (typeof downloadsDir === 'string' && downloadsDir.trim()) {
      defaultPath = path.join(downloadsDir, safeFilename)
    }
  } catch {}

  const selectedPath = api.showSaveDialog({
    ...(title ? { title } : {}),
    defaultPath,
    filters: [{ name: filterName, extensions }]
  })
  restoreMainWindowAfterDialog()

  if (typeof selectedPath !== 'string' || !selectedPath.trim()) {
    return false
  }

  let targetPath = path.resolve(selectedPath.trim())
  const chosenExt = path.extname(targetPath).replace(/^\./, '').toLowerCase()
  if (!chosenExt) {
    targetPath = `${targetPath}.${primaryExt}`
  } else if (!extensions.includes(chosenExt)) {
    throw preloadError('UNSUPPORTED_EXTENSION', 'error.fileWriteUnavailable', 'Unsupported export file extension')
  }

  await fs.promises.writeFile(targetPath, payloadBuffer)
  return true
}

function dedupeFontFamilies(families) {
  const uniqueFamilies = new Map()
  families.forEach(raw => {
    if (typeof raw !== 'string') return
    const font = raw.trim()
    if (!font) return
    const key = font.toLocaleLowerCase()
    if (!uniqueFamilies.has(key)) uniqueFamilies.set(key, font)
  })
  return Array.from(uniqueFamilies.values())
}

function runFontCommand(command, args, timeout = 10000) {
  const { execFile } = require('child_process')
  return new Promise((resolve, reject) => {
    execFile(command, args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout,
      maxBuffer: 4 * 1024 * 1024
    }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
  })
}

async function listLocalFonts() {
  if (process.platform === 'win32') {
    const script = [
      '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
      "@('HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts', 'HKCU:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts') | ForEach-Object {",
      "  if (Test-Path $_) { $item = Get-ItemProperty $_ -ErrorAction SilentlyContinue; if ($null -ne $item) { $item.PSObject.Properties | Where-Object { $_.Name -notmatch '^PS' } | ForEach-Object Name } }",
      '}'
    ].join('; ')
    const output = await runFontCommand('powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script
    ])
    const styleSuffix = /\s+(?:regular|normal|roman|book|medium|light|semilight|demilight|semibold|demibold|bold|extrabold|ultrabold|italic|oblique|condensed|narrow)(?:\s+(?:italic|oblique))?$/i
    const localizedStyleSuffix = /\s+(?:常规体|中黑体|中粗体|纤细体|极细体|超细体|粗体|斜体|细体)$/
    const families = output.split(/\r?\n/).flatMap(line => {
      const name = line
        .replace(/^@/, '')
        .replace(/\s+\((?:trueType|openType|type 1)\)(?:\(\d+\))?$/i, '')
        .trim()
      if (!name) return []
      return name.split(/\s+&+\s+/).map(font => {
        let family = font
        let previous
        do {
          previous = family
          family = family.replace(styleSuffix, '').replace(localizedStyleSuffix, '').trim()
        } while (family !== previous)
        return family
      }).filter(Boolean)
    })
    return dedupeFontFamilies(families)
  }

  if (process.platform === 'darwin') {
    const data = JSON.parse(await runFontCommand('/usr/sbin/system_profiler', ['SPFontsDataType', '-json'], 15000))
    const families = []
    const collectFamilies = value => {
      if (!value || typeof value !== 'object') return
      if (typeof value.family === 'string') families.push(value.family)
      Object.values(value).forEach(collectFamilies)
    }
    collectFamilies(data)
    return dedupeFontFamilies(families)
  }

  return dedupeFontFamilies(
    (await runFontCommand('fc-list', ['--format=%{family}\n']))
      .split(/\r?\n/)
      .flatMap(font => font.split(','))
  )
}

let localFontsPromise = null

function getLocalFonts() {
  if (!localFontsPromise) {
    localFontsPromise = listLocalFonts().catch(error => {
      localFontsPromise = null
      throw error
    })
  }
  return localFontsPromise
}

window.services = Object.freeze({
  // 通过系统打开对话框选择并异步读取受支持格式的导入文件（不接受前端传入路径）
  pickImportFile,
  // 通过系统保存对话框选择位置并异步写入导出文件（仅限 json/csv，不接受前端传入路径）
  saveExportFile,
  // 仅在用户打开字体选择菜单时异步枚举本机字体（无入参）
  listLocalFonts: getLocalFonts
})
