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
  generateSessionId,
  getSessionIdFromRequest,
  setKeySessionCookie,
  clearKeySessionCookie,
  clearKeyProofCookie,
  checkKeyRateLimit,
  recordFailedKeyAttempt,
  resetFailedKeyAttempt,
  checkReferralRateLimit,
  recordFailedReferralAttempt,
  resetFailedReferralAttempt,
  requireDb,
  getDeviceIdFromRequest,
  verifyStudentAccess,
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
  notifySessionReplaced,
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
  if (!device) {
    const onlineCount = await countOnlineDevices();
    return { overCapacity: false, onlineCount };
  }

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

function sendSessionReplaced401(res, access) {
  clearKeySessionCookie(res);
  clearKeyProofCookie(res);
  return res.status(401).json({
    ok: false,
    code: 'SESSION_REPLACED',
    reason: access.reason || 'session_replaced',
    error: access.message || 'Tài khoản đã được đăng nhập ở thiết bị khác.',
  });
}

/**
 * GET /api/portal/bootstrap
 * Trả trạng thái hiện tại của người dùng/Admin, số người online và danh sách môn học.
 * Nếu phiên Key bị thay thế trên máy khác hoặc bị đá/thu hồi -> trả 401 SESSION_REPLACED.
 */
router.get('/portal/bootstrap', requireDb, async (req, res, next) => {
  try {
    const isAdmin = isAdminRequest(req);
    const settings = await getGlobalSettings();
    const access = await verifyStudentAccess(req, { touchActivity: true });

    if (!isAdmin && access.errorCode === 'SESSION_REPLACED') {
      return sendSessionReplaced401(res, access);
    }

    const device = access.device || null;
    let overCapacity = false;
    let onlineCount = 0;

    if (access.ok && device) {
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

    const canAccessPortal = isAdmin || (access.ok && !overCapacity);

    let apps = [];
    if (canAccessPortal) {
      const docs = await AppItem.find({}).sort({ order: 1, createdAt: 1 }).lean();
      apps = docs.map((doc) => formatAppForClient(doc, isAdmin));
    }

    const payload = {
      ok: true,
      isAdmin,
      authType: access.ok ? access.authType : device ? device.authType || 'referral' : 'referral',
      overCapacity,
      onlineCount,
      maxOnlineUsers: settings.maxOnlineUsers,
      device: device
        ? {
            deviceId: device.deviceId,
            nickname: device.nickname,
            os: device.os,
            status: access.ok ? 'approved' : device.status,
            authType: device.authType || (device.accessKeyCode ? 'key' : 'referral'),
            lastActive: device.lastActive,
          }
        : null,
      apps,
    };

    if (access.ok && access.authType === 'key' && access.keyDoc) {
      const eff = AccessKey.getEffectiveActivationState(access.keyDoc);
      payload.sessionId = access.sessionId;
      payload.keyInfo = {
        code: AccessKey.formatKeyCode(access.keyDoc.code),
        activationCount: eff.activationCount,
        maxActivations: eff.maxActivations,
      };
    }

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
 * Luồng tab "Mã giới thiệu": kiểm tra mã giới thiệu, lưu thiết bị 'pending' lên MongoDB Atlas.
 */
router.post('/devices/register', requireDb, async (req, res, next) => {
  try {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const rate = checkReferralRateLimit(clientIp);
    if (!rate.allowed) {
      return res.status(429).json({
        ok: false,
        error: `Bạn nhập sai mã giới thiệu quá nhiều lần. Vui lòng thử lại sau ${rate.retryAfterSec} giây.`,
      });
    }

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
      recordFailedReferralAttempt(clientIp);
      return res.status(403).json({
        ok: false,
        error: 'Mã giới thiệu không chính xác. Vui lòng kiểm tra lại.',
      });
    }

    resetFailedReferralAttempt(clientIp);
    clearKeySessionCookie(res);
    clearKeyProofCookie(res);

    const normalizedOs = normalizeOs(os, req.headers['user-agent']);
    const existing = await Device.findOne({ deviceId: cleanDeviceId });

    let savedDevice;
    if (existing) {
      const wasReferralApproved =
        existing.status === 'approved' &&
        existing.authType !== 'key' &&
        !existing.accessKeyCode;

      existing.nickname = cleanNickname;
      existing.os = normalizedOs;
      existing.authType = 'referral';
      existing.accessKeyCode = '';
      existing.keySessionId = '';

      if (wasReferralApproved) {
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
        authType: 'referral',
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
 * Ping mỗi 20 giây để cập nhật lastActive, đếm số người online và phát hiện phiên bị đá (401 SESSION_REPLACED).
 */
router.post('/devices/heartbeat', requireDb, async (req, res, next) => {
  try {
    const isAdmin = isAdminRequest(req);
    const settings = await getGlobalSettings();
    const access = await verifyStudentAccess(req, { touchActivity: true });

    if (!isAdmin && access.errorCode === 'SESSION_REPLACED') {
      return sendSessionReplaced401(res, access);
    }

    const device = access.device || null;
    const status = access.ok ? 'approved' : access.status || 'unregistered';
    let overCapacity = false;
    let onlineCount = 0;

    if (access.ok && device) {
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
 * Ngắt phiên thiết bị hiện tại để người dùng đăng nhập lại (không reset lượt kích hoạt của Key).
 */
router.post('/devices/switch', requireDb, async (req, res, next) => {
  try {
    const deviceId = getDeviceIdFromRequest(req);
    const sessionId = getSessionIdFromRequest(req);

    clearKeySessionCookie(res);
    clearKeyProofCookie(res);

    if (sessionId) {
      await AccessKey.updateOne(
        { activeSessionId: sessionId },
        { $set: { activeSessionId: '' } }
      );
    }

    if (deviceId) {
      await Device.deleteOne({ deviceId });
      await notifyDeviceRevoked(deviceId, 'switched');
    }

    return res.json({
      ok: true,
      message: 'Đã ngắt liên kết thiết bị hiện tại. Bạn có thể đăng nhập lại.',
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/keys/activate
 * Kiến trúc Single Active Session (đá máy cũ) + Giới hạn lượt kích hoạt dự phòng (maxActivations = 3).
 * - Rate limit: tối đa 5 lần sai/phút/IP.
 * - Mở lại / xác thực lại trên đúng máy đang có activeSessionId hợp lệ -> KHÔNG tăng lượt kích hoạt.
 * - Kích hoạt phiên mới -> cập nhật nguyên tử findOneAndUpdate tăng activationCount lên 1 & ghi đè activeSessionId.
 * - Đạt ngưỡng activationCount >= maxActivations -> tự khóa status: 'locked' và từ chối đăng nhập.
 */
router.post('/keys/activate', requireDb, async (req, res, next) => {
  try {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const rate = checkKeyRateLimit(clientIp);
    if (!rate.allowed) {
      return res.status(429).json({
        ok: false,
        error: `Bạn nhập sai Key quá nhiều lần (tối đa 5 lần/phút). Vui lòng thử lại sau ${rate.retryAfterSec} giây.`,
      });
    }

    const { keyCode, nickname, deviceId, deviceFingerprint, os } = req.body || {};
    const normalizedCode = AccessKey.normalizeKeyCode(keyCode);
    const cleanNickname = String(nickname || '').trim();
    const cleanDeviceId = String(deviceId || getDeviceIdFromRequest(req) || '').trim();
    const cleanFingerprint = String(deviceFingerprint || '').trim().slice(0, 128);
    const incomingSessionId = getSessionIdFromRequest(req);

    if (!normalizedCode || normalizedCode.length < 6 || normalizedCode.length > 24) {
      recordFailedKeyAttempt(clientIp);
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

    const keyDoc = await AccessKey.findOne({ code: normalizedCode }).lean();
    if (!keyDoc) {
      recordFailedKeyAttempt(clientIp);
      return res.status(404).json({
        ok: false,
        error: 'Mã Key không tồn tại hoặc đã bị xóa.',
      });
    }

    if (keyDoc.status === 'revoked') {
      recordFailedKeyAttempt(clientIp);
      return res.status(403).json({
        ok: false,
        code: 'KEY_REVOKED',
        error: 'Mã Key này đã bị Quản trị viên khóa vĩnh viễn.',
      });
    }

    // Tương thích ngược với các Key cũ chưa có trường activationCount / maxActivations
    const effBefore = AccessKey.getEffectiveActivationState(keyDoc);
    if (
      typeof keyDoc.activationCount !== 'number' ||
      typeof keyDoc.maxActivations !== 'number'
    ) {
      await AccessKey.updateOne(
        {
          _id: keyDoc._id,
          $or: [
            { activationCount: { $exists: false } },
            { maxActivations: { $exists: false } },
          ],
        },
        {
          $set: {
            activationCount: effBefore.activationCount,
            maxActivations: effBefore.maxActivations,
          },
        }
      );
      keyDoc.activationCount = effBefore.activationCount;
      keyDoc.maxActivations = effBefore.maxActivations;
    }

    const normalizedOs = normalizeOs(os, req.headers['user-agent']);
    const now = new Date();

    // Trường hợp 1: Chính thiết bị đang giữ activeSessionId hợp lệ -> KHÔNG tính thêm lượt kích hoạt
    if (
      incomingSessionId &&
      keyDoc.activeSessionId &&
      timingSafeTextEqual(incomingSessionId, keyDoc.activeSessionId)
    ) {
      resetFailedKeyAttempt(clientIp);
      const effectiveNickname =
        cleanNickname.length >= 2
          ? cleanNickname.slice(0, 60)
          : keyDoc.boundNickname || 'Học viên';

      await AccessKey.updateOne(
        { _id: keyDoc._id },
        {
          $set: {
            boundNickname: effectiveNickname,
            lastOs: normalizedOs,
            lastActiveAt: now,
            lastUsedAt: now,
          },
        }
      );

      const savedDevice = await Device.findOneAndUpdate(
        { deviceId: cleanDeviceId },
        {
          $set: {
            deviceId: cleanDeviceId,
            nickname: effectiveNickname,
            os: normalizedOs,
            authType: 'key',
            status: 'approved',
            accessKeyCode: keyDoc.code,
            keySessionId: incomingSessionId,
            deviceFingerprint: cleanFingerprint,
            lastActive: now,
          },
        },
        { upsert: true, returnDocument: 'after', runValidators: true }
      );

      setKeySessionCookie(res, incomingSessionId);

      return res.status(200).json({
        ok: true,
        mode: 'reused_session',
        sessionId: incomingSessionId,
        key: {
          code: AccessKey.formatKeyCode(keyDoc.code),
          activationCount: effBefore.activationCount,
          maxActivations: effBefore.maxActivations,
        },
        device: {
          deviceId: savedDevice.deviceId,
          nickname: savedDevice.nickname,
          os: savedDevice.os,
          status: savedDevice.status,
          lastActive: savedDevice.lastActive,
        },
        message: 'Phiên đăng nhập hiện tại vẫn hợp lệ (không trừ lượt kích hoạt).',
      });
    }

    // Trường hợp 2: Kích hoạt phiên mới -> yêu cầu biệt danh (hoặc dùng biệt danh cũ nếu đã có)
    const effectiveNickname =
      cleanNickname.length >= 2
        ? cleanNickname.slice(0, 60)
        : keyDoc.boundNickname || '';

    if (!effectiveNickname || effectiveNickname.length < 2) {
      return res.status(400).json({
        ok: false,
        error: 'Vui lòng nhập Biệt danh (tối thiểu 2 ký tự) để kích hoạt Key.',
      });
    }

    if (cleanNickname.length > 60) {
      return res.status(400).json({
        ok: false,
        error: 'Biệt danh tối đa 60 ký tự.',
      });
    }

    const newSessionId = generateSessionId();

    // Thao tác nguyên tử (atomic findOneAndUpdate) chống 2 máy bấm cùng 1 giây vượt maxActivations
    const prevDoc = await AccessKey.findOneAndUpdate(
      {
        _id: keyDoc._id,
        status: { $in: ['unused', 'active'] },
        $expr: {
          $lt: [
            { $ifNull: ['$activationCount', 0] },
            { $ifNull: ['$maxActivations', AccessKey.DEFAULT_MAX_ACTIVATIONS] },
          ],
        },
      },
      {
        $inc: { activationCount: 1 },
        $set: {
          status: 'active',
          activeSessionId: newSessionId,
          boundDeviceId: cleanDeviceId,
          boundFingerprint: cleanFingerprint,
          boundNickname: effectiveNickname,
          lastOs: normalizedOs,
          lastActiveAt: now,
          lastUsedAt: now,
          ...(keyDoc.activatedAt ? {} : { activatedAt: now }),
        },
      },
      { returnDocument: 'before' }
    );

    if (!prevDoc) {
      const fresh = await AccessKey.findById(keyDoc._id).lean();
      if (fresh && fresh.status === 'revoked') {
        recordFailedKeyAttempt(clientIp);
        return res.status(403).json({
          ok: false,
          code: 'KEY_REVOKED',
          error: 'Mã Key này đã bị Quản trị viên khóa vĩnh viễn.',
        });
      }

      const freshEff = AccessKey.getEffectiveActivationState(fresh || keyDoc);
      // Tự động chuyển sang trạng thái locked khi đã dùng hết lượt kích hoạt
      await AccessKey.updateOne(
        { _id: keyDoc._id, status: { $in: ['unused', 'active'] } },
        { $set: { status: 'locked' } }
      );
      recordFailedKeyAttempt(clientIp);

      return res.status(403).json({
        ok: false,
        code: 'KEY_LOCKED',
        activationCount: freshEff.activationCount,
        maxActivations: freshEff.maxActivations,
        error: `Mã Key đã hết lượt kích hoạt (${freshEff.activationCount}/${freshEff.maxActivations}) và đã tự động khóa. Vui lòng liên hệ Admin để Reset lượt.`,
      });
    }

    resetFailedKeyAttempt(clientIp);

    const prevEff = AccessKey.getEffectiveActivationState(prevDoc);
    const newActivationCount = prevEff.activationCount + 1;
    const maxActivations = prevEff.maxActivations;

    // Nếu trước đó Key đang đăng nhập ở máy khác -> Đá máy cũ ngay lập tức (Realtime + DB)
    if (prevDoc.boundDeviceId && prevDoc.boundDeviceId !== cleanDeviceId) {
      await Device.updateOne(
        { deviceId: prevDoc.boundDeviceId, accessKeyCode: keyDoc.code },
        { $set: { keySessionId: '' } }
      );
      await notifySessionReplaced(
        prevDoc.boundDeviceId,
        'session_replaced',
        'Tài khoản đã được đăng nhập ở thiết bị khác.'
      );
    }

    const savedDevice = await Device.findOneAndUpdate(
      { deviceId: cleanDeviceId },
      {
        $set: {
          deviceId: cleanDeviceId,
          nickname: effectiveNickname,
          os: normalizedOs,
          authType: 'key',
          status: 'approved',
          accessKeyCode: keyDoc.code,
          keySessionId: newSessionId,
          deviceFingerprint: cleanFingerprint,
          lastActive: now,
        },
      },
      { upsert: true, returnDocument: 'after', runValidators: true }
    );

    // Lưu phiên sống vào HttpOnly Cookie đồng thời trả về cho Frontend lưu dự phòng trên iOS PWA
    setKeySessionCookie(res, newSessionId);

    await notifyDeviceApproved(savedDevice);

    return res.status(200).json({
      ok: true,
      mode: prevDoc.status === 'unused' ? 'activated' : 'session_switched',
      sessionId: newSessionId,
      key: {
        code: AccessKey.formatKeyCode(keyDoc.code),
        activationCount: newActivationCount,
        maxActivations,
      },
      device: {
        deviceId: savedDevice.deviceId,
        nickname: savedDevice.nickname,
        os: savedDevice.os,
        status: savedDevice.status,
        lastActive: savedDevice.lastActive,
      },
      message:
        newActivationCount >= maxActivations
          ? `Đăng nhập thành công! Bạn đã dùng lượt cuối (${newActivationCount}/${maxActivations}) — hãy giữ nguyên trên ứng dụng này.`
          : `Kích hoạt Key thành công! (Lượt ${newActivationCount}/${maxActivations})`,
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
 * Bắt buộc xác thực phiên sống activeSessionId trong MongoDB (đối với tài khoản Key) hoặc duyệt thiết bị (Referral).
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

    if (!isAdmin) {
      const access = await verifyStudentAccess(req, { touchActivity: true });

      if (!access.ok) {
        if (access.errorCode === 'SESSION_REPLACED') {
          return sendSessionReplaced401(res, access);
        }
        return res.status(access.statusCode || 403).json({
          ok: false,
          code: access.errorCode || 'FORBIDDEN',
          error: access.message || 'Thiết bị của bạn chưa được cấp phép truy cập.',
        });
      }

      const settings = await getGlobalSettings();
      const capacity = await evaluateDeviceOnlineAccess(access.device, settings.maxOnlineUsers);
      if (capacity.overCapacity) {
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
