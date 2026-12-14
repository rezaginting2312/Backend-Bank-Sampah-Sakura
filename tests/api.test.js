process.env.NODE_ENV = 'test';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/createApp');
const { seed } = require('../src/seed');

let server;
let base;
let db;
let pengurusToken;
let nasabahToken;
let jenis; // { Plastik: id, ... }

async function api(method, path, { token, body, raw } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw) return res;
  return { ...(await res.json()), status: res.status };
}

before(async () => {
  db = await openDb(':memory:');
  await seed(db);
  server = createApp(db).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const rows = await db.prepare('SELECT id, nama FROM waste_types').all();
  jenis = Object.fromEntries(rows.map((r) => [r.nama, r.id]));
  // Harga tetap untuk tes agar angka hasil hitung tidak ikut berubah saat daftar harga asli diperbarui
  const setHarga = (harga, nama) =>
    db.prepare('UPDATE waste_types SET harga_per_kg = ? WHERE nama = ?').run(harga, nama);
  await setHarga(3000, 'Gelas bersih');
  await setHarga(1500, 'Kardus');
  await setHarga(500, 'Beling/kaca');
});

after(() => {
  server.close();
  db.close();
});

test('health & info publik', async () => {
  assert.equal((await api('GET', '/api/health')).status, 200);
  const info = await api('GET', '/api/public/info');
  assert.equal(info.data.nama, 'Bank Sampah Sakura');
  const js = await api('GET', '/api/public/jenis-sampah');
  assert.equal(js.data.length, 32);
});

test('estimasi harga', async () => {
  const r = await api('POST', '/api/public/estimasi', { body: { jenis_id: jenis['Gelas bersih'], berat_kg: 2.5 } });
  assert.equal(r.data.estimasi, 7500);
  const bad = await api('POST', '/api/public/estimasi', { body: { jenis_id: jenis['Gelas bersih'], berat_kg: -1 } });
  assert.equal(bad.status, 400);
});

test('pengurus login & role dipisah dari tab nasabah', async () => {
  const wrongTab = await api('POST', '/api/auth/login', {
    body: { role: 'nasabah', identifier: '081200000000', password: 'pengurus123' },
  });
  assert.equal(wrongTab.status, 401);

  const ok = await api('POST', '/api/auth/login', {
    body: { role: 'pengurus', identifier: '081200000000', password: 'pengurus123' },
  });
  assert.equal(ok.status, 200);
  pengurusToken = ok.data.token;
});

