FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates python3-venv \
    && python3 -m venv /opt/resolver \
    && /opt/resolver/bin/pip install --no-cache-dir 'yt-dlp>=2026.3.17' \
    && rm -rf /var/lib/apt/lists/*
ENV YT_DLP=/opt/resolver/bin/yt-dlp HOST=0.0.0.0 PORT=8787
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY server.mjs playlist.mjs source.mjs ./
COPY public/ public/
USER node
EXPOSE 8787
CMD ["node", "server.mjs"]
