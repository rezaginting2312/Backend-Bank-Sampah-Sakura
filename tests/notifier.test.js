process.env.NODE_ENV = 'test';

// Server tiruan Fonnte: mencatat permintaan yang masuk dan membalas sesuai `nextReply`.
const http = require('node:http');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const TOKEN = 'token-uji-123';
let mock;
let server;
let base;
let db;
let received = [];
let nextReply = { status: true, detail: 'success! message in queue' };
let pengurusToken;
let nasabah; // { id, token, wa }

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 1500) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    const v = fn();
    if (v) return v;
    await wait(20);
  }
  return null;
}

async function api(method, path, { token, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { ...(await res.json()), status: res.status };
}

before(async () => {
  mock = http.createServer(async (req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      received.push({
        method: req.method,
        auth: req.headers.authorization,
        type: req.headers['content-type'],
        form: Object.fromEntries(new URLSearchParams(raw)),
      });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(nextReply));
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));

  // Env harus diatur sebelum modul aplikasi dimuat
  process.env.WA_PROVIDER = 'fonnte';
  process.env.FONNTE_TOKEN = TOKEN;
  process.env.WA_API_URL = `http://127.0.0.1:${mock.address().port}/send`;

  const { openDb } = require('../src/db');
  const { createApp } = require('../src/createApp');
  const { seed } = require('../src/seed');
  db = await openDb(':memory:');
  await seed(db);
  server = createApp(db).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;

  const login = await api('POST', '/api/auth/login', {
    body: { role: 'pengurus', identifier: '081200000000', password: 'pengurus123' },
  });
  pengurusToken = login.data.token;

  const reg = await api('POST', '/api/auth/register', {
    body: { nama: 'Warga Uji', whatsapp: '081355550001', password: 'rahasia123' },
  });
  nasabah = { id: reg.data.user.id, token: reg.data.token, wa: '6281355550001' };
});

after(() => {
  server.closeAllConnections();
  server.close();
  mock.closeAllConnections();
  mock.close();
});

test('kirim: format permintaan sesuai dokumentasi Fonnte', async () => {
  const { kirim } = require('../src/services/notifier');
  received = [];
  await kirim('6281200001111', 'Halo uji');
  assert.equal(received.length, 1);
  const r = received[0];
  assert.equal(r.method, 'POST');
  assert.equal(r.auth, TOKEN); // tanpa "Bearer"
  assert.match(r.type, /application\/x-www-form-urlencoded/);
  assert.deepEqual(r.form, { target: '6281200001111', message: 'Halo uji', countryCode: '62' });
});

test('kirim: gagal bila Fonnte membalas status false', async () => {
  const { kirim } = require('../src/services/notifier');
  nextReply = { status: false, reason: 'token invalid' };
  await assert.rejects(() => kirim('6281200001111', 'x'), /token invalid/);
  nextReply = { status: true, detail: 'ok' };
});

test('setoran dicatat -> nasabah dikabari; mati bila notifikasi setoran dimatikan', async () => {
  const jenis = (await db.prepare("SELECT id FROM waste_types WHERE nama = 'Gelas bersih'").get()).id;
  const setor = (berat) =>
    api('POST', '/api/pengurus/setoran', {
      token: pengurusToken,
      body: { nasabah_id: nasabah.id, items: [{ jenis_id: jenis, berat_kg: berat }] },
    });

  received = [];
  assert.equal((await setor(4)).status, 201);
  const msg = await waitFor(() => received[0]);
  assert.ok(msg, 'pesan harus terkirim');
  assert.equal(msg.form.target, nasabah.wa);
  assert.match(msg.form.message, /Setoran sampah/);
  assert.match(msg.form.message, /4 kg/);

  await api('PUT', '/api/nasabah/profil/notifikasi', { token: nasabah.token, body: { setoran: false } });
  received = [];
  assert.equal((await setor(1)).status, 201);
  await wait(250);
  assert.equal(received.length, 0, 'tidak boleh kirim bila nasabah mematikan notifikasi setoran');
});

