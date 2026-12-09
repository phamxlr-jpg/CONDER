const mongoose = require('mongoose');

const appItemSchema = new mongoose.Schema(
  {
    slug: {
      type: String,
      unique: true,
      sparse: true,
      trim: true,
      maxlength: 80,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    description: {
      type: String,
      trim: true,
      default: '',
      maxlength: 200,
    },
    icon: {
      type: String,
      trim: true,
      default: 'book',
      enum: ['book', 'clipboard', 'network', 'headphones', 'keyboard', 'globe'],
    },
    order: {
      type: Number,
      default: 0,
      index: true,
    },
    sourceType: {
      type: String,
      required: true,
      enum: ['url', 'html_file', 'empty'],
      default: 'empty',
    },
    url: {
      type: String,
      trim: true,
      default: '',
      maxlength: 2048,
    },
    htmlContent: {
      type: String,
      default: '',
    },
    htmlFileName: {
      type: String,
      trim: true,
      default: '',
      maxlength: 255,
    },
  },
  {
    collection: 'Apps',
    timestamps: true,
  }
);

module.exports = mongoose.model('Apps', appItemSchema);
