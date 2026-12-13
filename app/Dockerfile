FROM node:24-alpine AS build
WORKDIR /source
COPY app/*.mjs ./app/
COPY app/nifty500-snapshot.json ./app/nifty500-snapshot.json
COPY app/scripts/build-release.mjs ./app/scripts/build-release.mjs
COPY app/market-history/ ./app/market-history/
COPY app/public/ ./app/public/
COPY twelve-data-docs/catalog.json ./twelve-data-docs/catalog.json
COPY twelve-data-docs/source/openapi.json ./twelve-data-docs/source/openapi.json
RUN node app/scripts/build-release.mjs /release

FROM node:24-alpine
WORKDIR /app
RUN mkdir -p /var/lib/twelve-data && chown node:node /var/lib/twelve-data
COPY --from=build /release/ /app/
WORKDIR /app/app
USER node
ENV NODE_ENV=production PUBLIC_MODE=1 PORT=4182 \
    TWELVE_DATA_ACCOUNT_CACHE_FILE=/var/lib/twelve-data/account-cache.json
EXPOSE 4182
CMD ["node","server.mjs"]
