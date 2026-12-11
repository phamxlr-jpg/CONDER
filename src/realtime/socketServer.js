const { Server } = require('socket.io');
const Device = require('../models/Device');
const { isDbConnected } = require('../config/db');
const {
  ADMIN_COOKIE_NAME,
  KEY_SESSION_COOKIE_NAME,
  parseCookies,
  verifyAdminToken,
  sanitizeSessionId,
  verifyStudentAccessByValues,
} = require('../middleware/auth');
const {
  chatStore,
  getChatTtlMs,
  buildRoomCode,
} = require('../services/chatStore');
const {
  sendPushToAdmins,
  sendPushToDevice,
} = require('../services/pushService');

let ioInstance = null;

function getIo() {
  return ioInstance;
}

function getOnlineAdminCount() {
  if (!ioInstance) return 0;
  const adminRoom = ioInstance.sockets.adapter.rooms.get('admins');
  return adminRoom ? adminRoom.size : 0;
}

function isDeviceSocketOnline(deviceId) {
  if (!ioInstance || !deviceId) return false;
  const room = ioInstance.sockets.adapter.rooms.get(`device:${deviceId}`);
  return Boolean(room && room.size > 0);
}

function attachOnlineFlags(rooms) {
  return rooms.map((r) => ({
    ...r,
    userOnline: isDeviceSocketOnline(r.deviceId),
  }));
}

async function computeAdminNotifications() {
  let pendingCount = 0;
  if (isDbConnected()) {
    try {
      pendingCount = await Device.countDocuments({ status: 'pending' });
    } catch {
      pendingCount = 0;
    }
  }
  const unreadChatCount = chatStore.getTotalUnreadCount();
  return {
    pendingCount,
    unreadChatCount,
    totalCount: pendingCount + unreadChatCount,
  };
}

async function broadcastAdminNotifications() {
  if (!ioInstance) return { pendingCount: 0, unreadChatCount: 0, totalCount: 0 };
  const notifications = await computeAdminNotifications();
  ioInstance.to('admins').emit('admin:notifications', notifications);
  return notifications;
}

function broadcastAdminChatRooms() {
  if (!ioInstance) return;
  const rooms = attachOnlineFlags(chatStore.listRoomSummaries());
  ioInstance.to('admins').emit('admin:chat_rooms', { rooms });
}

function broadcastAdminPresence() {
  if (!ioInstance) return;
  ioInstance.emit('chat:admin_presence', {
    adminOnline: getOnlineAdminCount() > 0,
  });
}

async function notifyNewPendingRequest(deviceDoc) {
  if (!ioInstance || !deviceDoc) return;
  ioInstance.to('admins').emit('admin:pending_request', {
    device: {
      _id: String(deviceDoc._id),
      deviceId: deviceDoc.deviceId,
      nickname: deviceDoc.nickname,
      os: deviceDoc.os,
      status: deviceDoc.status,
      createdAt: deviceDoc.createdAt,
    },
  });
  await broadcastAdminNotifications();
}

async function notifyDeviceApproved(deviceDoc) {
  if (!ioInstance || !deviceDoc) return;

  // Mở khóa tức thì màn hình chờ của đúng thiết bị được cấp phép
  ioInstance.to(`device:${deviceDoc.deviceId}`).emit('device:approved', {
    device: {
      deviceId: deviceDoc.deviceId,
      nickname: deviceDoc.nickname,
      os: deviceDoc.os,
      status: 'approved',
    },
  });

  // Đưa các socket đang mở của thiết bị này vào phòng chat riêng ngay lập tức
  const socketsInDeviceRoom = await ioInstance
    .in(`device:${deviceDoc.deviceId}`)
    .fetchSockets();
  for (const s of socketsInDeviceRoom) {
    s.data.deviceStatus = 'approved';
    s.data.nickname = deviceDoc.nickname;
    s.data.os = deviceDoc.os;
    s.join(`chat:${deviceDoc.deviceId}`);
  }

  ioInstance.to('admins').emit('admin:devices_updated');
  await broadcastAdminNotifications();
}