test('status penarikan berubah -> nasabah dikabari, mengikuti pengaturan penarikan', async () => {
  const ajukan = await api('POST', '/api/nasabah/penarikan', {
    token: nasabah.token,
    body: { jumlah: 10000, metode: 'tunai' },
  });
  assert.equal(ajukan.status, 201);
  const id = ajukan.data.id;

  received = [];
  await api('PATCH', `/api/pengurus/penarikan/${id}`, { token: pengurusToken, body: { status: 'disetujui' } });
  const msg = await waitFor(() => received[0]);
  assert.ok(msg);
  assert.equal(msg.form.target, nasabah.wa);
  assert.match(msg.form.message, /disetujui/);

  await api('PUT', '/api/nasabah/profil/notifikasi', { token: nasabah.token, body: { penarikan: false } });
  received = [];
  await api('PATCH', `/api/pengurus/penarikan/${id}`, { token: pengurusToken, body: { status: 'dicairkan' } });
  await wait(250);
  assert.equal(received.length, 0);
});

test('lupa sandi: kode hanya lewat WhatsApp, tidak ada di respons, dibatasi 1x per menit', async () => {
  received = [];
  const r1 = await api('POST', '/api/auth/lupa-sandi', { body: { whatsapp: '081355550001' } });
  assert.equal(r1.status, 200);
  assert.equal(r1.dev_kode, undefined, 'kode tidak boleh bocor di respons saat WhatsApp aktif');

  const msg = await waitFor(() => received[0]);
  assert.ok(msg);
  assert.equal(msg.form.target, nasabah.wa);
  const kode = msg.form.message.match(/(\d{6})/)[1];

  // Permintaan kedua dalam semenit: tidak ada pesan baru
  await api('POST', '/api/auth/lupa-sandi', { body: { whatsapp: '081355550001' } });
  await wait(250);
  assert.equal(received.length, 1);

  // Nomor tidak terdaftar: respons sama, tidak ada pesan
  const unknown = await api('POST', '/api/auth/lupa-sandi', { body: { whatsapp: '085500009999' } });
  assert.equal(unknown.status, 200);
  await wait(150);
  assert.equal(received.length, 1);

  const ok = await api('POST', '/api/auth/reset-sandi', {
    body: { whatsapp: '081355550001', kode, password_baru: 'sandibaru99' },
  });
  assert.equal(ok.status, 200);
});

test('tes-notifikasi: terkirim, dan error gateway tampil sebagai 502', async () => {
  received = [];
  const ok = await api('POST', '/api/pengurus/tes-notifikasi', {
    token: pengurusToken,
    body: { whatsapp: '081355550001' },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.provider, 'fonnte');
  assert.match(received[0].form.message, /Tes notifikasi/);
  assert.equal(received[0].form.target, nasabah.wa);

  nextReply = { status: false, reason: 'insufficient quota' };
  const gagal = await api('POST', '/api/pengurus/tes-notifikasi', { token: pengurusToken, body: {} });
  assert.equal(gagal.status, 502);
  assert.match(gagal.message, /insufficient quota/);
  nextReply = { status: true, detail: 'ok' };

  // Hanya pengurus
  assert.equal((await api('POST', '/api/pengurus/tes-notifikasi', { token: nasabah.token, body: {} })).status, 403);
});

test('kegagalan gateway tidak menggagalkan setoran', async () => {
  nextReply = { status: false, reason: 'device disconnected' };
  const jenis = (await db.prepare("SELECT id FROM waste_types WHERE nama = 'Kardus'").get()).id;
  const r = await api('POST', '/api/pengurus/setoran', {
    token: pengurusToken,
    body: { nasabah_id: nasabah.id, items: [{ jenis_id: jenis, berat_kg: 2 }] },
  });
  assert.equal(r.status, 201);
  nextReply = { status: true, detail: 'ok' };
});