test('daftar nasabah: validasi, duplikat, nomor berurutan', async () => {
  const invalid = await api('POST', '/api/auth/register', { body: { nama: 'A', whatsapp: '123', password: 'x' } });
  assert.equal(invalid.status, 400);
  assert.ok(invalid.errors.whatsapp);

  const r = await api('POST', '/api/auth/register', {
    body: { nama: 'Budi Santoso', whatsapp: '0812-3456-7890', password: 'rahasia123', rt: '03' },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.user.no_nasabah, 'NS-0001');
  assert.equal(r.data.user.whatsapp, '6281234567890');
  assert.equal(r.data.user.password_hash, undefined);
  nasabahToken = r.data.token;

  const dupe = await api('POST', '/api/auth/register', {
    body: { nama: 'Budi Lagi', whatsapp: '081234567890', password: 'rahasia123' },
  });
  assert.equal(dupe.status, 409);

  const r2 = await api('POST', '/api/auth/register', {
    body: { nama: 'Siti', whatsapp: '081299998888', password: 'rahasia123' },
  });
  assert.equal(r2.data.user.no_nasabah, 'NS-0002');
});

test('login nasabah memakai nomor nasabah atau WhatsApp', async () => {
  const a = await api('POST', '/api/auth/login', {
    body: { role: 'nasabah', identifier: 'ns-0001', password: 'rahasia123' },
  });
  assert.equal(a.status, 200);
  const b = await api('POST', '/api/auth/login', {
    body: { role: 'nasabah', identifier: '081234567890', password: 'salah-salah' },
  });
  assert.equal(b.status, 401);
});

test('akses dilindungi token dan peran', async () => {
  assert.equal((await api('GET', '/api/nasabah/dashboard')).status, 401);
  assert.equal((await api('GET', '/api/nasabah/dashboard', { token: pengurusToken })).status, 403);
  assert.equal((await api('GET', '/api/pengurus/rekap', { token: nasabahToken })).status, 403);
  assert.equal((await api('GET', '/api/auth/me', { token: 'sampah' })).status, 401);
});

test('input setoran: hitung nilai, snapshot harga, saldo & dashboard', async () => {
  const cari = await api('GET', '/api/pengurus/nasabah?q=budi', { token: pengurusToken });
  const budi = cari.data.items[0];
  assert.equal(budi.saldo, 0);

  const gagal = await api('POST', '/api/pengurus/setoran', {
    token: pengurusToken,
    body: { nasabah_id: budi.id, items: [{ jenis_id: jenis['Gelas bersih'], berat_kg: 0 }] },
  });
  assert.equal(gagal.status, 400);

  const future = await api('POST', '/api/pengurus/setoran', {
    token: pengurusToken,
    body: { nasabah_id: budi.id, tanggal: '2999-01-01', items: [{ jenis_id: jenis['Gelas bersih'], berat_kg: 1 }] },
  });
  assert.equal(future.status, 400);

  const ok = await api('POST', '/api/pengurus/setoran', {
    token: pengurusToken,
    body: {
      nasabah_id: budi.id,
      items: [
        { jenis_id: jenis['Gelas bersih'], berat_kg: 2.5 }, // 3000 -> 7500
        { jenis_id: jenis['Kardus'], berat_kg: 4 }, // 1500 -> 6000
      ],
    },
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.total_nilai, 13500);
  assert.equal(ok.data.total_berat_kg, 6.5);
  assert.equal(ok.data.saldo_baru, 13500);

  // Ubah harga: riwayat lama tidak boleh berubah
  const up = await api('PUT', `/api/pengurus/harga/${jenis['Gelas bersih']}`, {
    token: pengurusToken,
    body: { harga_per_kg: 3500 },
  });
  assert.equal(up.data.tren, 'naik');
  assert.equal(up.data.selisih, 500);

  const dash = await api('GET', '/api/nasabah/dashboard', { token: nasabahToken });
  assert.equal(dash.data.saldo, 13500);
  assert.equal(dash.data.total_berat_kg, 6.5);
  assert.equal(dash.data.setoran_bulan_ini, 1);
  assert.equal(dash.data.nasabah.no_nasabah, 'NS-0001');
  assert.equal(dash.data.riwayat_terakhir.length, 2);
  assert.equal(dash.data.riwayat_terakhir.find((x) => x.jenis === 'Gelas bersih').nilai, 7500);
});

test('riwayat setoran: ringkasan, filter, paginasi, PDF', async () => {
  const all = await api('GET', '/api/nasabah/setoran', { token: nasabahToken });
  assert.equal(all.data.ringkasan.jumlah_setoran, 1);
  assert.equal(all.data.ringkasan.total_nilai, 13500);
  assert.equal(all.data.items.length, 2);

  const filtered = await api('GET', `/api/nasabah/setoran?jenis_id=${jenis['Gelas bersih']}`, { token: nasabahToken });
  assert.equal(filtered.data.items.length, 1);
  assert.equal(filtered.data.ringkasan.total_nilai, 7500);

  const empty = await api('GET', '/api/nasabah/setoran?bulan=2001-01', { token: nasabahToken });
  assert.equal(empty.data.items.length, 0);
  assert.equal((await api('GET', '/api/nasabah/setoran?bulan=abc', { token: nasabahToken })).status, 400);

  const page = await api('GET', '/api/nasabah/setoran?limit=1&page=2', { token: nasabahToken });
  assert.equal(page.data.items.length, 1);
  assert.equal(page.data.pagination.total_pages, 2);

  const pdf = await api('GET', '/api/nasabah/setoran/buku-tabungan.pdf', { token: nasabahToken, raw: true });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  const buf = Buffer.from(await pdf.arrayBuffer());
  assert.equal(buf.subarray(0, 4).toString(), '%PDF');
});

test('harga sampah untuk nasabah menampilkan tren', async () => {
  const h = await api('GET', '/api/nasabah/harga', { token: nasabahToken });
  const plastik = h.data.jenis.find((j) => j.nama === 'Gelas bersih');
  assert.equal(plastik.harga_per_kg, 3500);
  assert.equal(plastik.tren, 'naik');
  assert.equal(h.data.jenis.find((j) => j.nama === 'Beling/kaca').tren, 'tetap');
});

test('tarik saldo: validasi, alur status, saldo dikembalikan saat ditolak', async () => {
  const t = (body) => api('POST', '/api/nasabah/penarikan', { token: nasabahToken, body });

  assert.equal((await t({ jumlah: 5000, metode: 'tunai' })).status, 400); // di bawah minimal
  assert.equal((await t({ jumlah: 99999999, metode: 'tunai' })).status, 409); // melebihi saldo
  assert.equal((await t({ jumlah: 10000, metode: 'bitcoin' })).status, 400);

  const ok = await t({ jumlah: 10000, metode: 'tunai', catatan: 'Ambil Sabtu' });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.saldo_tersedia, 3500);
  const id = ok.data.id;

  // Tidak bisa melompat langsung ke "dicairkan"
  const skip = await api('PATCH', `/api/pengurus/penarikan/${id}`, { token: pengurusToken, body: { status: 'dicairkan' } });
  assert.equal(skip.status, 409);

  const noReason = await api('PATCH', `/api/pengurus/penarikan/${id}`, { token: pengurusToken, body: { status: 'ditolak' } });
  assert.equal(noReason.status, 400);

  const tolak = await api('PATCH', `/api/pengurus/penarikan/${id}`, {
    token: pengurusToken,
    body: { status: 'ditolak', alasan: 'Kas belum cukup' },
  });
  assert.equal(tolak.status, 200);
  let info = await api('GET', '/api/nasabah/penarikan', { token: nasabahToken });
  assert.equal(info.data.saldo_tersedia, 13500); // dikembalikan
  assert.equal(info.data.status_terakhir.status, 'ditolak');

  // Ajukan lagi dan selesaikan: diajukan -> disetujui -> dicairkan
  const again = await t({ jumlah: 10000, metode: 'transfer' });
  const aid = again.data.id;
  const list = await api('GET', '/api/pengurus/penarikan?status=diajukan', { token: pengurusToken });
  assert.equal(list.data.items.length, 1);
  assert.equal(list.data.items[0].nasabah_nama, 'Budi Santoso');
  assert.equal((await api('PATCH', `/api/pengurus/penarikan/${aid}`, { token: pengurusToken, body: { status: 'disetujui' } })).status, 200);
  assert.equal((await api('PATCH', `/api/pengurus/penarikan/${aid}`, { token: pengurusToken, body: { status: 'dicairkan' } })).status, 200);
  info = await api('GET', '/api/nasabah/penarikan', { token: nasabahToken });
  assert.equal(info.data.saldo_tersedia, 3500);
  assert.equal(info.data.status_terakhir.status, 'dicairkan');
  // Status final tidak bisa diubah lagi
  assert.equal((await api('PATCH', `/api/pengurus/penarikan/${aid}`, { token: pengurusToken, body: { status: 'ditolak', alasan: 'x' } })).status, 409);
});

test('setoran tidak bisa dibatalkan jika saldo jadi minus', async () => {
  const list = await api('GET', '/api/pengurus/setoran', { token: pengurusToken });
  const id = list.data.items[0].id;
  assert.equal((await api('DELETE', `/api/pengurus/setoran/${id}`, { token: pengurusToken })).status, 409);
});

test('rekap & ekspor CSV', async () => {
  const rekap = await api('GET', '/api/pengurus/rekap', { token: pengurusToken });
  assert.equal(rekap.data.total.jumlah_setoran, 1);
  assert.equal(rekap.data.total.total_berat_kg, 6.5);
  assert.equal(rekap.data.total.total_nilai, 13500);
  assert.equal(rekap.data.per_jenis.find((j) => j.jenis === 'Gelas bersih').nilai, 7500);
  assert.equal((await api('GET', '/api/pengurus/rekap?dari=salah', { token: pengurusToken })).status, 400);

  const csv = await api('GET', '/api/pengurus/rekap/export.csv', { token: pengurusToken, raw: true });
  assert.equal(csv.status, 200);
  const text = await csv.text();
  assert.match(text, /Budi Santoso/);
  assert.equal(text.trim().split('\r\n').length, 3); // header + 2 baris
});

test('profil: ubah data, sandi, notifikasi, QR', async () => {
  const p = await api('PUT', '/api/nasabah/profil', {
    token: nasabahToken,
    body: { nama: 'Budi S.', whatsapp: '081234567890', rt: '04', alamat: 'Jl. Mawar 1' },
  });
  assert.equal(p.data.nama, 'Budi S.');
  const dupe = await api('PUT', '/api/nasabah/profil', {
    token: nasabahToken,
    body: { nama: 'Budi', whatsapp: '081299998888' },
  });
  assert.equal(dupe.status, 409);

  const n = await api('PUT', '/api/nasabah/profil/notifikasi', { token: nasabahToken, body: { setoran: false } });
  assert.deepEqual(n.data, { setoran: false, penarikan: true, pengingat: false });

  const salah = await api('PUT', '/api/nasabah/profil/password', {
    token: nasabahToken,
    body: { password_lama: 'bukan', password_baru: 'baru12345' },
  });
  assert.equal(salah.status, 400);
  const ok = await api('PUT', '/api/nasabah/profil/password', {
    token: nasabahToken,
    body: { password_lama: 'rahasia123', password_baru: 'baru12345', konfirmasi: 'baru12345' },
  });
  assert.equal(ok.status, 200);
  const login = await api('POST', '/api/auth/login', {
    body: { role: 'nasabah', identifier: 'NS-0001', password: 'baru12345' },
  });
  assert.equal(login.status, 200);

  const qr = await api('GET', '/api/nasabah/profil/qr', { token: nasabahToken });
  assert.match(qr.data.qr_data_url, /^data:image\/png;base64,/);
  const png = await api('GET', '/api/nasabah/profil/qr?format=png', { token: nasabahToken, raw: true });
  assert.equal(png.headers.get('content-type'), 'image/png');
});

test('lupa sandi -> reset dengan kode', async () => {
  const unknown = await api('POST', '/api/auth/lupa-sandi', { body: { whatsapp: '085500000000' } });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.dev_kode, undefined);

  const req = await api('POST', '/api/auth/lupa-sandi', { body: { whatsapp: '081299998888' } });
  assert.match(req.dev_kode, /^\d{6}$/);

  // Permintaan kedua dalam semenit tidak membuat kode baru (kode pertama tetap berlaku)
  const lagi = await api('POST', '/api/auth/lupa-sandi', { body: { whatsapp: '081299998888' } });
  assert.equal(lagi.status, 200);
  assert.equal(lagi.dev_kode, undefined);

  const wrongCode = await api('POST', '/api/auth/reset-sandi', {
    body: { whatsapp: '081299998888', kode: '000000', password_baru: 'sandibaru99' },
  });
  assert.equal(wrongCode.status, 400);

  const ok = await api('POST', '/api/auth/reset-sandi', {
    body: { whatsapp: '081299998888', kode: req.dev_kode, password_baru: 'sandibaru99' },
  });
  assert.equal(ok.status, 200);

  // Kode hanya sekali pakai
  const reuse = await api('POST', '/api/auth/reset-sandi', {
    body: { whatsapp: '081299998888', kode: req.dev_kode, password_baru: 'lainlagi99' },
  });
  assert.equal(reuse.status, 400);
  const login = await api('POST', '/api/auth/login', {
    body: { role: 'nasabah', identifier: '081299998888', password: 'sandibaru99' },
  });
  assert.equal(login.status, 200);
});