async function notifyDeviceRevoked(deviceId, reason = 'revoked') {
  if (!ioInstance || !deviceId) return;

  const socketsInDeviceRoom = await ioInstance
    .in(`device:${deviceId}`)
    .fetchSockets();
  for (const s of socketsInDeviceRoom) {
    s.data.deviceStatus = reason === 'pending' ? 'pending' : 'unregistered';
    s.leave(`chat:${deviceId}`);
  }

  ioInstance.to(`device:${deviceId}`).emit('device:revoked', {
    reason,
  });

  if (reason === 'deleted' || reason === 'switched') {
    const removed = chatStore.deleteRoom(deviceId);
    if (removed) {
      ioInstance.to(`device:${deviceId}`).emit('chat:room_expired', {
        deviceId,
        reason,
      });
      broadcastAdminChatRooms();
    }
  }

  ioInstance.to('admins').emit('admin:devices_updated');
  await broadcastAdminNotifications();
}

/**
 * Đá phiên máy cũ ngay lập tức qua Socket.io khi máy mới nhập Key hoặc Admin bấm Đá phiên / Khóa vĩnh viễn.
 */
async function notifySessionReplaced(
  deviceId,
  reason = 'session_replaced',
  message = 'Tài khoản đã được đăng nhập ở thiết bị khác.'
) {
  if (!ioInstance || !deviceId) return;

  const socketsInDeviceRoom = await ioInstance
    .in(`device:${deviceId}`)
    .fetchSockets();
  for (const s of socketsInDeviceRoom) {
    s.data.deviceStatus = 'unregistered';
    s.data.sessionId = '';
    s.leave(`chat:${deviceId}`);
  }

  ioInstance.to(`device:${deviceId}`).emit('session:replaced', {
    code: 'SESSION_REPLACED',
    reason,
    message,
  });

  ioInstance.to('admins').emit('admin:devices_updated');
  await broadcastAdminNotifications();
}

async function verifyApprovedDevice(deviceId, sessionId = '') {
  if ((!deviceId && !sessionId) || !isDbConnected()) return null;
  const access = await verifyStudentAccessByValues({
    deviceId,
    sessionId,
    touchActivity: true,
  });
  if (!access.ok || !access.device) return null;
  return access.device;
}

