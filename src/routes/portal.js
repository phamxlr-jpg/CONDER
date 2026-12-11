const crypto = require('node:crypto');
const express = require('express');
const mongoose = require('mongoose');
const Device = require('../models/Device');
const AppItem = require('../models/AppItem');
const AccessKey = require('../models/AccessKey');
const { getGlobalSettings } = require('../config/db');
const { normalizeOs } = require('../utils/osDetect');
const {
  injectIframeProtection,
  fetchProtectedHtmlFromUrl,
} = require('../utils/htmlSecurity');
const {
  ONLINE_WINDOW_MS,
  timingSafeTextEqual,
  isAdminRequest,
  createKeyProofToken,
  getKeyProofFromRequest,
  setKeyProofCookie,
  clearKeyProofCookie,
  checkKeyRateLimit,
  recordFailedKeyAttempt,
  resetFailedKeyAttempt,
  requireDb,
  getDeviceIdFromRequest,
  countOnlineDevices,
} = require('../middleware/auth');
const { chatStore } = require('../services/chatStore');
const {
  getVapidPublicKey,
  saveDevicePushSubscription,
  sendPushToAdmins,
} = require('../services/pushService');
const {
  notifyNewPendingRequest,
  notifyDeviceApproved,
  notifyDeviceRevoked,
} = require('../realtime/socketServer');

const router = express.Router();

function formatAppForClient(appDoc, isAdmin) {
  const hasContent =
    (appDoc.sourceType === 'url' && Boolean(appDoc.url)) ||
    (appDoc.sourceType === 'html_file' && Boolean(appDoc.htmlContent));

  const base = {
    _id: String(appDoc._id),
    title: appDoc.title,
    description: appDoc.description || '',
    icon: appDoc.icon || 'book',
    order: appDoc.order || 0,
    sourceType: appDoc.sourceType || 'empty',
    hasContent,
  };

  if (isAdmin) {
    base.url = appDoc.url || '';
    base.htmlFileName = appDoc.htmlFileName || '';
    base.htmlSize = appDoc.htmlContent
      ? Buffer.byteLength(appDoc.htmlContent, 'utf8')
      : 0;
  }

  return base;
}

async function evaluateDeviceOnlineAccess(device, maxOnlineUsers) {
  const now = new Date();
  const cutoff = new Date(now.getTime() - ONLINE_WINDOW_MS);
  const alreadyOnline =
    device.lastActive && new Date(device.lastActive).getTime() >= cutoff.getTime();

  if (alreadyOnline) {
    device.lastActive = now;
    await device.save();
    const onlineCount = await countOnlineDevices();
    return { overCapacity: false, onlineCount };
  }

  const othersOnline = await countOnlineDevices(device.deviceId);
  if (othersOnline >= maxOnlineUsers) {
    return { overCapacity: true, onlineCount: othersOnline };
  }

  device.lastActive = now;
  await device.save();
  const onlineCount = await countOnlineDevices();
  return { overCapacity: false, onlineCount };
}

/**
 * GET /api/portal/bootstrap
 * Trả trạng thái hiện tại của người dùng/Admin, số người online và danh sách môn học (nếu đã duyệt hoặc là Admin).
 */