test('pengurus: daftar nasabah langsung, reset sandi, nonaktifkan akun', async () => {
  const baru = await api('POST', '/api/pengurus/nasabah', {
    token: pengurusToken,
    body: { nama: 'Bu Rina', whatsapp: '081355550000', rt: '02' },
  });
  assert.equal(baru.status, 201);
  assert.equal(baru.data.password_sementara.length, 10);
  const id = baru.data.id;

  const login = await api('POST', '/api/auth/login', {
    body: { role: 'nasabah', identifier: '081355550000', password: baru.data.password_sementara },
  });
  assert.equal(login.status, 200);

  const off = await api('PATCH', `/api/pengurus/nasabah/${id}`, { token: pengurusToken, body: { aktif: false } });
  assert.equal(off.status, 200);
  // Token lama langsung tidak berlaku, login baru ditolak
  assert.equal((await api('GET', '/api/nasabah/dashboard', { token: login.data.token })).status, 401);
  assert.equal(
    (await api('POST', '/api/auth/login', {
      body: { role: 'nasabah', identifier: '081355550000', password: baru.data.password_sementara },
    })).status,
    403
  );
  const setor = await api('POST', '/api/pengurus/setoran', {
    token: pengurusToken,
    body: { nasabah_id: id, items: [{ jenis_id: jenis['Beling/kaca'], berat_kg: 1 }] },
  });
  assert.equal(setor.status, 409);
});

