# Backend Bank Sampah Sakura

REST API untuk aplikasi Bank Sampah Sakura RW 05 Srengseng Sawah.
Stack: **Node.js 20+ · Express · SQLite lewat libSQL (file lokal saat pengembangan, Turso saat online) · JWT**.
Saat dijalankan lokal tidak perlu install database terpisah.

## Menjalankan

```bash
npm install
cp .env.example .env        # lalu isi JWT_SECRET & akun pengurus
npm start                   # http://localhost:3000
npm run seed:demo           # (opsional) data contoh untuk uji frontend
npm run seed:harga          # sinkronkan 32 harga ke database yang sudah ada
npm test                    # tes alur end-to-end
```

Saat pertama jalan, server otomatis membuat tabel, 32 jenis sampah dengan harga dari Daftar Harga RW 005 Tahun 2025, pengaturan, dan **1 akun pengurus** dari `.env`
(default: WA `081200000000`, sandi `pengurus123` — **ganti!**).

Akun demo (`seed:demo`): nasabah `081211110001` / `nasabah123`.

> Mau dipasang online (Vercel + Turso)? Lihat **DEPLOY.md**.

## Format respons

```jsonc
{ "success": true, "message": "...", "data": { } }                       // sukses
{ "success": false, "message": "...", "errors": { "field": "pesan" } }   // gagal (errors opsional)
```

Endpoint yang butuh login memakai header `Authorization: Bearer <token>`.
Uang = integer rupiah. Berat = kg (desimal). Tanggal = `YYYY-MM-DD` (WIB).

## Pemetaan desain → endpoint

### Halaman publik & Masuk/Daftar
| Desain | Endpoint |
|---|---|
| Footer, Jadwal & Lokasi | `GET /api/public/info` |
| Jenis Sampah (landing) | `GET /api/public/jenis-sampah?kategori=` (daftar datar), `GET /api/public/kategori` (dikelompokkan per kategori + rentang harga) |
| Hitung estimasi | `POST /api/public/estimasi` `{jenis_id, berat_kg}` |
| Form **Daftar jadi nasabah** (landing, tanpa sandi) | `POST /api/public/pendaftaran` `{nama, whatsapp, alamat?}` → diproses pengurus (maks. 5 pengajuan/jam/IP) |
| Angka ringkas (nasabah, kg, rupiah, tahun mulai) | `GET /api/public/statistik` |
| Tab **Daftar** | `POST /api/auth/register` `{nama, whatsapp, password, rt?, rw?, alamat?}` |
| Tab **Masuk** (Nasabah/Pengurus) | `POST /api/auth/login` `{role: "nasabah"\|"pengurus", identifier, password, remember?}` — `identifier` = no. WhatsApp **atau** no. nasabah |
| Lupa kata sandi | `POST /api/auth/lupa-sandi` `{whatsapp}` → `POST /api/auth/reset-sandi` `{whatsapp, kode, password_baru}` |
| Keluar / sesi | `POST /api/auth/logout`, `GET /api/auth/me` |

### Nasabah (`/api/nasabah/*`, role nasabah)
| Desain | Endpoint |
|---|---|
| Ringkasan (saldo, total sampah, setoran bulan ini, riwayat terakhir) | `GET /dashboard` |
| Riwayat setoran (kartu `total` sejak bergabung, `ringkasan` sesuai filter, filter, paginasi) | `GET /setoran?kategori=&jenis_id=&bulan=YYYY-MM&page=&limit=` |
| Unduh buku tabungan (PDF) | `GET /setoran/buku-tabungan.pdf` |
| Harga sampah (tren naik/tetap/turun, rincian, dikelompokkan per kategori) | `GET /harga` |
| Tarik saldo (saldo tersedia, status terakhir, riwayat) | `GET /penarikan` |
| Ajukan penarikan | `POST /penarikan` `{jumlah, metode: "tunai"\|"transfer"\|"ewallet", catatan?}` |
| Profil: data diri | `GET /profil`, `PUT /profil` `{nama, whatsapp, rt, rw, alamat}` |
| Profil: ubah kata sandi | `PUT /profil/password` `{password_lama, password_baru, konfirmasi?}` |
| Profil: notifikasi (pengingat jadwal setor, penarikan) | `PUT /profil/notifikasi` `{pengingat?, penarikan?, setoran?}` |
| Profil: QR nasabah / Unduh QR | `GET /profil/qr` (JSON data-URL) · `GET /profil/qr?format=png` (unduh) |

### Pengurus (`/api/pengurus/*`, role pengurus)
| Desain | Endpoint |
|---|---|
| Input setoran: cari nasabah | `GET /nasabah?q=` |
| Input setoran: dropdown jenis + harga | `GET /jenis-sampah` |
| Input setoran: **Simpan setoran** | `POST /setoran` `{nasabah_id` atau `no_nasabah, tanggal?, items:[{jenis_id, berat_kg}]}` |
| Data nasabah | `GET /nasabah`, `GET /nasabah/:id`, `PATCH /nasabah/:id` (termasuk `aktif`), `POST /nasabah` (daftarkan warga), `POST /nasabah/:id/reset-password` |
| Rekap setoran | `GET /rekap?dari=&sampai=`, `GET /rekap/export.csv`, `GET /setoran`, `DELETE /setoran/:id` (batalkan salah input) |
| Harga sampah | `GET /harga`, `POST /harga`, `PUT /harga/:id` `{nama?, harga_per_kg?, contoh?, syarat?, aktif?}` |
| Penarikan saldo | `GET /penarikan?status=`, `PATCH /penarikan/:id` `{status, alasan?}` |
| Jadwal, kontak, minimal tarik | `GET/PUT /pengaturan` |
| Contoh & syarat tiap kategori (tabel Rincian) | `GET /kategori`, `PUT /kategori/:nama` `{contoh?, syarat?, harga_tampil?}` |
| Tes notifikasi WhatsApp | `POST /tes-notifikasi` `{whatsapp?}` |
| Ganti sandi sendiri | `PUT /password` `{password_lama, password_baru, konfirmasi?}` |
| Tambah akun pengurus | `POST /akun` |
| Pendaftaran dari landing | `GET /pendaftaran?status=menunggu\|diproses\|ditolak\|semua`, `POST /pendaftaran/:id/proses` (buat nasabah + sandi sementara via WhatsApp), `POST /pendaftaran/:id/tolak` `{alasan}` |

