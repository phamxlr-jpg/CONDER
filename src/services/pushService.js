const webpush = require('web-push');
const Settings = require('../models/Settings');
const Device = require('../models/Device');
const { getGlobalSettings, isDbConnected } = require('../config/db');

let cachedVapid = null;

function isValidSubscription(sub) {
  return Boolean(
    sub &&
      typeof sub.endpoint === 'string' &&
      sub.endpoint.startsWith('https://') &&
      sub.keys &&
      typeof sub.keys.p256dh === 'string' &&
      sub.keys.p256dh.length > 0 &&
      typeof sub.keys.auth === 'string' &&
      sub.keys.auth.length > 0
  );
}

async function ensureVapidKeys() {
  const envPublic = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const envPrivate = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject = (
    process.env.VAPID_SUBJECT || 'mailto:admin@portal-hoc-tap.local'
  ).trim();

  if (envPublic && envPrivate) {
    if (
      !cachedVapid ||
      cachedVapid.publicKey !== envPublic ||
      cachedVapid.privateKey !== envPrivate
    ) {
      webpush.setVapidDetails(subject, envPublic, envPrivate);
      cachedVapid = { publicKey: envPublic, privateKey: envPrivate, subject };
    }
    return cachedVapid;
  }

  if (cachedVapid && cachedVapid.publicKey && cachedVapid.privateKey) {
    return cachedVapid;
  }

  if (!isDbConnected()) {
    throw new Error('Cơ sở dữ liệu chưa kết nối để khởi tạo khóa Web Push.');
  }

  const settings = await getGlobalSettings();
  let publicKey = (settings.vapidPublicKey || '').trim();
  let privateKey = (settings.vapidPrivateKey || '').trim();

  if (!publicKey || !privateKey) {
    const generated = webpush.generateVAPIDKeys();
    publicKey = generated.publicKey;
    privateKey = generated.privateKey;
    settings.vapidPublicKey = publicKey;
    settings.vapidPrivateKey = privateKey;
    await settings.save();
    console.log('[PUSH] Đã tự khởi tạo cặp khóa VAPID mới và lưu vào MongoDB Settings.');
  }

  webpush.setVapidDetails(subject, publicKey, privateKey);
  cachedVapid = { publicKey, privateKey, subject };
  return cachedVapid;
}

async function getVapidPublicKey() {
  const { publicKey } = await ensureVapidKeys();
  return publicKey;
}

async function saveAdminPushSubscription(subscription, deviceLabel = '') {
  if (!isValidSubscription(subscription)) {
    throw new Error('Đối tượng PushSubscription không hợp lệ (yêu cầu HTTPS endpoint).');
  }

  await ensureVapidKeys();
  const settings = await getGlobalSettings();
  const list = Array.isArray(settings.adminPushSubscriptions)
    ? settings.adminPushSubscriptions
    : [];

  const now = new Date();
  const existingIdx = list.findIndex((item) => item.endpoint === subscription.endpoint);

  if (existingIdx !== -1) {
    list[existingIdx].keys = {
      p256dh: subscription.keys.p256dh,
      auth: subscription.keys.auth,
    };
    if (deviceLabel) {
      list[existingIdx].deviceLabel = String(deviceLabel).slice(0, 120);
    }
    list[existingIdx].updatedAt = now;
  } else {
    // Giữ tối đa 20 thiết bị Admin đăng ký gần nhất để gọn Settings
    if (list.length >= 20) {
      list.sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));
      list.length = 19;
    }
    list.push({
      endpoint: subscription.endpoint,
      keys: {
        p256dh: subscription.keys.p256dh,
        auth: subscription.keys.auth,
      },
      deviceLabel: String(deviceLabel || 'Thiết bị Admin').slice(0, 120),
      createdAt: now,
      updatedAt: now,
    });
  }

  settings.adminPushSubscriptions = list;
  await settings.save();
  return list.length;
}

async function removeAdminPushSubscription(endpoint) {
  if (!endpoint || !isDbConnected()) return 0;
  const settings = await Settings.findOneAndUpdate(
    { key: 'global' },
    { $pull: { adminPushSubscriptions: { endpoint: String(endpoint) } } },
    { returnDocument: 'after' }
  );
  return settings && Array.isArray(settings.adminPushSubscriptions)
    ? settings.adminPushSubscriptions.length
    : 0;
}

