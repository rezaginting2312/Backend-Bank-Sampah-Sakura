// Tes lapisan kontrak frontend SakuraCycle: alur persis seperti yang dipanggil frontend (README frontend).
process.env.NODE_ENV = 'test';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/createApp');
const { seed } = require('../src/seed');

let server;
let base;
let db;
const tok = {};

async function api(method, path, { token, body, form } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: form || (body ? JSON.stringify(body) : undefined),
  });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, data: type.includes('json') ? await res.json() : await res.arrayBuffer(), headers: res.headers };
}

const login = async (identifier, password) => api('POST', '/api/auth/login', { body: { identifier, password } });

before(async () => {
  db = await openDb(':memory:');
  await seed(db);
  server = createApp(db).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  await db.prepare("UPDATE waste_types SET harga_per_kg = 3000 WHERE nama = 'Gelas bersih'").run();
  await db.prepare("UPDATE waste_types SET harga_per_kg = 1500 WHERE nama = 'Kardus'").run();
});

after(() => {
  server.close();
  db.close();
});

const idJenis = async (nama) => String((await db.prepare('SELECT id FROM waste_types WHERE nama = ?').get(nama)).id);

test('beranda: statistik, konten, pengaturan, jenis sampah', async () => {
  const st = await api('GET', '/api/stats/public');
  assert.equal(st.status, 200);
  assert.deepEqual(Object.keys(st.data).sort(), ['activeCustomers', 'sinceYear', 'totalValue', 'totalWeightKg']);

  const content = await api('GET', '/api/content');
  assert.deepEqual(content.data.map((c) => c.id), ['beranda', 'tentang', 'cara-kerja', 'jenis-sampah', 'jadwal']);
  assert.equal(content.data.find((c) => c.id === 'cara-kerja').steps.length, 4);
  assert.equal(content.data.find((c) => c.id === 'tentang').photos.length, 6);

  const s = (await api('GET', '/api/settings')).data;
  assert.deepEqual(s.schedule, { day: 'Senin - Jumat', time: '09.30 - 15.00', place: 'Balai Warga Bank Sampah Sakura RW 05' });
  assert.equal(s.profile.whatsapp, '081288718660');
  assert.match(s.profile.mapEmbed, /^https:\/\/www\.google\.com\/maps\/embed\?/);

  const w = (await api('GET', '/api/waste-types')).data;
  assert.equal(w.length, 32);
  const gelas = w.find((x) => x.name === 'Gelas bersih');
  assert.equal(typeof gelas.id, 'string');
  assert.equal(gelas.icon, 'bottle');
  assert.equal(gelas.pricePerKg, 3000);
});

test('login: admin email, pengurus WA, salah sandi', async () => {
  const a = await login('ADMIN@sakuracycle.id', 'sakura123');
  assert.equal(a.status, 200);
  assert.equal(a.data.user.role, 'admin');
  tok.admin = a.data.token;

  const p = await login('0812-0000-0000', 'pengurus123');
  assert.equal(p.status, 200);
  assert.deepEqual(p.data.user, { id: p.data.user.id, name: 'Pengurus Bank Sampah', role: 'pengurus', detail: 'Petugas timbang', status: 'active' });
  tok.pengurus = p.data.token;

  const salah = await login('081200000000', 'salahsandi');
  assert.equal(salah.status, 401);
  assert.equal(salah.data.message, 'Nomor/email atau kata sandi salah.');

  // Format lama Reza (dengan role) tetap jalan
  const lama = await api('POST', '/api/auth/login', { body: { role: 'pengurus', identifier: '081200000000', password: 'pengurus123' } });
  assert.equal(lama.status, 200);
  assert.equal(lama.data.success, true);
});

