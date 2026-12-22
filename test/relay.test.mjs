import test from 'node:test'
import assert from 'node:assert/strict'
import { mediaURL, resolverError, sourcePath } from '../source.mjs'
import { directives, Registry, rewrite } from '../playlist.mjs'
import { BROADCAST, relay } from '../server.mjs'

const origin = 'https://video.pscp.tv/master.m3u8?secret=1234'

test('only X media origins are eligible, including after URL resolution', () => {
  for (const url of ['//127.0.0.1/x', 'http://video.pscp.tv/', 'https://pscp.tv.example.org',
    'https://badpscp.tv', 'https://foo@video.twimg.com', 'https://video.twimg.com:81']) {
    assert.throws(() => mediaURL(url, origin))
  }
  assert.equal(mediaURL('/seg', origin).href, 'https://video.pscp.tv/seg')
  assert.equal(sourcePath('https://x.com' + BROADCAST), BROADCAST)
})

test('renditions, keys, partial segments, init data and preload hints stay local', () => {
  const reg = new Registry()
  const output = rewrite(`#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",URI="//video.twimg.com/a.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=400000
v.m3u8
#EXT-X-KEY:METHOD=AES-128,URI="https://video.pscp.tv/key?secret=abc"
#EXT-X-MAP:URI="init.mp4"
#EXT-X-PART:DURATION=0.2,URI="1.m4s"
#EXT-X-PRELOAD-HINT:TYPE=PART,URI="2.m4s"
#EXT-X-RENDITION-REPORT:URI="alt.m3u8"
#EXT-X-CONTENT-STEERING:SERVER-URI="https://example.com"
#EXT-X-DATERANGE:ID="ad",X-ASSET-URI="https://example.com"
#EXTINF:2,some title
seg.ts
`, origin, reg.register.bind(reg))
  assert.doesNotMatch(output, /secret|\.com|\.tv|https|title|STEERING|DATERANGE/)
  assert.equal(reg.entries.size, 8)
  for (const [route, item] of reg.entries) {
    assert.ok(output.includes(route))
    assert.equal(item.playlist, item.url.endsWith('.m3u8'))
  }
  assert.throws(() => rewrite('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="//example.org"', origin, reg.register.bind(reg)))
})

test('LL-HLS parameters preserve upstream signed queries and ignore arbitrary client input', () => {
  const query = new URLSearchParams('_HLS_msn=77&_HLS_part=2&_HLS_skip=v2&secret=wrong&url=https://example.com')
  assert.equal(directives(origin, query), origin + '&_HLS_msn=77&_HLS_part=2&_HLS_skip=v2')
})

test('live window advances the sequence while preserving the newest media', () => {
  const reg = new Registry()
  const event = '#EXTM3U\n#EXT-X-PLAYLIST-TYPE:EVENT\n#EXT-X-START:TIME-OFFSET=-6\n#EXT-X-MEDIA-SEQUENCE:42\n' +
    Array.from({ length: 60 }, (_, i) => '#EXT-X-PROGRAM-DATE-TIME:' + new Date(i*2000).toISOString() + '\n#EXTINF:2,\n' + i + '.ts\n').join('')
  const result = rewrite(event, origin, reg.register.bind(reg))
  assert.match(result, /MEDIA-SEQUENCE:84\n/)
  assert.doesNotMatch(result, /EXT-X-START|TYPE:EVENT/)
  assert.equal(reg.entries.size, 18)
  assert.ok([...reg.entries.values()].at(-1).url.endsWith('59.ts'))
  const vod = rewrite(event + '#EXT-X-ENDLIST', origin, reg.register.bind(reg))
  assert.match(vod, /MEDIA-SEQUENCE:42\n/)
  assert.equal(reg.entries.size, 60)
})

