const express = require('express');
const mongoose = require('mongoose');
const Settings = require('../models/Settings');
const Device = require('../models/Device');
const AppItem = require('../models/AppItem');
const AccessKey = require('../models/AccessKey');
const { getGlobalSettings } = require('../config/db');
const { MAX_HTML_BYTES, validatePublicHttpUrl } = require('../utils/htmlSecurity');
const {
  ONLINE_WINDOW_MS,
  getAdminPassword,
  timingSafeTextEqual,
  createAdminToken,
  setAdminCookie,
  clearAdminCookie,
  requireDb,
  requireAdmin,
  checkLoginRateLimit,
  recordFailedLogin,
  resetFailedLogin,
  countOnlineDevices,
} = require('../middleware/auth');
const { chatStore } = require('../services/chatStore');
const {
  saveAdminPushSubscription,
  removeAdminPushSubscription,
  sendPushToAdmins,
  sendPushToDevice,
} = require('../services/pushService');
const {
  notifyDeviceApproved,
  notifyDeviceRevoked,
  notifySessionReplaced,
} = require('../realtime/socketServer');

const router = express.Router();

const ALLOWED_ICONS = new Set([
  'book',
  'clipboard',
  'network',
  'headphones',
  'keyboard',
  'globe',
]);

function shortDeviceTag(deviceId) {
  if (!deviceId) return '';
  const clean = String(deviceId).replace(/[^A-Z0-9]/gi, '').slice(-4).toUpperCase();
  return clean ? `#DEV-${clean}` : '';
}

function formatKeyForAdmin(doc) {
  const eff = AccessKey.getEffectiveActivationState(doc);
  return {
    _id: String(doc._id),
    code: AccessKey.formatKeyCode(doc.code),
    rawCode: doc.code,
    note: doc.note || '',
    status: doc.status || 'unused',
    activationCount: eff.activationCount,
    maxActivations: eff.maxActivations,
    hasActiveSession: Boolean(doc.activeSessionId),
    boundDeviceId: doc.boundDeviceId || '',
    boundDeviceCode: shortDeviceTag(doc.boundDeviceId),
    boundNickname: doc.boundNickname || '',
    lastOs: eff.lastOs || '',
    lastActiveAt: eff.lastActiveAt || null,
    activatedAt: doc.activatedAt || null,
    lastUsedAt: doc.lastUsedAt || null,
    createdAt: doc.createdAt || null,
  };
}

/**
 * POST /api/admin/login
 * Xác thực mật khẩu quản trị (ADMIN_PASSWORD) và cấp HttpOnly Cookie ký HMAC.
 */
router.post('/admin/login', (req, res) => {
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  const rate = checkLoginRateLimit(clientIp);
  if (!rate.allowed) {
    return res.status(429).json({
      ok: false,
      error: `Bạn đã thử sai quá nhiều lần. Vui lòng thử lại sau ${rate.retryAfterSec} giây.`,
    });
  }

  const password = String((req.body && req.body.password) || '');
  if (!password) {
    return res.status(400).json({
      ok: false,
      error: 'Vui lòng nhập mật khẩu quản trị.',
    });
  }

  if (!timingSafeTextEqual(password, getAdminPassword())) {
    recordFailedLogin(clientIp);
    return res.status(401).json({
      ok: false,
      error: 'Mật khẩu quản trị không chính xác.',
    });
  }

  resetFailedLogin(clientIp);
  const token = createAdminToken();
  setAdminCookie(res, token);

  return res.json({
    ok: true,
    isAdmin: true,
    message: 'Đăng nhập quản trị thành công.',
  });
});

/**
 * POST /api/admin/logout
 */
router.post('/admin/logout', (req, res) => {
  clearAdminCookie(res);
  return res.json({
    ok: true,
    isAdmin: false,
    message: 'Đã đăng xuất khỏi chế độ quản trị.',
  });
});

