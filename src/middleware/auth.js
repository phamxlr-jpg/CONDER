const crypto = require('node:crypto');
const Device = require('../models/Device');
const AccessKey = require('../models/AccessKey');
const { isDbConnected, getLastDbError } = require('../config/db');

const ADMIN_COOKIE_NAME = 'portal_admin_session';
const KEY_SESSION_COOKIE_NAME = 'portal_key_session';
const KEY_PROOF_COOKIE_NAME = 'portal_key_proof';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 ngày cho Admin
const KEY_SESSION_TTL_MS = 365 * 24 * 60 * 60 * 1000; // 1 năm cho phiên Key (đối chiếu trực tiếp activeSessionId trong MongoDB)
const ONLINE_WINDOW_MS = 45 * 1000; // Heartbeat 20s -> xem là online trong cửa sổ 45s

const loginAttempts = new Map();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 12;

// Chống đoán mã Key: tối đa 5 lần sai / phút / IP
const keyAttempts = new Map();
const KEY_WINDOW_MS = 60 * 1000;
const MAX_KEY_ATTEMPTS = 5;

// Chống dò mã giới thiệu: tối đa 10 lần sai / phút / IP
const referralAttempts = new Map();
const REFERRAL_WINDOW_MS = 60 * 1000;
const MAX_REFERRAL_ATTEMPTS = 10;

function pruneExpiredMap(map) {
  if (map.size < 200) return;
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (!v || v.resetAt < now) {
      map.delete(k);
    }
  }
}

function getAdminPassword() {
  return process.env.ADMIN_PASSWORD || 'admin123';
}

function getSessionSecret() {
  const base = process.env.ADMIN_SESSION_SECRET || `${getAdminPassword()}::portal-hoc-tap-salt`;
  return crypto.createHash('sha256').update(base).digest();
}

function timingSafeTextEqual(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a || '')).digest();
  const hashB = crypto.createHash('sha256').update(String(b || '')).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  }
  return cookies;
}

function appendSetCookie(res, cookieStr) {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookieStr);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [existing, cookieStr]);
  }
}

function createAdminToken() {
  const payload = Buffer.from(
    JSON.stringify({
      role: 'admin',
      exp: Date.now() + SESSION_TTL_MS,
      nonce: crypto.randomBytes(12).toString('hex'),
    })
  ).toString('base64url');

  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payload)
    .digest('base64url');

  return `${payload}.${sig}`;
}

function verifyAdminToken(token) {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payload)
    .digest('base64url');

  if (!timingSafeTextEqual(sig, expectedSig)) {
    return false;
  }

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (decoded.role !== 'admin') return false;
    if (typeof decoded.exp !== 'number' || decoded.exp < Date.now()) return false;
    return true;
  } catch {
    return false;
  }
}

function isAdminRequest(req) {
  const cookies = parseCookies(req.headers.cookie);
  if (verifyAdminToken(cookies[ADMIN_COOKIE_NAME])) {
    return true;
  }
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    return verifyAdminToken(authHeader.slice(7).trim());
  }
  return false;
}

function setAdminCookie(res, token) {
  const isProd = process.env.NODE_ENV === 'production';
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isProd) {
    parts.push('Secure');
  }
  appendSetCookie(res, parts.join('; '));
}

