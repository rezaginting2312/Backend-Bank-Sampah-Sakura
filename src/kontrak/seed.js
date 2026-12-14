/**
 * Data awal untuk lapisan kontrak: akun admin, konten beranda, dan fakta jadwal/kontak.
 * Aman dijalankan berulang: hanya mengisi yang belum ada.
 */
const bcrypt = require('bcryptjs');
const config = require('../config');
const { nowIso, todayWIB } = require('../utils');
const { getSettings, setSettings } = require('../services/settings');

const FOTO_GALERI = [
  { src: '/images/galeri/foto-1.jpeg', caption: 'Foto bersama dengan pengurus Bank Sakura' },
  { src: '/images/galeri/foto-2.jpeg', caption: 'Foto bersama dengan pengurus Bank Sakura' },
  { src: '/images/galeri/foto-3.png', caption: '' },
  { src: '/images/galeri/foto-4.png', caption: '' },
  { src: '/images/galeri/foto-5.png', caption: '' },
  { src: '/images/galeri/foto-6.png', caption: '' },
];

// Sama dengan isi awal di frontend (src/data/mockDb.js)
const KONTEN_AWAL = [
  {
    id: 'beranda',
    label: 'Beranda (bagian pembuka)',
    title: 'Sampah dipilah, tabungan bertambah',
    body: 'Bank Sampah Sakura RW 05 mengajak warga Srengseng Sawah mengubah sampah rumah tangga menjadi tabungan, sambil menjaga lingkungan tetap bersih dan hijau.',
  },
  {
    id: 'tentang',
    label: 'Tentang',
    title: 'Dari warga, untuk warga RW 05',
    body: 'Bank Sampah Sakura adalah tempat warga RW 05, Kelurahan Srengseng Sawah, Jakarta Selatan, menyetor sampah yang sudah dipilah dan mencatat nilainya sebagai tabungan.',
    photos: FOTO_GALERI,
  },
  {
    id: 'cara-kerja',
    label: 'Cara kerja',
    title: 'Empat langkah mudah menabung sampah',
    body: '',
    steps: [
      { title: 'Pilah di rumah', body: 'Pisahkan plastik, kertas, logam, dan kaca. Bersihkan dan keringkan sebelum disetor.' },
      { title: 'Setor ke bank sampah', body: 'Bawa sampah yang sudah terpilah ke lokasi pada hari dan jam penyetoran.' },
      { title: 'Ditimbang & dicatat', body: 'Petugas menimbang sampah dan mencatatnya di buku tabungan nasabah.' },
      { title: 'Saldo bertambah', body: 'Nilai sampah masuk ke saldo tabungan. Tanyakan ketentuan pencairan kepada pengurus.' },
    ],
  },
  {
    id: 'jenis-sampah',
    label: 'Jenis sampah',
    title: 'Apa saja yang bisa disetor?',
    body: 'Setiap sampah punya harga per kilogram. Pastikan sampah dalam keadaan bersih dan kering.',
  },
  {
    id: 'jadwal',
    label: 'Jadwal & lokasi',
    title: 'Datang saat kami buka',
    body: 'Bawa sampah terpilahmu ke pos setor sesuai jadwal. Belum jadi nasabah? Daftar dulu, lalu tunggu verifikasi dari admin.',
  },
];

// Fakta Bank Sampah Sakura RW 05. Ditulis SEKALI (ditandai kunci kontrak_init), setelah itu diubah lewat halaman admin.
const FAKTA = {
  jadwal_hari: 'Senin - Jumat',
  jam_buka: '09.30',
  jam_tutup: '15.00',
  tempat: 'Balai Warga Bank Sampah Sakura RW 05',
  wilayah: 'RW 05 Srengseng Sawah',
  alamat: 'Jl. Medis H.M. Sabin No.46c, RT.7/RW.5, Srengseng Sawah, Kec. Jagakarsa, Kota Jakarta Selatan, Daerah Khusus Ibukota Jakarta 12640',
  whatsapp_kontak: '081288718660',
  instagram: 'banksakura_erwe05_ss',
  email: '',
  map_embed:
    'https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3965.436022197491!2d106.82854507591556!3d-6.337526762009505!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!3m3!1m2!1s0x2e69edcd74609287%3A0x8d06d095c2f61edb!2sBalai%20Warga%2FBank%20Sampah%20Sakura%20RW%2005!5e0!3m2!1sen!2sid!4v1796435883724!5m2!1sen!2sid',
};

async function seedKontrak(db) {
  const now = nowIso();

  // Akun admin pertama (login pakai email)
  if (!(await db.prepare('SELECT COUNT(*) AS n FROM admins').get()).n) {
    const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    const pwd = process.env.ADMIN_PASSWORD || '';
    if (email && pwd.length >= 8) {
      const hash = await bcrypt.hash(pwd, config.bcryptRounds);
      await db
        .prepare('INSERT INTO admins (nama, email, password_hash, created_at, updated_at) VALUES (?,?,?,?,?)')
        .run(process.env.ADMIN_NAMA || 'Admin SakuraCycle', email, hash, now, now);
      if (config.env !== 'test') console.log(`Akun admin dibuat -> ${email}`);
    } else if (config.env !== 'production') {
      const hash = await bcrypt.hash('sakura123', config.bcryptRounds);
      await db
        .prepare('INSERT INTO admins (nama, email, password_hash, created_at, updated_at) VALUES (?,?,?,?,?)')
        .run('Admin SakuraCycle', 'admin@sakuracycle.id', hash, now, now);
      if (config.env !== 'test') console.log('Akun admin dibuat -> admin@sakuracycle.id  sandi: sakura123  (isi ADMIN_EMAIL & ADMIN_PASSWORD!)');
    } else {
      console.warn('PERINGATAN: belum ada akun admin. Isi ADMIN_EMAIL dan ADMIN_PASSWORD (min. 8 karakter) lalu redeploy.');
    }
  }

  // Konten beranda
  for (const k of KONTEN_AWAL) {
    await db
      .prepare(
        `INSERT INTO contents (id, label, title, body, steps, photos, status, updated_at)
         VALUES (?,?,?,?,?,?, 'published', ?) ON CONFLICT(id) DO NOTHING`
      )
      .run(k.id, k.label, k.title, k.body, k.steps ? JSON.stringify(k.steps) : null, k.photos ? JSON.stringify(k.photos) : null, todayWIB());
  }

  // Fakta jadwal & kontak (sekali saja)
  const s = await getSettings(db);
  if (!s.kontrak_init) await setSettings(db, { ...FAKTA, kontrak_init: now });
}

module.exports = { seedKontrak, KONTEN_AWAL, FAKTA };