test('pengurus: kelola jenis sampah & pengaturan', async () => {
  const baru = await api('POST', '/api/pengurus/harga', {
    token: pengurusToken,
    body: { nama: 'Styrofoam', harga_per_kg: 6000 },
  });
  assert.equal(baru.status, 201);
  assert.equal((await api('POST', '/api/pengurus/harga', { token: pengurusToken, body: { nama: 'gelas bersih', harga_per_kg: 1 } })).status, 409);

  await api('PUT', `/api/pengurus/harga/${baru.data.id}`, { token: pengurusToken, body: { aktif: false } });
  const publik = await api('GET', '/api/public/jenis-sampah');
  assert.equal(publik.data.some((j) => j.nama === 'Styrofoam'), false);

  const s = await api('PUT', '/api/pengurus/pengaturan', {
    token: pengurusToken,
    body: { jadwal_hari: 'Sabtu', jam_buka: '08.00', jam_tutup: '11.00', min_penarikan: 20000 },
  });
  assert.equal(s.data.jadwal_hari, 'Sabtu');
  const info = await api('GET', '/api/public/info');
  assert.equal(info.data.jadwal.hari, 'Sabtu');
  assert.equal(info.data.min_penarikan, 20000);
});

test('error: JSON rusak dan endpoint tak dikenal', async () => {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{rusak',
  });
  assert.equal(res.status, 400);
  assert.equal((await api('GET', '/api/tidak-ada')).status, 404);
});

