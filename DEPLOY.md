# Panduan Deploy: Vercel + Turso

Backend ini berjalan sebagai fungsi serverless di **Vercel**, dengan database **Turso** (SQLite online, data permanen).
Frontend boleh di proyek Vercel lain; keduanya tidak bentrok.

```
Frontend (Vercel) --HTTPS--> Backend (Vercel, file index.js) --> Turso (database)
```

Catatan harga dan batas paket gratis sering berubah; cek halaman resmi Vercel dan Turso sebelum memakai.

## 0. Taruh kode di GitHub

```bash
git status          # PASTIKAN .env dan folder data/ TIDAK muncul di daftar
git add .
git commit -m "Pindah ke Turso + Vercel"
git push
```

Jangan pernah meng-commit `.env`. Rahasia diisi lewat pengaturan environment di Vercel.

## 1. Buat database di Turso

1. Daftar di turso.tech (bisa lewat akun GitHub), lalu buat database baru (pilih lokasi terdekat, mis. Singapore).
2. Di halaman database, salin **URL** (bentuknya `libsql://nama-db-akun.turso.io`).
3. Buat **token** untuk database itu (menu token/Generate Token) dan salin. Token hanya tampil sekali.

Tabel dibuat otomatis saat backend pertama kali menerima permintaan. Tidak perlu menjalankan SQL manual.

## 2. Environment variable di Vercel

Isi di Vercel: **Project → Settings → Environment Variables**.

| Variabel | Isi |
|---|---|
| `TURSO_DATABASE_URL` | URL dari Turso (`libsql://...`) |
| `TURSO_AUTH_TOKEN` | Token dari Turso |
| `JWT_SECRET` | String acak panjang. Buat: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `PENGURUS_WA` | Nomor WhatsApp pengurus pertama, mis. `081200000000` |
| `PENGURUS_PASSWORD` | Sandi pengurus pertama (minimal 8 karakter) |
| `PENGURUS_NAMA` | Nama pengurus |
| `CORS_ORIGIN` | Alamat frontend, mis. `https://bank-sampah-sakura.vercel.app` (pisahkan koma bila lebih dari satu) |
| `CRON_SECRET` | String acak untuk melindungi pengingat terjadwal (buat seperti `JWT_SECRET`) |
| `WA_PROVIDER` | `fonnte` bila WhatsApp sungguhan dipakai (bawaan `log`) |
| `FONNTE_TOKEN` | Token device Fonnte (wajib bila `WA_PROVIDER=fonnte`) |
| `WA_DELAY_MS` | `500` (jeda antar pesan pengingat; lihat catatan di bawah) |

Opsional: `SEED_DEMO=true` untuk akun demo Budi/Siti (hanya untuk demo; hapus setelahnya).
`NODE_ENV=production` diisi Vercel otomatis. Jangan atur `PORT`.

## 3. Deploy backend ke Vercel

1. Di vercel.com pilih **Add New → Project**, impor repo GitHub backend ini. Ini proyek **terpisah** dari proyek frontend.
2. **Framework Preset**: Other. Biarkan Build/Output kosong. **Root Directory**: kosong (atau `backend` bila `package.json` ada di subfolder).
3. Isi environment variable (bagian 2), lalu klik **Deploy**.
4. Vercel memberi alamat seperti `https://nama-backend.vercel.app`.

Kalau environment variable diubah setelah deploy, lakukan **Redeploy** agar berlaku.

## 4. Cek setelah deploy

1. `https://ALAMAT-BACKEND/api/health` → `{"success":true,"status":"ok"}`
2. `https://ALAMAT-BACKEND/api/public/jenis-sampah` → 32 jenis sampah (permintaan pertama agak lambat karena tabel dibuat).
3. Di Postman, ubah `baseUrl` menjadi `https://ALAMAT-BACKEND/api`, lalu coba **Login pengurus**.
4. Beri tim frontend alamat `https://ALAMAT-BACKEND/api` sebagai base URL, dan pastikan `CORS_ORIGIN` berisi alamat frontend mereka.

## 5. Menjalankan lokal

Tanpa `TURSO_DATABASE_URL`, backend memakai file SQLite lokal (`data/bank-sampah.db`) seperti biasa:

```bash
npm install
npm start
```

Untuk mencoba langsung ke Turso dari laptop, isi `TURSO_DATABASE_URL` dan `TURSO_AUTH_TOKEN` di `.env`.
Untuk memindahkan data lokal yang sudah ada ke Turso, hubungi pengembang (perlu skrip impor sekali jalan).

## 6. Hal yang perlu diketahui

- **Pengingat jadwal setor** dijalankan Vercel Cron setiap hari pukul 10:00 UTC (17:00 WIB), lewat `GET /api/cron/pengingat`.
  Paket Hobby Vercel hanya mengizinkan cron sekali sehari dan waktunya bisa meleset dalam satu jam. Fungsi punya batas waktu eksekusi sesuai paket Vercel (cek di dokumentasi Vercel),
  jadi jumlah penerima per hari terbatas (dengan jeda `WA_DELAY_MS=500` perkirakan puluhan hingga sekitar 100). Untuk lebih banyak, naikkan paket atau kirim lewat fitur
  pesan massal Fonnte.
  Cara uji manual: `curl -H "Authorization: Bearer CRON_SECRET" https://ALAMAT-BACKEND/api/cron/pengingat`.
- **Batas percobaan login** dihitung per instance fungsi, jadi kurang ketat dibanding server tunggal. Gunakan sandi kuat.
- **Notifikasi WhatsApp** dikirim sebelum respons dikembalikan (agar tidak hilang saat fungsi dibekukan), sehingga aksi yang memicu
  notifikasi bisa terasa 1-2 detik lebih lambat.
- **Lupa kata sandi**: di produksi kode reset hanya sampai lewat WhatsApp (aktifkan Fonnte). Tanpa itu, pengurus tetap bisa mereset sandi
  nasabah lewat `POST /api/pengurus/nasabah/:id/reset-password`.
- **Backup**: Turso menyediakan fitur backup/point-in-time pada paket tertentu; ekspor rekap CSV dari panel pengurus juga bisa
  dipakai sebagai cadangan data setoran.
- **Ganti sandi pengurus** setelah deploy lewat `PUT /api/pengurus/password`.
- Paket Hobby Vercel ditujukan untuk penggunaan non-komersial; baca ketentuan terbarunya.
