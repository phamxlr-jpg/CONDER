const ALLOWED_OS = new Set(['iOS', 'Android', 'Windows', 'macOS', 'Linux', 'PC']);

/**
 * Chuẩn hóa hệ điều hành thiết bị: nhận diện cả di động ('iOS', 'Android')
 * lẫn máy tính ('Windows', 'macOS', 'Linux', 'PC').
 */
function normalizeOs(rawOs, userAgent = '') {
  if (ALLOWED_OS.has(rawOs)) {
    return rawOs;
  }

  const source = `${rawOs || ''} ${userAgent || ''}`;

  // Di động ưu tiên kiểm tra trước để Android không bị lẫn với Linux
  if (/iPhone|iPad|iPod|\biOS\b/i.test(source)) {
    return 'iOS';
  }
  if (/Android/i.test(source)) {
    return 'Android';
  }
  if (/Windows|Win32|Win64|WOW64/i.test(source)) {
    return 'Windows';
  }
  if (/Macintosh|Mac OS X|macOS|Darwin/i.test(source)) {
    return 'macOS';
  }
  if (/Linux|X11|Ubuntu|CrOS/i.test(source)) {
    return 'Linux';
  }
  if (/PC|Desktop/i.test(source)) {
    return 'PC';
  }

  return 'PC';
}

module.exports = {
  ALLOWED_OS,
  normalizeOs,
};
