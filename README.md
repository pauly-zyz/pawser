# Pawser 🐾

Browser persisten di cloud untuk AI agent. Setiap agent mendapat profil Chrome sendiri yang tetap login, dikendalikan lewat satu endpoint MCP, dan bisa ditonton atau diambil alih oleh manusia.

> Status: **Fase 1 (fondasi)** selesai. README lengkap akan menyusul di Fase 7.

## Jalan cepat (lokal)

```bash
pnpm install
pnpm --filter @pawser/api db:generate
docker compose up --build        # postgres, minio, mailpit, image browser-node, api
curl localhost:4000/healthz
```

## Tes

```bash
pnpm test                          # unit test
pnpm image:browser && pnpm test:docker   # + tes integrasi Docker (start → login → pause → resume)
```

Keputusan teknis dicatat di [DECISIONS.md](DECISIONS.md).