async function saveDevicePushSubscription(deviceId, subscription) {
  if (!deviceId) throw new Error('Thiếu mã thiết bị.');
  if (!isValidSubscription(subscription)) {
    throw new Error('Đối tượng PushSubscription không hợp lệ.');
  }

  await ensureVapidKeys();
  const updated = await Device.findOneAndUpdate(
    { deviceId },
    {
      $set: {
        pushSubscription: {
          endpoint: subscription.endpoint,
          keys: {
            p256dh: subscription.keys.p256dh,
            auth: subscription.keys.auth,
          },
          updatedAt: new Date(),
        },
      },
    },
    { returnDocument: 'after' }
  );

  return Boolean(updated);
}

async function sendPushToAdmins(notification) {
  if (!isDbConnected()) {
    return { sent: 0, failed: 0, total: 0 };
  }

  try {
    await ensureVapidKeys();
    const settings = await getGlobalSettings();
    const subs = Array.isArray(settings.adminPushSubscriptions)
      ? settings.adminPushSubscriptions
      : [];

    if (subs.length === 0) {
      return { sent: 0, failed: 0, total: 0 };
    }

    const payload = JSON.stringify({
      title: notification.title || 'Portal Học Tập',
      body: notification.body || '',
      tag: notification.tag || 'portal-admin-alert',
      url: notification.url || '/',
      data: notification.data || {},
      sentAt: Date.now(),
    });

    const staleEndpoints = [];
    let sent = 0;
    let failed = 0;
    let lastError = '';

    await Promise.all(
      subs.map(async (sub) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: {
                p256dh: sub.keys.p256dh,
                auth: sub.keys.auth,
              },
            },
            payload,
            {
              TTL: 3600,
              urgency: 'high',
            }
          );
          sent += 1;
        } catch (err) {
          failed += 1;
          lastError = err && err.message ? err.message : 'Push error';
          if (err && (err.statusCode === 404 || err.statusCode === 410)) {
            staleEndpoints.push(sub.endpoint);
          }
        }
      })
    );

    if (staleEndpoints.length > 0) {
      await Settings.updateOne(
        { key: 'global' },
        {
          $pull: {
            adminPushSubscriptions: { endpoint: { $in: staleEndpoints } },
          },
        }
      );
    }

    return { sent, failed, total: subs.length, lastError };
  } catch (err) {
    console.error('[PUSH] Lỗi gửi thông báo đẩy tới Admin:', err.message);
    return { sent: 0, failed: 1, total: 0, lastError: err.message };
  }
}

async function sendPushToDevice(deviceId, notification) {
  if (!deviceId || !isDbConnected()) return false;
  try {
    await ensureVapidKeys();
    const device = await Device.findOne({ deviceId }).lean();
    if (!device || !isValidSubscription(device.pushSubscription)) {
      return false;
    }

    const payload = JSON.stringify({
      title: notification.title || 'Portal Học Tập',
      body: notification.body || '',
      tag: notification.tag || 'portal-student-alert',
      url: notification.url || '/',
      data: notification.data || {},
      sentAt: Date.now(),
    });

    await webpush.sendNotification(
      {
        endpoint: device.pushSubscription.endpoint,
        keys: {
          p256dh: device.pushSubscription.keys.p256dh,
          auth: device.pushSubscription.keys.auth,
        },
      },
      payload,
      {
        TTL: 3600,
        urgency: 'high',
      }
    );
    return true;
  } catch (err) {
    if (err && (err.statusCode === 404 || err.statusCode === 410)) {
      await Device.updateOne({ deviceId }, { $set: { pushSubscription: null } });
    }
    return false;
  }
}

module.exports = {
  isValidSubscription,
  ensureVapidKeys,
  getVapidPublicKey,
  saveAdminPushSubscription,
  removeAdminPushSubscription,
  saveDevicePushSubscription,
  sendPushToAdmins,
  sendPushToDevice,
};
