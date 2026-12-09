const crypto = require('node:crypto');

const DEFAULT_CHAT_TTL_MS = 45 * 60 * 1000; // 45 phút không hoạt động -> tự động xóa sạch
const MAX_MESSAGES_PER_ROOM = 200;
const MAX_TEXT_LENGTH = 2000;
const MAX_IMAGE_DATA_URL_BYTES = 4.5 * 1024 * 1024; // ~4.5 MB base64 trong RAM
const ALLOWED_IMAGE_REGEX = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;

function getChatTtlMs() {
  const custom = Number.parseInt(process.env.CHAT_TTL_MS || '', 10);
  return Number.isFinite(custom) && custom >= 1000 ? custom : DEFAULT_CHAT_TTL_MS;
}

function buildRoomCode(deviceId) {
  const clean = String(deviceId || '')
    .replace(/[^A-Z0-9]/gi, '')
    .slice(-4)
    .toUpperCase();
  return `#STU-${clean || '0000'}`;
}

class InMemoryChatStore {
  constructor() {
    /** @type {Map<string, object>} */
    this.rooms = new Map();
    this.onExpireCallback = null;
  }

  setOnExpire(callback) {
    this.onExpireCallback = typeof callback === 'function' ? callback : null;
  }

  _scheduleExpiration(room) {
    if (room.timeoutHandle) {
      clearTimeout(room.timeoutHandle);
      room.timeoutHandle = null;
    }

    const ttlMs = getChatTtlMs();
    room.lastActivityAt = Date.now();
    room.expiresAt = room.lastActivityAt + ttlMs;

    room.timeoutHandle = setTimeout(() => {
      this._expireRoom(room.deviceId);
    }, ttlMs);

    if (typeof room.timeoutHandle.unref === 'function') {
      room.timeoutHandle.unref();
    }
  }

  _expireRoom(deviceId) {
    const room = this.rooms.get(deviceId);
    if (!room) return;

    if (room.timeoutHandle) {
      clearTimeout(room.timeoutHandle);
      room.timeoutHandle = null;
    }

    const hadUnread = room.unreadByAdmin || 0;
    // Giải phóng toàn bộ tin nhắn & dữ liệu ảnh khỏi RAM
    room.messages = [];
    this.rooms.delete(deviceId);

    if (this.onExpireCallback) {
      this.onExpireCallback({
        deviceId,
        roomCode: room.roomCode,
        nickname: room.nickname,
        clearedUnread: hadUnread,
        reason: 'inactivity_timeout',
      });
    }
  }

  _serializeSummary(room) {
    const lastMsg = room.messages[room.messages.length - 1] || null;
    const remainingMs = Math.max(0, room.expiresAt - Date.now());
    return {
      deviceId: room.deviceId,
      roomCode: room.roomCode,
      nickname: room.nickname,
      os: room.os,
      unreadByAdmin: room.unreadByAdmin,
      messageCount: room.messages.length,
      lastActivityAt: room.lastActivityAt,
      expiresAt: room.expiresAt,
      remainingMs,
      lastMessagePreview: lastMsg
        ? lastMsg.text
          ? lastMsg.text.slice(0, 80)
          : '[Hình ảnh]'
        : '',
      lastMessageSender: lastMsg ? lastMsg.sender : null,
    };
  }

  _serializeFull(room) {
    return {
      ...this._serializeSummary(room),
      messages: room.messages.map((m) => ({
        id: m.id,
        sender: m.sender,
        senderName: m.senderName,
        text: m.text,
        imageDataUrl: m.imageDataUrl,
        imageName: m.imageName,
        createdAt: m.createdAt,
      })),
    };
  }

  validatePayload({ text, imageDataUrl, imageName }) {
    const cleanText = String(text || '').trim();
    const cleanImage = String(imageDataUrl || '').trim();
    const cleanImageName = String(imageName || '').trim().slice(0, 120);

    if (!cleanText && !cleanImage) {
      throw new Error('Vui lòng nhập nội dung tin nhắn hoặc chọn hình ảnh.');
    }

    if (cleanText.length > MAX_TEXT_LENGTH) {
      throw new Error(`Tin nhắn tối đa ${MAX_TEXT_LENGTH} ký tự.`);
    }

    if (cleanImage) {
      if (Buffer.byteLength(cleanImage, 'utf8') > MAX_IMAGE_DATA_URL_BYTES) {
        throw new Error('Dung lượng ảnh vượt quá giới hạn cho phép (tối đa 4MB).');
      }
      if (!ALLOWED_IMAGE_REGEX.test(cleanImage)) {
        throw new Error('Định dạng hình ảnh không hợp lệ (chỉ hỗ trợ PNG, JPG, WEBP, GIF).');
      }
    }

    return {
      text: cleanText,
      imageDataUrl: cleanImage || '',
      imageName: cleanImage ? cleanImageName || 'image.jpg' : '',
    };
  }

