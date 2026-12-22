import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { resolveX, mediaURL } from './source.mjs'
import { Registry, directives, rewrite } from './playlist.mjs'

const assets = new Map([
  ['/', 'public/player.html', 'text/html'],
  ['/player.js', 'public/player.js', 'text/javascript'],
  ['/style.css', 'public/style.css', 'text/css'],
  ['/hls.js', 'node_modules/hls.js/dist/hls.min.js', 'text/javascript'],
].map(([route, name, type]) => [route, { body: readFileSync(new URL(name, import.meta.url)), type }]))

function send(res, status, body = '', type = 'text/plain') {
  res.writeHead(status, { 'Content-Type': type + '; charset=utf-8' })
  res.end(body)
}

function memoize(limit, ttl, maxActive, load) {
  const values = new Map()
  let active = 0
  return function get(key) {
    const current = values.get(key)
    if (current && current.expires > Date.now()) return current.promise
    if (active >= maxActive) throw new Error('Busy')
    active++
    const entry = { expires: Infinity }
    entry.promise = load(key).then(result => {
      entry.expires = Date.now() + ttl
      return result
    }).catch(error => {
      entry.expires = Date.now() + 3000
      throw error
    }).finally(() => active--)
    values.delete(key)
    values.set(key, entry)
    if (values.size > limit) values.delete(values.keys().next().value)
    return entry.promise
  }
}

async function upstream(url, headers, signal) {
  for (let i = 0; i <= 4; i++) {
    const response = await fetch(mediaURL(url), { redirect: 'manual', headers, signal })
    if (response.status === 200 || response.status === 206) return { response, url }
    await response.body?.cancel()
    if (![301, 302, 303, 307, 308].includes(response.status) || !response.headers.has('location')) {
      throw new Error('Media unavailable')
    }
    url = mediaURL(response.headers.get('location'), url).href
  }
  throw new Error('Too many redirects')
}

async function playlistText(response) {
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 8 * 1024 * 1024) throw new Error('Playlist too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export const BROADCAST = '/i/broadcasts/2YRrVkRznZoApm'

export function relay({ resolve = resolveX, requestMedia = upstream } = {}) {
  const registry = new Registry()
  const lookup = memoize(50, 5 * 60_000, 3, path => resolve(path).catch(error => {
    console.error('Could not open the broadcast: ' + error.message)
    throw error
  }))
  const loadPlaylist = memoize(40, 100, 24, async url => {
    const result = await requestMedia(url, {}, AbortSignal.timeout(20000))
    return rewrite(await playlistText(result.response), result.url, registry.register.bind(registry))
  })

  async function handle(req, res) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; media-src 'self' blob: data:; worker-src 'self' blob:; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'self'")
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site')
    res.setHeader('X-Robots-Tag', 'noindex, nofollow')
    res.setHeader('Cache-Control', 'no-store')
    if (!['GET', 'HEAD'].includes(req.method)) return send(res, 405)
    const { pathname, searchParams } = new URL(req.url, 'http://localhost')
    if (pathname === '/health') return send(res, 200, 'ok')
    if (pathname === '/favicon.ico') return send(res, 204)
    const asset = assets.get(pathname)
    if (asset) {
      if (pathname === '/hls.js') res.setHeader('Cache-Control', 'public, max-age=3600')
      return send(res, 200, asset.body, asset.type)
    }

    let item = registry.entries.get(pathname)
    if (pathname === '/live.m3u8') {
      item = { url: await lookup(BROADCAST), playlist: true }
    }
    if (!item) return send(res, 404, 'Stream not found')
    if (item.playlist) {
      const body = await loadPlaylist(directives(item.url, searchParams))
      return send(res, 200, body, 'application/vnd.apple.mpegurl')
    }

    const headers = { 'accept-encoding': 'identity' }
    if (req.headers.range) {
      if (!/^bytes=(?:\d+-\d*|-\d+)$/.test(req.headers.range)) return send(res, 416)
      headers.range = req.headers.range
    }
    const abort = new AbortController()
    res.on('close', () => abort.abort())
    const { response } = await requestMedia(item.url, headers,
      AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]))
    const type = response.headers.get('content-type')?.split(';')[0] || ''
    if (/mpegurl|text\/html|application\/json/i.test(type)) {
      await response.body?.cancel()
      return send(res, 502)
    }
    res.statusCode = response.status
    res.setHeader('Content-Type', /^(video|audio)\/[\w.+-]+$|^text\/vtt$/.test(type) ? type : 'application/octet-stream')
    for (const key of ['content-length', 'content-range', 'accept-ranges']) {
      if (response.headers.has(key) && !response.headers.has('content-encoding')) {
        res.setHeader(key, response.headers.get(key))
      }
    }
    if (req.method === 'HEAD') {
      await response.body?.cancel()
      return res.end()
    }
    await pipeline(response.body, res)
  }
  return createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent && !res.destroyed) send(res, 502, 'Broadcast unavailable. Retrying shortly.')
      else res.destroy()
    })
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.HOST || '127.0.0.1'
  const port = Number(process.env.PORT || 8787)
  relay().listen(port, host, () => {
    console.log('Starship Flight 16 listening on http://' + host + ':' + port)
  })
}
