# Keputusan Teknis

Catatan keputusan yang diambil saat ada pilihan ambigu. Prinsipnya: pilih opsi paling sederhana dan aman.

## Fase 1 — Fondasi

### D1. Node.js ≥ 22.18, TypeScript dijalankan langsung tanpa build
Node 22.18+ bisa menjalankan `.ts` secara native (*type stripping*), jadi paket workspace mengekspor `src/index.ts` langsung tanpa langkah build atau bundler. Konsekuensinya, kode harus memakai sintaks yang bisa dihapus (`erasableSyntaxOnly`): tidak boleh ada `enum` TS dan tidak boleh ada parameter property. Dashboard Next.js tetap memakai build-nya sendiri.

### D2. Prisma 7 dengan driver adapter `pg`
Prisma 7 adalah versi stabil terbaru. Client di-generate ke `apps/api/src/generated/prisma` (tidak di-commit). URL database diambil dari `prisma.config.ts`.

### D3. Chromium dikendalikan lewat `--remote-debugging-pipe`, bukan port TCP
Dengan port debug TCP, halaman web (termasuk JS dari situs mana pun) bisa mencoba mengakses `http://localhost:9222` lalu mengambil alih browser. Karena itu runner di dalam container membuka CDP lewat *pipe*, lalu menjembataninya ke WebSocket `/cdp` di port 8080 yang dilindungi token acak per container (32 byte).

### D4. Runner menggantikan websockify
Runner (Node, `docker/browser-node/runner/runner.ts`) menjembatani socket unix x11vnc ke WebSocket `/vnc`. Fungsinya sama dengan websockify (noVNC berbicara RFB lewat WebSocket), tapi pemeriksaan token cukup di satu tempat dan ada satu proses lebih sedikit. x11vnc dan Xvfb tidak membuka port TCP sama sekali.

### D5. Blokir jaringan privat: tiga lapis
1. **iptables di dalam container** (lapis utama). Koneksi baru keluar ke semua rentang di `BLOCKED_IPV4_CIDRS` (`packages/shared/src/net.ts`) ditolak, termasuk loopback dan subnet Docker. Pengecualiannya hanya DNS Docker `127.0.0.11` dan balasan untuk koneksi masuk (`ESTABLISHED`). Karena memblokir berdasarkan IP tujuan, lapis ini juga menangkap DNS rebinding dan nama publik yang mengarah ke IP privat. Untuk IPv6, semua egress di-DROP.
2. **Policy Chromium terkelola** (`URLBlocklist`): `file://`, `chrome://`, `localhost`, metadata cloud, dll. Policy ini juga berlaku untuk manusia saat takeover.
3. **Guard di Playwright** (Fase 3) memakai `checkNavigableUrl` supaya agent mendapat pesan error yang jelas.

Entrypoint berjalan sebagai root hanya untuk memasang firewall, lalu turun ke `pwuser` dengan `setpriv` (bounding set kosong, `no_new_privs`). Jika firewall gagal dipasang, container ikut gagal start (*fail closed*). `RUNTIME_ALLOW_CIDRS` hanya untuk dev/test dan ditolak saat `NODE_ENV=production`.

### D6. Chromium berjalan dengan `--no-sandbox`
Sandbox internal Chromium membutuhkan user namespace, yang diblokir oleh seccomp default Docker. Batas isolasinya adalah container: non-root, tanpa capability, rootfs read-only, `no-new-privileges`, batas CPU/RAM/PID, firewall egress, dan network per user. **TODO produksi:** pakai profil seccomp yang mengizinkan userns (atau pindah ke microVM lewat interface `Runtime`) supaya sandbox Chromium bisa diaktifkan kembali.

### D7. Satu network bridge per user
Setiap user mendapat network `pawser-user-<userId>`, dan API bergabung ke network itu untuk mencapai runner. Container dalam satu network pun tidak bisa saling menghubungi karena firewall menolak semua IP privat.

### D8. API memakai socket Docker host
Untuk MVP lokal, API me-mount `/var/run/docker.sock`. Akses ini **setara root di host**. Untuk produksi: jalankan browser di host atau VM terpisah, lalu akses Docker lewat socket proxy yang dibatasi (atau runtime microVM).

### D9. MinIO di-build dari source
Image komunitas `minio/minio` sudah tidak tersedia di Docker Hub, jadi `docker/minio/Dockerfile` meng-compile MinIO dari commit komunitas terakhir (AGPL-3.0, hanya untuk dev lokal). Di produksi pakai S3 atau layanan S3-compatible apa pun. Bucket dibuat otomatis oleh API saat start.

### D10. Base image `browser-node` = image Playwright resmi
Image `mcr.microsoft.com/playwright:v1.66.1-noble` sudah berisi Chromium yang versinya cocok dengan `playwright-core`, beserta semua dependensinya. Ukurannya besar; image yang lebih ramping bisa dibuat belakangan.

### D11. Build di belakang proxy TLS
Dockerfile menerima build secret opsional `ca` (bundle CA tambahan), misalnya `docker build --secret id=ca,src=/path/ca.crt`. Tanpa secret itu, build berjalan normal.