/**
 * GET /api/admin/overview
 * Trả toàn bộ danh sách thiết bị, cài đặt hệ thống và số liệu online/thông báo cho Drawer Admin.
 */
router.get('/admin/overview', requireAdmin, requireDb, async (req, res, next) => {
  try {
    const [settings, devices, apps, keys] = await Promise.all([
      getGlobalSettings(),
      Device.find({}).sort({ status: -1, lastActive: -1, createdAt: -1 }).lean(),
      AppItem.find({}).sort({ order: 1, createdAt: 1 }).lean(),
      AccessKey.find({}).sort({ createdAt: -1 }).limit(300).lean(),
    ]);

    const keyIdByCode = new Map();
    for (const k of keys) {
      if (k.code) {
        keyIdByCode.set(k.code, String(k._id));
      }
    }

    const cutoffMs = Date.now() - ONLINE_WINDOW_MS;
    const formattedDevices = devices.map((d) => {
      const lastActiveMs = d.lastActive ? new Date(d.lastActive).getTime() : 0;
      const isOnline = d.status === 'approved' && lastActiveMs >= cutoffMs;
      const resolvedAuthType =
        d.authType === 'key' || Boolean(d.accessKeyCode) ? 'key' : 'referral';
      return {
        _id: String(d._id),
        deviceId: d.deviceId,
        nickname: d.nickname,
        os: d.os,
        status: d.status,
        authType: resolvedAuthType,
        accessKeyCode: d.accessKeyCode ? AccessKey.formatKeyCode(d.accessKeyCode) : '',
        accessKeyId: d.accessKeyCode ? keyIdByCode.get(d.accessKeyCode) || '' : '',
        hasKeySession: Boolean(d.keySessionId),
        lastActive: d.lastActive,
        createdAt: d.createdAt,
        isOnline,
      };
    });

    // Sắp xếp: chờ duyệt lên trước -> online -> mới hoạt động
    formattedDevices.sort((a, b) => {
      if (a.status !== b.status) return a.status === 'pending' ? -1 : 1;
      if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
      return new Date(b.lastActive || b.createdAt || 0) - new Date(a.lastActive || a.createdAt || 0);
    });

    const pendingCount = formattedDevices.filter((d) => d.status === 'pending').length;
    const approvedDevices = formattedDevices.filter((d) => d.status === 'approved');
    const approvedCount = approvedDevices.length;
    const keyDevicesCount = approvedDevices.filter((d) => d.authType === 'key').length;
    const keyOnlineCount = approvedDevices.filter((d) => d.authType === 'key' && d.isOnline).length;
    const referralDevicesCount = approvedDevices.filter((d) => d.authType !== 'key').length;
    const referralOnlineCount = approvedDevices.filter(
      (d) => d.authType !== 'key' && d.isOnline
    ).length;

    const onlineCount = await countOnlineDevices();
    const unreadChatCount = chatStore.getTotalUnreadCount();
    const formattedKeys = keys.map(formatKeyForAdmin);
    const activeKeys = formattedKeys.filter((k) => k.status === 'active').length;
    const unusedKeys = formattedKeys.filter((k) => k.status === 'unused').length;
    const lockedKeys = formattedKeys.filter((k) => k.status === 'locked').length;
    const revokedKeys = formattedKeys.filter((k) => k.status === 'revoked').length;
    const activeKeySessionsCount = formattedKeys.filter((k) => k.hasActiveSession).length;

    const formattedApps = apps.map((appDoc) => ({
      _id: String(appDoc._id),
      title: appDoc.title,
      description: appDoc.description || '',
      icon: appDoc.icon || 'book',
      order: appDoc.order || 0,
      sourceType: appDoc.sourceType || 'empty',
      url: appDoc.url || '',
      htmlFileName: appDoc.htmlFileName || '',
      htmlSize: appDoc.htmlContent
        ? Buffer.byteLength(appDoc.htmlContent, 'utf8')
        : 0,
      hasContent:
        (appDoc.sourceType === 'url' && Boolean(appDoc.url)) ||
        (appDoc.sourceType === 'html_file' && Boolean(appDoc.htmlContent)),
    }));

    return res.json({
      ok: true,
      settings: {
        referralCode: settings.referralCode,
        maxOnlineUsers: settings.maxOnlineUsers,
      },
      stats: {
        onlineCount,
        pendingCount,
        approvedCount,
        keyDevicesCount,
        keyOnlineCount,
        referralDevicesCount,
        referralOnlineCount,
        activeKeySessionsCount,
        unreadChatCount,
        totalNotifications: pendingCount + unreadChatCount,
        totalDevices: formattedDevices.length,
        totalKeys: formattedKeys.length,
        activeKeys,
        unusedKeys,
        lockedKeys,
        revokedKeys,
        adminPushCount: Array.isArray(settings.adminPushSubscriptions)
          ? settings.adminPushSubscriptions.length
          : 0,
      },
      devices: formattedDevices,
      apps: formattedApps,
      keys: formattedKeys,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * PATCH /api/admin/devices/:id
 * Cấp phép hoặc thu hồi thiết bị học viên (kích hoạt mở khóa tức thì qua Socket.io).
 */
router.patch('/admin/devices/:id', requireAdmin, requireDb, async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ ok: false, error: 'ID thiết bị không hợp lệ.' });
    }

    const { status, nickname } = req.body || {};
    const update = {};

    if (status !== undefined) {
      if (status !== 'approved' && status !== 'pending') {
        return res.status(400).json({
          ok: false,
          error: "Trạng thái thiết bị chỉ chấp nhận 'pending' hoặc 'approved'.",
        });
      }
      update.status = status;
      // Đặt lại lastActive khi chuyển trạng thái để chỉ tính online khi thiết bị thực sự ping Heartbeat
      update.lastActive = null;
      if (status === 'pending') {
        update.keySessionId = '';
      }
    }

    if (nickname !== undefined) {
      const cleanNick = String(nickname).trim();
      if (!cleanNick || cleanNick.length > 60) {
        return res.status(400).json({
          ok: false,
          error: 'Biệt danh phải từ 1 đến 60 ký tự.',
        });
      }
      update.nickname = cleanNick;
    }

    const updated = await Device.findByIdAndUpdate(id, update, {
      returnDocument: 'after',
      runValidators: true,
    });

    if (!updated) {
      return res.status(404).json({ ok: false, error: 'Không tìm thấy thiết bị.' });
    }

    if (status === 'approved') {
      await notifyDeviceApproved(updated);
      sendPushToDevice(updated.deviceId, {
        title: 'Tài khoản đã được cấp phép!',
        body: `Chào ${updated.nickname}, thiết bị của bạn đã được Admin duyệt. Chạm để vào học ngay.`,
        tag: `approved-${updated.deviceId}`,
        url: '/',
        data: { type: 'device_approved' },
      }).catch(() => {});
    } else if (status === 'pending') {
      if (updated.authType === 'key' || updated.accessKeyCode) {
        await AccessKey.updateMany(
          {
            $or: [
              ...(updated.accessKeyCode ? [{ code: updated.accessKeyCode }] : []),
              { boundDeviceId: updated.deviceId },
            ],
          },
          { $set: { activeSessionId: '' } }
        );
        await notifySessionReplaced(
          updated.deviceId,
          'kicked_by_admin',
          'Phiên đăng nhập đã bị Quản trị viên ngắt. Vui lòng đăng nhập lại.'
        );
      } else {
        await notifyDeviceRevoked(updated.deviceId, 'pending');
      }
    }

    return res.json({
      ok: true,
      device: {
        _id: String(updated._id),
        deviceId: updated.deviceId,
        nickname: updated.nickname,
        os: updated.os,
        status: updated.status,
        authType: updated.authType || (updated.accessKeyCode ? 'key' : 'referral'),
        lastActive: updated.lastActive,
      },
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * DELETE /api/admin/devices/:id
 */
router.delete('/admin/devices/:id', requireAdmin, requireDb, async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ ok: false, error: 'ID thiết bị không hợp lệ.' });
    }

    const deleted = await Device.findByIdAndDelete(id);
    if (!deleted) {
      return res.status(404).json({ ok: false, error: 'Không tìm thấy thiết bị.' });
    }

    if (deleted.authType === 'key' || deleted.accessKeyCode) {
      await AccessKey.updateMany(
        {
          $or: [
            ...(deleted.accessKeyCode ? [{ code: deleted.accessKeyCode }] : []),
            { boundDeviceId: deleted.deviceId },
          ],
        },
        { $set: { activeSessionId: '' } }
      );
      await notifySessionReplaced(
        deleted.deviceId,
        'kicked_by_admin',
        'Thiết bị đã bị Quản trị viên ngắt kết nối. Vui lòng đăng nhập lại.'
      );
    } else {
      await notifyDeviceRevoked(deleted.deviceId, 'deleted');
    }

    return res.json({ ok: true, message: 'Đã xóa thiết bị thành công.' });
  } catch (err) {
    return next(err);
  }
});