test('pengurus: ganti kata sandi sendiri', async () => {
  const salah = await api('PUT', '/api/pengurus/password', {
    token: pengurusToken,
    body: { password_lama: 'bukan', password_baru: 'pengurusbaru1' },
  });
  assert.equal(salah.status, 400);
  const ok = await api('PUT', '/api/pengurus/password', {
    token: pengurusToken,
    body: { password_lama: 'pengurus123', password_baru: 'pengurusbaru1', konfirmasi: 'pengurusbaru1' },
  });
  assert.equal(ok.status, 200);
  const lama = await api('POST', '/api/auth/login', {
    body: { role: 'pengurus', identifier: '081200000000', password: 'pengurus123' },
  });
  assert.equal(lama.status, 401);
  const baru = await api('POST', '/api/auth/login', {
    body: { role: 'pengurus', identifier: '081200000000', password: 'pengurusbaru1' },
  });
  assert.equal(baru.status, 200);
  // Nasabah tidak boleh memakai endpoint ini
  assert.equal((await api('PUT', '/api/pengurus/password', { token: nasabahToken, body: {} })).status, 403);
});

test('kategori sampah: pengelompokan, filter riwayat, rekap, validasi', async () => {
  const pub = await api('GET', '/api/public/kategori');
  assert.deepEqual(pub.data.map((k) => k.nama), ['Plastik', 'Kertas & kardus', 'Kaca', 'Logam & kaleng', 'Lainnya']);
  const plastik = pub.data.find((k) => k.nama === 'Plastik');
  assert.equal(plastik.jumlah_jenis, 15);
  assert.equal(plastik.harga_min, 600); // Emberancor hitam
  assert.equal(plastik.harga_maks, 3700); // Tutup aqua galon
  assert.equal(pub.data.find((k) => k.nama === 'Kaca').jenis[0].nama, 'Beling/kaca');

  const datar = await api('GET', '/api/public/jenis-sampah?kategori=Kaca');
  assert.equal(datar.data.length, 1);
  assert.equal((await api('GET', '/api/public/jenis-sampah?kategori=Bogus')).status, 400);

  const harga = await api('GET', '/api/nasabah/harga', { token: nasabahToken });
  assert.equal(harga.data.kategori.length, 5);
  assert.equal(harga.data.jenis.find((j) => j.nama === 'Kardus').kategori, 'Kertas & kardus');

  // Filter riwayat per kategori (setoran Budi: Gelas bersih = Plastik, Kardus = Kertas & kardus)
  const kertas = await api('GET', `/api/nasabah/setoran?kategori=${encodeURIComponent('Kertas & kardus')}`, { token: nasabahToken });
  assert.equal(kertas.data.items.length, 1);
  assert.equal(kertas.data.items[0].jenis, 'Kardus');
  assert.equal(kertas.data.items[0].kategori, 'Kertas & kardus');
  assert.equal(kertas.data.ringkasan.total_nilai, 6000);
  assert.equal((await api('GET', '/api/nasabah/setoran?kategori=Kaca', { token: nasabahToken })).data.items.length, 0);
  assert.equal((await api('GET', '/api/nasabah/setoran?kategori=Bogus', { token: nasabahToken })).status, 400);
  const filt = await api('GET', '/api/nasabah/setoran', { token: nasabahToken });
  assert.equal(filt.data.filter.kategori.length, 5);

  const rekap = await api('GET', '/api/pengurus/rekap', { token: pengurusToken });
  assert.equal(rekap.data.per_kategori.find((k) => k.kategori === 'Plastik').nilai, 7500);
  assert.equal(rekap.data.per_kategori.find((k) => k.kategori === 'Kertas & kardus').nilai, 6000);

  // Kelola kategori lewat panel pengurus
  const salah = await api('POST', '/api/pengurus/harga', {
    token: pengurusToken, body: { nama: 'Botol sirup', harga_per_kg: 300, kategori: 'Bogus' },
  });
  assert.equal(salah.status, 400);
  const baru = await api('POST', '/api/pengurus/harga', {
    token: pengurusToken, body: { nama: 'Botol sirup', harga_per_kg: 300, kategori: 'Kaca' },
  });
  assert.equal(baru.status, 201);
  assert.equal(baru.data.kategori, 'Kaca');
  const pindah = await api('PUT', `/api/pengurus/harga/${baru.data.id}`, { token: pengurusToken, body: { kategori: 'Lainnya' } });
  assert.equal(pindah.data.kategori, 'Lainnya');
  const default_ = await api('POST', '/api/pengurus/harga', { token: pengurusToken, body: { nama: 'Barang lain', harga_per_kg: 100 } });
  assert.equal(default_.data.kategori, 'Lainnya');
});