test('daftar -> pending ditolak masuk -> admin verifikasi -> SKR', async () => {
  const bad = await api('POST', '/api/auth/register', {
    body: { name: 'Sari', phone: '081277778888', rtRw: 'RT 14 / RW 05', address: 'Jl. A', password: 'sakura123' },
  });
  assert.equal(bad.status, 400); // RT hanya 01-13

  const reg = await api('POST', '/api/auth/register', {
    body: { name: 'Sari Wulandari', phone: '081277778888', rtRw: 'RT 03 / RW 05', address: 'Jl. Kenanga 2', password: 'sakura123' },
  });
  assert.equal(reg.status, 201);
  assert.ok(reg.data.message);
  assert.equal((await api('POST', '/api/auth/register', {
    body: { name: 'Sari Lagi', phone: '081277778888', rtRw: 'RT 03 / RW 05', address: 'x', password: 'sakura123' },
  })).status, 409);

  const pending = await login('081277778888', 'sakura123');
  assert.equal(pending.status, 403);
  assert.match(pending.data.message, /menunggu verifikasi/);

  const sum = await api('GET', '/api/admin/summary', { token: tok.admin });
  const calon = sum.data.pendingCustomers.find((c) => c.phone === '081277778888');
  assert.equal(calon.status, 'pending');
  assert.equal(calon.code, null);
  assert.equal(calon.rtRw, 'RT 03 / RW 05');

  assert.equal((await api('PATCH', `/api/customers/${calon.id}/verify`, { token: tok.pengurus, body: { status: 'active' } })).status, 403);
  const v = await api('PATCH', `/api/customers/${calon.id}/verify`, { token: tok.admin, body: { status: 'active' } });
  assert.equal(v.status, 200);
  assert.match(v.data.customer.code, /^SKR-\d{4}$/);
  assert.equal(v.data.customer.status, 'active');
  assert.equal((await api('PATCH', `/api/customers/${calon.id}/verify`, { token: tok.admin, body: { status: 'rejected' } })).status, 409);

  const n = await login('6281277778888', 'sakura123');
  assert.equal(n.status, 200);
  assert.equal(n.data.user.detail, `${v.data.customer.code}, RT 03`);
  tok.nasabah = n.data.token;
  tok.nasabahId = calon.id;

  // Pendaftar yang ditolak
  await api('POST', '/api/auth/register', {
    body: { name: 'Tono Ditolak', phone: '081266665555', rtRw: 'RT 07 / RW 05', address: 'Jl. B', password: 'sakura123' },
  });
  const tono = (await api('GET', '/api/customers?status=pending', { token: tok.admin })).data.find((c) => c.name === 'Tono Ditolak');
  await api('PATCH', `/api/customers/${tono.id}/verify`, { token: tok.admin, body: { status: 'rejected' } });
  assert.match((await login('081266665555', 'sakura123')).data.message, /belum disetujui/);
  assert.equal((await api('GET', '/api/customers?status=rejected', { token: tok.pengurus })).data.length, 1);
});

