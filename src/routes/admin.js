const express = require('express');
const mongoose = require('mongoose');
const Settings = require('../models/Settings');
const Device = require('../models/Device');
const AppItem = require('../models/AppItem');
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
  notifyDeviceApproved,
  notifyDeviceRevoked,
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
    const [settings, devices, apps] = await Promise.all([
      getGlobalSettings(),
      Device.find({}).sort({ status: -1, lastActive: -1, createdAt: -1 }).lean(),
      AppItem.find({}).sort({ order: 1, createdAt: 1 }).lean(),
    ]);

    const cutoffMs = Date.now() - ONLINE_WINDOW_MS;
    const formattedDevices = devices.map((d) => {
      const lastActiveMs = d.lastActive ? new Date(d.lastActive).getTime() : 0;
      const isOnline = d.status === 'approved' && lastActiveMs >= cutoffMs;
      return {
        _id: String(d._id),
        deviceId: d.deviceId,
        nickname: d.nickname,
        os: d.os,
        status: d.status,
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
    const approvedCount = formattedDevices.filter((d) => d.status === 'approved').length;
    const onlineCount = await countOnlineDevices();
    const unreadChatCount = chatStore.getTotalUnreadCount();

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
        unreadChatCount,
        totalNotifications: pendingCount + unreadChatCount,
        totalDevices: formattedDevices.length,
      },
      devices: formattedDevices,
      apps: formattedApps,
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
    } else if (status === 'pending') {
      await notifyDeviceRevoked(updated.deviceId, 'pending');
    }

    return res.json({
      ok: true,
      device: {
        _id: String(updated._id),
        deviceId: updated.deviceId,
        nickname: updated.nickname,
        os: updated.os,
        status: updated.status,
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

    await notifyDeviceRevoked(deleted.deviceId, 'deleted');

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

module.exports = router;