## Fase 2 — Persistensi

### D12. Envelope encryption per profil
Setiap profil mempunyai DEK 256-bit acak, disimpan di DB dalam keadaan dibungkus dengan AES-256-GCM oleh `MASTER_KEY`. Arsip profil (tar.gz) dienkripsi AES-256-GCM dengan DEK tersebut, memakai profile id sebagai AAD: arsip milik profil A tidak bisa didekripsi sebagai profil B. Arsip **diunduh dan didekripsi penuh (tag GCM terverifikasi) sebelum** isinya masuk ke container. Batas ukuran (`MAX_ARCHIVE_MB`) berlaku untuk ukuran asli maupun hasil kompresi.

### D13. Isi arsip
Yang disimpan adalah seluruh `user-data-dir` **kecuali** cache (Cache, Code Cache, GPUCache, ShaderCache, CacheStorage Service Worker, Crashpad, file Singleton*). Cookies, Local Storage, IndexedDB, Session Storage, dan `Sessions/` (tab) dipertahankan. Tab dipulihkan oleh Chromium (`--restore-last-session`). Daftar URL tab juga disimpan di DB sebagai cadangan jika restore Chromium gagal.

### D14. Flush yang aman
Saat pause, runner menutup Chromium lewat `Browser.close` (bukan kill), supaya cookies dan sesi tertulis ke disk. Setelah itu volume dibaca, lalu container dan volume dihapus. Kalau penyimpanan gagal, arsip sebelumnya tetap dipakai dan tidak ditimpa.

### D15. Readiness runner
`/healthz` baru bernilai OK setelah Chromium menjawab lewat pipe dan tab awal (atau sesi yang dipulihkan) sudah ada. Jika Playwright tersambung lebih awal, ia bisa menggantung pada target yang setengah terpasang.

### D16. `browser.close()` Playwright tidak di-await
Pada koneksi CDP, `browser.close()` kadang tidak pernah selesai. Chromium ditutup oleh runner, sedangkan koneksi Playwright cukup dilepas (dengan timeout).

### D17. Satu instance API per host Docker
API menyimpan koneksi Playwright di memori dan me-*reconcile* container yang masih berjalan saat start. Jangan menjalankan dua instance API untuk host Docker yang sama. Penskalaan horizontal membutuhkan sharding per host atau lock terdistribusi (Redis); belum termasuk MVP.

## Fase 3 — MCP

### D18. MCP stateless
Endpoint `/mcp` memakai transport Streamable HTTP dalam mode stateless (`sessionIdGenerator: undefined`, respons JSON). Setiap POST membuat server MCP baru yang terikat ke API key pemanggil. Fokus tab tetap terjaga antar-request karena disimpan di objek profil yang sedang berjalan. Dengan cara ini tidak ada state sesi MCP yang hilang saat API restart.

### D19. Snapshot = Playwright `ariaSnapshot({ mode: "ai" })`
Snapshot menghasilkan pohon aksesibilitas dengan ref (`[ref=e12]`). Ref di-resolve lewat `page.getByRef()`, dan `selector` CSS didukung sebagai alternatif. Snapshot dipotong pada 60.000 karakter.

### D20. Pemilihan profil
API key dengan scope satu profil selalu memakai profil itu. API key user memakai argumen `profile` (id atau nama); jika user hanya punya satu profil, argumen itu boleh dilewati. `open_profile` dengan `create: true` membuat profil baru bila belum ada.

### D21. Sensor ActionLog
Teks `type` disensor bila field target adalah password, OTP, kartu, PIN, dsb. (dideteksi dari `type`, `name`, `id`, `autocomplete`, `aria-label`, dan placeholder), atau bila agent mengirim `sensitive: true`. Parameter URL yang mirip rahasia (`token`, `code`, `key`, `session`, …) dan kredensial `user:pass@` juga disensor. Isi cookie tidak pernah dicatat, dan hasil tool hanya dicatat sebagai ringkasan pendek.

### D22. Rate limit in-memory
Batas per API key, per sesi, atau per IP memakai `@fastify/rate-limit` dengan store di memori, karena hanya ada satu instance API (D17).

### D23. Dashboard: sesi + BFF
Login memakai magic link → token sesi `pss_…`, yang disimpan di cookie HttpOnly milik dashboard. Dashboard memanggil API dari server (BFF) dan hanya meneruskan endpoint yang ada di daftar izin. API key `pwsr_…` hanya berlaku untuk `/mcp` dan top-up; sesi dashboard tidak bisa dipakai untuk `/mcp`.

## Fase 4 — Live view & takeover

### D24. Filter input RFB di sisi server
Live view selalu bisa ditonton, tapi input keyboard, mouse, clipboard, dan QEMU key event **dibuang di proxy API** kecuali profil sedang `human_takeover`. Opsi `viewOnly` noVNC hanya untuk tampilan. Tipe pesan RFB yang tidak dikenal langsung menutup koneksi. Input saat takeover dihitung sebagai aktivitas (idle timer).

