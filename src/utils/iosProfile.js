const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

let cachedIconBase64 = null;

function getIconBase64() {
  if (cachedIconBase64 !== null) return cachedIconBase64;
  try {
    const iconPath = path.join(__dirname, '..', '..', 'public', 'icons', 'icon-512.png');
    cachedIconBase64 = fs.readFileSync(iconPath).toString('base64');
  } catch {
    cachedIconBase64 = '';
  }
  return cachedIconBase64;
}

function deterministicUuid(seed) {
  const hex = crypto.createHash('sha256').update(String(seed)).digest('hex').toUpperCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function escapeXml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatBase64Blocks(b64) {
  return b64.replace(/(.{76})/g, '$1\n');
}

/**
 * Tạo hồ sơ cấu hình Apple Web Clip (.mobileconfig) chuẩn iOS/iPadOS.
 * Miễn phí 0đ, không cần tài khoản Apple Developer ($99/năm), không hết hạn 7 ngày.
 */
function buildIosWebClipMobileConfig(originUrl) {
  const safeUrl = String(originUrl || '').replace(/\/+$/, '') + '/';
  const hostSlug = safeUrl.replace(/[^a-zA-Z0-9.-]/g, '-');
  const rootUuid = deterministicUuid(`root::${safeUrl}`);
  const clipUuid = deterministicUuid(`clip::${safeUrl}`);
  const iconB64 = getIconBase64();

  const iconSection = iconB64
    ? `      <key>Icon</key>
      <data>
${formatBase64Blocks(iconB64)}
      </data>\n`
    : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>FullScreen</key>
      <true/>
${iconSection}      <key>IgnoreManifestScope</key>
      <false/>
      <key>IsRemovable</key>
      <true/>
      <key>Label</key>
      <string>Portal Học</string>
      <key>PayloadDescription</key>
      <string>Mở nhanh Portal Học Tập toàn màn hình trên iPhone và iPad.</string>
      <key>PayloadDisplayName</key>
      <string>Portal Học Tập (Web Clip)</string>
      <key>PayloadIdentifier</key>
      <string>com.portalhoctap.webclip.${escapeXml(hostSlug)}</string>
      <key>PayloadType</key>
      <string>com.apple.webClip.managed</string>
      <key>PayloadUUID</key>
      <string>${clipUuid}</string>
      <key>PayloadVersion</key>
      <integer>1</integer>
      <key>Precomposed</key>
      <true/>
      <key>URL</key>
      <string>${escapeXml(safeUrl)}</string>
    </dict>
  </array>
  <key>PayloadDescription</key>
  <string>Cài đặt biểu tượng ứng dụng Portal Học Tập lên màn hình chính iPhone/iPad (Miễn phí).</string>
  <key>PayloadDisplayName</key>
  <string>Portal Học Tập</string>
  <key>PayloadIdentifier</key>
  <string>com.portalhoctap.profile.${escapeXml(hostSlug)}</string>
  <key>PayloadOrganization</key>
  <string>Portal Học Tập</string>
  <key>PayloadRemovalDisallowed</key>
  <false/>
  <key>PayloadType</key>
  <string>Configuration</string>
  <key>PayloadUUID</key>
  <string>${rootUuid}</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
</dict>
</plist>
`;
}

module.exports = {
  buildIosWebClipMobileConfig,
};