test('sesuai desain: total sejak bergabung, jadwal pencairan, timeline penarikan, keterangan kategori', async () => {
  // Kartu ringkasan = total keseluruhan, tidak ikut filter
  const f = await api('GET', '/api/nasabah/setoran?kategori=Kaca', { token: nasabahToken });
  assert.equal(f.data.ringkasan.total_nilai, 0);
  assert.equal(f.data.total.jumlah_setoran, 1);
  assert.equal(f.data.total.total_berat_kg, 6.5);
  assert.equal(f.data.total.total_nilai, 13500);

  // Jadwal pencairan + jam pengingat (diatur pengurus, tampil untuk nasabah dan publik)
  const set = await api('PUT', '/api/pengurus/pengaturan', {
    token: pengurusToken,
    body: { jadwal_pencairan: 'Setiap Sabtu pukul 08.00-11.00', pengingat_jam: '16:30' },
  });
  assert.equal(set.data.pengingat_jam, '16:30');
  assert.equal((await api('PUT', '/api/pengurus/pengaturan', { token: pengurusToken, body: { pengingat_jam: '25:99' } })).status, 400);
  const tarik = await api('GET', '/api/nasabah/penarikan', { token: nasabahToken });
  assert.equal(tarik.data.jadwal_pencairan, 'Setiap Sabtu pukul 08.00-11.00');
  const info = await api('GET', '/api/public/info');
  assert.equal(info.data.jadwal.pencairan, 'Setiap Sabtu pukul 08.00-11.00');

  // Timeline status pengajuan: waktu tiap tahap tercatat
  const terbaru = tarik.data.status_terakhir;
  assert.equal(terbaru.status, 'dicairkan');
  assert.ok(terbaru.diajukan_at && terbaru.disetujui_at && terbaru.dicairkan_at);
  const ditolak = tarik.data.riwayat[tarik.data.riwayat.length - 1];
  assert.equal(ditolak.status, 'ditolak');
  assert.equal(ditolak.disetujui_at, null);

  // Keterangan per kategori: contoh otomatis bila belum diisi, lalu bisa diisi pengurus
  const sebelum = await api('GET', '/api/public/kategori');
  const plastik = sebelum.data.find((k) => k.nama === 'Plastik');
  assert.ok(plastik.contoh.startsWith('Gelas bersih'));
  assert.equal(plastik.syarat, null);
  // Tren per kategori: hanya Gelas bersih yang harganya berubah (3000 -> 3500)
  assert.equal(plastik.tren, 'naik');
  assert.equal(plastik.selisih_rata_rata, 500);
  assert.equal(plastik.jumlah_naik, 1);
  assert.equal(sebelum.data.find((k) => k.nama === 'Kaca').tren, 'tetap');

  const nama = encodeURIComponent('Kertas & kardus');
  const simpan = await api('PUT', `/api/pengurus/kategori/${nama}`, {
    token: pengurusToken,
    body: { contoh: 'Kardus, koran, kertas HVS', syarat: 'Kering dan tidak berminyak' },
  });
  assert.equal(simpan.status, 200);
  const sesudah = await api('GET', '/api/public/kategori');
  const kertas = sesudah.data.find((k) => k.nama === 'Kertas & kardus');
  assert.equal(kertas.contoh, 'Kardus, koran, kertas HVS');
  assert.equal(kertas.syarat, 'Kering dan tidak berminyak');
  const daftar = await api('GET', '/api/pengurus/kategori', { token: pengurusToken });
  assert.equal(daftar.data.length, 5);
  assert.equal((await api('PUT', '/api/pengurus/kategori/Bogus', { token: pengurusToken, body: {} })).status, 404);
  assert.equal((await api('PUT', `/api/pengurus/kategori/${nama}`, { token: nasabahToken, body: {} })).status, 403);

  // Notifikasi di profil: pengingat jadwal setor (bawaan mati) dan penarikan
  const prof = await api('GET', '/api/nasabah/profil', { token: nasabahToken });
  assert.equal(prof.data.notifikasi.pengingat, false);
  const hidup = await api('PUT', '/api/nasabah/profil/notifikasi', { token: nasabahToken, body: { pengingat: true } });
  assert.equal(hidup.data.pengingat, true);
});

