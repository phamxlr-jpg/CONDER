const mongoose = require('mongoose');

const settingsSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: 'global',
      trim: true,
    },
    referralCode: {
      type: String,
      required: true,
      trim: true,
      default: () => process.env.REFERRAL_CODE || '123456',
    },
    maxOnlineUsers: {
      type: Number,
      required: true,
      min: 1,
      max: 100000,
      default: () => {
        const parsed = Number.parseInt(process.env.MAX_ONLINE_USERS || '50', 10);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 50;
      },
    },
  },
  {
    collection: 'Settings',
    timestamps: true,
  }
);

module.exports = mongoose.model('Settings', settingsSchema);