## Aturan bisnis penting

- **Kategori**: tiap jenis sampah punya `kategori` (Plastik, Kertas & kardus, Kaca, Logam & kaleng, Lainnya) untuk filter dan kartu harga seperti di desain. Diubah lewat `PUT /api/pengurus/harga/:id {"kategori": ...}`.
- **Harga di kartu kategori**: field `harga_tampil` berisi rentang otomatis (mis. `Rp 600 – 3.000/kg`) atau teks isian pengurus (mis. `Mulai Rp 600/kg`). `harga_min`/`harga_maks` tetap dikirim.
- **Saldo** = total setoran − penarikan yang tidak ditolak. Penarikan langsung "memesan" saldo saat diajukan dan dikembalikan jika ditolak.
- **Harga disimpan sebagai snapshot** di setiap baris setoran, jadi mengubah harga tidak mengubah riwayat lama.
- **Alur penarikan**: `diajukan → disetujui → dicairkan`, atau ditolak (wajib `alasan`) dari `diajukan`/`disetujui`. Status akhir tidak bisa diubah.
- Setoran yang dibatalkan ditolak (409) bila saldo nasabah akan menjadi minus.
- Akun yang dinonaktifkan langsung tidak bisa memakai token lama.
- Login dibatasi 30 percobaan / 15 menit per IP; kata sandi di-hash dengan bcrypt.

## Notifikasi WhatsApp

Dikirim lewat [Fonnte](https://docs.fonnte.com). Pesan yang dikirim:

| Kejadian | Penerima | Mengikuti pengaturan notifikasi nasabah? |
|---|---|---|
| Setoran dicatat pengurus | Nasabah | Ya (`setoran`) |
| Penarikan disetujui / dicairkan / ditolak | Nasabah | Ya (`penarikan`) |
| Pengingat sehari sebelum hari setor | Nasabah yang mencentang pengingat | Ya (`pengingat`, bawaan mati) |
| Kode reset kata sandi | Pemilik akun | Tidak (selalu dikirim, demi keamanan) |

Cara mengaktifkan:
1. Daftar di fonnte.com, tambahkan *device* (nomor WhatsApp pengirim) dan sambungkan, lalu salin token device.
2. Isi di `.env`:
   ```
   WA_PROVIDER=fonnte
   FONNTE_TOKEN=token-device-kamu
   ```
3. Restart server, lalu uji dengan `POST /api/pengurus/tes-notifikasi` (body `{"whatsapp": "08xxxxxxxxxx"}`).

Catatan:
- Server menolak menyala bila `WA_PROVIDER=fonnte` tetapi `FONNTE_TOKEN` kosong.
- Kegagalan kirim tidak menggagalkan transaksi (setoran tetap tersimpan); errornya dicatat di log server.
- Saat `fonnte` aktif, kode reset sandi tidak lagi ikut di respons API (`dev_kode`), hanya lewat WhatsApp.
- Permintaan kode reset dibatasi satu kali per menit per akun.
- **Pengingat jadwal setor**: dikirim sekali pada `pengingat_jam` (bawaan 17:00 WIB) di hari sebelum hari setor pada
  `jadwal_hari` (mis. `Sabtu` atau `Sabtu dan Minggu`), hanya ke nasabah aktif yang mencentang pengingat di Profil.
  Di server biasa dicek tiap 10 menit (server harus menyala); di Vercel dijalankan oleh Vercel Cron (lihat DEPLOY.md). Matikan dengan `PENGINGAT=false`.
  Cara uji: isi `jadwal_hari` dengan nama hari esok, `pengingat_jam` dengan jam yang sudah lewat, centang pengingat di
  akun uji; server mengeceknya tiap 10 menit.

## Hal yang perlu kamu putuskan / lengkapi

1. **Notifikasi WhatsApp** aktif sungguhan hanya bila `WA_PROVIDER=fonnte` dan `FONNTE_TOKEN` diisi (lihat bagian *Notifikasi WhatsApp*). Tanpa itu, pesan hanya dicetak di terminal.
2. **Harga** sudah memakai Daftar Harga RW 005 Tahun 2025 (32 jenis). Contoh & syarat tiap jenis masih kosong; isi lewat `PUT /api/pengurus/harga/:id` bila perlu. Jadwal setor dan minimal tarik (Rp10.000) masih placeholder: ubah lewat `PUT /api/pengurus/pengaturan`.
3. **Landing page**: isi lewat `PUT /api/pengurus/pengaturan` kunci `tempat`, `peta_url`, `website`, `tahun_mulai` (mis. `"2024"`). Angka di `/api/public/statistik` dihitung dari data nyata, jadi akan kecil/nol sampai ada setoran.
