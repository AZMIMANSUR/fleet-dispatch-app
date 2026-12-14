FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
ENV NODE_ENV=production AUTH_DIR=/app/data/auth PORT=3200
EXPOSE 3200
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3200/healthz || exit 1
CMD ["node", "src/server.js"]
