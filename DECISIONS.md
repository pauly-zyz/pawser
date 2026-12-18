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