  addMessage({ deviceId, nickname, os, sender, text, imageDataUrl, imageName }) {
    const cleanPayload = this.validatePayload({ text, imageDataUrl, imageName });
    let room = this.rooms.get(deviceId);

    if (!room) {
      room = {
        deviceId,
        roomCode: buildRoomCode(deviceId),
        nickname: nickname || 'Học viên',
        os: os || 'Android',
        messages: [],
        unreadByAdmin: 0,
        lastActivityAt: Date.now(),
        expiresAt: Date.now() + getChatTtlMs(),
        timeoutHandle: null,
      };
      this.rooms.set(deviceId, room);
    } else {
      if (nickname) room.nickname = nickname;
      if (os) room.os = os;
    }

    const message = {
      id: crypto.randomUUID(),
      sender: sender === 'admin' ? 'admin' : 'user',
      senderName: sender === 'admin' ? 'Admin (Hỗ trợ)' : room.nickname,
      text: cleanPayload.text,
      imageDataUrl: cleanPayload.imageDataUrl,
      imageName: cleanPayload.imageName,
      createdAt: new Date().toISOString(),
    };

    room.messages.push(message);
    if (room.messages.length > MAX_MESSAGES_PER_ROOM) {
      room.messages.splice(0, room.messages.length - MAX_MESSAGES_PER_ROOM);
    }

    if (sender === 'user') {
      room.unreadByAdmin += 1;
    } else {
      room.unreadByAdmin = 0;
    }

    // Đặt lại bộ đếm 45 phút kể từ tin nhắn gần nhất
    this._scheduleExpiration(room);

    return {
      message,
      room: this._serializeFull(room),
      summary: this._serializeSummary(room),
    };
  }

  getRoom(deviceId) {
    const room = this.rooms.get(deviceId);
    if (!room) return null;
    if (room.expiresAt <= Date.now()) {
      this._expireRoom(deviceId);
      return null;
    }
    return this._serializeFull(room);
  }

  markRoomRead(deviceId) {
    const room = this.rooms.get(deviceId);
    if (!room) return null;
    room.unreadByAdmin = 0;
    return this._serializeFull(room);
  }

  listRoomSummaries() {
    const now = Date.now();
    const list = [];
    for (const [deviceId, room] of this.rooms.entries()) {
      if (room.expiresAt <= now) {
        this._expireRoom(deviceId);
        continue;
      }
      list.push(this._serializeSummary(room));
    }
    // Ưu tiên phòng có tin chưa đọc và mới hoạt động nhất lên đầu
    list.sort((a, b) => {
      if ((b.unreadByAdmin > 0) !== (a.unreadByAdmin > 0)) {
        return b.unreadByAdmin > 0 ? 1 : -1;
      }
      return b.lastActivityAt - a.lastActivityAt;
    });
    return list;
  }

  getTotalUnreadCount() {
    let total = 0;
    for (const room of this.rooms.values()) {
      total += room.unreadByAdmin || 0;
    }
    return total;
  }

  deleteRoom(deviceId) {
    const room = this.rooms.get(deviceId);
    if (!room) return false;
    if (room.timeoutHandle) {
      clearTimeout(room.timeoutHandle);
      room.timeoutHandle = null;
    }
    room.messages = [];
    this.rooms.delete(deviceId);
    return true;
  }

  clearAllTimers() {
    for (const room of this.rooms.values()) {
      if (room.timeoutHandle) {
        clearTimeout(room.timeoutHandle);
        room.timeoutHandle = null;
      }
      room.messages = [];
    }
    this.rooms.clear();
  }
}

const chatStore = new InMemoryChatStore();

module.exports = {
  chatStore,
  DEFAULT_CHAT_TTL_MS,
  getChatTtlMs,
  buildRoomCode,
};