function clearAdminCookie(res) {
  const isProd = process.env.NODE_ENV === 'production';
  const parts = [
    `${ADMIN_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isProd) {
    parts.push('Secure');
  }
  appendSetCookie(res, parts.join('; '));
}

function requireDb(req, res, next) {
  if (!isDbConnected()) {
    return res.status(503).json({
      ok: false,
      error: 'Cơ sở dữ liệu MongoDB Atlas chưa kết nối.',
      detail: getLastDbError() || 'Vui lòng cấu hình biến môi trường MONGODB_URI.',
    });
  }
  return next();
}

function requireAdmin(req, res, next) {
  if (!isAdminRequest(req)) {
    return res.status(401).json({
      ok: false,
      error: 'Phiên Quản trị không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.',
    });
  }
  return next();
}

function checkLoginRateLimit(ip) {
  const now = Date.now();
  const key = ip || 'unknown';
  const record = loginAttempts.get(key);
  if (!record || record.resetAt < now) {
    return { allowed: true, remaining: MAX_LOGIN_ATTEMPTS };
  }
  if (record.count >= MAX_LOGIN_ATTEMPTS) {
    return { allowed: false, retryAfterSec: Math.ceil((record.resetAt - now) / 1000) };
  }
  return { allowed: true, remaining: MAX_LOGIN_ATTEMPTS - record.count };
}

function recordFailedLogin(ip) {
  pruneExpiredMap(loginAttempts);
  const now = Date.now();
  const key = ip || 'unknown';
  const record = loginAttempts.get(key);
  if (!record || record.resetAt < now) {
    loginAttempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    record.count += 1;
  }
}

function resetFailedLogin(ip) {
  loginAttempts.delete(ip || 'unknown');
}

// --- Single Active Session (32 bytes random hex, lưu hoàn toàn trong MongoDB) ---

function generateSessionId() {
  return crypto.randomBytes(32).toString('hex');
}

function sanitizeSessionId(raw) {
  const cleaned = String(raw || '').trim();
  if (!cleaned || cleaned.length < 16 || cleaned.length > 128) return '';
  if (!/^[a-zA-Z0-9._-]+$/.test(cleaned)) return '';
  return cleaned;
}

function getSessionIdFromRequest(req) {
  const fromHeader = sanitizeSessionId(req.headers['x-session-id']);
  if (fromHeader) return fromHeader;

  const cookies = parseCookies(req.headers.cookie);
  const fromCookie = sanitizeSessionId(cookies[KEY_SESSION_COOKIE_NAME]);
  if (fromCookie) return fromCookie;

  const fromBody = sanitizeSessionId(req.body && req.body.sessionId);
  if (fromBody) return fromBody;

  const fromQuery = sanitizeSessionId(req.query && req.query.sessionId);
  if (fromQuery) return fromQuery;

  return '';
}

function setKeySessionCookie(res, sessionId) {
  const isProd = process.env.NODE_ENV === 'production';
  const maxAgeSec = Math.floor(KEY_SESSION_TTL_MS / 1000);
  const parts = [
    `${KEY_SESSION_COOKIE_NAME}=${encodeURIComponent(sessionId)}`,
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isProd) {
    parts.push('Secure');
  }
  appendSetCookie(res, parts.join('; '));
}

function clearKeySessionCookie(res) {
  const isProd = process.env.NODE_ENV === 'production';
  const parts = [
    `${KEY_SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isProd) {
    parts.push('Secure');
  }
  appendSetCookie(res, parts.join('; '));
}

function clearKeyProofCookie(res) {
  const isProd = process.env.NODE_ENV === 'production';
  const parts = [
    `${KEY_PROOF_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isProd) {
    parts.push('Secure');
  }
  appendSetCookie(res, parts.join('; '));
}

function checkKeyRateLimit(ip) {
  const now = Date.now();
  const key = ip || 'unknown';
  const record = keyAttempts.get(key);
  if (!record || record.resetAt < now) {
    return { allowed: true, remaining: MAX_KEY_ATTEMPTS };
  }
  if (record.count >= MAX_KEY_ATTEMPTS) {
    return { allowed: false, retryAfterSec: Math.ceil((record.resetAt - now) / 1000) };
  }
  return { allowed: true, remaining: MAX_KEY_ATTEMPTS - record.count };
}

function recordFailedKeyAttempt(ip) {
  pruneExpiredMap(keyAttempts);
  const now = Date.now();
  const key = ip || 'unknown';
  const record = keyAttempts.get(key);
  if (!record || record.resetAt < now) {
    keyAttempts.set(key, { count: 1, resetAt: now + KEY_WINDOW_MS });
  } else {
    record.count += 1;
  }
}

function resetFailedKeyAttempt(ip) {
  keyAttempts.delete(ip || 'unknown');
}

function checkReferralRateLimit(ip) {
  const now = Date.now();
  const key = ip || 'unknown';
  const record = referralAttempts.get(key);
  if (!record || record.resetAt < now) {
    return { allowed: true, remaining: MAX_REFERRAL_ATTEMPTS };
  }
  if (record.count >= MAX_REFERRAL_ATTEMPTS) {
    return { allowed: false, retryAfterSec: Math.ceil((record.resetAt - now) / 1000) };
  }
  return { allowed: true, remaining: MAX_REFERRAL_ATTEMPTS - record.count };
}

function recordFailedReferralAttempt(ip) {
  pruneExpiredMap(referralAttempts);
  const now = Date.now();
  const key = ip || 'unknown';
  const record = referralAttempts.get(key);
  if (!record || record.resetAt < now) {
    referralAttempts.set(key, { count: 1, resetAt: now + REFERRAL_WINDOW_MS });
  } else {
    record.count += 1;
  }
}

function resetFailedReferralAttempt(ip) {
  referralAttempts.delete(ip || 'unknown');
}

function getDeviceIdFromRequest(req) {
  const raw =
    req.headers['x-device-id'] ||
    (req.body && req.body.deviceId) ||
    (req.query && req.query.deviceId) ||
    '';
  const cleaned = String(raw).trim();
  if (!cleaned || cleaned.length > 128) return '';
  return cleaned;
}

/**
 * Xác thực quyền truy cập học viên cho CẢ 2 luồng:
 * - Luồng Key: bắt buộc đối chiếu activeSessionId trong MongoDB (không dùng RAM -> bền khi Render restart).
 *   Nếu sessionId không khớp -> trả 401 SESSION_REPLACED để đá máy cũ.
 * - Luồng Mã giới thiệu (Referral): giữ nguyên cơ chế duyệt thiết bị Devices.status === 'approved'.
 */
async function verifyStudentAccessByValues({ deviceId = '', sessionId = '', touchActivity = false }) {
  let device = null;
  if (deviceId) {
    device = await Device.findOne({ deviceId });
  }

  const isKeyBased = Boolean(
    sessionId || (device && (device.authType === 'key' || Boolean(device.accessKeyCode)))
  );

  if (isKeyBased) {
    let keyDoc = null;
    if (sessionId) {
      keyDoc = await AccessKey.findOne({ activeSessionId: sessionId });
    }
    if (!keyDoc && device && device.accessKeyCode) {
      keyDoc = await AccessKey.findOne({ code: device.accessKeyCode });
    }

    if (!keyDoc) {
      return {
        ok: false,
        authType: 'key',
        status: 'unregistered',
        statusCode: 401,
        errorCode: 'SESSION_REPLACED',
        reason: 'session_replaced',
        message: 'Tài khoản đã được đăng nhập ở thiết bị khác.',
        device: null,
        keyDoc: null,
      };
    }

    if (keyDoc.status === 'revoked') {
      return {
        ok: false,
        authType: 'key',
        status: 'revoked',
        statusCode: 401,
        errorCode: 'SESSION_REPLACED',
        reason: 'key_revoked',
        message: 'Mã Key này đã bị Quản trị viên khóa vĩnh viễn.',
        device: null,
        keyDoc,
      };
    }

    if (
      !keyDoc.activeSessionId ||
      !sessionId ||
      !timingSafeTextEqual(keyDoc.activeSessionId, sessionId)
    ) {
      const reason = !keyDoc.activeSessionId ? 'kicked_by_admin' : 'session_replaced';
      const message =
        reason === 'kicked_by_admin'
          ? 'Phiên đăng nhập đã bị Quản trị viên ngắt. Vui lòng đăng nhập lại.'
          : 'Tài khoản đã được đăng nhập ở thiết bị khác.';
      return {
        ok: false,
        authType: 'key',
        status: 'replaced',
        statusCode: 401,
        errorCode: 'SESSION_REPLACED',
        reason,
        message,
        device: null,
        keyDoc,
      };
    }

    // Phiên sống khớp tuyệt đối với activeSessionId trong MongoDB
    if (!device && keyDoc.boundDeviceId) {
      device = await Device.findOne({ deviceId: keyDoc.boundDeviceId });
    }

    if (touchActivity) {
      const now = new Date();
      AccessKey.updateOne(
        { _id: keyDoc._id },
        { $set: { lastActiveAt: now, lastUsedAt: now } }
      ).catch(() => {});
    }

    return {
      ok: true,
      authType: 'key',
      status: 'approved',
      statusCode: 200,
      errorCode: '',
      device,
      keyDoc,
      sessionId,
    };
  }

  // Luồng Mã giới thiệu (giữ nguyên)
  if (!device) {
    return {
      ok: false,
      authType: 'referral',
      status: 'unregistered',
      statusCode: 403,
      errorCode: 'UNREGISTERED',
      message: 'Thiết bị chưa được xác thực.',
      device: null,
      keyDoc: null,
    };
  }

  if (device.status !== 'approved') {
    return {
      ok: false,
      authType: 'referral',
      status: device.status,
      statusCode: 403,
      errorCode: 'PENDING_APPROVAL',
      message: 'Thiết bị của bạn chưa được Admin phê duyệt.',
      device,
      keyDoc: null,
    };
  }

  return {
    ok: true,
    authType: 'referral',
    status: 'approved',
    statusCode: 200,
    errorCode: '',
    device,
    keyDoc: null,
    sessionId: '',
  };
}

async function verifyStudentAccess(req, options = {}) {
  const deviceId = getDeviceIdFromRequest(req);
  const sessionId = getSessionIdFromRequest(req);
  return verifyStudentAccessByValues({
    deviceId,
    sessionId,
    touchActivity: Boolean(options.touchActivity),
  });
}

async function countOnlineDevices(excludeDeviceId = '') {
  const cutoff = new Date(Date.now() - ONLINE_WINDOW_MS);
  const filter = {
    status: 'approved',
    lastActive: { $gte: cutoff },
  };
  if (excludeDeviceId) {
    filter.deviceId = { $ne: excludeDeviceId };
  }
  return Device.countDocuments(filter);
}

module.exports = {
  ADMIN_COOKIE_NAME,
  KEY_SESSION_COOKIE_NAME,
  KEY_PROOF_COOKIE_NAME,
  ONLINE_WINDOW_MS,
  getAdminPassword,
  timingSafeTextEqual,
  parseCookies,
  appendSetCookie,
  createAdminToken,
  verifyAdminToken,
  isAdminRequest,
  setAdminCookie,
  clearAdminCookie,
  generateSessionId,
  sanitizeSessionId,
  getSessionIdFromRequest,
  setKeySessionCookie,
  clearKeySessionCookie,
  clearKeyProofCookie,
  requireDb,
  requireAdmin,
  checkLoginRateLimit,
  recordFailedLogin,
  resetFailedLogin,
  checkKeyRateLimit,
  recordFailedKeyAttempt,
  resetFailedKeyAttempt,
  checkReferralRateLimit,
  recordFailedReferralAttempt,
  resetFailedReferralAttempt,
  getDeviceIdFromRequest,
  verifyStudentAccessByValues,
  verifyStudentAccess,
  countOnlineDevices,
};
