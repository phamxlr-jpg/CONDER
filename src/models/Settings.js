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
    vapidPublicKey: {
      type: String,
      trim: true,
      default: '',
    },
    vapidPrivateKey: {
      type: String,
      trim: true,
      default: '',
    },
    adminPushSubscriptions: {
      type: [
        new mongoose.Schema(
          {
            endpoint: { type: String, required: true, trim: true },
            keys: {
              p256dh: { type: String, required: true },
              auth: { type: String, required: true },
            },
            deviceLabel: { type: String, trim: true, default: '' },
            createdAt: { type: Date, default: Date.now },
            updatedAt: { type: Date, default: Date.now },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
  },
  {
    collection: 'Settings',
    timestamps: true,
  }
);

module.exports = mongoose.model('Settings', settingsSchema);
