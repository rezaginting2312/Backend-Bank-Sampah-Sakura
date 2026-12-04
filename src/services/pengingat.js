/**
 * Pengingat jadwal setor (WhatsApp).
 *
 * Dikirim sekali, sehari sebelum hari setor pada jam `pengingat_jam` (WIB, bawaan 17:00),
 * hanya ke nasabah aktif yang mencentang pengingat di Profil. Hari setor dibaca dari
 * pengaturan `jadwal_hari` (mis. "Sabtu" atau "Sabtu dan Minggu").
 * Tanggal pengiriman terakhir disimpan di database, jadi restart server tidak membuat pesan ganda.
 */
const config = require('../config');
const { getSettings, setSettings } = require('./settings');
const { kirim } = require('./notifier');

const NAMA_HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const KUNCI = { minggu: 0, ahad: 0, senin: 1, selasa: 2, rabu: 3, kamis: 4, jumat: 5, "jum'at": 5, sabtu: 6 };

/** "Setiap Sabtu dan Minggu" -> [0, 6]. Teks yang tidak dikenali (mis. placeholder) -> []. */
function parseHari(teks) {
  const kata = String(teks || '').toLowerCase().match(/[a-z']+/g) || [];
  return [...new Set(kata.filter((k) => k in KUNCI).map((k) => KUNCI[k]))].sort((a, b) => a - b);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const placeholder = (v) => !v || /[[\]]/.test(v);

async function kirimPengingat(db, now = new Date(), { kirimFn = kirim, delayMs = config.waDelayMs } = {}) {
  const s = await getSettings(db);
  const hari = parseHari(s.jadwal_hari);
  if (!hari.length) return { terkirim: 0, alasan: 'hari setor belum diisi' };

  const m = /^(\d{2}):(\d{2})$/.exec(s.pengingat_jam || '');
  const batas = m ? Number(m[1]) * 60 + Number(m[2]) : 17 * 60;

  // Geser ke WIB (UTC+7), lalu baca komponen waktunya sebagai UTC
  const wib = new Date(now.getTime() + 7 * 3600 * 1000);
  const besok = new Date(wib.getTime() + 24 * 3600 * 1000);
  if (!hari.includes(besok.getUTCDay())) return { terkirim: 0, alasan: 'besok bukan hari setor' };
  if (wib.getUTCHours() * 60 + wib.getUTCMinutes() < batas) return { terkirim: 0, alasan: 'belum waktunya' };

  const tanggal = besok.toISOString().slice(0, 10);
  if (s.pengingat_terakhir === tanggal) return { terkirim: 0, alasan: 'sudah dikirim' };
  // Tandai dulu: bila proses mati di tengah jalan, pesan tidak dikirim ulang ke yang sudah menerima
  await setSettings(db, { pengingat_terakhir: tanggal });

  const jam = !placeholder(s.jam_buka) && !placeholder(s.jam_tutup) ? `, pukul ${s.jam_buka}-${s.jam_tutup}` : '';
  const lokasi = !placeholder(s.alamat) ? ` di ${s.alamat}` : '';
  const pesan =
    `Pengingat: besok (${NAMA_HARI[besok.getUTCDay()]}, ${tanggal}) jadwal setor Bank Sampah Sakura${jam}${lokasi}. ` +
    'Jangan lupa bawa sampah yang sudah dipilah. Matikan pengingat ini di menu Profil.';

  const penerima = await db
    .prepare("SELECT whatsapp FROM users WHERE role = 'nasabah' AND aktif = 1 AND notif_pengingat = 1")
    .all();
  let terkirim = 0;
  let gagal = 0;
  for (const p of penerima) {
    try {
      await kirimFn(p.whatsapp, pesan);
      terkirim += 1;
    } catch (err) {
      gagal += 1;
      if (config.env !== 'test') console.error(`Pengingat gagal ke ${p.whatsapp}: ${err.message}`);
    }
    // Jeda antar pesan agar tidak dianggap spam oleh WhatsApp
    if (delayMs > 0) await sleep(delayMs);
  }
  return { terkirim, gagal, tanggal };
}

module.exports = { kirimPengingat, parseHari };
