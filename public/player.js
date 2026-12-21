const video = document.querySelector('video')
const statusText = document.querySelector('output')
const source = '/live.m3u8'
let hls, retry, failures = 0, lastProgress = Date.now(), lastSeek = 0

function reconnect() {
  if (retry) return
  const delay = Math.min(20, 2 ** ++failures)
  statusText.textContent = 'Broadcast unavailable. Retrying in ' + delay + 's…'
  retry = setTimeout(() => {
    retry = null
    connect()
  }, delay * 1000)
  hls?.destroy()
  hls = null
}

function play() {
  video.play().catch(error => {
    if (error.name === 'NotAllowedError') statusText.textContent = 'Press play to start'
  })
}

function connect() {
  lastProgress = Date.now()
  statusText.textContent = 'Connecting…'
  if (window.Hls?.isSupported()) {
    hls = new Hls({
      lowLatencyMode: true,
      liveSyncDurationCount: 1.25,
      liveMaxLatencyDurationCount: 3,
      liveSyncOnStallIncrease: 0.4,
      maxLiveSyncPlaybackRate: 1.05,
      backBufferLength: 15,
      maxBufferLength: 12,
      startFragPrefetch: true,
      enableWorker: true,
      enableInterstitialPlayback: false,
    })
    hls.on(Hls.Events.ERROR, (_, error) => {
      if (error.fatal) reconnect()
    })
    hls.on(Hls.Events.MANIFEST_PARSED, play)
    hls.on(Hls.Events.LEVEL_LOADED, (_, { details }) => {
      if (details.live && details.partTarget && !hls.config.liveSyncDuration) {
        hls.targetLatency = details.partHoldBack || 3 * details.partTarget
      }
    })
    hls.loadSource(source)
    hls.attachMedia(video)
  } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.onerror = reconnect
    video.src = source
    play()
  } else statusText.textContent = 'This browser cannot play HLS video.'
}

function follow() {
  if (retry || video.paused || video.ended || video.seeking || !video.seekable.length) return
  const now = Date.now()
  if (now - lastProgress > 20000) return reconnect()
  if (now - lastSeek < 3000) return
  const end = video.seekable.end(video.seekable.length - 1)
  if (hls) {
    if (!hls.latestLevelDetails?.live || hls.liveSyncPosition == null) return
    const target = hls.liveSyncPosition
    if (target - video.currentTime < Math.max(2, (hls.targetLatency || 0) * 0.65)) return
    video.currentTime = target
  } else {
    if (Number.isFinite(video.duration)) return
    const lag = end - video.currentTime
    video.playbackRate = lag > 5 && lag < 9 && video.readyState >= 3 ? 1.04 : 1
    if (lag < 9) return
    video.currentTime = Math.max(video.seekable.start(video.seekable.length - 1), end - 3)
  }
  lastSeek = now
}

video.addEventListener('playing', () => {
  statusText.textContent = ''
  failures = 0
  lastProgress = Date.now()
})
video.addEventListener('timeupdate', () => { if (!video.paused) lastProgress = Date.now() })
video.addEventListener('play', () => {
  lastProgress = Date.now()
  if (hls?.latestLevelDetails?.live && hls.liveSyncPosition - video.currentTime > 1.25) {
    video.currentTime = hls.liveSyncPosition
    lastSeek = Date.now()
  } else follow()
})
document.addEventListener('visibilitychange', () => { if (!document.hidden) follow() })
setInterval(follow, 750)
connect()
