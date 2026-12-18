# Pawser 🐾

**Pawser** (*paw* + *browser*) adalah browser persisten di cloud untuk AI agent. Setiap agent mendapat profil Chrome sendiri yang **tetap login**: cookies, localStorage, tab, dan riwayatnya tersimpan. Agent mengendalikan profil itu lewat **satu endpoint MCP**, dan manusia bisa **menonton secara live lalu mengambil alih** kapan saja. Sewa dibayar per menit aktif dengan **USDG lewat x402 di Robinhood Chain**.

Pawser lebih ringan daripada desktop Linux penuh, karena isinya hanya browser. Akibatnya lebih murah dan lebih cepat dinyalakan.

| Status agent | Maskot |
|---|---|
| `idle` / `stopped` | beagle tidur di keranjang |
| `working` | beagle mengendus tab |
| `human_takeover` | beagle dipasangi tali |

---

## Daftar isi
1. [Arsitektur](#arsitektur)
2. [Menjalankan secara lokal](#menjalankan-secara-lokal)
3. [Menghubungkan agent (MCP)](#menghubungkan-agent-mcp)
4. [Tools MCP](#tools-mcp)
5. [Live view & take over](#live-view--take-over)
6. [Pembayaran x402](#pembayaran-x402)
7. [Konfigurasi](#konfigurasi)
8. [Keamanan](#keamanan)
9. [Tes](#tes)
10. [Deploy](#deploy)
11. [Struktur repo](#struktur-repo)

---

## Arsitektur

```
 Agent (Claude Code / Desktop)            Manusia (browser)
        │  MCP over HTTP + Bearer key            │
        ▼                                        ▼
 ┌──────────────────────────────┐      ┌─────────────────────┐
 │ apps/api  (Fastify)          │◀─────│ apps/dashboard      │
 │  /mcp  · REST · x402 · SSE   │ BFF  │ (Next.js, Vercel)   │
 │  live-view WS proxy (RFB)    │      └─────────────────────┘
 │  ProfileManager · Meter      │──── Postgres (Prisma)
 └──────┬───────────────────────┘──── S3 / MinIO (profil terenkripsi)
        │ Docker API (packages/runtime)      └── Robinhood Chain (viem)
        ▼
 ┌──────────────── satu container per profil, satu network per user ─────┐
 │ docker/browser-node: Xvfb + Chromium (headful) + x11vnc + runner      │
 │  • CDP lewat --remote-debugging-pipe → runner → WS /cdp (pakai token) │
 │  • VNC lewat unix socket → runner → WS /vnc (pakai token)             │
 │  • firewall iptables: semua jaringan privat/internal diblokir         │
 └────────────────────────────────────────────────────────────────────────┘
```

- **Pause otomatis** setelah 10 menit idle. Prosesnya: Chromium ditutup dengan rapi, `user-data-dir` (tanpa cache) di-tar, dienkripsi AES-256-GCM dengan kunci per profil, lalu diunggah ke S3. Setelah itu container dihapus.
- **Resume**: arsip diunduh, didekripsi dan diverifikasi, container dijalankan, lalu Playwright tersambung lewat CDP. Sesi login dan tab terakhir kembali seperti semula.
- Detail keputusan teknis ada di [`DECISIONS.md`](DECISIONS.md).

## Menjalankan secara lokal

Prasyarat: Docker (dengan Compose), Node.js ≥ 22.18, dan pnpm 10.

```bash
git clone https://github.com/pauly-zyz/pawser && cd pawser
cp .env.example .env          # opsional untuk compose; isi MASTER_KEY sendiri: openssl rand -base64 32
docker compose up --build
```

| Layanan | URL |
|---|---|
| Dashboard | http://localhost:3000 |
| API + MCP | http://localhost:4000 (MCP: `http://localhost:4000/mcp`) |
| Mailpit (email magic link) | http://localhost:8025 |
| MinIO console | http://localhost:9001 (`pawser` / `pawser-dev-secret`) |

Langkah pertama:
1. Buka http://localhost:3000, masukkan email, lalu buka link login dari **Mailpit**.
2. User baru langsung mendapat `FREE_CREDIT_MINUTES` (default 60 menit).
3. Buat profil, lalu buat **API key** di menu *API keys*.

> Build pertama agak lama, karena image Playwright cukup besar dan MinIO di-compile dari source (lihat D9).
> Tanpa `MASTER_KEY` di `.env`, compose memakai kunci dev yang sudah diketahui publik. Kunci itu **ditolak** saat `NODE_ENV=production`.

### Mode pengembangan (tanpa compose untuk API/dashboard)
```bash
pnpm install
docker compose up -d postgres minio mailpit browser-node   # infrastruktur + build image browser
cp .env.example .env   # isi MASTER_KEY; DATABASE_URL & S3_ENDPOINT sudah mengarah ke localhost
pnpm db:generate
DATABASE_URL=postgresql://pawser:pawser@localhost:5432/pawser pnpm --filter @pawser/api db:deploy
pnpm --filter @pawser/api dev                               # http://localhost:4000
PAWSER_API_URL=http://localhost:4000 pnpm --filter @pawser/dashboard dev   # http://localhost:3000
```
Di Docker Desktop (macOS/Windows), jika API berjalan langsung di host, set `RUNTIME_ACCESS=published`.

## Menghubungkan agent (MCP)

**Claude Code**
```bash
claude mcp add --transport http pawser http://localhost:4000/mcp \
  --header "Authorization: Bearer pwsr_xxxxxxxx_..."
```

**Claude Desktop / klien MCP lain**: cuplikan ini bisa disalin langsung dari dashboard:
```json
{ "mcpServers": { "pawser": { "url": "https://<domain>/mcp", "headers": { "Authorization": "Bearer <API_KEY>" } } } }
```

Ada dua jenis API key. Key tingkat **user** bisa mengakses semua profil (pilih lewat argumen `profile`). Key yang di-**scope ke satu profil** hanya bisa mengakses profil itu, cocok untuk memisahkan agent.

Contoh alur agent: `open_profile` → `navigate` → `snapshot` → `click`/`type` memakai `ref` → … → `close_profile`.

## Tools MCP

| Tool | Fungsi |
|---|---|
| `open_profile` | Nyalakan atau resume profil; mengembalikan status dan daftar tab. `create: true` membuat profil baru. |
| `navigate` | Buka URL di tab aktif. IP privat dan host internal diblokir. |
| `click` | Klik elemen lewat `ref` (dari snapshot) atau `selector`. |
| `type` | Ketik teks; `submit: true` sekalian menekan Enter; `sensitive: true` menyensor teks dari log. |
| `press_key` | Tekan tombol atau kombinasi, mis. `Enter` atau `Control+a`. |
| `scroll` | Scroll sejumlah piksel, atau scroll elemen sampai terlihat. |
| `snapshot` | Teks dan struktur aksesibilitas halaman dengan ref elemen. **Utamakan tool ini.** |
| `screenshot` | Gambar viewport atau satu halaman penuh (JPEG). |
| `tabs` | `list` / `new` / `switch` / `close`. |
| `wait_for` | Tunggu teks muncul atau hilang, selector, atau sejumlah detik (maks. 30). |
| `request_human` | Minta manusia mengambil alih (login pertama, 2FA, captcha) beserta alasannya. |
| `close_profile` | Simpan profil (terenkripsi), matikan browser, hentikan tagihan. |

Error dikembalikan sebagai `{"error":{"code","message"}}`. Kode penting:
- `human_in_control`: manusia sedang memegang kendali.
- `profile_not_open`: profil belum dijalankan.
- `private_network_blocked`: tujuan berada di jaringan privat atau internal.
- `insufficient_credits`: kredit habis.

Setiap aksi tercatat di `ActionLog` (waktu, tool, argumen tersensor, hasil, durasi).

## Live view & take over

- Halaman profil menampilkan layar browser secara live lewat **noVNC**. Koneksinya memakai WebSocket ke API dengan tiket bertanda tangan yang berlaku 60 detik.
- **Take over**: tools MCP terkunci (agent mendapat `human_in_control`), dan manusia bisa klik/ketik langsung. **Hand back** membuka kunci lagi.
- Saat tidak dalam mode takeover, input dari live view **dibuang di server**. Proxy memfilter pesan RFB, jadi pembatasan ini tidak bergantung pada opsi view-only di sisi klien.
- `request_human` memunculkan notifikasi di dashboard (lewat SSE) dan mengubah status menjadi `human_takeover`.

## Pembayaran x402

Pawser menjual **menit kredit**. Biaya dipotong per menit yang dimulai selama browser aktif; waktu pause tidak dihitung.

1. Saat kredit habis, `POST /mcp` (tool berbayar) atau `POST /v1/credits/topup` menjawab **HTTP 402**. Header `PAYMENT-REQUIRED` berisi base64 dari `{x402Version:2, accepts:[{scheme, network:"eip155:46630", amount, asset:USDG, payTo, extra}]}`. Isi yang sama juga ada di body JSON untuk klien v1.
2. Klien menandatangani otorisasi EIP-3009 (`exact`), atau melakukan transfer lalu menandatangani klaim (`pawser-transfer`). Setelah itu request diulang dengan header `PAYMENT-SIGNATURE`.
3. Server memverifikasi pembayaran: tanda tangan, penerima, jumlah, jendela waktu, nonce yang belum terpakai, saldo, simulasi, dan konfirmasi. Settlement dilakukan on-chain, lalu kredit ditambahkan dan request dijalankan. Hasilnya dikirim di header `PAYMENT-RESPONSE`.
4. **Replay ditolak.** Quote hanya bisa dipakai sekali, `paymentNonce` dan `txHash` unik, dan nonce EIP-3009 hanya berlaku sekali on-chain.

Contoh klien (kunci payer tetap di mesin kamu):
```bash
PAWSER_API_URL=http://localhost:4000 PAWSER_API_KEY=pwsr_... PAYER_PRIVATE_KEY=0x... \
  node packages/payments/scripts/x402-topup.ts 60
```

**Robinhood Chain** (Arbitrum L2, gas memakai ETH). Nilai-nilainya diambil dari `.env`, tidak di-hardcode. Sumber: [docs.robinhood.com/chain](https://docs.robinhood.com/chain/connecting/).

| | Mainnet | Testnet |
|---|---|---|
| Chain ID | 4663 | 46630 |
| RPC publik | `https://rpc.mainnet.chain.robinhood.com` | `https://rpc.testnet.chain.robinhood.com` |
| USDG | `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` | isi sendiri (tidak tercantum di docs) |

Mulailah di **testnet**. Isi `USDG_ADDRESS`, `TREASURY_ADDRESS`, dan (untuk skema `exact`) `FACILITATOR_PRIVATE_KEY` dengan hot wallet yang berisi sedikit ETH. Kunci treasury tidak pernah disimpan di server.

## Konfigurasi

Semua variabel beserta penjelasannya ada di [`.env.example`](.env.example) (API) dan [`apps/dashboard/.env.example`](apps/dashboard/.env.example). Yang terpenting:

| Variabel | Arti |
|---|---|
| `MASTER_KEY` | 32 byte base64. Membungkus kunci setiap profil. **Jika hilang, semua profil tidak bisa dibuka lagi.** |
| `IDLE_TIMEOUT_MIN` | Lama idle sebelum auto-pause (default 10). |
| `MAX_PROFILES_PER_USER` / `MAX_ACTIVE_PER_USER` | Batas jumlah profil dan container aktif per user. |
| `BROWSER_CPUS` / `BROWSER_MEMORY_MB` / `BROWSER_PIDS` | Batas sumber daya per container. |
| `FREE_CREDIT_MINUTES` | Kredit gratis untuk user baru. |
| `RATE_LIMIT_PER_MIN` | Batas request per API key. |
| `CHAIN_ID`, `RPC_URL`, `USDG_ADDRESS`, `TREASURY_ADDRESS`, `FACILITATOR_PRIVATE_KEY` | Konfigurasi x402. |
| `PRICE_PER_MINUTE_ATOMIC` | Harga per menit dalam unit atomik USDG (6 desimal). |

## Keamanan

- **Isolasi**:
  - Satu container per profil dan satu network Docker per user.
  - Container berjalan non-root, tanpa capability apa pun, dengan `no-new-privileges`, rootfs read-only, serta batas CPU, RAM, dan PID.
  - Profil dienkripsi dengan kunci per profil.
- **Anti-SSRF**: firewall iptables di dalam container menolak koneksi ke `127/8`, `10/8`, `172.16/12`, `192.168/16`, `169.254/16` (metadata cloud), `100.64/10`, dan rentang khusus lainnya. Semua egress IPv6 juga di-drop. Lapisan tambahannya adalah policy Chromium (`URLBlocklist`: `file://`, `chrome://`, `localhost`, metadata) dan guard URL di Playwright. Firewall ini juga berlaku untuk manusia saat takeover.
- CDP dan VNC **tidak membuka port TCP** di dalam container; satu-satunya pintu adalah runner yang memeriksa token.
- **Log**: nilai field password, OTP, kartu, dan sejenisnya disensor, begitu juga parameter URL yang mirip rahasia. Isi cookie tidak pernah dicatat.
- **Rate limit** per API key, serta batas jumlah profil dan container aktif per user.
- **Tidak ada** fitur penghindaran deteksi bot atau pemecah captcha. Captcha dan 2FA diselesaikan manusia lewat `request_human` + Take over.
- Pengguna bertanggung jawab mematuhi ketentuan situs yang diakses agentnya (halaman [/terms](apps/dashboard/app/terms/page.tsx)).

Catatan produksi (lihat DECISIONS.md):
- Socket Docker setara akses root ke host (D8).
- Chromium berjalan dengan `--no-sandbox`, dengan container sebagai batas isolasi (D6).
- API harus dijalankan sebagai satu instance per host Docker (D17).

## Tes

```bash
pnpm test                                   # unit test (cepat, tanpa Docker)

# Integrasi: Docker + Postgres (+ image browser)
pnpm image:browser
TEST_DATABASE_URL=postgresql://pawser:pawser@localhost:5432/pawser_test \
PAWSER_DOCKER_TESTS=1 pnpm test

# x402 di EVM sungguhan (anvil dari Foundry)
PAWSER_ANVIL_TESTS=1 ANVIL_BIN=$(which anvil) pnpm test
```

Cakupan tes:
- **Ledger kredit**: kredit gratis, pembayaran idempoten, debit per menit, perhitungan menit yang ditagih.
- **Verifikasi pembayaran**: tanda tangan, penerima, jumlah, jendela waktu, saldo, replay, skema fallback; juga diuji di EVM sungguhan lewat anvil.
- **Blokir jaringan privat**: IP, notasi desimal/oktal/heksa, IPv6, metadata, `file:`.
- Enkripsi profil, filter arsip, sensor log, filter RFB, tiket, dan konfigurasi.
- **Integrasi Docker**: firewall, pause/resume dengan login dan tab tetap utuh, auto-pause saat idle, batas profil aktif.
- **End-to-end MCP** memakai klien MCP resmi:
  - login dan API key, lalu tools mengendalikan browser sungguhan;
  - pemblokiran jaringan privat dan sensor log;
  - `request_human` / takeover / hand back;
  - `close_profile` lalu `open_profile` masih dalam keadaan login;
  - kredit hanya terpotong saat aktif;
  - 402 + pembayaran x402, dan replay ditolak;
  - rate limit.

## Deploy

- **Dashboard → Vercel.** Set root directory ke `apps/dashboard` dan env `PAWSER_API_URL=https://api.<domain>`.
- **API → server dengan Docker** (VM atau bare metal). Jalankan `docker compose up -d api` (atau image `apps/api/Dockerfile`) dengan Postgres terkelola dan S3. Set:
  - `NODE_ENV=production`;
  - `MASTER_KEY` milik sendiri;
  - `PUBLIC_API_URL`;
  - `PUBLIC_DASHBOARD_URL` dan `CORS_ORIGINS` diisi domain Vercel;
  - `SMTP_URL` untuk pengiriman email.
- Pasang TLS di depan API (reverse proxy), karena endpoint `/mcp` dan WebSocket live view harus memakai `https` / `wss`.

## Struktur repo

```
apps/
  api/          Fastify: REST, /mcp, x402, live-view proxy, SSE, Prisma
  dashboard/    Next.js + Tailwind: login, profil, live view, log, kunci, billing, ToS
packages/
  runtime/      Runtime interface + DockerRuntime (container, volume, network per user)
  browser/      wrapper Playwright: koneksi CDP, aksi, snapshot, guard jaringan
  payments/     x402 v2, verifikasi EIP-3009 / transfer, ViemChainClient, ledger
  shared/       klasifikasi IP / URL (anti-SSRF), tipe bersama
docker/
  browser-node/ image Chromium + Xvfb + x11vnc + runner + firewall + policy
  minio/        MinIO dari source (dev lokal)
docker-compose.yml
DECISIONS.md
```

Ticker rencana: **$PAWSR** 🐾