/**
 * PUT /api/admin/settings
 * Cập nhật mã giới thiệu (referralCode) và giới hạn số người online đồng thời (maxOnlineUsers).
 */
router.put('/admin/settings', requireAdmin, requireDb, async (req, res, next) => {
  try {
    const { referralCode, maxOnlineUsers } = req.body || {};
    const cleanCode = String(referralCode || '').trim();
    const parsedMax = Number.parseInt(String(maxOnlineUsers), 10);

    if (!cleanCode || cleanCode.length > 64) {
      return res.status(400).json({
        ok: false,
        error: 'Mã giới thiệu không được để trống (tối đa 64 ký tự).',
      });
    }

    if (!Number.isFinite(parsedMax) || parsedMax < 1 || parsedMax > 100000) {
      return res.status(400).json({
        ok: false,
        error: 'Giới hạn người online phải là số nguyên từ 1 đến 100.000.',
      });
    }

    const settings = await Settings.findOneAndUpdate(
      { key: 'global' },
      {
        $set: {
          referralCode: cleanCode,
          maxOnlineUsers: parsedMax,
        },
      },
      { upsert: true, returnDocument: 'after', runValidators: true }
    );

    return res.json({
      ok: true,
      settings: {
        referralCode: settings.referralCode,
        maxOnlineUsers: settings.maxOnlineUsers,
      },
      message: 'Đã lưu cài đặt hệ thống.',
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * PUT /api/admin/apps/:id
 * Sửa tên, mô tả, dán URL tĩnh hoặc lưu trực tiếp nội dung file .html vào htmlContent trong MongoDB.
 */
router.put('/admin/apps/:id', requireAdmin, requireDb, async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ ok: false, error: 'ID môn học không hợp lệ.' });
    }

    const existing = await AppItem.findById(id);
    if (!existing) {
      return res.status(404).json({ ok: false, error: 'Không tìm thấy thẻ môn học.' });
    }

    const { title, description, icon, sourceType, url, htmlContent, htmlFileName } =
      req.body || {};

    const cleanTitle = String(title ?? existing.title).trim();
    const cleanDescription = String(description ?? existing.description ?? '').trim();

    if (!cleanTitle || cleanTitle.length > 100) {
      return res.status(400).json({
        ok: false,
        error: 'Tên môn học không được để trống (tối đa 100 ký tự).',
      });
    }

    if (cleanDescription.length > 200) {
      return res.status(400).json({
        ok: false,
        error: 'Mô tả tối đa 200 ký tự.',
      });
    }

    const nextSourceType = sourceType || existing.sourceType || 'empty';
    if (!['url', 'html_file', 'empty'].includes(nextSourceType)) {
      return res.status(400).json({
        ok: false,
        error: "Loại nguồn chỉ hỗ trợ 'url', 'html_file' hoặc 'empty'.",
      });
    }

    existing.title = cleanTitle;
    existing.description = cleanDescription;

    if (icon && ALLOWED_ICONS.has(icon)) {
      existing.icon = icon;
    }

    if (nextSourceType === 'empty') {
      existing.sourceType = 'empty';
      existing.url = '';
      existing.htmlContent = '';
      existing.htmlFileName = '';
    } else if (nextSourceType === 'url') {
      const cleanUrl = String(url || '').trim();
      if (!cleanUrl) {
        return res.status(400).json({
          ok: false,
          error: 'Vui lòng nhập đường dẫn URL tĩnh hợp lệ.',
        });
      }

      try {
        await validatePublicHttpUrl(cleanUrl);
      } catch (urlErr) {
        return res.status(400).json({
          ok: false,
          error: urlErr.message,
        });
      }

      existing.sourceType = 'url';
      existing.url = cleanUrl;
      existing.htmlContent = '';
      existing.htmlFileName = '';
    } else if (nextSourceType === 'html_file') {
      const incomingHtml =
        typeof htmlContent === 'string' && htmlContent.length > 0
          ? htmlContent
          : existing.htmlContent;

      if (!incomingHtml || !incomingHtml.trim()) {
        return res.status(400).json({
          ok: false,
          error: 'Vui lòng chọn tải lên một tệp .html tĩnh.',
        });
      }

      const byteSize = Buffer.byteLength(incomingHtml, 'utf8');
      if (byteSize > MAX_HTML_BYTES) {
        return res.status(413).json({
          ok: false,
          error: 'Tệp HTML vượt quá dung lượng tối đa 12MB cho MongoDB.',
        });
      }

      existing.sourceType = 'html_file';
      existing.htmlContent = incomingHtml;
      existing.htmlFileName =
        String(htmlFileName || existing.htmlFileName || 'index.html').trim().slice(0, 255);
      existing.url = '';
    }

    await existing.save();

    return res.json({
      ok: true,
      app: {
        _id: String(existing._id),
        title: existing.title,
        description: existing.description,
        icon: existing.icon,
        order: existing.order,
        sourceType: existing.sourceType,
        url: existing.url,
        htmlFileName: existing.htmlFileName,
        htmlSize: existing.htmlContent
          ? Buffer.byteLength(existing.htmlContent, 'utf8')
          : 0,
        hasContent:
          (existing.sourceType === 'url' && Boolean(existing.url)) ||
          (existing.sourceType === 'html_file' && Boolean(existing.htmlContent)),
      },
      message: 'Đã cập nhật thẻ môn học thành công.',
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/admin/apps
 * Cho phép Admin thêm mới thẻ môn học nếu cần mở rộng thêm ngoài 5 thẻ mặc định.
 */
router.post('/admin/apps', requireAdmin, requireDb, async (req, res, next) => {
  try {
    const { title, description, icon } = req.body || {};
    const cleanTitle = String(title || '').trim();
    const cleanDescription = String(description || '').trim();

    if (!cleanTitle || cleanTitle.length > 100) {
      return res.status(400).json({
        ok: false,
        error: 'Tên môn học không được để trống (tối đa 100 ký tự).',
      });
    }

    const lastApp = await AppItem.findOne({}).sort({ order: -1 }).lean();
    const nextOrder = lastApp ? (lastApp.order || 0) + 1 : 1;

    const created = await AppItem.create({
      title: cleanTitle,
      description: cleanDescription.slice(0, 200),
      icon: ALLOWED_ICONS.has(icon) ? icon : 'globe',
      order: nextOrder,
      sourceType: 'empty',
      url: '',
      htmlContent: '',
      htmlFileName: '',
    });

    return res.status(201).json({
      ok: true,
      app: {
        _id: String(created._id),
        title: created.title,
        description: created.description,
        icon: created.icon,
        order: created.order,
        sourceType: created.sourceType,
        url: '',
        htmlFileName: '',
        htmlSize: 0,
        hasContent: false,
      },
      message: 'Đã thêm thẻ môn học mới.',
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * DELETE /api/admin/apps/:id
 */
router.delete('/admin/apps/:id', requireAdmin, requireDb, async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ ok: false, error: 'ID môn học không hợp lệ.' });
    }

    const deleted = await AppItem.findByIdAndDelete(id);
    if (!deleted) {
      return res.status(404).json({ ok: false, error: 'Không tìm thấy thẻ môn học.' });
    }

    return res.json({ ok: true, message: 'Đã xóa thẻ môn học.' });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/admin/push/subscribe
 * Lưu đăng ký Web Push cho thiết bị Admin để nhận thông báo nổi trên điện thoại/máy tính ngay cả khi đóng app.
 */
router.post('/admin/push/subscribe', requireAdmin, requireDb, async (req, res, next) => {
  try {
    const { subscription, deviceLabel } = req.body || {};
    const totalSubscriptions = await saveAdminPushSubscription(
      subscription,
      deviceLabel || req.headers['user-agent'] || ''
    );
    return res.json({
      ok: true,
      totalSubscriptions,
      message: 'Đã bật thông báo đẩy trên thiết bị Admin này.',
    });
  } catch (err) {
    return res.status(400).json({
      ok: false,
      error: err.message || 'Không thể đăng ký thông báo đẩy.',
    });
  }
});

/**
 * POST /api/admin/push/unsubscribe
 */
router.post('/admin/push/unsubscribe', requireAdmin, requireDb, async (req, res, next) => {
  try {
    const endpoint = String((req.body && req.body.endpoint) || '').trim();
    const totalSubscriptions = await removeAdminPushSubscription(endpoint);
    return res.json({
      ok: true,
      totalSubscriptions,
      message: 'Đã tắt thông báo đẩy trên thiết bị này.',
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/admin/push/test
 * Gửi ngay một thông báo thử nghiệm tới các thiết bị Admin đã bật thông báo.
 */
router.post('/admin/push/test', requireAdmin, requireDb, async (req, res, next) => {
  try {
    const result = await sendPushToAdmins({
      title: 'Thông báo thử — Portal Học Tập',
      body: 'Kết nối Web Push thành công! Bạn sẽ nhận tin nổi ngay khi có yêu cầu cấp quyền hoặc chat hỗ trợ mới.',
      tag: 'portal-push-test',
      url: '/?adminTab=requests',
      data: { type: 'test', adminTab: 'requests', forceShow: true },
    });

    if (result.total === 0) {
      return res.status(400).json({
        ok: false,
        error: 'Chưa có thiết bị Admin nào đăng ký thông báo đẩy. Hãy bấm "Bật thông báo nổi" trước.',
      });
    }

    if (result.sent === 0) {
      return res.status(502).json({
        ok: false,
        error: `Gửi thông báo thất bại (${result.lastError || 'Endpoint hết hạn'}). Vui lòng tắt rồi bật lại thông báo.`,
      });
    }

    return res.json({
      ok: true,
      result,
      message: `Đã gửi thông báo đẩy thành công tới ${result.sent} thiết bị Admin!`,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/admin/keys
 * Lấy danh sách Key cấp tài khoản (tối ưu ngắn gọn, khóa 1 thiết bị).
 */
router.get('/admin/keys', requireAdmin, requireDb, async (req, res, next) => {
  try {
    const keys = await AccessKey.find({}).sort({ createdAt: -1 }).limit(300).lean();
    return res.json({
      ok: true,
      keys: keys.map(formatKeyForAdmin),
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/admin/keys/generate
 * Admin nhập số lượng (1–50) và tùy chọn mã số/ghi chú -> xuất danh sách Key ngắn 8 ký tự (XXXX-XXXX).
 */
router.post('/admin/keys/generate', requireAdmin, requireDb, async (req, res, next) => {
  try {
    const rawCount = Number.parseInt(String((req.body && req.body.count) ?? '1'), 10);
    const cleanNote = String((req.body && req.body.note) || '').trim().slice(0, 80);

    if (!Number.isFinite(rawCount) || rawCount < 1 || rawCount > 50) {
      return res.status(400).json({
        ok: false,
        error: 'Số lượng Key cần xuất phải là số nguyên từ 1 đến 50.',
      });
    }

    const createdDocs = [];
    for (let i = 0; i < rawCount; i += 1) {
      let saved = null;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const candidate = AccessKey.generateShortKeyCode();
        try {
          saved = await AccessKey.create({
            code: candidate,
            note: cleanNote,
            status: 'unused',
            activeSessionId: '',
            activationCount: 0,
            maxActivations: AccessKey.DEFAULT_MAX_ACTIVATIONS,
          });
          break;
        } catch (dupErr) {
          if (dupErr && dupErr.code === 11000) continue;
          throw dupErr;
        }
      }
      if (!saved) {
        throw new Error('Không thể tạo Key duy nhất. Vui lòng thử lại.');
      }
      createdDocs.push(saved);
    }

    return res.status(201).json({
      ok: true,
      keys: createdDocs.map(formatKeyForAdmin),
      message: `Đã xuất ${createdDocs.length} Key mới (tối đa ${AccessKey.DEFAULT_MAX_ACTIVATIONS} lượt kích hoạt/Key).`,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * PATCH /api/admin/keys/:id/reset-activations
 * Đưa activationCount về 0 và mở lại Key bị locked (hoặc revoked) về active/unused để hỗ trợ khách đổi máy.
 */
router.patch(
  '/admin/keys/:id/reset-activations',
  requireAdmin,
  requireDb,
  async (req, res, next) => {
    try {
      const { id } = req.params;
      if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({ ok: false, error: 'ID Key không hợp lệ.' });
      }

      const existing = await AccessKey.findById(id);
      if (!existing) {
        return res.status(404).json({ ok: false, error: 'Không tìm thấy Key.' });
      }

      const eff = AccessKey.getEffectiveActivationState(existing);
      existing.activationCount = 0;
      existing.maxActivations = eff.maxActivations;

      if (existing.status === 'locked') {
        existing.status = existing.activeSessionId ? 'active' : 'unused';
      } else if (existing.status === 'revoked') {
        existing.status = 'unused';
        existing.activeSessionId = '';
      }

      await existing.save();

      return res.json({
        ok: true,
        key: formatKeyForAdmin(existing),
        message: 'Đã Reset lượt kích hoạt về 0. Key sẵn sàng dùng lại cho thiết bị mới.',
      });
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * PATCH /api/admin/keys/:id/kick-session
 * Xóa activeSessionId để buộc máy đang mở phải đăng nhập lại ngay lập tức (401 SESSION_REPLACED).
 */
router.patch(
  '/admin/keys/:id/kick-session',
  requireAdmin,
  requireDb,
  async (req, res, next) => {
    try {
      const { id } = req.params;
      if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({ ok: false, error: 'ID Key không hợp lệ.' });
      }

      const existing = await AccessKey.findById(id);
      if (!existing) {
        return res.status(404).json({ ok: false, error: 'Không tìm thấy Key.' });
      }

      const oldDeviceId = existing.boundDeviceId;
      existing.activeSessionId = '';
      await existing.save();

      if (oldDeviceId) {
        await Device.updateMany(
          { $or: [{ deviceId: oldDeviceId }, { accessKeyCode: existing.code }] },
          { $set: { keySessionId: '' } }
        );
        await notifySessionReplaced(
          oldDeviceId,
          'kicked_by_admin',
          'Phiên đăng nhập đã bị Quản trị viên ngắt. Vui lòng đăng nhập lại.'
        );
      }

      return res.json({
        ok: true,
        key: formatKeyForAdmin(existing),
        message: 'Đã đá phiên đăng nhập hiện tại. Máy đang mở sẽ phải nhập lại Key.',
      });
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * PATCH /api/admin/keys/:id/revoke
 * Khóa vĩnh viễn Key (status: 'revoked'), xóa activeSessionId và đá máy đang mở ngay lập tức.
 */
router.patch(
  '/admin/keys/:id/revoke',
  requireAdmin,
  requireDb,
  async (req, res, next) => {
    try {
      const { id } = req.params;
      if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({ ok: false, error: 'ID Key không hợp lệ.' });
      }

      const existing = await AccessKey.findById(id);
      if (!existing) {
        return res.status(404).json({ ok: false, error: 'Không tìm thấy Key.' });
      }

      const oldDeviceId = existing.boundDeviceId;
      existing.status = 'revoked';
      existing.activeSessionId = '';
      await existing.save();

      await Device.deleteMany({ accessKeyCode: existing.code });
      if (oldDeviceId) {
        await notifySessionReplaced(
          oldDeviceId,
          'key_revoked',
          'Mã Key này đã bị Quản trị viên khóa vĩnh viễn.'
        );
      }

      return res.json({
        ok: true,
        key: formatKeyForAdmin(existing),
        message: 'Đã khóa vĩnh viễn mã Key và ngắt toàn bộ phiên đang hoạt động.',
      });
    } catch (err) {
      return next(err);
    }
  }
);

/**
 * PATCH /api/admin/keys/:id/unbind
 * Tương thích ngược: Reset lượt về 0 + đá phiên hiện tại về trạng thái unused.
 */
router.patch('/admin/keys/:id/unbind', requireAdmin, requireDb, async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ ok: false, error: 'ID Key không hợp lệ.' });
    }

    const existing = await AccessKey.findById(id);
    if (!existing) {
      return res.status(404).json({ ok: false, error: 'Không tìm thấy Key.' });
    }

    const oldDeviceId = existing.boundDeviceId;
    existing.status = 'unused';
    existing.activeSessionId = '';
    existing.activationCount = 0;
    existing.boundDeviceId = '';
    existing.boundFingerprint = '';
    existing.boundProofNonce = '';
    existing.boundNickname = '';
    existing.lastOs = '';
    existing.lastActiveAt = null;
    existing.activatedAt = null;
    existing.lastUsedAt = null;
    await existing.save();

    await Device.deleteMany({ accessKeyCode: existing.code });
    if (oldDeviceId) {
      await notifySessionReplaced(
        oldDeviceId,
        'kicked_by_admin',
        'Phiên đăng nhập đã được Quản trị viên đặt lại.'
      );
    }

    return res.json({
      ok: true,
      key: formatKeyForAdmin(existing),
      message: 'Đã reset hoàn toàn Key về trạng thái chưa dùng.',
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * DELETE /api/admin/keys/:id
 * Xóa Key khỏi danh sách và đá phiên đang hoạt động (nếu có).
 */
router.delete('/admin/keys/:id', requireAdmin, requireDb, async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ ok: false, error: 'ID Key không hợp lệ.' });
    }

    const deleted = await AccessKey.findByIdAndDelete(id);
    if (!deleted) {
      return res.status(404).json({ ok: false, error: 'Không tìm thấy Key.' });
    }

    await Device.deleteMany({ accessKeyCode: deleted.code });
    if (deleted.boundDeviceId) {
      await notifySessionReplaced(
        deleted.boundDeviceId,
        'key_revoked',
        'Mã Key này đã bị Quản trị viên xóa khỏi hệ thống.'
      );
    }

    return res.json({
      ok: true,
      message: 'Đã xóa Key thành công.',
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