test('pendaftaran publik -> diproses pengurus', async () => {
  const kirim = (body) => api('POST', '/api/public/pendaftaran', { body });
  assert.equal((await kirim({ nama: '', whatsapp: '081355550001' })).status, 400);
  assert.equal((await kirim({ nama: 'Ani', whatsapp: 'abc' })).status, 400);
  const ok = await kirim({ nama: 'Ani Lestari', whatsapp: '081355550001', alamat: 'RT 03' });
  assert.equal(ok.status, 201);
  assert.equal((await kirim({ nama: 'Ani', whatsapp: '081355550001' })).status, 409); // sudah menunggu
  assert.equal((await kirim({ nama: 'Pengurus', whatsapp: '081200000000' })).status, 409); // nomor sudah akun

  assert.equal((await api('GET', '/api/pengurus/pendaftaran')).status, 401);
  const list = await api('GET', '/api/pengurus/pendaftaran', { token: pengurusToken });
  assert.equal(list.data.menunggu, 1);
  const g = list.data.items[0];
  assert.equal(g.nama, 'Ani Lestari');

  const proses = await api('POST', `/api/pengurus/pendaftaran/${g.id}/proses`, { token: pengurusToken, body: {} });
  assert.equal(proses.status, 200);
  assert.ok(proses.data.no_nasabah);
  const login = await api('POST', '/api/auth/login', {
    body: { role: 'nasabah', identifier: '081355550001', password: proses.data.password_sementara },
  });
  assert.equal(login.status, 200);
  assert.equal((await api('POST', `/api/pengurus/pendaftaran/${g.id}/proses`, { token: pengurusToken, body: {} })).status, 409);

  // tolak
  await kirim({ nama: 'Budi Spam', whatsapp: '081355550002' });
  const g2 = (await api('GET', '/api/pengurus/pendaftaran', { token: pengurusToken })).data.items[0];
  assert.equal((await api('POST', `/api/pengurus/pendaftaran/${g2.id}/tolak`, { token: pengurusToken, body: {} })).status, 400);
  assert.equal((await api('POST', `/api/pengurus/pendaftaran/${g2.id}/tolak`, { token: pengurusToken, body: { alasan: 'Bukan warga RW 05' } })).status, 200);
  const semua = await api('GET', '/api/pengurus/pendaftaran?status=semua', { token: pengurusToken });
  assert.equal(semua.data.items.length, 2);
});

