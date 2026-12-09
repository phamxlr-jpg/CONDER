const mongoose = require('mongoose');

const deviceSchema = new mongoose.Schema(
  {
    deviceId: {
      type: String,
      required: true,
      unique: true,
      index: true,
      trim: true,
      maxlength: 128,
    },
    nickname: {
      type: String,
      required: true,
      trim: true,
      maxlength: 60,
    },
    os: {
      type: String,
      required: true,
      enum: ['iOS', 'Android', 'Windows', 'macOS', 'Linux', 'PC'],
    },
    status: {
      type: String,
      required: true,
      enum: ['pending', 'approved'],
      default: 'pending',
      index: true,
    },
    lastActive: {
      type: Date,
      default: null,
      index: true,
    },
  },
  {
    collection: 'Devices',
    timestamps: true,
  }
);

deviceSchema.index({ status: 1, lastActive: -1 });

module.exports = mongoose.model('Devices', deviceSchema);
