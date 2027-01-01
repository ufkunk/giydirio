# syntax=docker/dockerfile:1
#
# Giydirio (kombin) API imajı. Sahibi: devops (Megumi Fushiguro). Derleme bağlamı kombin deposunun
# köküdür (npm workspaces). Bağlam dışlamaları: apps/api/Dockerfile.dockerignore (BuildKit, bu dosyaya
# özel; depo kökünde .dockerignore yok).
#
#   docker build -f apps/api/Dockerfile --target runtime -t kombin-api:<sürüm> .
#   docker build -f apps/api/Dockerfile --target migrate -t kombin-migrate:<sürüm> .
#
# Aşamalar:
#   base      -> Node 22 (Debian bookworm slim) + openssl + ca-certificates
#   deps      -> npm ci (api + contract + kök; mobile hariç; geliştirme bağımlılıkları dahil, lockfile'a birebir)
#   build     -> prisma generate + tsc: packages/contract/dist ve apps/api/dist
#   prod-deps -> yalnız @kombin/api'nin üretim bağımlılıkları (`--omit=dev`; devOptional ve kullanılmayanlar silinir)
#   migrate-deps -> yalnız @kombin/api'nin bağımlılıkları, geliştirme dahil (Prisma CLI)
#   migrate   -> `prisma migrate deploy` (Prisma CLI geliştirme bağımlılığıdır; runtime'da yoktur).
#                Mimari 3.1 `kombin-migrate`: tek seferlik, api/worker'dan önce çalışıp çıkar.
#   runtime   -> api, worker ve sunucu komutları AYNI imajdır, yalnız komut değişir (mimari 3.1):
#                  api    : node --conditions=kombin-dist dist/server.js   (varsayılan CMD, port 3000)
#                  worker : node --conditions=kombin-dist dist/worker.js
#                  cli    : node --conditions=kombin-dist dist/cli.js check|help|...  (sözleşme 19.1)
#                `--conditions=kombin-dist` derlenmiş @kombin/contract'ı (packages/contract/dist) seçer.
#
# Güvenlik: migrate ve runtime `node` kullanıcısıyla (uid/gid 1000) çalışır; kök dosya sistemi salt
# okunur bağlanabilir (yazma yalnız /tmp ve medya volume'üne). Sunucudaki compose ayrıca
# `user: "1000:1000"`, `cap_drop: [ALL]`, `no-new-privileges` verir (mimari 3.1, 3.7).

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-bookworm-slim AS base
# openssl: Prisma CLI (migrate) platform algısı ve schema-engine için. ca-certificates: dış HTTPS
# (hava servisi, e-posta; mimari 3.1 kombin_egress).
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV PATH=/app/node_modules/.bin:$PATH \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false

FROM base AS deps
# Önce yalnız manifest'ler: kaynak değişince bağımlılık katmanı yeniden kurulmaz. Lockfile bütün
# workspace'leri içerdiği için mobile'ın package.json'ı da gerekir (kodu gerekmez).
# Yalnız api + contract ve kökün geliştirme bağımlılıkları (typescript: tsc) kurulur; mobile'ın
# Expo/React Native ağacı derlemede gerekmez (süre ve CI dakikası). Kökteki `overrides`
# (react/react-native) yalnız mobile ağacını etkiler; lockfile'a birebir kurulum değişmez.
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/mobile/package.json apps/mobile/
COPY packages/contract/package.json packages/contract/
RUN npm ci --workspace @kombin/api --workspace @kombin/contract --include-workspace-root

FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/contract packages/contract
COPY apps/api apps/api
# `build` betiğinin `prebuild`'i Prisma istemcisini üretir (apps/api/src/generated; DATABASE_URL gerekmez).
RUN npm run build -w @kombin/api \
  && test -f apps/api/dist/server.js \
  && test -f apps/api/dist/worker.js \
  && test -f apps/api/dist/cli.js \
  && test -f packages/contract/dist/index.js