test('setoran -> saldo bertambah, riwayat & ringkasan nasabah', async () => {
  const gelas = await idJenis('Gelas bersih');
  const kardus = await idJenis('Kardus');
  const r = await api('POST', '/api/deposits', {
    token: tok.pengurus,
    body: { customerId: tok.nasabahId, date: '2026-01-10', items: [{ wasteTypeId: gelas, weightKg: 2.5 }, { wasteTypeId: kardus, weightKg: 4 }] },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.deposit.totalValue, 13500);
  assert.equal(r.data.deposit.officerName, 'Pengurus Bank Sampah');
  assert.equal(r.data.deposit.items[0].wasteTypeId, gelas);
  assert.equal(r.data.deposit.items[0].pricePerKg, 3000);
  assert.equal(r.data.balance, 13500);
  assert.equal(r.data.deposit.status, 'recorded');

  // Ubah harga: riwayat lama tetap memakai harga saat setor
  await api('PUT', '/api/admin/pricing', {
    token: tok.admin,
    body: { prices: [{ id: gelas, pricePerKg: 9999 }], schedule: { day: 'Senin - Jumat', time: '09.30 - 15.00', place: 'Balai Warga Bank Sampah Sakura RW 05' }, minWithdrawal: 3000 },
  });
  const me = await api('GET', '/api/me/deposits', { token: tok.nasabah });
  assert.equal(me.data[0].items[0].pricePerKg, 3000);

  const s = await api('GET', '/api/me/summary', { token: tok.nasabah });
  assert.equal(s.data.balance, 13500);
  assert.equal(s.data.depositCount, 1);
  assert.equal(s.data.totalWeightKg, 6.5);
  assert.equal(s.data.byType[0].name, 'Kardus');
  assert.equal(s.data.schedule.place, 'Balai Warga Bank Sampah Sakura RW 05');
  assert.equal(s.data.pendingWithdrawal, null);

  const list = await api('GET', '/api/deposits?limit=5', { token: tok.pengurus });
  assert.equal(list.data[0].customer.name, 'Sari Wulandari');
  assert.equal((await api('GET', '/api/deposits', { token: tok.nasabah })).status, 403);
});

test('tarik saldo: pending tidak memotong saldo, disetujui memotong', async () => {
  const t = (body) => api('POST', '/api/me/withdrawals', { token: tok.nasabah, body });
  assert.equal((await t({ amount: 1000, method: 'Tunai di lokasi', note: '' })).status, 400); // di bawah minimal 3000
  assert.equal((await t({ amount: 999999, method: 'Tunai di lokasi', note: '' })).status, 409); // melebihi saldo
  const ok = await t({ amount: 10000, method: 'Transfer ke e-wallet', note: 'DANA 0812' });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.withdrawal.status, 'pending');
  assert.equal(ok.data.withdrawal.method, 'Transfer ke e-wallet');
  assert.equal((await t({ amount: 5000, method: 'Tunai di lokasi', note: '' })).status, 409); // masih ada pending

  const info = await api('GET', '/api/me/withdrawals', { token: tok.nasabah });
  assert.equal(info.data.balance, 13500); // belum berkurang
  assert.equal(info.data.minWithdrawal, 3000);

  const dash = await api('GET', '/api/dashboard/pengurus', { token: tok.pengurus });
  const p = dash.data.pendingWithdrawals[0];
  assert.equal(p.customer.balance, 13500);

  const ap = await api('PATCH', `/api/withdrawals/${p.id}`, { token: tok.pengurus, body: { status: 'approved', note: '' } });
  assert.equal(ap.status, 200);
  assert.equal(ap.data.withdrawal.status, 'approved');
  assert.equal(ap.data.withdrawal.customer.balance, 3500);
  assert.equal((await api('PATCH', `/api/withdrawals/${p.id}`, { token: tok.pengurus, body: { status: 'rejected' } })).status, 409);

  const t2 = await t({ amount: 3500, method: 'Tunai di lokasi', note: '' });
  const tolak = await api('PATCH', `/api/withdrawals/${t2.data.withdrawal.id}`, { token: tok.pengurus, body: { status: 'rejected', note: 'Saldo dipakai bulan depan' } });
  assert.equal(tolak.data.withdrawal.status, 'rejected');
  assert.equal(tolak.data.withdrawal.note, 'Saldo dipakai bulan depan');
  assert.equal((await api('GET', '/api/me/withdrawals', { token: tok.nasabah })).data.balance, 3500);
  assert.equal((await api('GET', '/api/me/summary', { token: tok.nasabah })).data.totalWithdrawn, 10000);
});

test('profil nasabah: ubah alamat & sandi', async () => {
  const me = await api('GET', '/api/me', { token: tok.nasabah });
  assert.deepEqual(Object.keys(me.data).sort(), ['address', 'code', 'id', 'joinedAt', 'name', 'phone', 'rtRw', 'status']);
  const up = await api('PATCH', '/api/me', { token: tok.nasabah, body: { address: 'Jl. Kenanga No. 9' } });
  assert.equal(up.data.profile.address, 'Jl. Kenanga No. 9');
  assert.equal((await api('POST', '/api/me/password', { token: tok.nasabah, body: { currentPassword: 'salah', newPassword: 'barubaru1' } })).status, 400);
  assert.equal((await api('POST', '/api/me/password', { token: tok.nasabah, body: { currentPassword: 'sakura123', newPassword: 'barubaru1' } })).status, 200);
  assert.equal((await login('081277778888', 'barubaru1')).status, 200);
});

