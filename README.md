# Giydirio (teknik ad: kombin)

Giydirio'nun kod deposu. Belgeler bu depoda değil, Tomodachi çalışma alanında `docs/kombin/` altındadır (mimari 2.3).

## Yapı

| Klasör                                         | İçerik                                                       | Sahibi     |
| ---------------------------------------------- | ------------------------------------------------------------ | ---------- |
| `apps/api/`                                    | Fastify API, pg-boss worker ve sunucu CLI'ı                  | backend    |
| `apps/api/prisma/`                             | Şema ve migration'lar                                        | veritabanı |
| `apps/mobile/`                                 | Expo uygulaması (M1'den itibaren); şimdilik boş paket tanımı | mobil      |
| `packages/contract/`                           | zod şemaları, ortak tipler ve sabitler                       | backend    |
| `infra/`, `.github/workflows/`, Dockerfile'lar | Yayın ve CI                                                  | devops     |

## Komutlar

Node 22 gerekir (`.nvmrc`).

```sh
npm install
npm run typecheck   # bütün workspace'ler
npm run lint
npm run test
npm run format:check
```

Ortam değişkenleri için `env.example` (gizli değer yok). Gerçek `.env` dosyaları repoya girmez. Yerelde API `apps/api/.env` dosyasını okur.

API (`apps/api/`):

```sh
npm run dev -w @kombin/api          # API, tsx ile
npm run dev:worker -w @kombin/api   # worker
npm run cli -w @kombin/api -- check # sunucu komutları (help, check, ...)
npm run build -w @kombin/api        # apps/api/dist ve packages/contract/dist
npm run start -w @kombin/api        # node --conditions=kombin-dist dist/server.js
```

Veritabanlı testler `DATABASE_URL` + `_test` adlı veritabanını (ya da `KOMBIN_TEST_DATABASE_URL`) silip yeniden kurar; veritabanı yoksa atlanır, `KOMBIN_REQUIRE_DB=1` iken atlanmaz.

Veritabanı zorunlu koşu (`.env` gerekmez; yerel compose Postgres'inin `dev-only` varsayılanlarıyla, 127.0.0.1:5434):

```sh
docker compose -f infra/docker-compose.dev.yml up -d kombin-postgres --wait
npm run test:db      # KOMBIN_REQUIRE_DB=1, kombin_test veritabanı; değerler ortamla ezilebilir
docker compose -f infra/docker-compose.dev.yml down
```

## Docker ile yerel çalıştırma

Docker Desktop yeterlidir; `.env` gerekmez (yerel varsayılanlar `infra/docker-compose.dev.yml` içinde, değiştirmek için `infra/env.example` → `infra/.env`). api ve worker üretimdeki imajın aynısıdır (`apps/api/Dockerfile`, `runtime`); migration ayrı `migrate` imajıyla tek seferlik çalışır.

```sh
docker compose -f infra/docker-compose.dev.yml up -d --build --wait   # postgres + migrate + api + worker
# API: http://127.0.0.1:3100/api/health  ->  {"status":"ok"}
docker compose -f infra/docker-compose.dev.yml run --rm --no-deps -T kombin-api node --conditions=kombin-dist dist/cli.js check
docker compose -f infra/docker-compose.dev.yml logs -f kombin-api kombin-worker
docker compose -f infra/docker-compose.dev.yml down                  # durdur (veri volume'de kalır)
```

- Portlar yalnız `127.0.0.1`'e açılır: API `3100`, Postgres `5434` (Tomodachi'nin 3000/5173/5432 portlarıyla çakışmaz).
- Kod değişince imaj yeniden derlenir (`up -d --build` ya da `docker compose -f infra/docker-compose.dev.yml watch`). Anında yeniden yükleme için API'yi ana makinede `npm run dev -w @kombin/api` ile çalıştırın; veritabanı olarak yalnız `kombin-postgres` servisi kullanılabilir (`apps/api/.env` içinde `DATABASE_URL=postgresql://kombin:kombin_dev@127.0.0.1:5434/kombin`).
- Konteynerler üretimdeki kısıtlarla çalışır (salt okunur kök, `/tmp` tmpfs, uid 1000, yetki yok); salt okunur kökte yazmaya çalışan kod yerelde de hata verir.
- Yerel anahtarlar `dev-only` içerir; `NODE_ENV=production` iken yapılandırma doğrulaması bunları reddeder.

CI: `.github/workflows/ci.yml` (yalnız Linux; typecheck, lint, biçim, `KOMBIN_REQUIRE_DB=1` ile test, build, Docker imajı + duman testi).
