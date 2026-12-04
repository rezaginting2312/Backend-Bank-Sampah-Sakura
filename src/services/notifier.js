/**
 * Pengirim notifikasi WhatsApp.
 *
 * WA_PROVIDER=log      (bawaan) pesan hanya dicetak di terminal server, tidak benar-benar terkirim.
 * WA_PROVIDER=fonnte   kirim lewat API Fonnte (https://docs.fonnte.com), butuh FONNTE_TOKEN.
 *
 * Semua pemanggil memakai fungsi di bawah, jadi ganti gateway cukup di file ini.
 */
const config = require('../config');

const TIMEOUT_MS = 10000;

async function kirimFonnte(whatsapp, pesan) {
  const res = await fetch(config.waApiUrl, {
    method: 'POST',
    // Token dikirim apa adanya di header Authorization (tanpa "Bearer"), sesuai dokumentasi Fonnte
    headers: { Authorization: config.fonnteToken, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ target: whatsapp, message: pesan, countryCode: '62' }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  let json = null;
  try {
    json = await res.json();
  } catch {
    // respons bukan JSON; ditangani di bawah
  }
  const ok = json && (json.status === true || json.Status === true);
  if (!res.ok || !ok) {
    throw new Error((json && (json.reason || json.Reason)) || `HTTP ${res.status}`);
  }
}

/** Kirim dan lempar error bila gagal (dipakai untuk tes koneksi). */
async function kirim(whatsapp, pesan) {
  if (config.waProvider === 'fonnte') {
    await kirimFonnte(whatsapp, pesan);
    return true;
  }
  if (config.env !== 'test') {
    console.log(`[notifikasi -> ${whatsapp}] ${pesan}`);
  }
  return true;
}

/**
 * Kirim tanpa pernah menggagalkan request utama (tidak pernah melempar error).
 * Pemanggil sebaiknya `await` fungsi ini: di hosting serverless (Vercel) proses bisa dibekukan
 * begitu respons terkirim, sehingga pesan yang dikirim "di belakang layar" bisa hilang.
 * Isi pesan sengaja tidak dicatat di log (bisa berisi kode reset sandi).
 */
async function kirimAman(whatsapp, pesan) {
  try {
    await kirim(whatsapp, pesan);
  } catch (err) {
    console.error(`Gagal kirim notifikasi WhatsApp ke ${whatsapp}: ${err.message}`);
  }
}

module.exports = { kirim, kirimAman };