FROM base AS prod-deps
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/mobile/package.json apps/mobile/
COPY packages/contract/package.json packages/contract/
# Yalnız api workspace'inin üretim bağımlılıkları (+ bağlı @kombin/contract'ınki: zod).
# Lockfile'da `devOptional` işaretli paketler (@prisma/client'ın isteğe bağlı peer'i prisma CLI,
# typescript ve zincirleri) `--omit=dev` ile silinmez; çalışma zamanında gerekmedikleri için açıkça
# kaldırılır (Tomodachi apps/api/Dockerfile ile aynı yöntem). Migration ayrı `migrate` imajındadır.
# `devOptional` işareti taşımadığı için bu süzgeçten kaçan, API'nin yüklemediği paketler (plan A35):
#   react, react-dom, scheduler, @radix-ui -> Prisma Studio'nun (prisma CLI) kalıntısı; lockfile'da
#       mobile da kullandığı için işaretsizdirler.
#   @types, csstype, undici-types -> yalnız TypeScript bildirimleri (@types/pg: @prisma/adapter-pg).
#   @img/sharp-*linuxmusl-* -> taban imaj glibc'dir. Lockfile'da `libc` alanı olmadığı için npm ikisini
#       de kurar (`npm ci --libc=glibc` bu yüzden işe yaramaz).
# Bilerek KALAN: @img/sharp-wasm32 (+ @emnapi, tslib; ~9 MB). Yerel ikili yüklenemezse (ör. x86-64-v2
# olmayan sanal CPU) sharp buna düşer; sunucu CPU'sunda gerekmediği kanıtlanmadı.
# Son iki node adımı denetimdir; tutmazsa derleme burada durur:
#   1. API'nin bütün doğrudan bağımlılıkları yükleniyor mu (silinen bir paket ileride gerekirse).
#   2. sharp gerçekten yerel glibc ikilisiyle mi çalışıyor: yüklenen modül @img/sharp-linux-<mimari>
#      olmalı, wasm32 yüklenmemiş olmalı ve bir JPEG işlenebilmeli. Dosyanın var olması yetmez: ikili
#      bozuksa ya da derleyen CPU x86-64-v2 değilse sharp hata vermeden yavaş wasm'a düşer.
RUN npm ci --omit=dev --workspace @kombin/api \
  && node -e "const fs=require('node:fs');const l=require('./package-lock.json');for(const [p,m] of Object.entries(l.packages)){if(m.devOptional&&p.includes('node_modules/'))fs.rmSync(p,{recursive:true,force:true})}" \
  && rm -rf node_modules/.bin/prisma node_modules/.bin/tsc node_modules/.bin/tsserver \
  && rm -rf node_modules/react node_modules/react-dom node_modules/scheduler node_modules/@radix-ui \
       node_modules/@types node_modules/csstype node_modules/undici-types \
       node_modules/@img/sharp-linuxmusl-* node_modules/@img/sharp-libvips-linuxmusl-* \
  && node --input-type=module -e "import fs from 'node:fs';const d=JSON.parse(fs.readFileSync('apps/api/package.json','utf8')).dependencies;for(const n of Object.keys(d)){if(!n.startsWith('@kombin/'))await import(n==='@prisma/client'?'@prisma/client/runtime/client':n)}" \
  && node --input-type=module -e "import sharp from 'sharp';import{createRequire}from'node:module';const m=Object.keys(createRequire('/app/package.json').cache).filter(p=>p.includes('/@img/sharp-'));const want='/@img/sharp-linux-'+process.arch+'/';if(!m.some(p=>p.includes(want)&&p.endsWith('.node'))||m.some(p=>p.includes('wasm32'))){console.error('HATA: sharp yerel ikiliyle yuklenmedi; beklenen '+want+', yuklenen: '+(m.join(', ')||'yok'));process.exit(1)}const jpg=await sharp({create:{width:64,height:64,channels:3,background:'red'}}).jpeg().toBuffer();const o=await sharp(jpg).resize(32).webp().toBuffer({resolveWithObject:true});if(o.info.format!=='webp'||o.info.width!==32)throw new Error('sharp donusumu yanlis');console.log('sharp yerel ikili tamam:',m.join(', '))" \
  && npm cache clean --force \
  && mkdir -p apps/api/node_modules packages/contract/node_modules

