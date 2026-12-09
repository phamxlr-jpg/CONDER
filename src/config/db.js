const mongoose = require('mongoose');
const Settings = require('../models/Settings');
const AppItem = require('../models/AppItem');

const DEFAULT_APPS = [
  {
    slug: 'triet-hoc',
    title: 'Triết học',
    description: 'Ôn thi & trắc nghiệm',
    icon: 'book',
    order: 1,
    sourceType: 'empty',
    url: '',
    htmlContent: '',
    htmlFileName: '',
  },
  {
    slug: 'quan-ly-du-an',
    title: 'Quản lý dự án',
    description: 'Bài tập & đề thi',
    icon: 'clipboard',
    order: 2,
    sourceType: 'empty',
    url: '',
    htmlContent: '',
    htmlFileName: '',
  },
  {
    slug: 'tu-duy-he-thong',
    title: 'Tư duy hệ thống',
    description: 'Kiến thức & ứng dụng',
    icon: 'network',
    order: 3,
    sourceType: 'empty',
    url: '',
    htmlContent: '',
    htmlFileName: '',
  },
  {
    slug: 'tieng-anh',
    title: 'Tiếng Anh',
    description: 'Ngữ pháp & luyện đề',
    icon: 'headphones',
    order: 4,
    sourceType: 'empty',
    url: '',
    htmlContent: '',
    htmlFileName: '',
  },
  {
    slug: 'lexitype',
    title: 'LexiType',
    description: 'Tập đánh máy & học tiếng Anh',
    icon: 'keyboard',
    order: 5,
    sourceType: 'empty',
    url: '',
    htmlContent: '',
    htmlFileName: '',
  },
];

let dbReady = false;
let lastDbError = null;

function isDbConnected() {
  return dbReady && mongoose.connection.readyState === 1;
}

function getLastDbError() {
  return lastDbError;
}

async function seedDefaultData() {
  const defaultReferralCode = (process.env.REFERRAL_CODE || '123456').trim() || '123456';
  const parsedLimit = Number.parseInt(process.env.MAX_ONLINE_USERS || '50', 10);
  const defaultMaxOnline = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 50;

  await Settings.findOneAndUpdate(
    { key: 'global' },
    {
      $setOnInsert: {
        key: 'global',
        referralCode: defaultReferralCode,
        maxOnlineUsers: defaultMaxOnline,
      },
    },
    { upsert: true, returnDocument: 'after' }
  );

  const existingAppsCount = await AppItem.countDocuments();
  if (existingAppsCount === 0) {
    await AppItem.insertMany(DEFAULT_APPS, { ordered: true });
    console.log('[DB] Đã khởi tạo 5 thẻ môn học mặc định trong collection Apps.');
  }
}

async function getGlobalSettings() {
  let settings = await Settings.findOne({ key: 'global' });
  if (!settings) {
    await seedDefaultData();
    settings = await Settings.findOne({ key: 'global' });
  }
  return settings;
}

async function connectDatabase() {
  const uri = (process.env.MONGODB_URI || '').trim();
  if (!uri) {
    dbReady = false;
    lastDbError = 'Biến môi trường MONGODB_URI chưa được thiết lập.';
    console.warn('[DB] Cảnh báo: MONGODB_URI chưa được cấu hình. Server vẫn khởi động nhưng API cần MongoDB sẽ trả mã 503.');
    return false;
  }

  mongoose.set('strictQuery', true);
  mongoose.set('bufferCommands', false);

  mongoose.connection.on('connected', () => {
    dbReady = true;
    lastDbError = null;
  });

  mongoose.connection.on('disconnected', () => {
    dbReady = false;
  });

  mongoose.connection.on('error', (err) => {
    dbReady = false;
    lastDbError = err.message;
    console.error('[DB] Lỗi kết nối MongoDB:', err.message);
  });

  try {
    await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 10000,
      socketTimeoutMS: 45000,
    });
    dbReady = true;
    lastDbError = null;
    console.log('[DB] Kết nối MongoDB Atlas thành công.');
    await seedDefaultData();
    return true;
  } catch (err) {
    dbReady = false;
    lastDbError = err.message;
    console.error('[DB] Không thể kết nối MongoDB Atlas:', err.message);
    return false;
  }
}

module.exports = {
  DEFAULT_APPS,
  connectDatabase,
  seedDefaultData,
  getGlobalSettings,
  isDbConnected,
  getLastDbError,
};
