import { createHash } from 'node:crypto'
import { mediaURL } from './source.mjs'

const plainTags = new Set([
  'EXTM3U', 'EXT-X-VERSION', 'EXT-X-INDEPENDENT-SEGMENTS', 'EXT-X-START',
  'EXT-X-TARGETDURATION', 'EXT-X-MEDIA-SEQUENCE', 'EXT-X-DISCONTINUITY-SEQUENCE',
  'EXT-X-ENDLIST', 'EXT-X-PLAYLIST-TYPE', 'EXT-X-I-FRAMES-ONLY', 'EXT-X-BYTERANGE',
  'EXT-X-DISCONTINUITY', 'EXT-X-PROGRAM-DATE-TIME', 'EXT-X-GAP', 'EXT-X-BITRATE',
  'EXT-X-SERVER-CONTROL', 'EXT-X-PART-INF', 'EXT-X-SKIP', 'EXT-X-STREAM-INF',
])
const uriTags = new Map([
  ['EXT-X-MEDIA', true], ['EXT-X-I-FRAME-STREAM-INF', true], ['EXT-X-RENDITION-REPORT', true],
  ['EXT-X-KEY', false], ['EXT-X-SESSION-KEY', false], ['EXT-X-MAP', false],
  ['EXT-X-PART', false], ['EXT-X-PRELOAD-HINT', false],
])

// A live X EVENT manifest grows for the entire broadcast. Only trim the
// simple timestamped format. Preserve keys, maps, discontinuities and VOD.
function liveWindow(text) {
  if (!text.includes('#EXT-X-PLAYLIST-TYPE:EVENT') || text.includes('#EXT-X-ENDLIST')) return text
  text = text.replace(/^#EXT-X-START:.*$/gm, '')
  const sequence = text.match(/^#EXT-X-MEDIA-SEQUENCE:(\d+)\s*$/m)
  const start = text.indexOf('#EXT-X-PROGRAM-DATE-TIME:')
  if (!sequence || start < 0 || text.indexOf('#EXTINF:') < start ||
      /#EXT-X-(SKIP|PART|KEY|MAP|DISCONTINUITY|BYTERANGE)/.test(text)) return text
  const lines = text.slice(start).trim().split(/\r?\n/)
  if (lines.length % 3 || !lines.every((line, i) => i % 3 === 0
    ? line.startsWith('#EXT-X-PROGRAM-DATE-TIME:') : i % 3 === 1
      ? line.startsWith('#EXTINF:') : line && !line.startsWith('#'))) return text
  const skip = Math.max(0, lines.length / 3 - 18)
  return text.slice(0, start)
    .replace('#EXT-X-PLAYLIST-TYPE:EVENT', '')
    .replace(/#EXT-X-MEDIA-SEQUENCE:\d+/, '#EXT-X-MEDIA-SEQUENCE:' + (Number(sequence[1]) + skip))
    .replace(/^#EXT-X-SERVER-CONTROL:.*$/gm, '') + lines.slice(skip * 3).join('\n')
}

export function rewrite(text, base, register) {
  if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('Unexpected upstream response')
  let variant = false
  const lines = []
  for (let line of liveWindow(text).split(/\r?\n/)) {
    line = line.trim()
    if (!line) continue
    if (!line.startsWith('#')) {
      lines.push(register(mediaURL(line, base).href, variant))
      variant = false
      continue
    }
    const tag = line.slice(1).split(':', 1)[0]
    if (tag === 'EXTINF') line = line.split(',', 1)[0] + ','
    else if (uriTags.has(tag)) {
      line = line.replace(/([:,])URI="([^"]+)"/g, (_, prefix, value) =>
        prefix + 'URI="' + register(mediaURL(value, base).href, uriTags.get(tag)) + '"')
      if (/[:,]\s*URI=(?!"\/media\/)/i.test(line)) throw new Error('Invalid HLS URI')
    } else if (!plainTags.has(tag)) continue // Drop steering, interstitials, comments and provider metadata.
    if (/https?:|\/\/|\{\$/i.test(line)) throw new Error('Unsupported HLS reference')
    if (tag === 'EXT-X-STREAM-INF') variant = true
    lines.push(line)
  }
  return lines.join('\n') + '\n'
}

// No upstream URL or signed query is sent to the browser. Refresh the
// insertion order on each playlist reload to keep the live window addressable.
export class Registry {
  entries = new Map()
  register(url, playlist) {
    const key = createHash('sha256').update(url).digest('base64url').slice(0, 24)
    const suffix = playlist ? '.m3u8' : new URL(url).pathname.match(/\.(ts|aac|mp4|m4s|vtt|mp3)$/i)?.[0] || '.bin'
    const route = '/media/' + key + suffix
    this.entries.delete(route)
    this.entries.set(route, { url, playlist })
    if (this.entries.size > 60000) this.entries.delete(this.entries.keys().next().value)
    return route
  }
}

export function directives(url, params) {
  const allowed = []
  for (const [name, value] of params) {
    if ((/^_HLS_(msn|part)$/.test(name) && /^\d{1,16}$/.test(value)) ||
        (name === '_HLS_skip' && /^(YES|v2)$/.test(value))) {
      allowed.push(name + '=' + value)
    }
  }
  return allowed.length ? url + (url.includes('?') ? '&' : '?') + allowed.join('&') : url
}
