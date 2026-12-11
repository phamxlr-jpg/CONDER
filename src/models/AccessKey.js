const crypto = require('node:crypto');
const mongoose = require('mongoose');

// Bảng ký tự tối ưu 32 ký tự dễ đọc (loại bỏ 0/O, 1/I/L tránh nhầm khi nhập trên điện thoại)
// 8 ký tự = 32^8 = hơn 1.099 tỷ tổ hợp, ngắn gọn mà cực kỳ an toàn chống dò key
const KEY_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const KEY_LENGTH = 8;
const DEFAULT_MAX_ACTIVATIONS = 3;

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

/**
 * Chuẩn hóa thông tin kích hoạt cho cả dữ liệu Key cũ (trước nâng cấp) lẫn Key mới.
 */
function getEffectiveActivationState(doc) {
  const maxActivations =
    doc && Number.isFinite(doc.maxActivations) && doc.maxActivations >= 1
      ? doc.maxActivations
      : DEFAULT_MAX_ACTIVATIONS;

  let activationCount = 0;
  if (doc && typeof doc.activationCount === 'number' && Number.isFinite(doc.activationCount)) {
    activationCount = Math.max(0, Math.floor(doc.activationCount));
  } else if (doc && (doc.status === 'active' || doc.status === 'locked' || doc.activatedAt)) {
    activationCount = 1;
  }

  return {
    activationCount,
    maxActivations,
    lastActiveAt: (doc && (doc.lastActiveAt || doc.lastUsedAt || doc.activatedAt)) || null,
    lastOs: (doc && doc.lastOs) || '',
  };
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
      enum: ['unused', 'active', 'locked', 'revoked'],
      default: 'unused',
      index: true,
    },
    // Phiên sống duy nhất (crypto random 32 bytes = 64 hex) lưu bền vững trên MongoDB
    activeSessionId: {
      type: String,
      trim: true,
      default: '',
      index: true,
      maxlength: 128,
    },
    activationCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    maxActivations: {
      type: Number,
      default: DEFAULT_MAX_ACTIVATIONS,
      min: 1,
      max: 100,
    },
    lastOs: {
      type: String,
      trim: true,
      default: '',
      maxlength: 32,
    },
    lastActiveAt: {
      type: Date,
      default: null,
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

accessKeySchema.statics.DEFAULT_MAX_ACTIVATIONS = DEFAULT_MAX_ACTIVATIONS;
accessKeySchema.statics.normalizeKeyCode = normalizeKeyCode;
accessKeySchema.statics.formatKeyCode = formatKeyCode;
accessKeySchema.statics.generateShortKeyCode = generateShortKeyCode;
accessKeySchema.statics.getEffectiveActivationState = getEffectiveActivationState;

module.exports = mongoose.model('AccessKeys', accessKeySchema);