test('admin: pengurus, reset sandi, pengaturan, konten, laporan, upload', async () => {
  const add = await api('POST', '/api/officers', { token: tok.admin, body: { name: 'Maya Sari', phone: '081200000021', position: 'Bendahara' } });
  assert.equal(add.status, 201);
  assert.equal(add.data.officer.position, 'Bendahara');
  const masuk = await login('081200000021', add.data.temporaryPassword);
  assert.equal(masuk.data.user.detail, 'Bendahara');

  const off = await api('PATCH', `/api/officers/${add.data.officer.id}`, { token: tok.admin, body: { status: 'inactive' } });
  assert.equal(off.data.officer.status, 'inactive');
  assert.equal((await login('081200000021', add.data.temporaryPassword)).status, 403);
  assert.equal((await api('GET', '/api/dashboard/pengurus', { token: masuk.data.token })).status, 401); // token lama ikut mati
  const officers = (await api('GET', '/api/officers', { token: tok.admin })).data;
  const satu = officers.find((o) => o.status === 'active');
  const tolak = await api('PATCH', `/api/officers/${satu.id}`, { token: tok.admin, body: { status: 'inactive' } });
  assert.equal(tolak.status, 409); // minimal satu pengurus aktif

  const rs = await api('POST', `/api/users/${tok.nasabahId}/reset-password`, { token: tok.admin });
  assert.equal(rs.data.temporaryPassword.length, 10);
  assert.equal((await login('081277778888', rs.data.temporaryPassword)).status, 200);

  const prof = await api('PATCH', '/api/settings/profile', {
    token: tok.admin,
    body: { region: 'RW 05 Srengseng Sawah', address: 'Balai Warga RW 05', whatsapp: '081288718660', email: 'Halo@Sakura.id', instagram: '@banksakura', mapEmbed: '' },
  });
  assert.equal(prof.data.settings.profile.email, 'halo@sakura.id');
  assert.equal(prof.data.settings.profile.instagram, 'banksakura');
  assert.equal((await api('PATCH', '/api/settings/profile', { token: tok.admin, body: { region: 'x', address: 'y', mapEmbed: 'https://evil.com' } })).status, 400);

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const form = new FormData();
  form.append('file', new Blob([png], { type: 'image/png' }), 'foto.png');
  const up = await api('POST', '/api/uploads', { token: tok.admin, form });
  assert.equal(up.status, 201);
  const img = await fetch(up.data.url);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.equal(img.headers.get('cross-origin-resource-policy'), 'cross-origin');

  const ct = await api('PUT', '/api/content/tentang', {
    token: tok.admin,
    body: { title: 'Tentang kami', body: 'Isi', photos: [{ src: up.data.url, caption: 'Kerja bakti' }], status: 'draft' },
  });
  assert.equal(ct.data.section.photos[0].src, up.data.url);
  assert.equal(ct.data.section.status, 'draft');
  assert.equal((await api('PUT', '/api/content/tentang', { token: tok.admin, body: { title: 'x', body: '', photos: [{ src: 'javascript:1' }], status: 'draft' } })).status, 400);

  const rep = await api('GET', '/api/admin/reports?months=3', { token: tok.admin });
  assert.equal(rep.data.months.length, 3);
  assert.ok(rep.data.totals.activeCustomers >= 1);
  assert.equal((await api('GET', '/api/admin/reports', { token: tok.pengurus })).status, 403);
});

test('token admin tidak bisa dipakai di endpoint lama Reza', async () => {
  assert.equal((await api('GET', '/api/pengurus/nasabah', { token: tok.admin })).status, 401);
});