router.get('/portal/bootstrap', requireDb, async (req, res, next) => {
  try {
    const isAdmin = isAdminRequest(req);
    const deviceId = getDeviceIdFromRequest(req);
    const settings = await getGlobalSettings();

    let device = null;
    if (deviceId) {
      device = await Device.findOne({ deviceId });
    }

    let overCapacity = false;
    let onlineCount = 0;

    if (device && device.status === 'approved') {
      if (isAdmin) {
        device.lastActive = new Date();
        await device.save();
        onlineCount = await countOnlineDevices();
      } else {
        const result = await evaluateDeviceOnlineAccess(device, settings.maxOnlineUsers);
        overCapacity = result.overCapacity;
        onlineCount = result.onlineCount;
      }
    } else {
      onlineCount = await countOnlineDevices();
    }

    const canAccessPortal =
      isAdmin || (Boolean(device) && device.status === 'approved' && !overCapacity);

    let apps = [];
    if (canAccessPortal) {
      // Admin không cần tải toàn bộ chuỗi htmlContent ở danh sách, chỉ cần kiểm tra tồn tại & dung lượng
      const docs = await AppItem.find({}).sort({ order: 1, createdAt: 1 }).lean();
      apps = docs.map((doc) => formatAppForClient(doc, isAdmin));
    }

    const payload = {
      ok: true,
      isAdmin,
      overCapacity,
      onlineCount,
      maxOnlineUsers: settings.maxOnlineUsers,
      device: device
        ? {
            deviceId: device.deviceId,
            nickname: device.nickname,
            os: device.os,
            status: device.status,
            lastActive: device.lastActive,
          }
        : null,
      apps,
    };

    if (isAdmin) {
      const pendingCount = await Device.countDocuments({ status: 'pending' });
      const unreadChatCount = chatStore.getTotalUnreadCount();
      payload.pendingCount = pendingCount;
      payload.unreadChatCount = unreadChatCount;
      payload.totalNotifications = pendingCount + unreadChatCount;
    }

    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/devices/register
 * Kiểm tra mã giới thiệu, lưu thiết bị với trạng thái 'pending' lên MongoDB Atlas.
 */
router.post('/devices/register', requireDb, async (req, res, next) => {
  try {
    const { referralCode, nickname, deviceId, os } = req.body || {};

    const cleanReferral = String(referralCode || '').trim();
    const cleanNickname = String(nickname || '').trim();
    const cleanDeviceId = String(deviceId || getDeviceIdFromRequest(req) || '').trim();

    if (!cleanReferral) {
      return res.status(400).json({
        ok: false,
        error: 'Vui lòng nhập Mã giới thiệu.',
      });
    }

    if (!cleanNickname || cleanNickname.length < 2) {
      return res.status(400).json({
        ok: false,
        error: 'Vui lòng nhập Biệt danh (tối thiểu 2 ký tự).',
      });
    }

    if (cleanNickname.length > 60) {
      return res.status(400).json({
        ok: false,
        error: 'Biệt danh tối đa 60 ký tự.',
      });
    }

    if (!cleanDeviceId || cleanDeviceId.length > 128) {
      return res.status(400).json({
        ok: false,
        error: 'Không xác định được mã thiết bị hợp lệ.',
      });
    }

    const settings = await getGlobalSettings();
    if (!timingSafeTextEqual(cleanReferral, settings.referralCode)) {
      return res.status(403).json({
        ok: false,
        error: 'Mã giới thiệu không chính xác. Vui lòng kiểm tra lại.',
      });
    }

    const normalizedOs = normalizeOs(os, req.headers['user-agent']);
    const existing = await Device.findOne({ deviceId: cleanDeviceId });

    let savedDevice;
    if (existing) {
      existing.nickname = cleanNickname;
      existing.os = normalizedOs;
      // Giữ nguyên 'approved' nếu đã được duyệt từ trước; nếu chưa thì để 'pending'
      if (existing.status === 'approved') {
        existing.lastActive = new Date();
      } else {
        existing.status = 'pending';
        existing.lastActive = null;
      }
      savedDevice = await existing.save();
    } else {
      savedDevice = await Device.create({
        deviceId: cleanDeviceId,
        nickname: cleanNickname,
        os: normalizedOs,
        status: 'pending',
        lastActive: null,
      });
    }

    // Báo Realtime qua Socket.io + Web Push tới điện thoại/máy tính Admin ngay lập tức
    if (savedDevice.status === 'pending') {
      await notifyNewPendingRequest(savedDevice);
      sendPushToAdmins({
        title: 'Yêu cầu cấp quyền mới',
        body: `${savedDevice.nickname} (${savedDevice.os}) vừa gửi yêu cầu truy cập Portal.`,
        tag: `pending-${savedDevice.deviceId}`,
        url: '/?adminTab=requests',
        data: {
          type: 'pending_request',
          adminTab: 'requests',
          deviceId: savedDevice.deviceId,
        },
      }).catch(() => {});
    }

    return res.status(existing ? 200 : 201).json({
      ok: true,
      device: {
        deviceId: savedDevice.deviceId,
        nickname: savedDevice.nickname,
        os: savedDevice.os,
        status: savedDevice.status,
        lastActive: savedDevice.lastActive,
      },
      message:
        savedDevice.status === 'approved'
          ? 'Thiết bị của bạn đã được duyệt.'
          : 'Yêu cầu đã được gửi thành công. Vui lòng chờ Admin duyệt trong khoảng 10–30 phút.',
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/devices/heartbeat
 * Ping mỗi 20 giây để cập nhật lastActive và đếm số người online đồng thời.
 */
router.post('/devices/heartbeat', requireDb, async (req, res, next) => {
  try {
    const isAdmin = isAdminRequest(req);
    const deviceId = getDeviceIdFromRequest(req);
    const settings = await getGlobalSettings();

    let status = 'unregistered';
    let overCapacity = false;
    let onlineCount = 0;

    if (deviceId) {
      const device = await Device.findOne({ deviceId });
      if (device) {
        status = device.status;
        if (device.status === 'approved') {
          if (isAdmin) {
            device.lastActive = new Date();
            await device.save();
            onlineCount = await countOnlineDevices();
          } else {
            const access = await evaluateDeviceOnlineAccess(
              device,
              settings.maxOnlineUsers
            );
            overCapacity = access.overCapacity;
            onlineCount = access.onlineCount;
          }
        } else {
          onlineCount = await countOnlineDevices();
        }
      } else {
        onlineCount = await countOnlineDevices();
      }
    } else {
      onlineCount = await countOnlineDevices();
    }

    const response = {
      ok: true,
      isAdmin,
      status,
      overCapacity,
      onlineCount,
      maxOnlineUsers: settings.maxOnlineUsers,
    };

    if (isAdmin) {
      const pendingCount = await Device.countDocuments({ status: 'pending' });
      const unreadChatCount = chatStore.getTotalUnreadCount();
      response.pendingCount = pendingCount;
      response.unreadChatCount = unreadChatCount;
      response.totalNotifications = pendingCount + unreadChatCount;
    }

    return res.json(response);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/devices/switch
 * Hủy gắn thiết bị hiện tại để học viên chuyển sang đăng ký trên thiết bị mới.
 * Lưu ý: KHÔNG gỡ khóa AccessKey trong DB để chống chia sẻ key sang máy khác (chỉ Admin mới gỡ khóa được).
 */
router.post('/devices/switch', requireDb, async (req, res, next) => {
  try {
    const deviceId = getDeviceIdFromRequest(req);
    clearKeyProofCookie(res);
    if (deviceId) {
      await Device.deleteOne({ deviceId });
      await notifyDeviceRevoked(deviceId, 'switched');
    }
    return res.json({
      ok: true,
      message: 'Đã ngắt liên kết thiết bị hiện tại. Bạn có thể đăng ký trên thiết bị mới.',
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/keys/activate
 * Kích hoạt/đăng nhập bằng Key ngắn khóa cứng 1 thiết bị duy nhất (ghi nhận máy đầu tiên, chặn tuyệt đối mọi máy khác).
 */
router.post('/keys/activate', requireDb, async (req, res, next) => {
  try {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const rate = checkKeyRateLimit(clientIp);
    if (!rate.allowed) {
      return res.status(429).json({
        ok: false,
        error: `Bạn nhập sai Key quá nhiều lần. Vui lòng thử lại sau ${rate.retryAfterSec} giây.`,
      });
    }

    const { keyCode, nickname, deviceId, deviceFingerprint, os } = req.body || {};
    const normalizedCode = AccessKey.normalizeKeyCode(keyCode);
    const cleanNickname = String(nickname || '').trim();
    const cleanDeviceId = String(deviceId || getDeviceIdFromRequest(req) || '').trim();
    const cleanFingerprint = String(deviceFingerprint || '').trim().slice(0, 128);

    if (!normalizedCode || normalizedCode.length < 6 || normalizedCode.length > 24) {
      return res.status(400).json({
        ok: false,
        error: 'Vui lòng nhập mã Key hợp lệ (ví dụ: K7M9-P4X2).',
      });
    }

    if (!cleanDeviceId || cleanDeviceId.length > 128) {
      return res.status(400).json({
        ok: false,
        error: 'Không xác định được mã nhận diện thiết bị.',
      });
    }

    const keyDoc = await AccessKey.findOne({ code: normalizedCode });
    if (!keyDoc) {
      recordFailedKeyAttempt(clientIp);
      return res.status(404).json({
        ok: false,
        error: 'Mã Key không tồn tại hoặc đã bị thu hồi.',
      });
    }

    const normalizedOs = normalizeOs(os, req.headers['user-agent']);
    const now = new Date();

    // Trường hợp 1: Key CHƯA DÙNG -> Khóa nguyên tử (atomic) vĩnh viễn vào thiết bị đầu tiên này
    if (keyDoc.status === 'unused') {
      if (!cleanNickname || cleanNickname.length < 2) {
        return res.status(400).json({
          ok: false,
          error: 'Vui lòng nhập Biệt danh (tối thiểu 2 ký tự) cho lần kích hoạt đầu tiên.',
        });
      }
      if (cleanNickname.length > 60) {
        return res.status(400).json({
          ok: false,
          error: 'Biệt danh tối đa 60 ký tự.',
        });
      }

      const proofNonce = crypto.randomBytes(16).toString('hex');
      const locked = await AccessKey.findOneAndUpdate(
        { _id: keyDoc._id, status: 'unused', boundDeviceId: '' },
        {
          $set: {
            status: 'active',
            boundDeviceId: cleanDeviceId,
            boundFingerprint: cleanFingerprint,
            boundProofNonce: proofNonce,
            boundNickname: cleanNickname,
            activatedAt: now,
            lastUsedAt: now,
          },
        },
        { returnDocument: 'after' }
      );

      if (!locked) {
        recordFailedKeyAttempt(clientIp);
        return res.status(403).json({
          ok: false,
          error: 'Key này vừa được kích hoạt trên một thiết bị khác.',
        });
      }

      resetFailedKeyAttempt(clientIp);

      // Cấp phép trực tiếp cho thiết bị trong collection Devices
      const savedDevice = await Device.findOneAndUpdate(
        { deviceId: cleanDeviceId },
        {
          $set: {
            deviceId: cleanDeviceId,
            nickname: cleanNickname,
            os: normalizedOs,
            status: 'approved',
            accessKeyCode: locked.code,
            deviceFingerprint: cleanFingerprint,
            lastActive: now,
          },
        },
        { upsert: true, returnDocument: 'after', runValidators: true }
      );

      // Cấp cookie HttpOnly ký HMAC gắn cứng chứng thư thiết bị đầu tiên
      const proofToken = createKeyProofToken({
        code: locked.code,
        deviceId: cleanDeviceId,
        nonce: proofNonce,
      });
      setKeyProofCookie(res, proofToken);

      await notifyDeviceApproved(savedDevice);

      return res.status(200).json({
        ok: true,
        mode: 'activated',
        key: {
          code: AccessKey.formatKeyCode(locked.code),
        },
        device: {
          deviceId: savedDevice.deviceId,
          nickname: savedDevice.nickname,
          os: savedDevice.os,
          status: savedDevice.status,
          lastActive: savedDevice.lastActive,
        },
        message: 'Kích hoạt Key thành công! Key đã được khóa riêng cho thiết bị này.',
      });
    }

    // Trường hợp 2: Key ĐÃ KÍCH HOẠT -> Chỉ cho phép đúng thiết bị đầu tiên đã đăng ký
    const cookieProof = getKeyProofFromRequest(req);
    const hasValidCookieProof = Boolean(
      cookieProof &&
        cookieProof.code === keyDoc.code &&
        cookieProof.deviceId === keyDoc.boundDeviceId &&
        keyDoc.boundProofNonce &&
        timingSafeTextEqual(cookieProof.nonce, keyDoc.boundProofNonce)
    );

    const matchesSameBoundDevice = Boolean(
      keyDoc.boundDeviceId &&
        cleanDeviceId === keyDoc.boundDeviceId &&
        (!keyDoc.boundFingerprint ||
          !cleanFingerprint ||
          cleanFingerprint === keyDoc.boundFingerprint)
    );

    if (!hasValidCookieProof && !matchesSameBoundDevice) {
      recordFailedKeyAttempt(clientIp);
      return res.status(403).json({
        ok: false,
        error:
          'Key này đã được kích hoạt và khóa cố định cho thiết bị đầu tiên. Không thể sử dụng trên thiết bị khác.',
      });
    }

    resetFailedKeyAttempt(clientIp);

    const effectiveDeviceId = keyDoc.boundDeviceId;
    const effectiveNickname =
      cleanNickname.length >= 2
        ? cleanNickname.slice(0, 60)
        : keyDoc.boundNickname || 'Học viên';

    keyDoc.lastUsedAt = now;
    keyDoc.boundNickname = effectiveNickname;
    if (!keyDoc.boundFingerprint && cleanFingerprint) {
      keyDoc.boundFingerprint = cleanFingerprint;
    }
    await keyDoc.save();

    const savedDevice = await Device.findOneAndUpdate(
      { deviceId: effectiveDeviceId },
      {
        $set: {
          deviceId: effectiveDeviceId,
          nickname: effectiveNickname,
          os: normalizedOs,
          status: 'approved',
          accessKeyCode: keyDoc.code,
          deviceFingerprint: keyDoc.boundFingerprint || cleanFingerprint,
          lastActive: now,
        },
      },
      { upsert: true, returnDocument: 'after', runValidators: true }
    );

    // Làm mới HttpOnly proof cookie cho đúng thiết bị sở hữu Key
    const refreshedToken = createKeyProofToken({
      code: keyDoc.code,
      deviceId: effectiveDeviceId,
      nonce: keyDoc.boundProofNonce,
    });
    setKeyProofCookie(res, refreshedToken);

    await notifyDeviceApproved(savedDevice);

    return res.status(200).json({
      ok: true,
      mode: 'restored',
      restoredDeviceId: effectiveDeviceId,
      key: {
        code: AccessKey.formatKeyCode(keyDoc.code),
      },
      device: {
        deviceId: savedDevice.deviceId,
        nickname: savedDevice.nickname,
        os: savedDevice.os,
        status: savedDevice.status,
        lastActive: savedDevice.lastActive,
      },
      message: 'Xác thực Key thành công trên thiết bị đã đăng ký.',
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/push/public-key
 * Trả VAPID public key (tự sinh & lưu vào MongoDB Settings nếu chưa có).
 */
router.get('/push/public-key', requireDb, async (req, res, next) => {
  try {
    const publicKey = await getVapidPublicKey();
    return res.json({ ok: true, publicKey });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/devices/push/subscribe
 * Lưu PushSubscription cho thiết bị học viên (nhận thông báo nổi khi được duyệt / có tin nhắn Admin).
 */
router.post('/devices/push/subscribe', requireDb, async (req, res, next) => {
  try {
    const deviceId = getDeviceIdFromRequest(req);
    if (!deviceId) {
      return res.status(400).json({ ok: false, error: 'Thiếu mã thiết bị.' });
    }
    const { subscription } = req.body || {};
    const saved = await saveDevicePushSubscription(deviceId, subscription);
    return res.json({ ok: true, saved });
  } catch (err) {
    return res.status(400).json({
      ok: false,
      error: err.message || 'Không thể lưu đăng ký thông báo đẩy.',
    });
  }
});

/**
 * GET /api/apps/:id/content
 * API bảo mật trả mã nguồn HTML đã chèn script chặn mở trực tiếp ngoài iframe.
 * Tuyệt đối không lộ URL gốc hay cho phép thiết bị chưa duyệt truy cập.
 */
router.get('/apps/:id/content', requireDb, async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        ok: false,
        error: 'Mã thẻ môn học không hợp lệ.',
      });
    }

    const isAdmin = isAdminRequest(req);
    const deviceId = getDeviceIdFromRequest(req);

    if (!isAdmin) {
      if (!deviceId) {
        return res.status(403).json({
          ok: false,
          error: 'Thiết bị chưa được xác thực.',
        });
      }

      const device = await Device.findOne({ deviceId });
      if (!device || device.status !== 'approved') {
        return res.status(403).json({
          ok: false,
          error: 'Thiết bị của bạn chưa được Admin phê duyệt.',
        });
      }

      const settings = await getGlobalSettings();
      const access = await evaluateDeviceOnlineAccess(device, settings.maxOnlineUsers);
      if (access.overCapacity) {
        return res.status(429).json({
          ok: false,
          error: `Hệ thống đang đạt giới hạn ${settings.maxOnlineUsers} người online đồng thời. Vui lòng thử lại sau.`,
        });
      }
    }

    const appDoc = await AppItem.findById(id);
    if (!appDoc) {
      return res.status(404).json({
        ok: false,
        error: 'Không tìm thấy thẻ môn học.',
      });
    }

    if (appDoc.sourceType === 'empty') {
      return res.status(404).json({
        ok: false,
        error: 'Môn học này hiện chưa được gắn nội dung.',
      });
    }

    let protectedHtml = '';
    if (appDoc.sourceType === 'html_file') {
      if (!appDoc.htmlContent || !appDoc.htmlContent.trim()) {
        return res.status(404).json({
          ok: false,
          error: 'Tệp HTML của môn học này đang trống.',
        });
      }
      protectedHtml = injectIframeProtection(appDoc.htmlContent);
    } else if (appDoc.sourceType === 'url') {
      if (!appDoc.url || !appDoc.url.trim()) {
        return res.status(404).json({
          ok: false,
          error: 'Liên kết của môn học này đang trống.',
        });
      }
      try {
        protectedHtml = await fetchProtectedHtmlFromUrl(appDoc.url);
      } catch (fetchErr) {
        return res.status(502).json({
          ok: false,
          error: fetchErr.message || 'Không thể tải nội dung HTML từ liên kết đã cấu hình.',
        });
      }
    }

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');

    return res.status(200).send(protectedHtml);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