function initSocketServer(httpServer) {
  const io = new Server(httpServer, {
    maxHttpBufferSize: 8 * 1024 * 1024, // 8MB hỗ trợ gửi ảnh trong chat
    pingInterval: 20000,
    pingTimeout: 25000,
    transports: ['websocket', 'polling'],
  });

  ioInstance = io;

  // Callback tự xóa phòng chat sau 45 phút không hoạt động -> xóa sạch RAM & trừ thông báo Admin
  chatStore.setOnExpire(async ({ deviceId, roomCode, reason }) => {
    io.to(`chat:${deviceId}`).emit('chat:room_expired', {
      deviceId,
      roomCode,
      reason,
      message: 'Phòng chat đã tự động xóa sau 45 phút không có tin nhắn mới.',
    });
    io.to('admins').emit('chat:room_expired', {
      deviceId,
      roomCode,
      reason,
    });
    broadcastAdminChatRooms();
    await broadcastAdminNotifications();
  });

  // Xác thực danh tính thiết bị, phiên Key trong MongoDB & quyền Admin ngay tại handshake Socket.io
  io.use(async (socket, next) => {
    try {
      const cookies = parseCookies(socket.handshake.headers.cookie || '');
      const isAdmin = verifyAdminToken(cookies[ADMIN_COOKIE_NAME]);

      const rawDeviceId =
        (socket.handshake.auth && socket.handshake.auth.deviceId) ||
        (socket.handshake.query && socket.handshake.query.deviceId) ||
        '';
      const deviceId = String(rawDeviceId).trim().slice(0, 128);

      const rawSessionId =
        (socket.handshake.auth && socket.handshake.auth.sessionId) ||
        cookies[KEY_SESSION_COOKIE_NAME] ||
        '';
      const sessionId = sanitizeSessionId(rawSessionId);

      let deviceStatus = 'unregistered';
      let nickname = '';
      let os = '';

      if ((deviceId || sessionId) && isDbConnected()) {
        try {
          const access = await verifyStudentAccessByValues({ deviceId, sessionId });
          if (access.ok && access.device) {
            deviceStatus = 'approved';
            nickname = access.device.nickname || '';
            os = access.device.os || '';
          } else if (access.device) {
            deviceStatus = access.device.status || 'unregistered';
            nickname = access.device.nickname || '';
            os = access.device.os || '';
          }
        } catch {
          deviceStatus = 'unregistered';
        }
      }

      socket.data = {
        isAdmin,
        deviceId,
        sessionId,
        deviceStatus,
        nickname,
        os,
      };

      return next();
    } catch (err) {
      return next(err);
    }
  });

  io.on('connection', async (socket) => {
    const { isAdmin, deviceId, deviceStatus } = socket.data;

    if (deviceId) {
      socket.join(`device:${deviceId}`);
      if (deviceStatus === 'approved') {
        socket.join(`chat:${deviceId}`);
      }
      // Nếu học viên đang có phòng chat mở, báo lại trạng thái online cho Admin
      if (chatStore.getRoom(deviceId)) {
        broadcastAdminChatRooms();
      }
    }

    if (isAdmin) {
      socket.join('admins');
      broadcastAdminPresence();
      const notifications = await computeAdminNotifications();
      socket.emit('admin:notifications', notifications);
      socket.emit('admin:chat_rooms', {
        rooms: attachOnlineFlags(chatStore.listRoomSummaries()),
      });
    } else {
      socket.emit('chat:admin_presence', {
        adminOnline: getOnlineAdminCount() > 0,
      });
    }

    // --- Sự kiện Chat phía Học viên (khóa tuyệt đối theo deviceId & activeSessionId đã xác thực) ---
    socket.on('chat:user_join', async (ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        const approvedDevice = await verifyApprovedDevice(
          socket.data.deviceId,
          socket.data.sessionId
        );
        if (!approvedDevice) {
          return reply({
            ok: false,
            error: 'Thiết bị chưa được cấp phép hoặc phiên đăng nhập đã hết hạn.',
          });
        }

        socket.data.deviceStatus = 'approved';
        socket.data.nickname = approvedDevice.nickname;
        socket.data.os = approvedDevice.os;
        socket.join(`chat:${approvedDevice.deviceId}`);

        const existingRoom = chatStore.getRoom(approvedDevice.deviceId);
        return reply({
          ok: true,
          adminOnline: getOnlineAdminCount() > 0,
          ttlMs: getChatTtlMs(),
          room: existingRoom || {
            deviceId: approvedDevice.deviceId,
            roomCode: buildRoomCode(approvedDevice.deviceId),
            nickname: approvedDevice.nickname,
            os: approvedDevice.os,
            messages: [],
            unreadByAdmin: 0,
            lastActivityAt: null,
            expiresAt: null,
            remainingMs: getChatTtlMs(),
          },
        });
      } catch (err) {
        return reply({ ok: false, error: err.message || 'Không thể mở phòng chat.' });
      }
    });

    socket.on('chat:user_send', async (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        const approvedDevice = await verifyApprovedDevice(
          socket.data.deviceId,
          socket.data.sessionId
        );
        if (!approvedDevice) {
          return reply({
            ok: false,
            error: 'Phiên thiết bị chưa được duyệt hoặc đã bị thay thế trên thiết bị khác.',
          });
        }

        const { text, imageDataUrl, imageName } = payload || {};
        const { message, room } = chatStore.addMessage({
          deviceId: approvedDevice.deviceId,
          nickname: approvedDevice.nickname,
          os: approvedDevice.os,
          sender: 'user',
          text,
          imageDataUrl,
          imageName,
        });

        // Chỉ gửi tin vào đúng phòng chat riêng 1-on-1 này và tới Admin
        io.to(`chat:${approvedDevice.deviceId}`).emit('chat:message', {
          deviceId: approvedDevice.deviceId,
          roomCode: room.roomCode,
          expiresAt: room.expiresAt,
          message,
        });

        io.to('admins').emit('chat:message', {
          deviceId: approvedDevice.deviceId,
          roomCode: room.roomCode,
          nickname: approvedDevice.nickname,
          os: approvedDevice.os,
          expiresAt: room.expiresAt,
          message,
        });

        broadcastAdminChatRooms();
        await broadcastAdminNotifications();

        const preview = message.text
          ? message.text.slice(0, 120)
          : 'Đã gửi một hình ảnh đính kèm.';
        sendPushToAdmins({
          title: `Tin nhắn hỗ trợ từ ${approvedDevice.nickname}`,
          body: preview,
          tag: `chat-${approvedDevice.deviceId}`,
          url: `/?adminTab=chat&room=${encodeURIComponent(approvedDevice.deviceId)}`,
          data: {
            type: 'chat_message',
            adminTab: 'chat',
            deviceId: approvedDevice.deviceId,
          },
        }).catch(() => {});

        return reply({ ok: true, message, expiresAt: room.expiresAt });
      } catch (err) {
        return reply({
          ok: false,
          error: err.message || 'Không thể gửi tin nhắn hỗ trợ.',
        });
      }
    });

    socket.on('chat:user_typing', (payload) => {
      if (!socket.data.deviceId || socket.data.deviceStatus !== 'approved') return;
      io.to('admins').emit('chat:typing', {
        deviceId: socket.data.deviceId,
        sender: 'user',
        nickname: socket.data.nickname || 'Học viên',
        isTyping: Boolean(payload && payload.isTyping),
      });
    });

    // --- Sự kiện Chat phía Admin (bắt buộc socket.data.isAdmin === true) ---
    socket.on('admin:get_chat_rooms', async (ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      if (!socket.data.isAdmin) {
        return reply({ ok: false, error: 'Không có quyền Quản trị viên.' });
      }
      const notifications = await computeAdminNotifications();
      return reply({
        ok: true,
        rooms: attachOnlineFlags(chatStore.listRoomSummaries()),
        notifications,
      });
    });

    socket.on('admin:open_chat_room', async (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      if (!socket.data.isAdmin) {
        return reply({ ok: false, error: 'Không có quyền Quản trị viên.' });
      }
      const targetDeviceId = String((payload && payload.deviceId) || '').trim();
      if (!targetDeviceId) {
        return reply({ ok: false, error: 'Thiếu mã thiết bị phòng chat.' });
      }

      const room = chatStore.markRoomRead(targetDeviceId);
      broadcastAdminChatRooms();
      await broadcastAdminNotifications();

      if (!room) {
        return reply({
          ok: false,
          error: 'Phòng chat đã hết hạn hoặc không còn tồn tại.',
        });
      }

      return reply({
        ok: true,
        room: {
          ...room,
          userOnline: isDeviceSocketOnline(targetDeviceId),
        },
      });
    });

    socket.on('admin:send_chat', async (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      if (!socket.data.isAdmin) {
        return reply({ ok: false, error: 'Không có quyền Quản trị viên.' });
      }

      try {
        const targetDeviceId = String((payload && payload.deviceId) || '').trim();
        if (!targetDeviceId) {
          return reply({ ok: false, error: 'Vui lòng chọn phòng chat cần trả lời.' });
        }

        const existingRoom = chatStore.getRoom(targetDeviceId);
        let nickname = existingRoom ? existingRoom.nickname : '';
        let os = existingRoom ? existingRoom.os : '';

        if (!existingRoom) {
          const devDoc = await verifyApprovedDevice(targetDeviceId);
          if (!devDoc) {
            return reply({
              ok: false,
              error: 'Thiết bị không tồn tại hoặc chưa được duyệt.',
            });
          }
          nickname = devDoc.nickname;
          os = devDoc.os;
        }

        const { message, room } = chatStore.addMessage({
          deviceId: targetDeviceId,
          nickname,
          os,
          sender: 'admin',
          text: payload.text,
          imageDataUrl: payload.imageDataUrl,
          imageName: payload.imageName,
        });

        // Phát tin nhắn phản hồi chỉ tới đúng phòng chat riêng của học viên đó và các tab Admin
        io.to(`chat:${targetDeviceId}`).emit('chat:message', {
          deviceId: targetDeviceId,
          roomCode: room.roomCode,
          expiresAt: room.expiresAt,
          message,
        });

        io.to('admins').emit('chat:message', {
          deviceId: targetDeviceId,
          roomCode: room.roomCode,
          nickname: room.nickname,
          os: room.os,
          expiresAt: room.expiresAt,
          message,
        });

        broadcastAdminChatRooms();
        await broadcastAdminNotifications();

        const preview = message.text
          ? message.text.slice(0, 120)
          : 'Admin đã gửi một hình ảnh hỗ trợ.';
        sendPushToDevice(targetDeviceId, {
          title: 'Admin (Hỗ trợ trực tuyến)',
          body: preview,
          tag: `student-chat-${targetDeviceId}`,
          url: '/?openChat=1',
          data: {
            type: 'admin_chat_reply',
            openChat: true,
          },
        }).catch(() => {});

        return reply({ ok: true, message, expiresAt: room.expiresAt });
      } catch (err) {
        return reply({
          ok: false,
          error: err.message || 'Không thể gửi tin nhắn phản hồi.',
        });
      }
    });

    socket.on('admin:typing', (payload) => {
      if (!socket.data.isAdmin) return;
      const targetDeviceId = String((payload && payload.deviceId) || '').trim();
      if (!targetDeviceId) return;
      io.to(`chat:${targetDeviceId}`).emit('chat:typing', {
        deviceId: targetDeviceId,
        sender: 'admin',
        isTyping: Boolean(payload && payload.isTyping),
      });
    });

    socket.on('admin:clear_chat_room', async (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      if (!socket.data.isAdmin) {
        return reply({ ok: false, error: 'Không có quyền Quản trị viên.' });
      }
      const targetDeviceId = String((payload && payload.deviceId) || '').trim();
      if (!targetDeviceId) {
        return reply({ ok: false, error: 'Thiếu mã phòng chat.' });
      }

      const deleted = chatStore.deleteRoom(targetDeviceId);
      if (deleted) {
        io.to(`chat:${targetDeviceId}`).emit('chat:room_expired', {
          deviceId: targetDeviceId,
          reason: 'cleared_by_admin',
          message: 'Phòng chat đã được Admin kết thúc và dọn dẹp.',
        });
        io.to('admins').emit('chat:room_expired', {
          deviceId: targetDeviceId,
          reason: 'cleared_by_admin',
        });
        broadcastAdminChatRooms();
        await broadcastAdminNotifications();
      }
      return reply({ ok: true, deleted });
    });

    socket.on('disconnect', () => {
      if (socket.data.isAdmin) {
        // Đợi 1 tick để adapter cập nhật rời phòng rồi báo lại trạng thái Admin online/offline
        setImmediate(() => broadcastAdminPresence());
      } else if (socket.data.deviceId && chatStore.getRoom(socket.data.deviceId)) {
        setImmediate(() => broadcastAdminChatRooms());
      }
    });
  });

  return io;
}

module.exports = {
  initSocketServer,
  getIo,
  computeAdminNotifications,
  broadcastAdminNotifications,
  broadcastAdminChatRooms,
  notifyNewPendingRequest,
  notifyDeviceApproved,
  notifyDeviceRevoked,
  notifySessionReplaced,
};