# ---------------------------------------------------------------------------------------------
# Tek seferlik migration imajı (kombin-migrate): Prisma CLI + schema-engine. Yalnız api workspace'inin
# bağımlılıkları (geliştirme dahil) kurulur; kökün eslint/vitest/typescript'i girmez (imaj küçük kalır,
# yayında `docker save | gzip` ile sunucuya gider).
# ---------------------------------------------------------------------------------------------
FROM base AS migrate-deps
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/mobile/package.json apps/mobile/
COPY packages/contract/package.json packages/contract/
RUN npm ci --workspace @kombin/api \
  && npm cache clean --force \
  && mkdir -p apps/api/node_modules

FROM base AS migrate
COPY --from=migrate-deps /app/package.json /app/package-lock.json ./
COPY --from=migrate-deps /app/node_modules ./node_modules
COPY --from=migrate-deps /app/apps/api/node_modules apps/api/node_modules
COPY apps/api/package.json apps/api/package.json
COPY apps/api/prisma apps/api/prisma
WORKDIR /app/apps/api
# Prisma CLI'nin güncelleme denetimi/telemetrisi kapalı: dışarı istek atmaz, salt okunur kökte yazmaya
# çalışmaz (HOME=/tmp). prisma.config.mjs apps/api/.env'i yalnız varsa okur; imajda .env yoktur
# (Dockerfile.dockerignore), adres ortamdaki DATABASE_URL'den gelir.
ENV NODE_ENV=production \
    CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1 \
    HOME=/tmp
USER node
CMD ["prisma", "migrate", "deploy", "--config", "prisma/prisma.config.mjs"]

# ---------------------------------------------------------------------------------------------
# Üretim: api + worker + cli (kombin-api)
# ---------------------------------------------------------------------------------------------
FROM base AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    HOME=/tmp
WORKDIR /app
COPY --from=prod-deps /app/package.json /app/package-lock.json ./
COPY --from=prod-deps /app/node_modules ./node_modules
# Kökle çakışan sürümler workspace'in kendi node_modules'üne iner (yoksa boş klasör).
COPY --from=prod-deps /app/apps/api/node_modules apps/api/node_modules
COPY --from=prod-deps /app/packages/contract/node_modules packages/contract/node_modules
# node_modules/@kombin/contract -> ../../packages/contract bağlantısının hedefi: yalnız package.json + dist.
COPY --from=build /app/packages/contract/package.json packages/contract/package.json
COPY --from=build /app/packages/contract/dist packages/contract/dist
COPY --from=build /app/apps/api/package.json apps/api/package.json
COPY --from=build /app/apps/api/dist apps/api/dist
# Medya klasörü `node` kullanıcısına ait oluşturulur: boş bir adlandırılmış volume ilk bağlandığında
# bu sahipliği devralır (KOMBIN_MEDIA_DIR=/data/media; uploads/, tmp/, items/, cutouts/, shares/,
# copies/ aynı volume'dedir, taşıma `rename` ile yapılır). api ve worker aynı volume'ü paylaşır.
RUN mkdir -p /data/media && chown node:node /data/media
WORKDIR /app/apps/api
USER node
EXPOSE 3000
# Docker sağlık denetimi: sözleşme 4.1 (200 = DB + ICU + zorunlu ayarlar). İç ağdan geldiği için hız
# sınırına girmez. Worker HTTP dinlemez: compose worker'a kendi denetimini verir (veritabanı erişimi).
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "--conditions=kombin-dist", "dist/server.js"]
