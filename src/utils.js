const express = require('express');

class HttpError extends Error {
  constructor(status, message, errors) {
    super(message);
    this.status = status;
    this.errors = errors;
  }
}

const bad = (msg, errors) => new HttpError(400, msg, errors);
const notFound = (msg = 'Data tidak ditemukan') => new HttpError(404, msg);

/** Bungkus handler async agar error masuk ke error middleware. */
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const nowIso = () => new Date().toISOString();

/** Tanggal hari ini di zona WIB (UTC+7), format YYYY-MM-DD. */
const todayWIB = () => new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);

function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** 'YYYY-MM' -> [awal, awalBulanBerikutnya) sebagai string tanggal. */
function monthRange(ym) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) return null;
  const [y, m] = ym.split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return [`${ym}-01`, `${next}-01`];
}

/** Normalisasi nomor WhatsApp Indonesia ke format 62xxxxxxxxxx. null jika tidak valid. */
function normalizePhone(input) {
  if (typeof input !== 'string') return null;
  let p = input.replace(/[\s\-().]/g, '');
  if (p.startsWith('+')) p = p.slice(1);
  if (!/^\d+$/.test(p)) return null;
  if (p.startsWith('0')) p = `62${p.slice(1)}`;
  else if (p.startsWith('8')) p = `62${p}`;
  return /^628\d{7,11}$/.test(p) ? p : null;
}

function parsePaging(query, { defaultLimit = 10, maxLimit = 100 } = {}) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, parseInt(query.limit, 10) || defaultLimit));
  return { page, limit, offset: (page - 1) * limit };
}

const pagination = ({ page, limit }, total) => ({
  page,
  limit,
  total,
  total_pages: Math.max(1, Math.ceil(total / limit)),
});

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const round3 = (n) => Math.round((n + Number.EPSILON) * 1000) / 1000;

/** Validasi string wajib; lempar field error jika tidak lolos. */
function reqString(body, field, { min = 1, max = 255, label = field } = {}) {
  const v = typeof body[field] === 'string' ? body[field].trim() : '';
  if (v.length < min) throw bad(`${label} wajib diisi`, { [field]: `${label} wajib diisi` });
  if (v.length > max) throw bad(`${label} terlalu panjang`, { [field]: `Maksimal ${max} karakter` });
  return v;
}

function optString(body, field, { max = 255 } = {}) {
  if (body[field] === undefined || body[field] === null || body[field] === '') return null;
  if (typeof body[field] !== 'string') throw bad(`${field} tidak valid`, { [field]: 'Harus berupa teks' });
  const v = body[field].trim();
  if (v.length > max) throw bad(`${field} terlalu panjang`, { [field]: `Maksimal ${max} karakter` });
  return v || null;
}

function reqPassword(body, field = 'password', label = 'Kata sandi') {
  const v = typeof body[field] === 'string' ? body[field] : '';
  if (v.length < 8) throw bad(`${label} minimal 8 karakter`, { [field]: `${label} minimal 8 karakter` });
  if (v.length > 72) throw bad(`${label} maksimal 72 karakter`, { [field]: `${label} maksimal 72 karakter` });
  return v;
}

function reqPhone(body, field = 'whatsapp') {
  const p = normalizePhone(body[field]);
  if (!p) {
    throw bad('Nomor WhatsApp tidak valid', { [field]: 'Gunakan format 08xx xxxx xxxx' });
  }
  return p;
}

/**
 * Router Express yang menangkap error dari handler async (Express 4 tidak melakukannya sendiri),
 * sehingga `throw` di handler async tetap sampai ke penangan error.
 */
function asyncRouter() {
  const r = express.Router();
  const wrapFn = (fn) =>
    typeof fn === 'function' && fn.length < 4
      ? (req, res, next) => {
          try {
            Promise.resolve(fn(req, res, next)).catch(next);
          } catch (e) {
            next(e);
          }
        }
      : fn;
  for (const m of ['get', 'post', 'put', 'patch', 'delete', 'use']) {
    const orig = r[m].bind(r);
    r[m] = (...args) => orig(...args.map((a) => (Array.isArray(a) ? a.map(wrapFn) : wrapFn(a))));
  }
  return r;
}

const bool = (v) => (v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0);

module.exports = {
  HttpError, bad, notFound, wrap, nowIso, todayWIB, isValidDate, monthRange,
  normalizePhone, parsePaging, pagination, round2, round3,
  reqString, optString, reqPassword, reqPhone, bool, asyncRouter,
};
