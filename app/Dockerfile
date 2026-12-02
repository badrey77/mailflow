FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data \
    HOTFOLDER_DIR=/hotfolder
WORKDIR /app

# better-sqlite3 ships prebuilt binaries for linux x64/arm64, so no compiler is needed
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY src ./src
COPY public ./public
COPY processes ./processes
COPY forms ./forms
RUN mkdir -p /data /hotfolder && chown -R node:node /data /hotfolder
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server.js"]
