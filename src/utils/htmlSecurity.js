const dns = require('node:dns').promises;
const net = require('node:net');

const IFRAME_GUARD_SCRIPT =
  "<script>if (window.self === window.top) window.location.replace('/');</script>";

const MAX_HTML_BYTES = 12 * 1024 * 1024; // 12 MB (chừa khoảng an toàn dưới giới hạn 16MB của MongoDB BSON)

function escapeHtmlAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function isPrivateOrBlockedIp(ip) {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true; // Cloud metadata / link-local
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
  }

  if (net.isIPv6(ip)) {
    const normalized = ip.toLowerCase();
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // ULA
    if (normalized.startsWith('fe80:')) return true; // Link-local
    if (normalized.startsWith('::ffff:')) {
      return isPrivateOrBlockedIp(normalized.slice('::ffff:'.length));
    }
    return false;
  }

  return true;
}

/**
 * Kiểm tra URL tĩnh hợp lệ và chặn địa chỉ nội bộ (SSRF protection).
 */
async function validatePublicHttpUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('URL không hợp lệ. Vui lòng nhập đường dẫn bắt đầu bằng http:// hoặc https://');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Chỉ hỗ trợ đường dẫn http:// hoặc https://');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('Không cho phép liên kết tới địa chỉ nội bộ.');
  }

  if (net.isIP(hostname)) {
    if (isPrivateOrBlockedIp(hostname)) {
      throw new Error('Không cho phép liên kết tới địa chỉ IP nội bộ.');
    }
    return parsed;
  }

  try {
    const records = await dns.lookup(hostname, { all: true });
    if (!records.length || records.some((r) => isPrivateOrBlockedIp(r.address))) {
      throw new Error('Tên miền trỏ tới địa chỉ mạng nội bộ không được phép.');
    }
  } catch (err) {
    if (err.message.includes('không được phép')) throw err;
    throw new Error('Không thể phân giải tên miền của URL đã nhập.');
  }

  return parsed;
}

/**
 * Chèn script chống mở trực tiếp ngoài iframe và thẻ <base> (nếu tải từ URL từ xa).
 */
function injectIframeProtection(rawHtml, baseHref = '') {
  let html = String(rawHtml || '');

  const hasBaseTag = /<base\b[^>]*>/i.test(html);
  const baseTag =
    baseHref && !hasBaseTag
      ? `<base href="${escapeHtmlAttr(baseHref)}">`
      : '';

  const injection = `${IFRAME_GUARD_SCRIPT}${baseTag}`;

  // Tránh chèn trùng lặp nếu HTML đã có sẵn guard script
  const alreadyGuarded = html.includes(
    "if (window.self === window.top) window.location.replace('/');"
  );
  const payloadToInject = alreadyGuarded ? baseTag : injection;

  if (!payloadToInject) {
    return html;
  }

  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (match) => `${match}\n${payloadToInject}\n`);
  }

  if (/<html\b[^>]*>/i.test(html)) {
    return html.replace(
      /<html\b[^>]*>/i,
      (match) => `${match}\n<head>${payloadToInject}</head>\n`
    );
  }

  if (/<!doctype\s+html[^>]*>/i.test(html)) {
    return html.replace(
      /<!doctype\s+html[^>]*>/i,
      (match) => `${match}\n${payloadToInject}\n`
    );
  }

  return `${payloadToInject}\n${html}`;
}

/**
 * Tải mã nguồn HTML từ URL tĩnh bên ngoài (ẩn liên kết gốc khỏi trình duyệt học viên).
 */
async function fetchProtectedHtmlFromUrl(rawUrl) {
  const parsedUrl = await validatePublicHttpUrl(rawUrl);

  let response;
  try {
    response = await fetch(parsedUrl.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(25000),
      headers: {
        'User-Agent': 'PortalHocTap-SecureLoader/1.0',
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
      },
    });
  } catch (err) {
    const detail = (err && err.cause && err.cause.message) || (err && err.message) || 'Lỗi mạng';
    throw new Error(`Không thể tải nội dung từ liên kết gốc (${detail}).`);
  }

  if (!response.ok) {
    throw new Error(`Không thể tải nội dung từ liên kết gốc (HTTP ${response.status}).`);
  }

  const finalUrl = response.url ? new URL(response.url) : parsedUrl;
  if (finalUrl.hostname !== parsedUrl.hostname) {
    await validatePublicHttpUrl(finalUrl.toString());
  }

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (
    contentType &&
    !contentType.includes('text/html') &&
    !contentType.includes('application/xhtml') &&
    !contentType.includes('text/plain')
  ) {
    throw new Error('Liên kết gốc không trả về trang HTML tĩnh hợp lệ.');
  }

  const htmlText = await response.text();
  if (Buffer.byteLength(htmlText, 'utf8') > MAX_HTML_BYTES) {
    throw new Error('Dung lượng trang HTML vượt quá giới hạn cho phép (12MB).');
  }

  // Giữ đường dẫn thư mục gốc để tài nguyên tương đối (CSS/JS/ảnh) trong HTML vẫn tải đúng
  const baseHref = new URL('./', finalUrl.toString()).toString();
  return injectIframeProtection(htmlText, baseHref);
}

module.exports = {
  IFRAME_GUARD_SCRIPT,
  MAX_HTML_BYTES,
  validatePublicHttpUrl,
  injectIframeProtection,
  fetchProtectedHtmlFromUrl,
};
