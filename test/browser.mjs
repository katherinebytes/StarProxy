import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'

const url = process.env.TEST_URL || 'http://127.0.0.1:8787/'
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  const origins = new Set()
  let requests = 0
  page.on('request', req => {
    origins.add(new URL(req.url()).origin)
    requests++
  })
  page.on('response', r => { if (!r.ok()) console.log(r.status(), new URL(r.url()).pathname) })
  page.on('pageerror', err => console.error(err.message))
  page.on('console', msg => { if (msg.type() === 'error') console.error(msg.text().slice(0,200)) })
  const start = Date.now()
  await page.goto(url)
  const metrics = () => page.evaluate(() => {
    const v = document.querySelector('video')
    const h = typeof hls === 'object' && hls
    return {
      video: [v.videoWidth, v.videoHeight],
      frames: v.getVideoPlaybackQuality().totalVideoFrames,
      dropped: v.getVideoPlaybackQuality().droppedVideoFrames,
      current: v.currentTime, rate: v.playbackRate, ready: v.readyState,
      live: h?.latestLevelDetails?.live, segment: h?.latestLevelDetails?.targetduration,
      programAge: h?.playingDate && (Date.now() - h.playingDate.getTime()) / 1000,
      target: h?.targetLatency, latency: h?.latency, sync: h?.liveSyncPosition,
      buffer: v.buffered.length && v.buffered.end(v.buffered.length-1)-v.currentTime,
      status: document.querySelector('output').textContent
    }
  })
  await page.waitForFunction(() => document.querySelector('video').getVideoPlaybackQuality().totalVideoFrames > 5, null, {timeout: 30000})
    .catch(async err => {console.log(await metrics());throw err})
  console.log('First frames', Date.now()-start, 'ms', await metrics())
  await page.waitForTimeout(5000)
  const samples = []
  for (let i=0; i<Number(process.env.SAMPLE_SECONDS || 0); i++) {
    await page.waitForTimeout(1000)
    samples.push(await metrics())
  }
  if (samples.length) {
    const median = k => samples.map(s => s[k]).sort((a,b) => a-b)[Math.floor(samples.length/2)]
    console.log({medianLatency: median('latency'), medianProgramAge: median('programAge'),
      stalls: samples.filter(s => s.ready < 3).length, minBuffer: Math.min(...samples.map(s => s.buffer))})
  }
  const before = await metrics()
  console.log('Steady', before)
  if (before.live && process.env.SEEK !== '0') {
    await page.evaluate(() => document.querySelector('video').pause())
    await page.waitForTimeout(Math.max(8500, 1000 * (before.target + 3)))
    console.log('Paused', await metrics())
    await page.evaluate(() => document.querySelector('video').play())
    await page.waitForTimeout(5000)
    const after = await metrics()
    console.log('Resumed', after)
    assert(after.current > before.current + 6)
    assert(after.latency < before.target + before.segment + 1.5)
  }
  console.log({ requests, origins: [...origins] })
  assert.deepEqual([...origins], [new URL(url).origin])
  assert(before.frames > 40 && before.current > 0)
} finally { await browser.close() }
