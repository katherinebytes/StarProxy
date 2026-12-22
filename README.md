# StarProxy

I made this to watch [Starship Flight 16](https://x.com/i/broadcasts/2YRrVkRznZoApm) without the viewer having to connect to X or any of its CDNs. Just the video.

The server uses yt-dlp to find the stream and rewrites the HLS playlists. It passes the original video and audio through without re-encoding. The browser gets everything from the same host, including hls.js.

## Run it

Install Node.js 22 or newer and [yt-dlp](https://github.com/yt-dlp/yt-dlp) 2026.3.17 or newer, then run

```sh
npm ci
npm start
```

The yt-dlp packaged by Linux distributions is often too old. If `yt-dlp --version` shows an earlier date, install a current one and set `YT_DLP` to its path if it isn't first on your `PATH`.

Open [the player](http://127.0.0.1:8787/) or use [the raw HLS playlist](http://127.0.0.1:8787/live.m3u8). Autoplay starts muted. The player speeds up a little if it falls behind and seeks back to live after a longer pause.

To change the stream, edit `BROADCAST` in [server.mjs](server.mjs) and restart. Use the path from a public X broadcast, e.g. `/i/broadcasts/2YRrVkRznZoApm`. The server needs to be able to play it without signing in.

## Hosting

By default only the machine running it can connect. Set `HOST` to your LAN address and `PORT` to the port you want to use. Anyone who can reach that address can watch. At 16 Mbps, each viewer uses about 7.2 GB of upload per hour.

For HTTPS with Docker Compose, point your hostname at the server, make TCP ports 80 and 443 reachable and run

```sh
SITE_HOST=live.example.com docker compose up -d --build
```

Replace `live.example.com` with your hostname. Keep one relay process running since the media paths are stored in memory.

## Tests

`npm test` runs the playlist and HTTP tests locally. With the server running and Chrome installed, `npm run test:browser` checks playback, pause and resume on live streams, and which hosts the browser contacted.

*AI-Assisted, Codex, GPT-6, macOS 27.2.1*
