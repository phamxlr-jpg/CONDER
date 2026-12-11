const crypto = require('node:crypto');
const mongoose = require('mongoose');

// Bảng ký tự tối ưu 32 ký tự dễ đọc (loại bỏ 0/O, 1/I/L tránh nhầm khi nhập trên điện thoại)
// 8 ký tự = 32^8 = hơn 1.099 tỷ tổ hợp, ngắn gọn mà cực kỳ an toàn chống dò key
const KEY_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const KEY_LENGTH = 8;

function normalizeKeyCode(raw) {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .trim();
}

function formatKeyCode(normalized) {
  const clean = normalizeKeyCode(normalized);
  if (clean.length <= 4) return clean;
  return `${clean.slice(0, 4)}-${clean.slice(4)}`;
}

function generateShortKeyCode() {
  const bytes = crypto.randomBytes(KEY_LENGTH);
  let code = '';
  for (let i = 0; i < KEY_LENGTH; i += 1) {
    // 256 chia hết cho 32 nên dùng bitmask & 31 hoàn toàn không lệch phân phối
    code += KEY_ALPHABET[bytes[i] & 31];
  }
  return code;
}

const accessKeySchema = new mongoose.Schema(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      index: true,
      uppercase: true,
      trim: true,
      maxlength: 24,
    },
    note: {
      type: String,
      trim: true,
      default: '',
      maxlength: 80,
    },
    status: {
      type: String,
      required: true,
      enum: ['unused', 'active'],
      default: 'unused',
      index: true,
    },
    boundDeviceId: {
      type: String,
      trim: true,
      default: '',
      index: true,
    },
    boundFingerprint: {
      type: String,
      trim: true,
      default: '',
      maxlength: 128,
    },
    boundProofNonce: {
      type: String,
      trim: true,
      default: '',
      maxlength: 64,
    },
    boundNickname: {
      type: String,
      trim: true,
      default: '',
      maxlength: 60,
    },
    activatedAt: {
      type: Date,
      default: null,
    },
    lastUsedAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: 'AccessKeys',
    timestamps: true,
  }
);

accessKeySchema.statics.normalizeKeyCode = normalizeKeyCode;
accessKeySchema.statics.formatKeyCode = formatKeyCode;
accessKeySchema.statics.generateShortKeyCode = generateShortKeyCode;

module.exports = mongoose.model('AccessKeys', accessKeySchema);
