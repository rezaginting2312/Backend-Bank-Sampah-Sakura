# Panduan Deploy Online

Backend ini memakai **SQLite (satu file)**. Artinya data hanya aman kalau file database
disimpan di penyimpanan **permanen** (volume/disk). Itu menentukan pilihan platform:

| Platform | Data permanen? | Cocok untuk |
|---|---|---|
| **Railway** + Volume | Ya | Demo final project sampai dipakai sungguhan (disarankan) |
| **Render** paket berbayar + Disk | Ya | Sama seperti di atas |
| **Render** paket Free | **Tidak** (database terhapus tiap restart / tidur 15 menit) | Demo singkat saja, pakai `SEED_DEMO=true` |

Catatan harga dan batas paket gratis sering berubah; cek halaman resmi platform sebelum memilih.

## 0. Siapkan dulu: taruh kode di GitHub

```bash
cd backend
git init
git add .
git status          # PASTIKAN .env dan folder data/ TIDAK muncul di daftar
git commit -m "Backend Bank Sampah Sakura"
git branch -M main
git remote add origin https://github.com/USERNAME/NAMA-REPO.git
git push -u origin main
```

Jangan pernah meng-commit `.env`. Rahasia (JWT_SECRET, sandi pengurus) diisi lewat
pengaturan environment di platform, bukan lewat file.

## 1. Environment variable yang wajib diisi

| Variabel | Isi |
|---|---|
| `JWT_SECRET` | String acak panjang. Buat dengan: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `PENGURUS_WA` | Nomor WhatsApp pengurus pertama, mis. `081200000000` |
| `PENGURUS_PASSWORD` | Sandi pengurus pertama (minimal 8 karakter) |
| `PENGURUS_NAMA` | Nama pengurus |
| `CORS_ORIGIN` | Alamat frontend, mis. `https://frontend-kamu.vercel.app` (pisahkan koma bila lebih dari satu) |
| `NODE_ENV` | `production` |
| `DB_PATH` | Lokasi file database di volume (lihat langkah platform di bawah) |
| `WA_PROVIDER` | `fonnte` untuk notifikasi WhatsApp sungguhan (bawaan `log`) |
| `FONNTE_TOKEN` | Token device dari dashboard Fonnte (wajib bila `WA_PROVIDER=fonnte`) |

Opsional: `SEED_DEMO=true` (isi akun demo Budi/Siti tiap server menyala), `TRUST_PROXY=1`.

`PORT` diisi otomatis oleh platform, jangan diatur sendiri.

## 2A. Railway (disarankan)

1. Masuk ke railway.com dengan akun GitHub, pilih **New Project -> Deploy from GitHub repo**, pilih repo-mu.
   Kalau `package.json` ada di subfolder `backend`, buka **Settings -> Root Directory** dan isi `backend`.
2. Buka tab **Variables**, isi variabel di atas. Untuk `DB_PATH` isi `/data/bank-sampah.db`.
3. Tambah penyimpanan permanen: klik **+ New -> Volume**, sambungkan ke service backend, **Mount Path** `/data`.
4. Buka **Settings -> Networking -> Generate Domain**. Kamu mendapat alamat seperti `https://xxxx.up.railway.app`.
5. Tunggu deploy selesai (status hijau), lalu uji (bagian 3).

Catatan: akun trial Railway memberi kredit terbatas selama masa percobaan, dan volume akun trial dihapus
setelah kredit habis lewat batas waktu tertentu. Untuk dipakai lebih lama, pakai paket berbayar terendah.

## 2B. Render

1. Masuk ke render.com, **New -> Web Service**, hubungkan repo GitHub.
2. Isi:
   - **Root Directory**: `backend` (jika perlu)
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Health Check Path**: `/api/health`
3. Isi environment variable (bagian 1).
4. **Paket berbayar + Disk**: tambah **Disk**, Mount Path `/var/data`, lalu `DB_PATH=/var/data/bank-sampah.db`.
5. **Paket Free**: tidak ada disk. Database kosong lagi setiap server restart atau tidur (setelah 15 menit tanpa
   akses) dan bangun kembali butuh sekitar 1 menit. Isi `SEED_DEMO=true` agar akun demo selalu ada. Semua
   nasabah/setoran yang dibuat saat demo akan hilang, dan jadwal/harga yang diubah kembali ke bawaan.
   **Buka alamatnya beberapa menit sebelum demo** supaya server sudah bangun.

## 3. Cek setelah deploy

1. Buka `https://ALAMAT-KAMU/api/health` -> `{"success":true,"status":"ok"}`
2. Buka `https://ALAMAT-KAMU/api/public/jenis-sampah` -> 32 jenis sampah.
3. Di Postman, ubah variabel koleksi `baseUrl` menjadi `https://ALAMAT-KAMU/api`, lalu coba **Login pengurus**.
4. Beri tim frontend alamat `https://ALAMAT-KAMU/api` sebagai base URL, dan isi `CORS_ORIGIN` dengan alamat frontend mereka.
   Kalau CORS_ORIGIN diubah, platform akan restart server otomatis.

## 4. Hal yang perlu diketahui

- **Lupa kata sandi**: kode reset hanya tampil di respons saat `NODE_ENV` bukan `production` dan WhatsApp sungguhan
  belum aktif. Untuk produksi, aktifkan notifikasi (`WA_PROVIDER=fonnte` dan `FONNTE_TOKEN`, lihat README) supaya kode
  sampai lewat WhatsApp. Tanpa itu, pengurus tetap bisa mereset sandi nasabah lewat
  `POST /api/pengurus/nasabah/:id/reset-password`.
- **Pengingat jadwal setor** dijalankan oleh server sendiri (dicek tiap 10 menit), jadi server harus menyala terus.
  Di hosting yang tidur saat sepi (mis. Render Free) pengingat bisa terlewat.
- **Backup**: unduh file database secara berkala dari volume, atau gunakan fitur backup volume platform.
  Ekspor rekap CSV dari panel pengurus juga bisa dipakai sebagai cadangan data setoran.
- **Satu instance saja**: SQLite tidak cocok untuk beberapa server sekaligus. Jangan menaikkan jumlah instance.
- **Ganti sandi pengurus** setelah deploy lewat `PUT /api/pengurus/password`.
