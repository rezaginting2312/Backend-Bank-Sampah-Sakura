const DEFAULTS = {
  jadwal_hari: '[HARI SETOR]',
  jam_buka: '[JAM BUKA]',
  jam_tutup: '[JAM TUTUP]',
  alamat: 'RW 05, Kelurahan Srengseng Sawah, Kec. Jagakarsa, Jakarta Selatan',
  whatsapp_kontak: '',
  instagram: '',
  min_penarikan: '10000',
  jadwal_pencairan: '[JADWAL PENCAIRAN]',
  pengingat_jam: '17:00',
  tempat: 'Pos Sekretariat RW 05 Srengseng Sawah',
  peta_url: '',
  website: '',
  tahun_mulai: '',
};

async function getSettings(db) {
  const out = { ...DEFAULTS };
  for (const row of await db.prepare('SELECT key, value FROM settings').all()) out[row.key] = row.value;
  return out;
}

async function setSettings(db, values) {
  const sql = 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value';
  for (const [k, v] of Object.entries(values)) await db.prepare(sql).run(k, String(v));
}

const minPenarikan = async (db) => parseInt((await getSettings(db)).min_penarikan, 10) || 0;

module.exports = { DEFAULTS, getSettings, setSettings, minPenarikan };
