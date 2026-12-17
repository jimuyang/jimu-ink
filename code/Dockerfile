FROM node:24-alpine
WORKDIR /app/code
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY . .
# A new named volume takes this owner, so the app writes its files without root.
RUN mkdir -p /var/lib/jimu-ink && chown node:node /var/lib/jimu-ink
USER node
ENV JIMU_LISTEN=0.0.0.0 PORT=4178 JIMU_DATA=/var/lib/jimu-ink/data JIMU_APPS=/var/lib/jimu-ink/apps
EXPOSE 4178
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server.mjs"]