test('statistik publik, lokasi & pengaturan baru', async () => {
  const st = await api('GET', '/api/public/statistik');
  assert.equal(st.status, 200);
  for (const k of ['jumlah_nasabah', 'total_berat_kg', 'total_nilai_setoran', 'total_dicairkan', 'jumlah_setoran']) {
    assert.equal(typeof st.data[k], 'number', k);
  }
  assert.equal(st.data.tahun_mulai, null);

  const bad1 = await api('PUT', '/api/pengurus/pengaturan', { token: pengurusToken, body: { peta_url: 'javascript:alert(1)' } });
  assert.equal(bad1.status, 400);
  assert.equal((await api('PUT', '/api/pengurus/pengaturan', { token: pengurusToken, body: { tahun_mulai: '24' } })).status, 400);
  const ok = await api('PUT', '/api/pengurus/pengaturan', {
    token: pengurusToken,
    body: { peta_url: 'https://maps.google.com/?q=srengseng', tahun_mulai: '2024', website: 'https://example.com' },
  });
  assert.equal(ok.status, 200);
  const info = await api('GET', '/api/public/info');
  assert.equal(info.data.lokasi.peta_url, 'https://maps.google.com/?q=srengseng');
  assert.equal(info.data.lokasi.tempat, 'Balai Warga Bank Sampah Sakura RW 05'); // diisi seed kontrak (fakta RW 05)
  assert.equal(info.data.kontak.website, 'https://example.com');
  assert.equal((await api('GET', '/api/public/statistik')).data.tahun_mulai, 2024);
});

test('harga tampil per kategori: rentang otomatis atau isian pengurus', async () => {
  const awal = (await api('GET', '/api/public/kategori')).data.find((k) => k.nama === 'Plastik');
  assert.match(awal.harga_tampil, /^Rp [\d.]+ – [\d.]+\/kg$/);
  const put = await api('PUT', '/api/pengurus/kategori/Plastik', { token: pengurusToken, body: { harga_tampil: 'Mulai Rp 600/kg' } });
  assert.equal(put.status, 200);
  const sesudah = (await api('GET', '/api/public/kategori')).data.find((k) => k.nama === 'Plastik');
  assert.equal(sesudah.harga_tampil, 'Mulai Rp 600/kg');
  assert.equal(sesudah.harga_min, awal.harga_min); // angka asli tetap tersedia
});

test('cron pengingat: butuh CRON_SECRET', async () => {
  const config = require('../src/config');
  const call = (token) =>
    fetch(`${base}/api/cron/pengingat`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }).then(async (r) => ({
      status: r.status,
      ...(await r.json()),
    }));
  assert.equal((await call()).status, 401); // belum ada secret -> selalu ditolak
  config.cronSecret = 'rahasia-cron';
  try {
    assert.equal((await call('salah')).status, 401);
    const ok = await call('rahasia-cron');
    assert.equal(ok.status, 200);
    assert.equal(typeof ok.data.terkirim, 'number');
  } finally {
    config.cronSecret = '';
  }
});

test('halaman utama menjawab, bukan error', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).success, true);
});