test('a broadcaster reconnect does not stop the live window from being trimmed', () => {
  const event = (count, breaks, header = '') => '#EXTM3U\n#EXT-X-PLAYLIST-TYPE:EVENT\n#EXT-X-MEDIA-SEQUENCE:0\n' + header +
    Array.from({ length: count }, (_, i) => (breaks.includes(i) ? '#EXT-X-DISCONTINUITY\n' : '') +
      '#EXT-X-PROGRAM-DATE-TIME:' + new Date(i*2000).toISOString() + '\n#EXTINF:2,\n' + i + '.ts\n').join('')
  const trim = text => {
    const reg = new Registry()
    return { text: rewrite(text, origin, reg.register.bind(reg)), size: reg.entries.size }
  }
  const before = trim(event(60, [20]))
  assert.equal(before.size, 18)
  assert.match(before.text, /MEDIA-SEQUENCE:42\n#EXT-X-DISCONTINUITY-SEQUENCE:1\n/)
  assert.doesNotMatch(before.text, /DISCONTINUITY\n/)
  // A break that is still in the window keeps its tag and is not counted yet.
  const inside = trim(event(60, [20, 42, 50], '#EXT-X-DISCONTINUITY-SEQUENCE:3\n'))
  assert.equal(inside.size, 18)
  assert.match(inside.text, /DISCONTINUITY-SEQUENCE:4\n/)
  assert.equal(inside.text.match(/DISCONTINUITY\n/g).length, 2)
  assert.equal(inside.text.match(/DISCONTINUITY-SEQUENCE/g).length, 1)
})

test('segments never push playlists out of the registry', () => {
  const reg = new Registry(10)
  const variant = reg.register('https://video.pscp.tv/v.m3u8', true)
  const segments = Array.from({ length: 50 }, (_, i) => reg.register('https://video.pscp.tv/' + i + '.ts', false))
  assert.ok(reg.entries.has(variant))
  assert.equal(reg.entries.size, 11)
  assert.ok(!reg.entries.has(segments[39]) && reg.entries.has(segments[40]))
})

test('resolver failures explain what to do', () => {
  assert.match(resolverError({ code: 'ENOENT' }), /not found/)
  assert.match(resolverError({ code: 2, stderr: 'Usage: yt-dlp\n\nyt-dlp: error: no such option: --no-plugin-dirs\n' }), /no such option.*\n.*too old/)
  assert.equal(resolverError({ code: 1, stderr: 'WARNING: x\nERROR: [twitter] gone\n' }), 'ERROR: [twitter] gone')
})

test('fixed source, forwarded ranges, stripped upstream headers and no redirect leaks', async t => {
  let resolutions = 0
  const server = relay({
    resolve: async path => {
      assert.equal(path, BROADCAST)
      resolutions++
      return origin
    },
    requestMedia: async (url, headers) => {
      if (url === origin) return { url, response: new Response('#EXTM3U\n#EXTINF:2,\nclip.ts\n') }
      assert.equal(url, 'https://video.pscp.tv/clip.ts')
      assert.deepEqual(headers, { 'accept-encoding': 'identity', range: 'bytes=2-4' })
      return { url, response: new Response('abc', { status: 206, headers: {
        'set-cookie': 'upstream=1', location: origin, 'content-range': 'bytes 2-4/10', 'content-type': 'video/mp2t'
      } }) }
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const local = 'http://127.0.0.1:' + server.address().port
  const [a, b] = await Promise.all([fetch(local + '/live.m3u8'), fetch(local + '/live.m3u8?url=evil')])
  const text = await a.text()
  assert.equal(text, await b.text())
  assert.equal(resolutions, 1)
  const segment = text.trim().split('\n').at(-1)
  assert.match(segment, /^\/media\//)
  const r = await fetch(local + segment, { headers: { Range: 'bytes=2-4', Cookie: 'private=1' } })
  assert.equal(r.status, 206)
  assert.equal(r.headers.get('content-range'), 'bytes 2-4/10')
  assert.equal(r.headers.get('location'), null)
  assert.equal(r.headers.get('set-cookie'), null)
  assert.equal(await r.text(), 'abc')
  assert.equal((await fetch(local + '/media/invalid.ts')).status, 404)
  assert.equal((await fetch(local + '/i/broadcasts/any')).status, 404)
})
