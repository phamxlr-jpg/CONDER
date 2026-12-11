require('dotenv').config();

const dns = require('node:dns');
dns.setDefaultResultOrder('ipv4first');

const http = require('node:http');
const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const compression = require('compression');
const mongoose = require('mongoose');

const { connectDatabase, isDbConnected } = require('./src/config/db');
const { initSocketServer, getIo } = require('./src/realtime/socketServer');
const { chatStore } = require('./src/services/chatStore');
const { buildIosWebClipMobileConfig } = require('./src/utils/iosProfile');
const portalRoutes = require('./src/routes/portal');
const adminRoutes = require('./src/routes/admin');

const app = express();
const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const PUBLIC_DIR = path.join(__dirname, 'public');

// Tin cậy reverse proxy (Render, Nginx, Cloudflare) để xác định req.ip và HTTPS chính xác
app.set('trust proxy', 1);

// Tắt CSP cứng để các file .html học tập mở trong blob: iframe chạy được inline script/style & CDN
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    frameguard: { action: 'sameorigin' },
  })
);

app.use(compression());

// Giới hạn 16MB để hỗ trợ upload nội dung file .html tĩnh trực tiếp vào MongoDB Atlas
app.use(express.json({ limit: '16mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

// Health check cho Render / monitoring
app.get('/health', (req, res) => {
  res.json({
    ok: true,
    dbConnected: isDbConnected(),
    realtimeReady: Boolean(getIo()),
    uptimeSec: Math.floor(process.uptime()),
  });
});

// Tải hồ sơ cấu hình Web Clip cho iPhone/iPad (Cài đặt icon toàn màn hình miễn phí 0đ)
app.get('/ios-app.mobileconfig', (req, res) => {
  const host = req.get('x-forwarded-host') || req.get('host') || `localhost:${PORT}`;
  const proto = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
  const originUrl = `${proto}://${host}`;
  const plistXml = buildIosWebClipMobileConfig(originUrl);

  res.setHeader('Content-Type', 'application/x-apple-aspen-config; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="PortalHocTap.mobileconfig"');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).send(plistXml);
});

// Gắn nhóm API Portal & Admin
app.use('/api', portalRoutes);
app.use('/api', adminRoutes);

// Trả 404 JSON chuẩn cho các đường dẫn API không tồn tại
app.use('/api', (req, res) => {
  res.status(404).json({
    ok: false,
    error: 'Đường dẫn API không tồn tại.',
  });
});

// Phục vụ tài nguyên Frontend tĩnh & PWA
app.use(
  express.static(PUBLIC_DIR, {
    etag: true,
    setHeaders(res, filePath) {
      if (
        filePath.endsWith('.html') ||
        filePath.endsWith('.js') ||
        filePath.endsWith('.css') ||
        filePath.endsWith('.json')
      ) {
        res.setHeader('Cache-Control', 'no-cache');
      } else {
        res.setHeader('Cache-Control', 'public, max-age=86400');
      }
    },
  })
);

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// Xử lý lỗi tập trung
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({
      ok: false,
      error: 'Dung lượng dữ liệu tải lên quá lớn (tối đa 12MB cho tệp HTML).',
    });
  }
  if (err && err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      ok: false,
      error: 'Dữ liệu JSON gửi lên không hợp lệ.',
    });
  }

  console.error('[SERVER] Lỗi không mong muốn:', err);
  if (res.headersSent) {
    return next(err);
  }
  return res.status(500).json({
    ok: false,
    error: 'Đã xảy ra lỗi hệ thống. Vui lòng thử lại sau.',
  });
});

const os = require('node:os');

let httpServer = null;

function getLanUrls(port) {
  const urls = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        urls.push(`http://${net.address}:${port}`);
      }
    }
  }
  return urls;
}

async function startServer() {
  await connectDatabase();

  httpServer = http.createServer(app);
  initSocketServer(httpServer);

  await new Promise((resolve) => {
    httpServer.listen(PORT, '0.0.0.0', () => {
      console.log(`[SERVER] Portal Học Tập (Express + Socket.io) đang chạy tại:`);
      console.log(`         • Máy tính (Local): http://localhost:${PORT}`);
      const lanUrls = getLanUrls(PORT);
      for (const lanUrl of lanUrls) {
        console.log(`         • Điện thoại cùng Wi-Fi (LAN): ${lanUrl}`);
      }
      if (!process.env.ADMIN_PASSWORD) {
        console.warn(
          '[AUTH] Lưu ý: ADMIN_PASSWORD chưa đặt trong biến môi trường, đang dùng mật khẩu mặc định "admin123".'
        );
      }
      resolve();
    });
  });

  return httpServer;
}

async function shutdown(signal) {
  console.log(`[SERVER] Nhận tín hiệu ${signal}, đang dừng an toàn...`);
  chatStore.clearAllTimers();
  const io = getIo();
  if (io) {
    await new Promise((resolve) => io.close(resolve));
  }
  if (httpServer) {
    await new Promise((resolve) => httpServer.close(resolve));
  }
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
  }
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

if (require.main === module) {
  startServer().catch((err) => {
    console.error('[SERVER] Lỗi khởi động nghiêm trọng:', err);
    process.exit(1);
  });
}

module.exports = { app, startServer };