### D25. Tiket bertanda tangan untuk WebSocket/SSE
Browser tidak bisa mengirim header Authorization pada WebSocket maupun EventSource. Karena itu API mengeluarkan tiket HMAC (kunci diturunkan dari `MASTER_KEY`) yang berlaku 60 detik dan dibatasi untuk satu profil.

### D26. Idle saat takeover
Profil yang sedang di-takeover di-pause setelah `TAKEOVER_IDLE_TIMEOUT_MIN` (default 30) tanpa input dari live view.

## Fase 5 — Pembayaran

### D27. Parameter Robinhood Chain (diverifikasi dari docs.robinhood.com, Desember 2026)
| | Mainnet | Testnet |
|---|---|---|
| Chain ID | 4663 | 46630 |
| RPC publik (rate-limited) | https://rpc.mainnet.chain.robinhood.com | https://rpc.testnet.chain.robinhood.com |
| Explorer | robinhoodchain.blockscout.com | explorer.testnet.chain.robinhood.com |
| USDG | `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` | *tidak tercantum di docs* |

Semua nilai ini hanya ada di `.env.example`, tidak di kode. Untuk testnet, alamat USDG harus diisi sendiri (atau pakai token uji).

### D28. Skema x402
Implementasi mengikuti x402 **v2** (header `PAYMENT-REQUIRED` / `PAYMENT-SIGNATURE` / `PAYMENT-RESPONSE`, network CAIP-2 `eip155:<chainId>`). Body JSON 402 dan header lama `X-PAYMENT` / `X-PAYMENT-RESPONSE` juga didukung demi klien v1.
- **`exact` (EIP-3009)** dipakai bila token USDG mendukung `transferWithAuthorization` dan memiliki domain EIP-712. Keduanya dideteksi on-chain saat runtime (`authorizationState`, `eip712Domain()`), dengan override lewat env. Server bertindak sebagai facilitator: verifikasi tanda tangan, jumlah yang persis sama, penerima, jendela waktu, nonce, saldo, simulasi, lalu submit dan tunggu `MIN_CONFIRMATIONS`.
- **`pawser-transfer` (fallback)**: klien melakukan transfer ERC-20 biasa, lalu menandatangani (personal_sign) pesan yang mengikat nonce quote dengan tx hash. Tanda tangan ini mencegah orang lain mengklaim transfer yang hanya dilihatnya di chain.

### D29. Anti-replay berlapis
1. Quote sekali pakai (`extra.pawserQuote`) yang di-*claim* secara atomik sebelum verifikasi.
2. `Payment.paymentNonce` unik (`payer:nonce` atau `tx:hash`).
3. `Payment.txHash` unik.
4. Nonce EIP-3009 hanya bisa dipakai sekali on-chain.

Hasil uji di EVM lokal: dari tiga replay serentak, hanya satu yang diterima.

### D30. `validAfter` di masa lalu
Simulasi `eth_call` memakai timestamp blok terakhir, yang di L2 bisa tertinggal dari jam dinding karena blok hanya dibuat saat ada transaksi. Klien sebaiknya memakai `validAfter = now - 600`, seperti klien x402 umumnya. Contoh ada di `packages/payments/scripts/x402-topup.ts`.

### D31. Kredit dalam menit, ditagih per menit yang dimulai
Ledger berisi menit kredit (integer) dan bersifat append-only dengan kunci idempoten. Sesi runtime dibuka saat container start dan ditutup saat pause, sehingga waktu pause tidak pernah ditagih. Menit pertama langsung ditagih. Meter berjalan tiap 15 detik dan menagih ulang secara idempoten. Saat saldo ≤ 0, profil di-pause dan request berbayar berikutnya mendapat 402. User baru mendapat `FREE_CREDIT_MINUTES`.

### D32. Kunci privat
Server hanya mengenal **alamat** treasury. `FACILITATOR_PRIVATE_KEY` adalah hot wallet kecil khusus untuk membayar gas settlement EIP-3009; isi ETH secukupnya. Tidak ada kunci di repo.

## Fase 6–7

### D33. Dashboard di Vercel, API di host Docker
API membutuhkan socket Docker, Postgres, dan S3, sehingga tidak bisa jalan di Vercel. Hanya dashboard (Next.js) yang di-deploy ke Vercel, dengan `PAWSER_API_URL` menunjuk ke API publik. `CORS_ORIGINS` dan `PUBLIC_DASHBOARD_URL` di API harus diisi domain Vercel tersebut.

### D34. Banner "Chrome for Testing"
Chromium dari image Playwright adalah Chrome for Testing dan menampilkan banner info yang tidak bisa dimatikan lewat flag. Banner ini kosmetik. Bila mengganti ke build Chromium biasa, policy di `/etc/chromium` sudah ikut terpasang.

### D35. Kompyutah
Kompyutah tidak dipakai sebagai sumber kode: tidak ada kode yang disalin atau diadaptasi, sehingga tidak diperlukan NOTICE Apache-2.0. Jika suatu saat ada yang diadaptasi, tambahkan `LICENSE` dan `NOTICE` sesuai Apache-2.0.
