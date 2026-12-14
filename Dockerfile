FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production TZ=Asia/Jakarta
RUN apk add --no-cache tzdata
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN mkdir -p /app/storage/bukti && chown -R node:node /app/storage
USER node
EXPOSE 3000
CMD ["npm", "run", "start:docker"]
