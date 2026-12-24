FROM node:22-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM node:22-alpine
LABEL org.opencontainers.image.source="https://github.com/3115a083/ftb"
ENV NODE_ENV=production FTB_IMAGE_COMMAND=magick
WORKDIR /app
RUN apk add --no-cache font-dejavu imagemagick imagemagick-jpeg && addgroup -S app && adduser -S app -G app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY public ./public
USER app
RUN magick -size 12x10 xc:white png:- | magick png:- -strip jpeg:- > /dev/null
EXPOSE 3000
CMD ["node", "src/index.js"]
