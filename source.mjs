import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const pathPattern = /^\/(?:i\/(?:broadcasts|events)\/\w{6,32}|(?:\w{1,15}|i\/web)\/status\/\d{6,24})(?:\/video\/\d+)?\/?$/

export function sourcePath(value) {
  try {
    const url = new URL(value, 'https://x.com')
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port ||
        !/^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(url.hostname) ||
        !pathPattern.test(url.pathname)) return null
    return url.pathname.replace(/(?:\/video\/\d+)?\/?$/, '')
  } catch {
    return null
  }
}

export function mediaURL(value, base) {
  const url = new URL(value, base)
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/(^|\.)(pscp\.tv|twimg\.com|periscope\.tv)$/.test(url.hostname)) {
    throw new Error('Unsupported media host')
  }
  return url
}

export function resolverError(error) {
  if (error.code === 'ENOENT') return 'yt-dlp was not found. Install it or set YT_DLP to its path.'
  if (error.killed) return 'yt-dlp timed out.'
  const stderr = String(error.stderr || '')
  const detail = stderr.match(/^.*\berror: .*$/im)?.[0].trim() || 'yt-dlp failed.'
  return /no such option|No suitable extractor/.test(stderr)
    ? detail + '\nThis yt-dlp is too old. Install 2026.3.17 or newer, or set YT_DLP to a newer copy.' : detail
}

export async function resolveX(path) {
  if (sourcePath(path) !== path) throw new Error('Invalid source')
  const { stdout } = await run(process.env.YT_DLP || 'yt-dlp', [
    '--ignore-config', '--no-plugin-dirs', '--no-cache-dir', '--no-playlist',
    '--use-extractors', 'twitter.*,periscope.*', '--socket-timeout', '8',
    '--retries', '1', '--dump-single-json', '--', 'https://x.com' + path,
  ], { timeout: 25000, maxBuffer: 8 * 1024 * 1024 }).catch(error => { throw new Error(resolverError(error)) })
  const info = JSON.parse(stdout)
  const video = info.formats?.findLast(f => f.protocol?.startsWith('m3u8') && f.vcodec !== 'none')
  if (!video) throw new Error('No HLS stream')
  return mediaURL(video.manifest_url || video.url).href
}
