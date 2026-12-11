(() => {
  'use strict';

  const DEVICE_ID_STORAGE_KEY = 'portal_hoc_tap_device_id';
  const KEY_SESSION_STORAGE_KEY = 'portal_hoc_tap_key_session_id';
  const APP_INSTALLED_STORAGE_KEY = 'portal_hoc_tap_app_installed';
  const HEARTBEAT_INTERVAL_MS = 20000; // Ping mỗi 20 giây đếm người online
  const PENDING_FALLBACK_POLL_MS = 30000; // Socket.io mở khóa tức thì; poll chậm làm dự phòng mạng chập chờn
  const MAX_HTML_FILE_BYTES = 12 * 1024 * 1024;
  const MAX_RAW_IMAGE_BYTES = 12 * 1024 * 1024;
  const IFRAME_GUARD_SCRIPT =
    "<script>if (window.self === window.top) window.location.replace('/');</script>";

  const state = {
    deviceId: '',
    keySessionId: '',
    sessionReplacedHandling: false,
    deviceFingerprint: '',
    detectedOs: 'iOS',
    welcomeMode: 'referral',
    appInstalled: false,
    isAdmin: false,
    overCapacity: false,
    onlineCount: 0,
    maxOnlineUsers: 50,
    pendingCount: 0,
    unreadChatCount: 0,
    totalNotifications: 0,
    adminOnline: false,
    device: null,
    apps: [],
    adminOverview: null,
    adminKeys: [],
    adminManageSubtab: 'devices',
    adminDeviceFilter: 'all',
    adminDeviceSearch: '',
    adminKeyFilter: 'all',
    adminKeySearch: '',
    lastGeneratedKeys: [],
    adminActiveTab: 'requests',
    adminChatRooms: [],
    adminActiveRoomId: '',
    adminActiveRoom: null,
    adminChatDraftImage: null,
    userChatOpen: false,
    userChat: {
      roomCode: '#STU-0000',
      messages: [],
      expiresAt: null,
    },
    userChatDraftImage: null,
    socket: null,
    deferredInstallPrompt: null,
    swReadyPromise: null,
    handledInitialDeepLink: false,
    adminPushSubscribed: false,
    heartbeatTimer: null,
    pendingPollTimer: null,
    countdownTimer: null,
    userTypingTimer: null,
    adminTypingTimer: null,
    userTypingSendTimeout: null,
    adminTypingSendTimeout: null,
    currentBlobUrl: null,
    toastTimer: null,
    editDraft: {
      appId: '',
      sourceType: 'empty',
      htmlContent: '',
      htmlFileName: '',
      existingHtmlSize: 0,
    },
  };

  const $ = (id) => document.getElementById(id);

  const views = {
    loading: $('view-loading'),
    welcome: $('view-welcome'),
    pending: $('view-pending'),
    portal: $('view-portal'),
  };

  // --- SVG Icons cho 5 thẻ môn học mặc định ---
  const APP_ICONS = {
    book: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M2 5.5A2.5 2.5 0 0 1 4.5 3H9a3 3 0 0 1 3 3v14a2.5 2.5 0 0 0-2.5-2.5H4.5A2.5 2.5 0 0 1 2 15V5.5z"/>
      <path d="M22 5.5A2.5 2.5 0 0 0 19.5 3H15a3 3 0 0 0-3 3v14a2.5 2.5 0 0 1 2.5-2.5h5A2.5 2.5 0 0 0 22 15V5.5z"/>
    </svg>`,
    clipboard: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="5" y="4" width="14" height="17" rx="2"/>
      <path d="M9 4.5h6a1 1 0 0 0 1-1V3a1 1 0 0 0-1-1H9a1 1 0 0 0-1 1v.5a1 1 0 0 0 1 1z"/>
      <path d="M8.5 10.5l1.3 1.3 2.2-2.3"/>
      <line x1="13.5" y1="10.5" x2="16" y2="10.5"/>
      <path d="M8.5 15l1.3 1.3 2.2-2.3"/>
      <line x1="13.5" y1="15" x2="16" y2="15"/>
    </svg>`,
    network: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="2.2"/>
      <circle cx="5.5" cy="7.5" r="2"/>
      <circle cx="18.5" cy="6.5" r="2"/>
      <circle cx="6" cy="17.5" r="2"/>
      <circle cx="18" cy="17.5" r="2"/>
      <line x1="7.2" y1="8.7" x2="10.1" y2="10.7"/>
      <line x1="16.8" y1="7.7" x2="13.8" y2="10.5"/>
      <line x1="7.5" y1="16" x2="10.3" y2="13.4"/>
      <line x1="16.4" y1="16.2" x2="13.7" y2="13.5"/>
    </svg>`,
    headphones: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M4 13v-1a8 8 0 0 1 16 0v1"/>
      <rect x="2.5" y="13" width="3.5" height="6" rx="1.5"/>
      <rect x="18" y="13" width="3.5" height="6" rx="1.5"/>
      <path d="M8.5 13.5h7v5.5h-7z"/>
      <line x1="12" y1="13.5" x2="12" y2="19"/>
    </svg>`,
    keyboard: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="2.5" y="6" width="19" height="12" rx="2.5"/>
      <line x1="6" y1="10" x2="6.01" y2="10"/>
      <line x1="9" y1="10" x2="9.01" y2="10"/>
      <line x1="12" y1="10" x2="12.01" y2="10"/>
      <line x1="15" y1="10" x2="15.01" y2="10"/>
      <line x1="18" y1="10" x2="18.01" y2="10"/>
      <line x1="7" y1="14" x2="17" y2="14"/>
    </svg>`,
    globe: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9"/>
      <line x1="3" y1="12" x2="21" y2="12"/>
      <path d="M12 3a13.5 13.5 0 0 1 0 18"/>
      <path d="M12 3a13.5 13.5 0 0 0 0 18"/>
    </svg>`,
  };

  const PENCIL_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 20h9"/>
    <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/>
  </svg>`;

  // --- Utilities & Multi-layer Device Identity (localStorage + IndexedDB + Hardware Fingerprint) ---
  function generateDeviceId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return `DEV-${window.crypto.randomUUID().toUpperCase()}`;
    }
    const rand = Math.random().toString(16).slice(2) + Date.now().toString(16);
    return `DEV-${rand.slice(0, 20).toUpperCase()}`;
  }

  function idbOpenDeviceStore() {
    return new Promise((resolve) => {
      if (!('indexedDB' in window)) return resolve(null);
      try {
        const req = window.indexedDB.open('portal_hoc_tap_identity', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('meta')) {
            db.createObjectStore('meta');
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function readDeviceIdFromIdb() {
    const db = await idbOpenDeviceStore();
    if (!db) return '';
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('meta', 'readonly');
        const req = tx.objectStore('meta').get(DEVICE_ID_STORAGE_KEY);
        req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result.trim() : '');
        req.onerror = () => resolve('');
      } catch {
        resolve('');
      }
    });
  }

  async function saveDeviceIdEverywhere(deviceId) {
    if (!deviceId) return;
    try {
      window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, deviceId);
    } catch {
      // ignore storage quota/private mode errors
    }
    const db = await idbOpenDeviceStore();
    if (!db) return;
    await new Promise((resolve) => {
      try {
        const tx = db.transaction('meta', 'readwrite');
        tx.objectStore('meta').put(deviceId, DEVICE_ID_STORAGE_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async function getOrCreateDeviceId(forceReset = false) {
    let saved = '';
    if (!forceReset) {
      try {
        saved = (window.localStorage.getItem(DEVICE_ID_STORAGE_KEY) || '').trim();
      } catch {
        saved = '';
      }
      if (saved.length < 8) {
        saved = await readDeviceIdFromIdb();
      }
      if (saved.length >= 8) {
        await saveDeviceIdEverywhere(saved);
        return saved;
      }
    }
    const created = generateDeviceId();
    await saveDeviceIdEverywhere(created);
    return created;
  }

  async function readMetaFromIdb(key) {
    const db = await idbOpenDeviceStore();
    if (!db) return '';
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('meta', 'readonly');
        const req = tx.objectStore('meta').get(key);
        req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : '');
        req.onerror = () => resolve('');
      } catch {
        resolve('');
      }
    });
  }

  async function saveMetaToIdb(key, value) {
    const db = await idbOpenDeviceStore();
    if (!db) return;
    await new Promise((resolve) => {
      try {
        const tx = db.transaction('meta', 'readwrite');
        tx.objectStore('meta').put(String(value), key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async function deleteMetaFromIdb(key) {
    const db = await idbOpenDeviceStore();
    if (!db) return;
    await new Promise((resolve) => {
      try {
        const tx = db.transaction('meta', 'readwrite');
        tx.objectStore('meta').delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async function loadKeySessionId() {
    let saved = '';
    try {
      saved = (window.localStorage.getItem(KEY_SESSION_STORAGE_KEY) || '').trim();
    } catch {
      saved = '';
    }
    if (saved.length < 16) {
      saved = (await readMetaFromIdb(KEY_SESSION_STORAGE_KEY)).trim();
    }
    if (saved.length >= 16) {
      await saveKeySessionIdEverywhere(saved);
      return saved;
    }
    return '';
  }

  async function saveKeySessionIdEverywhere(sessionId) {
    const clean = String(sessionId || '').trim();
    state.keySessionId = clean;
    try {
      if (clean) {
        window.localStorage.setItem(KEY_SESSION_STORAGE_KEY, clean);
      } else {
        window.localStorage.removeItem(KEY_SESSION_STORAGE_KEY);
      }
    } catch {
      // ignore
    }
    if (clean) {
      await saveMetaToIdb(KEY_SESSION_STORAGE_KEY, clean);
    } else {
      await deleteMetaFromIdb(KEY_SESSION_STORAGE_KEY);
    }
  }

  async function clearKeySessionIdEverywhere() {
    await saveKeySessionIdEverywhere('');
  }

  async function markAppInstalledEverywhere() {
    state.appInstalled = true;
    try {
      window.localStorage.setItem(APP_INSTALLED_STORAGE_KEY, '1');
    } catch {
      // ignore
    }
    await saveMetaToIdb(APP_INSTALLED_STORAGE_KEY, '1');
    updateInstallButtonsUI();
  }

  async function detectAppInstalledState() {
    if (isStandaloneApp()) {
      await markAppInstalledEverywhere();
      return true;
    }

    let flagged = false;
    try {
      if (window.localStorage.getItem(APP_INSTALLED_STORAGE_KEY) === '1') {
        flagged = true;
      }
    } catch {
      // ignore
    }

    if (!flagged) {
      const idbVal = await readMetaFromIdb(APP_INSTALLED_STORAGE_KEY);
      if (idbVal === '1') flagged = true;
    }

    if (!flagged && typeof navigator.getInstalledRelatedApps === 'function') {
      try {
        const related = await navigator.getInstalledRelatedApps();
        if (Array.isArray(related) && related.length > 0) {
          flagged = true;
        }
      } catch {
        // ignore
      }
    }

    if (flagged) {
      await markAppInstalledEverywhere();
      return true;
    }

    state.appInstalled = false;
    return false;
  }

  async function hashHex(input) {
    const text = String(input || '');
    if (window.crypto && window.crypto.subtle && typeof TextEncoder !== 'undefined') {
      try {
        const buf = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return Array.from(new Uint8Array(buf))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
      } catch {
        // fallback below
      }
    }
    // Fallback FNV-1a 64-bit hex cho môi trường không có crypto.subtle
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < text.length; i += 1) {
      const c = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  }

  async function computeDeviceFingerprint() {
    let gpu = '';
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
      if (gl) {
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        if (dbg) {
          gpu = `${gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL)}|${gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)}`;
        }
      }
    } catch {
      gpu = '';
    }

    let tz = '';
    try {
      tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch {
      tz = '';
    }

    const rawSignals = [
      `${screen.width}x${screen.height}x${screen.colorDepth}`,
      String(window.devicePixelRatio || 1),
      String(navigator.hardwareConcurrency || ''),
      String(navigator.maxTouchPoints || 0),
      String(navigator.language || ''),
      tz,
      gpu,
    ].join('||');

    return hashHex(rawSignals);
  }

  function formatKeyInputDisplay(raw) {
    const clean = String(raw || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 12);
    if (clean.length <= 4) return clean;
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }

  function detectClientOs() {
    const ua = navigator.userAgent || '';
    const platform =
      (navigator.userAgentData && navigator.userAgentData.platform) ||
      navigator.platform ||
      '';
    const isAppleTouch = platform === 'MacIntel' && navigator.maxTouchPoints > 1;

    if (/iPhone|iPad|iPod/i.test(ua) || isAppleTouch) {
      return 'iOS';
    }
    if (/Android/i.test(ua)) {
      return 'Android';
    }
    if (/Win/i.test(platform) || /Windows/i.test(ua)) {
      return 'Windows';
    }
    if (/Mac/i.test(platform) || /Macintosh|Mac OS X/i.test(ua)) {
      return 'macOS';
    }
    if (/Linux|X11|CrOS/i.test(platform) || /Linux|X11|CrOS/i.test(ua)) {
      return 'Linux';
    }
    return 'PC';
  }

  function isDesktopOs(osName) {
    return osName === 'Windows' || osName === 'macOS' || osName === 'Linux' || osName === 'PC';
  }

  function applyDeviceIcon(svgId, osName) {
    const svg = $(svgId);
    if (!svg) return;
    if (isDesktopOs(osName)) {
      svg.innerHTML =
        '<rect x="3" y="4" width="18" height="12" rx="2"/><line x1="2" y1="20" x2="22" y2="20"/>';
    } else {
      svg.innerHTML =
        '<rect x="6" y="2.5" width="12" height="19" rx="2.5"/><line x1="12" y1="18" x2="12.01" y2="18"/>';
    }
  }

  function shortDeviceCode(deviceId) {
    if (!deviceId) return '#STU-0000';
    const clean = deviceId.replace(/[^A-Z0-9]/gi, '').slice(-4).toUpperCase();
    return `#STU-${clean || '0000'}`;
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatRelativeTime(isoDate) {
    if (!isoDate) return 'Chưa rõ';
    const diffSec = Math.max(0, Math.floor((Date.now() - new Date(isoDate).getTime()) / 1000));
    if (diffSec < 60) return `${diffSec} giây trước`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin} phút trước`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr} giờ trước`;
    return new Date(isoDate).toLocaleDateString('vi-VN');
  }

  function formatClockTime(isoDate) {
    if (!isoDate) return '';
    try {
      return new Date(isoDate).toLocaleTimeString('vi-VN', {
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return '';
    }
  }

  function formatRemainingMinutes(expiresAt) {
    if (!expiresAt) return '45p';
    const remainingMs = Math.max(0, expiresAt - Date.now());
    if (remainingMs <= 0) return '0p';
    if (remainingMs < 60000) return `${Math.max(1, Math.ceil(remainingMs / 1000))}s`;
    return `${Math.ceil(remainingMs / 60000)}p`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(message, isError = false) {
    const toast = $('toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.toggle('is-error', Boolean(isError));
    toast.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      toast.classList.add('hidden');
    }, 3400);
  }

  function showInlineError(elementId, message) {
    const el = $(elementId);
    if (!el) return;
    if (!message) {
      el.textContent = '';
      el.classList.add('hidden');
      return;
    }
    el.textContent = message;
    el.classList.remove('hidden');
  }

  function isSessionReplacedError(err) {
    return Boolean(
      err &&
        err.status === 401 &&
        err.data &&
        err.data.code === 'SESSION_REPLACED'
    );
  }

  async function handleSessionReplaced(customMessage = '') {
    if (state.isAdmin || state.sessionReplacedHandling) return;
    state.sessionReplacedHandling = true;
    try {
      stopTimers();
      closeViewer();
      closeStudentChat();
      closeAllModals();
      await clearKeySessionIdEverywhere();
      state.device = null;
      state.apps = [];

      const msg =
        customMessage || 'Tài khoản đã được đăng nhập ở thiết bị khác.';
      renderWelcomeScreen('key');
      showInlineError('key-error', msg);
      showToast(msg, true);
      reconnectSocket();
    } finally {
      setTimeout(() => {
        state.sessionReplacedHandling = false;
      }, 800);
    }
  }

  async function apiJson(url, options = {}) {
    const headers = {
      'X-Device-Id': state.deviceId,
      ...(state.keySessionId ? { 'X-Session-Id': state.keySessionId } : {}),
      ...(options.headers || {}),
    };
    if (options.body && typeof options.body === 'object' && !(options.body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(options.body);
    }

    const res = await fetch(url, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
      headers,
    });

    let data = null;
    try {
      data = await res.json();
    } catch {
      data = { ok: false, error: `Lỗi kết nối máy chủ (HTTP ${res.status}).` };
    }

    if (!res.ok) {
      const error = new Error((data && data.error) || `Yêu cầu thất bại (HTTP ${res.status}).`);
      error.status = res.status;
      error.data = data;
      throw error;
    }

    return data;
  }

  // Nén ảnh nhẹ nhàng trên trình duyệt để gửi nhanh qua Socket.io & tiết kiệm RAM server
  async function prepareImageAttachment(file) {
    if (!file) return null;
    if (!file.type || !file.type.startsWith('image/')) {
      throw new Error('Vui lòng chọn tệp hình ảnh hợp lệ (PNG, JPG, WEBP, GIF).');
    }
    if (file.size > MAX_RAW_IMAGE_BYTES) {
      throw new Error('Ảnh gốc quá lớn (tối đa 12MB).');
    }

    const readAsDataUrl = (blob) =>
      new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Không thể đọc tệp ảnh.'));
        reader.readAsDataURL(blob);
      });

    // Giữ nguyên GIF nhẹ
    if (file.type === 'image/gif' && file.size <= 3 * 1024 * 1024) {
      const dataUrl = await readAsDataUrl(file);
      return { dataUrl, name: file.name || 'image.gif' };
    }

    const rawUrl = await readAsDataUrl(file);
    if (file.size <= 600 * 1024) {
      return { dataUrl: rawUrl, name: file.name || 'image.jpg' };
    }

    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 1280;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.max(1, Math.round(width * ratio));
          height = Math.max(1, Math.round(height * ratio));
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve({ dataUrl: rawUrl, name: file.name || 'image.jpg' });
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const compressed = canvas.toDataURL('image/jpeg', 0.82);
        resolve({ dataUrl: compressed, name: file.name || 'image.jpg' });
      };
      img.onerror = () => resolve({ dataUrl: rawUrl, name: file.name || 'image.jpg' });
      img.src = rawUrl;
    });
  }

  // --- View & Modal Switching ---
  function switchView(target) {
    Object.entries(views).forEach(([name, el]) => {
      if (!el) return;
      el.classList.toggle('hidden', name !== target);
    });
  }

  function openModal(modalId) {
    const modal = $(modalId);
    if (!modal) return;
    modal.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }

  function closeModal(modalId) {
    const modal = $(modalId);
    if (!modal) return;
    modal.classList.add('hidden');

    const anyOpen = document.querySelector('.modal-backdrop:not(.hidden)');
    if (
      !anyOpen &&
      $('viewer-overlay').classList.contains('hidden') &&
      !state.userChatOpen
    ) {
      document.body.style.overflow = '';
    }
  }

  function closeAllModals() {
    document.querySelectorAll('.modal-backdrop').forEach((el) => el.classList.add('hidden'));
    if ($('viewer-overlay').classList.contains('hidden') && !state.userChatOpen) {
      document.body.style.overflow = '';
    }
  }

  function isAdminDrawerOpen() {
    return !$('modal-admin-panel').classList.contains('hidden');
  }

  // --- Socket.io Realtime ---
  function disconnectSocket() {
    if (state.socket) {
      state.socket.removeAllListeners();
      state.socket.disconnect();
      state.socket = null;
    }
  }

  function connectSocket() {
    if (typeof window.io !== 'function') return;
    disconnectSocket();

    const socket = window.io({
      auth: {
        deviceId: state.deviceId,
        sessionId: state.keySessionId || '',
      },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 1200,
    });

    state.socket = socket;

    socket.on('connect', () => {
      if (state.userChatOpen && state.device && state.device.status === 'approved') {
        joinUserChatRoom();
      }
      if (state.isAdmin && isAdminDrawerOpen() && state.adminActiveTab === 'chat') {
        requestAdminChatRooms();
      }
    });

    // 1. Tự động mở khóa màn hình chờ NGAY LẬP TỨC khi Admin bấm "Cấp phép"
    socket.on('device:approved', async () => {
      showToast('Thiết bị đã được Admin cấp phép! Đang mở Portal...');
      await bootstrap();
      reconnectSocket();
    });

    // 2. Đá máy cũ tức thì khi máy mới nhập Key hoặc Admin bấm Đá phiên / Khóa vĩnh viễn
    socket.on('session:replaced', async (payload) => {
      if (state.isAdmin) return;
      const msg =
        (payload && payload.message) ||
        'Tài khoản đã được đăng nhập ở thiết bị khác.';
      await handleSessionReplaced(msg);
    });

    // Thu hồi / xóa thiết bị tức thì
    socket.on('device:revoked', async () => {
      if (!state.isAdmin) {
        closeViewer();
        closeStudentChat();
        showToast('Quyền truy cập thiết bị đã thay đổi hoặc bị thu hồi.', true);
      }
      await bootstrap();
      reconnectSocket();
    });

    // Trạng thái Online/Offline của Admin cho học viên trong khung Chat
    socket.on('chat:admin_presence', (payload) => {
      state.adminOnline = Boolean(payload && payload.adminOnline);
      updateUserChatPresenceUI();
    });

    // Cập nhật tổng số thông báo & hiệu ứng phát sáng trắng/xanh cho nút tròn Admin
    socket.on('admin:notifications', (payload) => {
      if (!state.isAdmin || !payload) return;
      state.pendingCount = payload.pendingCount ?? 0;
      state.unreadChatCount = payload.unreadChatCount ?? 0;
      state.totalNotifications =
        payload.totalCount ?? state.pendingCount + state.unreadChatCount;
      updateAdminFabAlertUI();
    });

    // Có yêu cầu đăng nhập mới gửi lên
    socket.on('admin:pending_request', (payload) => {
      if (!state.isAdmin) return;
      const dev = payload && payload.device;
      if (dev) {
        showToast(`Yêu cầu đăng nhập mới: ${dev.nickname} (${dev.os})`);
      }
      if (isAdminDrawerOpen()) {
        loadAdminOverview();
      }
    });

    socket.on('admin:devices_updated', () => {
      if (state.isAdmin && isAdminDrawerOpen()) {
        loadAdminOverview();
      }
    });

    // Danh sách phòng chat RAM cho Admin
    socket.on('admin:chat_rooms', (payload) => {
      if (!state.isAdmin || !payload) return;
      state.adminChatRooms = Array.isArray(payload.rooms) ? payload.rooms : [];
      renderAdminChatRoomsStrip();

      // Đồng bộ lại thông tin phòng đang mở
      if (state.adminActiveRoomId) {
        const matched = state.adminChatRooms.find(
          (r) => r.deviceId === state.adminActiveRoomId
        );
        if (!matched) {
          state.adminActiveRoomId = '';
          state.adminActiveRoom = null;
          renderAdminActiveChatRoom();
        } else if (state.adminActiveRoom) {
          state.adminActiveRoom.expiresAt = matched.expiresAt;
          state.adminActiveRoom.userOnline = matched.userOnline;
          updateAdminActiveRoomMeta();
        }
      } else if (
        isAdminDrawerOpen() &&
        state.adminActiveTab === 'chat' &&
        state.adminChatRooms.length > 0
      ) {
        openAdminChatRoom(state.adminChatRooms[0].deviceId);
      }
    });

    // Nhận tin nhắn mới 1-on-1 (học viên & Admin)
    socket.on('chat:message', (payload) => {
      if (!payload || !payload.message) return;
      const { deviceId, expiresAt, message, nickname } = payload;

      // Phía học viên (chỉ xử lý đúng phòng của chính mình)
      if (deviceId === state.deviceId) {
        state.userChat.expiresAt = expiresAt || state.userChat.expiresAt;
        const exists = state.userChat.messages.some((m) => m.id === message.id);
        if (!exists) {
          state.userChat.messages.push(message);
        }
        if (state.userChatOpen) {
          renderUserChatMessages();
          updateUserChatTtlUI();
        } else if (message.sender === 'admin') {
          showToast('Admin vừa gửi tin nhắn hỗ trợ cho bạn.');
        }
      }

      // Phía Admin
      if (state.isAdmin) {
        const viewingThisRoom =
          isAdminDrawerOpen() &&
          state.adminActiveTab === 'chat' &&
          state.adminActiveRoomId === deviceId;

        if (viewingThisRoom && state.adminActiveRoom) {
          state.adminActiveRoom.expiresAt = expiresAt || state.adminActiveRoom.expiresAt;
          const exists = state.adminActiveRoom.messages.some((m) => m.id === message.id);
          if (!exists) {
            state.adminActiveRoom.messages.push(message);
          }
          renderAdminActiveChatMessages();
          updateAdminActiveRoomMeta();

          // Đang mở trực tiếp phòng này -> đánh dấu đã đọc ngay để giảm huy hiệu
          if (message.sender === 'user' && state.socket) {
            state.socket.emit('admin:open_chat_room', { deviceId }, () => {});
          }
        } else if (message.sender === 'user') {
          showToast(`Tin nhắn hỗ trợ mới từ ${nickname || 'Học viên'}`);
        }
      }
    });

    // Trạng thái đang nhập
    socket.on('chat:typing', (payload) => {
      if (!payload) return;
      if (payload.sender === 'admin' && payload.deviceId === state.deviceId) {
        const el = $('user-chat-typing');
        if (el) {
          el.classList.toggle('hidden', !payload.isTyping);
          clearTimeout(state.userTypingTimer);
          if (payload.isTyping) {
            state.userTypingTimer = setTimeout(() => el.classList.add('hidden'), 4000);
          }
        }
      } else if (
        state.isAdmin &&
        payload.sender === 'user' &&
        payload.deviceId === state.adminActiveRoomId
      ) {
        const el = $('admin-chat-typing');
        const txt = $('admin-chat-typing-text');
        if (el && txt) {
          txt.textContent = `${payload.nickname || 'Học viên'} đang nhập tin nhắn...`;
          el.classList.toggle('hidden', !payload.isTyping);
          clearTimeout(state.adminTypingTimer);
          if (payload.isTyping) {
            state.adminTypingTimer = setTimeout(() => el.classList.add('hidden'), 4000);
          }
        }
      }
    });

    // Tự động xóa phòng chat sau 45 phút không hoạt động (hoặc Admin dọn phòng)
    socket.on('chat:room_expired', (payload) => {
      if (!payload) return;
      const { deviceId, message } = payload;

      if (deviceId === state.deviceId) {
        state.userChat.messages = [];
        state.userChat.expiresAt = null;
        if (state.userChatOpen) {
          renderUserChatMessages(
            message || 'Phòng chat đã tự động xóa sau 45 phút không hoạt động.'
          );
          updateUserChatTtlUI();
        }
      }

      if (state.isAdmin) {
        state.adminChatRooms = state.adminChatRooms.filter(
          (r) => r.deviceId !== deviceId
        );
        if (state.adminActiveRoomId === deviceId) {
          state.adminActiveRoomId = '';
          state.adminActiveRoom = null;
          renderAdminActiveChatRoom();
        }
        renderAdminChatRoomsStrip();
      }
    });
  }

  function reconnectSocket() {
    connectSocket();
  }

  // --- Timers: Heartbeat (20s), Pending Fallback & 45-min Countdown Ticker ---
  function stopTimers() {
    if (state.heartbeatTimer) {
      clearInterval(state.heartbeatTimer);
      state.heartbeatTimer = null;
    }
    if (state.pendingPollTimer) {
      clearInterval(state.pendingPollTimer);
      state.pendingPollTimer = null;
    }
  }

  function startHeartbeat() {
    stopTimers();
    state.heartbeatTimer = setInterval(async () => {
      try {
        const res = await apiJson('/api/devices/heartbeat', { method: 'POST' });
        state.onlineCount = res.onlineCount ?? state.onlineCount;
        state.maxOnlineUsers = res.maxOnlineUsers ?? state.maxOnlineUsers;
        state.overCapacity = Boolean(res.overCapacity);
        if (typeof res.pendingCount === 'number') {
          state.pendingCount = res.pendingCount;
        }
        if (typeof res.unreadChatCount === 'number') {
          state.unreadChatCount = res.unreadChatCount;
        }
        if (typeof res.totalNotifications === 'number') {
          state.totalNotifications = res.totalNotifications;
        }

        if (!res.isAdmin && res.status !== 'approved') {
          closeViewer();
          closeStudentChat();
          showToast('Phiên thiết bị đã thay đổi hoặc bị thu hồi.', true);
          await bootstrap();
          return;
        }

        updatePortalMetaUI();
        updateAdminFabAlertUI();
      } catch (err) {
        if (isSessionReplacedError(err)) {
          await handleSessionReplaced(err.message);
        }
        // Bỏ qua lỗi mạng tạm thời khác
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  function startPendingFallbackPoll() {
    stopTimers();
    state.pendingPollTimer = setInterval(async () => {
      try {
        await bootstrap(true);
      } catch {
        // Giữ nguyên màn hình chờ
      }
    }, PENDING_FALLBACK_POLL_MS);
  }

  function startCountdownTicker() {
    if (state.countdownTimer) return;
    state.countdownTimer = setInterval(() => {
      if (state.userChatOpen && state.userChat.expiresAt) {
        updateUserChatTtlUI();
      }
      if (state.isAdmin && isAdminDrawerOpen() && state.adminActiveTab === 'chat') {
        renderAdminChatRoomsStrip();
        updateAdminActiveRoomMeta();
      }
    }, 15000);
  }

  // --- Admin FAB Glow & Notification Badges ---
  function updateAdminFabAlertUI() {
    const fab = $('admin-fab');
    const badge = $('admin-fab-badge');
    const pendingTabPill = $('tab-pending-pill');
    const chatTabPill = $('tab-chat-pill');
    if (!fab || !badge) return;

    fab.classList.toggle('hidden', !state.isAdmin);

    const pending = state.pendingCount || 0;
    const unreadChat = state.unreadChatCount || 0;
    const total = pending + unreadChat;
    state.totalNotifications = total;

    // Bình thường tĩnh; có yêu cầu đăng nhập mới hoặc tin nhắn hỗ trợ -> phát sáng trắng/xanh + hiện tổng huy hiệu
    fab.classList.toggle('has-alert', state.isAdmin && total > 0);

    if (total > 0) {
      badge.textContent = total > 99 ? '99+' : String(total);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }

    if (pendingTabPill) {
      pendingTabPill.textContent = pending > 99 ? '99+' : String(pending);
      pendingTabPill.classList.toggle('hidden', pending <= 0);
    }
    if (chatTabPill) {
      chatTabPill.textContent = unreadChat > 99 ? '99+' : String(unreadChat);
      chatTabPill.classList.toggle('hidden', unreadChat <= 0);
    }
  }

  // --- Portal Screen Rendering ---
  function updatePortalMetaUI() {
    const nicknameEl = $('portal-nickname');
    const statusTextEl = $('portal-status-text');
    const deviceMetaEl = $('portal-device-meta');
    const capacityBanner = $('capacity-banner');
    const capacityText = $('capacity-banner-text');

    const displayNickname = state.device?.nickname
      ? state.device.nickname
      : state.isAdmin
        ? 'Admin'
        : 'Học viên';

    const displayOs = state.device?.os || state.detectedOs;

    if (nicknameEl) nicknameEl.textContent = displayNickname;
    if (statusTextEl) {
      statusTextEl.textContent =
        state.isAdmin && state.device?.status !== 'approved' ? 'QUẢN TRỊ VIÊN' : 'ĐÃ DUYỆT';
    }
    if (deviceMetaEl) {
      deviceMetaEl.textContent = `Thiết bị: ${displayOs} • Đang online: ${state.onlineCount}`;
    }
    applyDeviceIcon('portal-device-icon', displayOs);

    if (capacityBanner && capacityText) {
      const showCapacity = !state.isAdmin && state.overCapacity;
      capacityBanner.classList.toggle('hidden', !showCapacity);
      if (showCapacity) {
        capacityText.textContent = `Hiện đang có ${state.onlineCount}/${state.maxOnlineUsers} người online đồng thời. Vui lòng thử lại sau ít phút.`;
      }
    }
  }

  function renderAppsGrid() {
    const grid = $('apps-grid');
    if (!grid) return;
    grid.innerHTML = '';

    if (!state.apps || state.apps.length === 0) {
      grid.innerHTML = `<div class="empty-list-state" style="grid-column: 1 / -1;">Chưa có thẻ môn học nào.</div>`;
      return;
    }

    for (const app of state.apps) {
      const card = document.createElement('article');
      card.className = 'app-card';
      card.dataset.appId = app._id;

      let adminControlsHtml = '';
      if (state.isAdmin) {
        const badgeText =
          app.sourceType === 'html_file' && app.hasContent
            ? 'HTML'
            : app.sourceType === 'url' && app.hasContent
              ? 'URL'
              : 'Trống';
        const badgeClass = app.hasContent ? 'card-source-badge has-source' : 'card-source-badge';
        adminControlsHtml = `
          <span class="${badgeClass}">${badgeText}</span>
          <button type="button" class="card-edit-btn" data-edit-app="${app._id}" aria-label="Sửa thẻ ${escapeHtml(app.title)}" title="Chỉnh sửa thẻ môn học">
            ${PENCIL_ICON}
          </button>
        `;
      }

      const iconSvg = APP_ICONS[app.icon] || APP_ICONS.book;

      card.innerHTML = `
        ${adminControlsHtml}
        <div class="app-card-icon">${iconSvg}</div>
        <h3 class="app-card-title">${escapeHtml(app.title)}</h3>
        <p class="app-card-desc">${escapeHtml(app.description || '')}</p>
        <button type="button" class="pill-btn pill-btn-primary app-card-open-btn" data-open-app="${app._id}">
          Open Web
        </button>
      `;

      grid.appendChild(card);
    }
  }

  function renderPortalScreen() {
    switchView('portal');
    updatePortalMetaUI();
    updateAdminFabAlertUI();

    const adminBtn = $('btn-portal-admin');
    const adminBtnLabel = $('portal-admin-btn-label');
    const adminHint = $('admin-hint-tag');

    if (adminBtn) adminBtn.classList.toggle('is-active', state.isAdmin);
    if (adminBtnLabel) adminBtnLabel.textContent = state.isAdmin ? 'Admin ✓' : 'Admin';
    if (adminHint) adminHint.classList.toggle('hidden', !state.isAdmin);

    renderAppsGrid();
    updateInstallButtonsUI();
    startHeartbeat();
  }

  // --- PWA / WebAPK Install Helpers (Phân hóa iOS Safari / Android Chrome / Messenger-Zalo-FB) ---
  function isInAppWebView() {
    const ua = navigator.userAgent || '';
    return /Zalo|FBAN|FBAV|FB_IAB|FBIOS|FB4A|Messenger|Instagram|Line\/|MicroMessenger|TikTok|BytedanceWebview|musical_ly|;\s*wv\)/i.test(
      ua
    );
  }

  function isIosSafariBrowser() {
    if (state.detectedOs !== 'iOS') return false;
    if (isInAppWebView()) return false;
    const ua = navigator.userAgent || '';
    return !/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|YaBrowser|CocCoc/i.test(ua);
  }

  function isAndroidChromeBrowser() {
    if (state.detectedOs !== 'Android') return false;
    if (isInAppWebView()) return false;
    const ua = navigator.userAgent || '';
    return (
      /Chrome|Chromium/i.test(ua) &&
      !/SamsungBrowser|EdgA|OPR|Firefox|CocCoc|UCBrowser|MiuiBrowser/i.test(ua)
    );
  }

  function isStandaloneApp() {
    return (
      window.navigator.standalone === true ||
      document.referrer.startsWith('android-app://') ||
      (window.matchMedia &&
        (window.matchMedia('(display-mode: standalone)').matches ||
          window.matchMedia('(display-mode: fullscreen)').matches ||
          window.matchMedia('(display-mode: minimal-ui)').matches))
    );
  }

  function isAppInstalled() {
    return Boolean(state.appInstalled || isStandaloneApp());
  }

  function updateInstallButtonsUI() {
    const welcomeBtn = $('btn-install-welcome');
    const portalWrap = $('portal-install-wrap');
    const portalInstallLabel = $('btn-install-portal-label');
    const hideInstall = isAppInstalled();

    if (welcomeBtn) {
      welcomeBtn.classList.toggle('hidden', hideInstall);
    }
    if (portalWrap) {
      portalWrap.classList.toggle('hidden', hideInstall);
    }
    if (portalInstallLabel) {
      if (state.detectedOs === 'iOS') {
        portalInstallLabel.textContent = 'Hướng dẫn cài App trên iPhone (Safari)';
      } else if (state.detectedOs === 'Android') {
        portalInstallLabel.textContent = 'Cài thành App trên Android (Chrome)';
      } else {
        portalInstallLabel.textContent = 'Cài thành App lên màn hình chính';
      }
    }

    document.querySelectorAll('.urgent-install-banner').forEach((banner) => {
      banner.classList.toggle('hidden', hideInstall);
    });

    if (!hideInstall) {
      const wTitle = $('urgent-welcome-title');
      const wDesc = $('urgent-welcome-desc');
      const wCta = $('urgent-welcome-cta');
      if (wTitle && wDesc && wCta) {
        if (isInAppWebView()) {
          wTitle.textContent =
            state.detectedOs === 'iOS'
              ? 'HÃY MỞ BẰNG SAFARI ĐỂ CÀI APP & ĐĂNG NHẬP!'
              : 'HÃY MỞ BẰNG CHROME ĐỂ CÀI APP & ĐĂNG NHẬP!';
          wDesc.textContent =
            'Trình duyệt trong Zalo / Messenger / Facebook sẽ tự xóa phiên đăng nhập. Hãy bấm dấu 3 chấm để mở ra trình duyệt chính.';
          wCta.textContent =
            state.detectedOs === 'iOS'
              ? 'XEM CÁCH MỞ SAFARI NGAY →'
              : 'XEM CÁCH MỞ CHROME NGAY →';
        } else {
          wTitle.textContent = 'BẮT BUỘC CÀI APP TRÁNH MẤT QUYỀN ĐĂNG NHẬP!';
          wDesc.textContent =
            'Trình duyệt web có thể tự xóa dữ liệu làm mất Key / mất quyền duyệt. Bấm vào đây để xem hướng dẫn cài App (Miễn phí 0đ).';
          wCta.textContent =
            state.detectedOs === 'iOS'
              ? 'XEM ẢNH HƯỚNG DẪN CÀI APP (iOS) →'
              : state.detectedOs === 'Android'
                ? 'XEM ẢNH HƯỚNG DẪN CÀI APP (ANDROID) →'
                : 'BẤM XEM CÁCH CÀI APP NGAY →';
        }
      }
    }

    const mobileHint = $('mobile-pwa-key-hint');
    if (mobileHint) {
      const isMobile = state.detectedOs === 'iOS' || state.detectedOs === 'Android';
      const showHint =
        state.welcomeMode === 'key' && isMobile && !hideInstall && !isInAppWebView();
      mobileHint.classList.toggle('hidden', !showHint);
    }
  }

  async function runNativeInstallPrompt() {
    if (!state.deferredInstallPrompt) return false;
    try {
      state.deferredInstallPrompt.prompt();
      const choice = await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      if (choice && choice.outcome === 'accepted') {
        await markAppInstalledEverywhere();
        closeModal('modal-install-guide');
        showToast('Đang cài đặt Portal Học Tập lên màn hình chính...');
        return true;
      }
    } catch {
      // ignore and keep visual guide visible
    }
    return false;
  }

  function openInstallGuideModal() {
    if (isAppInstalled()) {
      updateInstallButtonsUI();
      return;
    }

    const titleEl = $('install-guide-title');
    const body = $('install-guide-body');
    if (!body) return;

    // 1. Đang mở link bên trong Messenger / Facebook / Zalo / TikTok / Instagram...
    if (isInAppWebView()) {
      if (titleEl) {
        titleEl.textContent =
          state.detectedOs === 'iOS'
            ? 'Hãy mở bằng Safari để cài App'
            : 'Hãy mở bằng Chrome để cài App';
      }

      if (state.detectedOs === 'iOS') {
        body.innerHTML = `
          <div class="install-guide-warn">
            <strong>Bạn đang mở link trong Messenger / Facebook / Zalo.</strong><br />
            Trình duyệt trong ứng dụng không hỗ trợ cài App ra màn hình chính.
          </div>
          <div class="install-guide-step">
            <strong>Cách mở sang Safari trên iPhone:</strong><br />
            1. Chạm nút <strong>Menu (•••)</strong> hoặc biểu tượng <strong>mở trình duyệt</strong> ở góc màn hình.<br />
            2. Chọn <strong>Mở bằng Safari</strong> (hoặc bấm <em>Sao chép link</em> bên dưới rồi dán vào Safari).<br />
            3. Sau khi mở bằng Safari, bấm lại nút <strong>Cài App</strong> để xem hướng dẫn 4 bước cài đặt.
          </div>
        `;
      } else {
        body.innerHTML = `
          <div class="install-guide-warn">
            <strong>Bạn đang mở link trong Messenger / Facebook / Zalo.</strong><br />
            Trình duyệt trong ứng dụng không hỗ trợ cài App và nhận thông báo nổi.
          </div>
          <div class="install-guide-step">
            <strong>Cách mở sang Chrome trên Android:</strong><br />
            1. Chạm dấu <strong>3 chấm (⋮)</strong> ở góc trên bên phải.<br />
            2. Chọn <strong>Mở bằng trình duyệt Chrome</strong> (hoặc bấm <em>Sao chép link</em> bên dưới rồi dán vào Chrome).<br />
            3. Sau khi mở bằng Chrome, bấm lại nút <strong>Cài App</strong> để cài đặt nhanh không bị Play Protect chặn.
          </div>
        `;
      }

      openModal('modal-install-guide');
      return;
    }

    // 2. Thiết bị iOS (iPhone / iPad) -> Hiển thị Ảnh 1 (/images/install-ios.png)
    if (state.detectedOs === 'iOS') {
      const inSafari = isIosSafariBrowser();
      if (titleEl) {
        titleEl.textContent = inSafari
          ? 'Hướng dẫn cài App trên iPhone (Safari)'
          : 'Mở bằng Safari để cài App iPhone';
      }

      const safariWarnHtml = inSafari
        ? ''
        : `<div class="install-guide-warn">
             Bạn đang mở bằng trình duyệt khác không phải Safari. Hãy bấm <strong>Sao chép link</strong> rồi dán vào <strong>Safari</strong> và làm theo ảnh hướng dẫn dưới đây:
           </div>`;

      body.innerHTML = `
        ${safariWarnHtml}
        <div class="install-guide-img-wrap">
          <img
            src="/images/install-ios.png"
            alt="Hướng dẫn cài đặt Portal Học Tập trên iPhone (Safari)"
            class="install-guide-img"
            data-zoom-img="true"
          />
        </div>
        <p class="install-guide-zoom-hint">Chạm vào ảnh để phóng to xem rõ từng bước</p>
        <div class="install-guide-step">
          <strong>Tùy chọn thêm:</strong> Nếu muốn tải file hồ sơ cấu hình iOS (miễn phí 0đ), bấm vào đây:
          <div style="margin-top: 8px;">
            <a href="/ios-app.mobileconfig" class="pill-btn pill-btn-outline pill-btn-sm" style="width: 100%; text-decoration: none;">
              Tải Hồ Sơ iPhone (.mobileconfig)
            </a>
          </div>
        </div>
      `;

      openModal('modal-install-guide');
      return;
    }

    // 3. Thiết bị Android -> Hiển thị Ảnh 2 (/images/install-android.png)
    if (state.detectedOs === 'Android') {
      const inChrome = isAndroidChromeBrowser();
      if (titleEl) {
        titleEl.textContent = 'Hướng dẫn cài App trên Android (Chrome)';
      }

      const chromeWarnHtml = inChrome
        ? ''
        : `<div class="install-guide-warn">
             Khuyên dùng trình duyệt <strong>Google Chrome</strong> để cài đặt chuẩn không bị Play Protect chặn. Bấm <strong>Sao chép link</strong> dán sang Chrome hoặc làm theo ảnh bên dưới:
           </div>`;

      const quickInstallBtnHtml = state.deferredInstallPrompt
        ? `<button type="button" id="btn-native-install-now" class="pill-btn pill-btn-primary pill-btn-block">
             Cài đặt App ngay (1 chạm)
           </button>`
        : '';

      body.innerHTML = `
        ${chromeWarnHtml}
        ${quickInstallBtnHtml}
        <div class="install-guide-img-wrap">
          <img
            src="/images/install-android.png"
            alt="Hướng dẫn cài đặt Portal Học Tập trên Android (Chrome)"
            class="install-guide-img"
            data-zoom-img="true"
          />
        </div>
        <p class="install-guide-zoom-hint">Chạm vào ảnh để phóng to xem rõ từng bước</p>
      `;

      const nativeBtn = $('btn-native-install-now');
      if (nativeBtn) {
        nativeBtn.addEventListener('click', () => runNativeInstallPrompt());
      }

      openModal('modal-install-guide');
      return;
    }

    // 4. Máy tính (Windows / macOS / Linux)
    if (titleEl) {
      titleEl.textContent = 'Cài đặt App lên máy tính';
    }
    const desktopQuickBtn = state.deferredInstallPrompt
      ? `<button type="button" id="btn-native-install-now" class="pill-btn pill-btn-primary pill-btn-block">
           Cài đặt ứng dụng ngay
         </button>`
      : '';

    body.innerHTML = `
      ${desktopQuickBtn}
      <div class="install-guide-step">
        <strong>Cài đặt trên Chrome / Edge máy tính:</strong><br />
        Bấm biểu tượng <strong>Cài đặt ứng dụng</strong> ở góc phải thanh địa chỉ (hoặc menu <strong>⋮ -&gt; Lưu và chia sẻ -&gt; Cài đặt trang dưới dạng ứng dụng</strong>).
      </div>
    `;

    const nativeBtn = $('btn-native-install-now');
    if (nativeBtn) {
      nativeBtn.addEventListener('click', () => runNativeInstallPrompt());
    }

    openModal('modal-install-guide');
  }

  async function triggerInstallApp() {
    if (isAppInstalled()) {
      updateInstallButtonsUI();
      showToast('Ứng dụng đã được cài đặt trên thiết bị này.');
      return;
    }

    // Với điện thoại (iOS, Android) và trình duyệt trong Messenger/Zalo/FB:
    // Luôn mở hộp thoại phân hóa hiển thị Ảnh 1 (iOS), Ảnh 2 (Android) hoặc cảnh báo mở Chrome/Safari
    if (isInAppWebView() || state.detectedOs === 'iOS' || state.detectedOs === 'Android') {
      openInstallGuideModal();
      return;
    }

    // Với máy tính: thử gọi hộp cài nhanh trước, nếu không có thì mở hướng dẫn
    const accepted = await runNativeInstallPrompt();
    if (!accepted) {
      openInstallGuideModal();
    }
  }

  // --- Web Push Notification Helpers ---

  function isWebPushSupported() {
    return (
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window
    );
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  async function getSwRegistration() {
    if (!('serviceWorker' in navigator)) return null;
    if (state.swReadyPromise) {
      try {
        const reg = await state.swReadyPromise;
        if (reg) return reg;
      } catch {
        // fallback below
      }
    }
    try {
      return await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((resolve) => setTimeout(() => resolve(null), 4000)),
      ]);
    } catch {
      return null;
    }
  }

  async function getOrCreatePushSubscription() {
    const reg = await getSwRegistration();
    if (!reg || !reg.pushManager) {
      throw new Error('Service Worker chưa sẵn sàng. Hãy tải lại trang.');
    }

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const keyRes = await apiJson('/api/push/public-key');
      if (!keyRes || !keyRes.publicKey) {
        throw new Error('Không lấy được khóa công khai Web Push từ server.');
      }
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(keyRes.publicKey),
      });
    }
    return sub;
  }

  async function updateAdminPushUI() {
    const bar = $('admin-push-bar');
    const titleEl = $('admin-push-status-title');
    const descEl = $('admin-push-status-desc');
    const enableBtn = $('btn-admin-enable-push');
    const testBtn = $('btn-admin-test-push');
    const disableBtn = $('btn-admin-disable-push');
    if (!bar || !titleEl || !descEl || !enableBtn || !testBtn || !disableBtn) return;

    if (!state.isAdmin) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    bar.classList.remove('is-active', 'is-blocked');

    if (!isWebPushSupported()) {
      titleEl.textContent = 'Thông báo nổi chưa khả dụng ở chế độ này';
      if (state.detectedOs === 'iOS' && !isStandaloneApp()) {
        descEl.textContent =
          'Trên iPhone: bấm nút Chia sẻ -> "Thêm vào MH chính" rồi mở app từ màn hình chính để bật thông báo.';
      } else {
        descEl.textContent =
          'Trình duyệt hiện tại chưa hỗ trợ Web Push (cần HTTPS và Service Worker).';
      }
      enableBtn.classList.add('hidden');
      testBtn.classList.add('hidden');
      disableBtn.classList.add('hidden');
      return;
    }

    const permission = Notification.permission;
    if (permission === 'denied') {
      bar.classList.add('is-blocked');
      titleEl.textContent = 'Thông báo đang bị chặn trên máy này';
      descEl.textContent =
        'Vào Cài đặt ứng dụng / Quyền trang web của Chrome trên điện thoại -> bật "Thông báo" & "Hiển thị nổi".';
      enableBtn.classList.add('hidden');
      testBtn.classList.add('hidden');
      disableBtn.classList.add('hidden');
      return;
    }

    const reg = await getSwRegistration();
    const sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
    state.adminPushSubscribed = Boolean(sub);

    if (permission === 'granted' && sub) {
      bar.classList.add('is-active');
      titleEl.textContent = 'Đã bật thông báo nổi ✓';
      descEl.textContent =
        'Điện thoại sẽ rung và hiện tin nhắn nổi ngay cả khi đóng app (nhớ bật "Hiển thị nổi / Pop on screen" trong Cài đặt thông báo Android).';
      enableBtn.classList.add('hidden');
      testBtn.classList.remove('hidden');
      disableBtn.classList.remove('hidden');
    } else {
      titleEl.textContent = 'Thông báo nổi trên điện thoại';
      descEl.textContent =
        permission === 'granted'
          ? 'Đã có quyền thông báo — bấm để đồng bộ máy này nhận tin đẩy ngay khi có yêu cầu mới.'
          : 'Bật để nhận tin nhắn nổi giống Zalo/Messenger khi có học viên đăng ký hoặc nhắn hỗ trợ.';
      enableBtn.textContent = permission === 'granted' ? 'Kích hoạt ngay' : 'Bật thông báo';
      enableBtn.classList.remove('hidden');
      testBtn.classList.add('hidden');
      disableBtn.classList.add('hidden');
    }
  }

  async function ensureAdminPushSubscribed(silent = false) {
    if (!state.isAdmin || !isWebPushSupported()) return false;

    try {
      if (Notification.permission === 'denied') {
        if (!silent) {
          showToast(
            'Bạn đang chặn quyền Thông báo. Hãy mở lại trong Cài đặt Chrome / Thông tin ứng dụng.',
            true
          );
        }
        await updateAdminPushUI();
        return false;
      }

      if (Notification.permission === 'default') {
        if (silent) return false;
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') {
          showToast('Bạn chưa cấp quyền hiển thị thông báo trên thiết bị.', true);
          await updateAdminPushUI();
          return false;
        }
      }

      const sub = await getOrCreatePushSubscription();
      const subJson = sub.toJSON ? sub.toJSON() : JSON.parse(JSON.stringify(sub));
      await apiJson('/api/admin/push/subscribe', {
        method: 'POST',
        body: {
          subscription: subJson,
          deviceLabel: `${state.detectedOs} (${isStandaloneApp() ? 'PWA App' : 'Browser'})`,
        },
      });

      state.adminPushSubscribed = true;
      await updateAdminPushUI();
      if (!silent) {
        showToast('Đã bật thông báo nổi trên thiết bị Admin này!');
      }
      return true;
    } catch (err) {
      if (!silent) {
        showToast(err.message || 'Không thể bật thông báo đẩy.', true);
      }
      await updateAdminPushUI();
      return false;
    }
  }

  async function disableAdminWebPush() {
    try {
      const reg = await getSwRegistration();
      const sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
      const endpoint = sub ? sub.endpoint : '';
      if (sub) {
        await sub.unsubscribe();
      }
      if (endpoint) {
        await apiJson('/api/admin/push/unsubscribe', {
          method: 'POST',
          body: { endpoint },
        });
      }
      state.adminPushSubscribed = false;
      await updateAdminPushUI();
      showToast('Đã tắt thông báo đẩy trên thiết bị này.');
    } catch (err) {
      showToast(err.message || 'Không thể tắt thông báo đẩy.', true);
    }
  }

  async function sendAdminTestPush() {
    const btn = $('btn-admin-test-push');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Đang gửi...';
    }
    try {
      await ensureAdminPushSubscribed(true);
      const res = await apiJson('/api/admin/push/test', { method: 'POST' });
      showToast(res.message || 'Đã gửi thông báo thử!');
    } catch (err) {
      showToast(err.message || 'Không thể gửi thông báo thử.', true);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Gửi thử';
      }
    }
  }

  async function ensureStudentPushSubscribed(silent = false) {
    if (!state.device || !isWebPushSupported()) return false;
    try {
      if (Notification.permission === 'denied') {
        if (!silent) {
          showToast('Trình duyệt đang chặn thông báo. Vui lòng bật trong Cài đặt ứng dụng.', true);
        }
        return false;
      }
      if (Notification.permission === 'default') {
        if (silent) return false;
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') return false;
      }
      const sub = await getOrCreatePushSubscription();
      const subJson = sub.toJSON ? sub.toJSON() : JSON.parse(JSON.stringify(sub));
      await apiJson('/api/devices/push/subscribe', {
        method: 'POST',
        body: { subscription: subJson },
      });
      if (!silent) {
        showToast('Đã bật thông báo! Bạn sẽ nhận tin báo ngay khi được Admin duyệt.');
      }
      await updatePendingPushButton();
      return true;
    } catch (err) {
      if (!silent) {
        showToast(err.message || 'Không thể bật thông báo.', true);
      }
      return false;
    }
  }

  async function updatePendingPushButton() {
    const btn = $('btn-pending-enable-push');
    if (!btn) return;
    if (!isWebPushSupported() || Notification.permission === 'denied') {
      btn.classList.add('hidden');
      return;
    }
    const reg = await getSwRegistration();
    const sub = reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
    if (Notification.permission === 'granted' && sub) {
      btn.textContent = 'Đã bật thông báo khi được duyệt ✓';
      btn.disabled = true;
      btn.classList.remove('hidden');
    } else {
      btn.textContent = 'Nhận thông báo khi được duyệt';
      btn.disabled = false;
      btn.classList.remove('hidden');
    }
  }

  function handlePushNavigationData(data = {}) {
    if (!data) return;
    if (state.isAdmin && data.adminTab) {
      openAdminDrawer(data.adminTab);
      if (data.adminTab === 'chat' && data.deviceId) {
        setTimeout(() => openAdminChatRoom(data.deviceId), 180);
      }
      return;
    }
    if (data.openChat && state.device && state.device.status === 'approved') {
      openStudentChat();
    }
  }

  function consumeInitialDeepLink() {
    if (state.handledInitialDeepLink) return;
    state.handledInitialDeepLink = true;
    try {
      const params = new URLSearchParams(window.location.search);
      const adminTab = params.get('adminTab');
      const room = params.get('room');
      const openChat = params.get('openChat');

      if (adminTab || openChat) {
        window.history.replaceState({}, '', window.location.pathname || '/');
        handlePushNavigationData({
          adminTab,
          deviceId: room || '',
          openChat: openChat === '1',
        });
      }
    } catch {
      // ignore
    }
  }

  function renderPendingScreen() {
    switchView('pending');
    $('pending-nickname').textContent = state.device?.nickname || '—';
    $('pending-os').textContent = state.device?.os || state.detectedOs;
    $('pending-code').textContent = shortDeviceCode(state.deviceId);
    updatePendingPushButton();
    updateInstallButtonsUI();
    startPendingFallbackPoll();
  }

  function updateWelcomeKeyTabUI() {
    const isKeyTab = state.welcomeMode === 'key';
    const regForm = $('form-register');
    const keyForm = $('form-key-activate');
    const inAppBox = $('inapp-browser-blocker');
    const inAppTitle = $('inapp-blocker-title');
    const inAppSteps = $('inapp-blocker-steps');
    const mobileHint = $('mobile-pwa-key-hint');
    const subtitle = $('welcome-subtitle');

    document.querySelectorAll('[data-welcome-mode]').forEach((btn) => {
      const active = btn.dataset.welcomeMode === state.welcomeMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    if (regForm) regForm.classList.toggle('hidden', isKeyTab);

    if (isKeyTab) {
      const inApp = isInAppWebView();
      if (inApp) {
        if (keyForm) keyForm.classList.add('hidden');
        if (inAppBox) inAppBox.classList.remove('hidden');
        if (inAppTitle) {
          inAppTitle.textContent =
            state.detectedOs === 'iOS'
              ? '⚠️ Hãy mở bằng Safari để đăng nhập Key'
              : '⚠️ Hãy mở bằng Chrome để đăng nhập Key';
        }
        if (inAppSteps) {
          inAppSteps.innerHTML =
            state.detectedOs === 'iOS'
              ? `<li>Chạm nút <strong>3 chấm (•••)</strong> hoặc biểu tượng <strong>mở trình duyệt</strong> ở góc màn hình.</li>
                 <li>Chọn <strong>Mở bằng Safari</strong> (hoặc bấm <em>Sao chép link</em> bên dưới rồi dán vào Safari).</li>
                 <li>Mở lại link bằng Safari rồi nhập Mã Key để vào học ổn định.</li>`
              : `<li>Chạm dấu <strong>3 chấm (⋮)</strong> ở góc trên bên phải.</li>
                 <li>Chọn <strong>Mở bằng trình duyệt Chrome</strong> (hoặc bấm <em>Sao chép link</em> bên dưới rồi dán vào Chrome).</li>
                 <li>Mở lại link bằng Chrome rồi nhập Mã Key để vào học ổn định.</li>`;
        }
      } else {
        if (inAppBox) inAppBox.classList.add('hidden');
        if (keyForm) keyForm.classList.remove('hidden');
      }

      if (mobileHint) {
        const isMobile = state.detectedOs === 'iOS' || state.detectedOs === 'Android';
        const showHint = isMobile && !isAppInstalled() && !inApp;
        mobileHint.classList.toggle('hidden', !showHint);
      }

      if (subtitle) {
        subtitle.textContent = inApp
          ? 'Trình duyệt trong Zalo/Messenger/Facebook không hỗ trợ lưu phiên Key ổn định.'
          : 'Nhập mã Key cá nhân do Admin cấp để kích hoạt và vào học ngay.';
      }
    } else {
      if (keyForm) keyForm.classList.add('hidden');
      if (inAppBox) inAppBox.classList.add('hidden');
      if (subtitle) {
        subtitle.textContent =
          'Nhập mã giới thiệu và biệt danh để gửi yêu cầu mở quyền truy cập trên thiết bị này.';
      }
    }
  }

  function renderWelcomeScreen(preferredMode = '') {
    stopTimers();
    if (preferredMode === 'key' || preferredMode === 'referral') {
      state.welcomeMode = preferredMode;
    }
    switchView('welcome');
    $('welcome-os-label').textContent = state.detectedOs;
    applyDeviceIcon('welcome-device-icon', state.detectedOs);
    updateWelcomeKeyTabUI();
    updateInstallButtonsUI();
  }

  // --- Bootstrap Flow ---
  async function bootstrap(silent = false) {
    try {
      const data = await apiJson('/api/portal/bootstrap');
      state.isAdmin = Boolean(data.isAdmin);
      state.overCapacity = Boolean(data.overCapacity);
      state.onlineCount = data.onlineCount ?? 0;
      state.maxOnlineUsers = data.maxOnlineUsers ?? 50;
      state.pendingCount = data.pendingCount ?? 0;
      state.unreadChatCount = data.unreadChatCount ?? 0;
      state.totalNotifications =
        data.totalNotifications ?? state.pendingCount + state.unreadChatCount;
      state.device = data.device || null;
      state.apps = Array.isArray(data.apps) ? data.apps : [];

      if (data.sessionId && data.sessionId !== state.keySessionId) {
        await saveKeySessionIdEverywhere(data.sessionId);
      }

      if (state.isAdmin || (state.device && state.device.status === 'approved')) {
        renderPortalScreen();
      } else if (state.device && state.device.status === 'pending') {
        renderPendingScreen();
      } else {
        renderWelcomeScreen();
      }

      if (!state.socket) {
        connectSocket();
      }

      // Tự đồng bộ Web Push ngầm nếu người dùng đã cấp quyền thông báo trên Chrome / Android PWA
      if (isWebPushSupported() && Notification.permission === 'granted') {
        if (state.isAdmin) {
          ensureAdminPushSubscribed(true);
        } else if (state.device) {
          ensureStudentPushSubscribed(true);
        }
      }

      consumeInitialDeepLink();
    } catch (err) {
      if (isSessionReplacedError(err)) {
        await handleSessionReplaced(err.message);
        return;
      }
      if (!silent) {
        renderWelcomeScreen();
        showInlineError('register-error', err.message || 'Không thể kết nối máy chủ.');
      }
    }
  }

  // --- Chat Bubble Builder (Shared between Student & Admin) ---
  function buildMessageBubbleHtml(msg, viewerRole) {
    const isAdminMsg = msg.sender === 'admin';
    const bubbleClass = isAdminMsg ? 'chat-bubble chat-bubble-admin' : 'chat-bubble chat-bubble-user';
    const senderLabel = isAdminMsg
      ? 'Admin (Hỗ trợ)'
      : viewerRole === 'user'
        ? `${escapeHtml(msg.senderName || state.device?.nickname || 'Bạn')} (Bạn)`
        : escapeHtml(msg.senderName || 'Học viên');

    const textHtml = msg.text
      ? `<p class="chat-bubble-text">${escapeHtml(msg.text)}</p>`
      : '';

    const imgHtml = msg.imageDataUrl
      ? `<div class="chat-bubble-img-wrap">
           <img class="chat-bubble-img" src="${escapeHtml(msg.imageDataUrl)}" alt="${escapeHtml(msg.imageName || 'Hình ảnh')}" data-zoom-img="true" />
           ${msg.imageName ? `<div class="chat-bubble-img-caption">📎 ${escapeHtml(msg.imageName)}</div>` : ''}
         </div>`
      : '';

    return `
      <div class="${bubbleClass}">
        <div class="chat-bubble-head">
          <span class="chat-bubble-sender">${senderLabel}</span>
          <span class="chat-bubble-time">${formatClockTime(msg.createdAt)}</span>
        </div>
        ${textHtml}
        ${imgHtml}
      </div>
    `;
  }

  // --- Student 1-on-1 Support Chat ---
  function updateUserChatPresenceUI() {
    const dot = $('chat-admin-dot');
    const txt = $('chat-admin-presence-text');
    if (!dot || !txt) return;
    dot.classList.toggle('status-dot-green', state.adminOnline);
    dot.classList.toggle('status-dot-gray', !state.adminOnline);
    txt.textContent = state.adminOnline ? 'Admin (Online)' : 'Admin (Offline)';
  }

  function updateUserChatTtlUI() {
    const el = $('chat-ttl-label');
    if (!el) return;
    if (state.userChat.expiresAt && state.userChat.messages.length > 0) {
      el.textContent = `⏳ Phòng chat tự xóa sau ${formatRemainingMinutes(state.userChat.expiresAt)} không hoạt động`;
    } else {
      el.textContent = '⏱ Tự động xóa sau 45 phút không hoạt động';
    }
  }

  function renderUserChatMessages(customEmptyText = '') {
    const container = $('user-chat-messages');
    if (!container) return;

    if (!state.userChat.messages || state.userChat.messages.length === 0) {
      const hint =
        customEmptyText ||
        'Bắt đầu cuộc trò chuyện riêng tư với Admin. Bạn có thể gửi tin nhắn chữ hoặc đính kèm hình ảnh.';
      container.innerHTML = `<div class="chat-empty-hint">${escapeHtml(hint)}</div>`;
      return;
    }

    container.innerHTML = state.userChat.messages
      .map((msg) => buildMessageBubbleHtml(msg, 'user'))
      .join('');
    container.scrollTop = container.scrollHeight;
  }

  function joinUserChatRoom() {
    if (!state.socket) return;
    state.socket.emit('chat:user_join', (res) => {
      if (!res || !res.ok) {
        showToast((res && res.error) || 'Không thể kết nối phòng chat hỗ trợ.', true);
        closeStudentChat();
        return;
      }
      state.adminOnline = Boolean(res.adminOnline);
      state.userChat = {
        roomCode: res.room.roomCode || shortDeviceCode(state.deviceId),
        messages: Array.isArray(res.room.messages) ? res.room.messages : [],
        expiresAt: res.room.expiresAt || null,
      };
      $('chat-room-code-pill').textContent = `Phòng chat riêng ${state.userChat.roomCode}`;
      updateUserChatPresenceUI();
      updateUserChatTtlUI();
      renderUserChatMessages();
    });
  }

  function openStudentChat() {
    // Nếu đang là Admin mà thiết bị này không phải tài khoản học viên đã duyệt -> mở thẳng Tab Chat hỗ trợ của Admin Drawer
    if (state.isAdmin && (!state.device || state.device.status !== 'approved')) {
      openAdminDrawer('chat');
      return;
    }

    if (!state.device || state.device.status !== 'approved') {
      showToast('Chỉ thiết bị đã được cấp phép mới có thể mở Chat hỗ trợ.', true);
      return;
    }

    state.userChatOpen = true;
    const chatOs = state.device.os || state.detectedOs;
    $('chat-user-nickname').textContent = state.device.nickname || 'Học viên';
    $('chat-user-meta').textContent = `${chatOs} • Đã duyệt`;
    applyDeviceIcon('chat-device-icon', chatOs);
    $('chat-room-code-pill').textContent = `Phòng chat riêng ${shortDeviceCode(state.deviceId)}`;
    $('user-chat-typing').classList.add('hidden');
    updateUserChatPresenceUI();
    updateUserChatTtlUI();
    renderUserChatMessages();

    $('view-chat').classList.remove('hidden');
    document.body.style.overflow = 'hidden';

    if (!state.socket) {
      connectSocket();
    }
    joinUserChatRoom();
    setTimeout(() => $('input-user-chat-text').focus(), 100);
  }

  function closeStudentChat() {
    if (!state.userChatOpen) return;
    state.userChatOpen = false;
    $('view-chat').classList.add('hidden');
    clearUserChatDraftImage();
    if (state.socket) {
      state.socket.emit('chat:user_typing', { isTyping: false });
    }
    const anyModal = document.querySelector('.modal-backdrop:not(.hidden)');
    if (!anyModal && $('viewer-overlay').classList.contains('hidden')) {
      document.body.style.overflow = '';
    }
  }

  function clearUserChatDraftImage() {
    state.userChatDraftImage = null;
    $('input-user-chat-image').value = '';
    $('user-image-preview').classList.add('hidden');
    $('user-image-preview-img').removeAttribute('src');
  }

  // --- Admin Drawer (3 Tabs: Yêu cầu đăng nhập, Chat hỗ trợ, Thiết bị & Mã) ---
  function switchAdminTab(tabName) {
    state.adminActiveTab = tabName;
    document.querySelectorAll('.admin-tab[data-admin-tab]').forEach((btn) => {
      const active = btn.dataset.adminTab === tabName;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    $('admin-tab-requests').classList.toggle('hidden', tabName !== 'requests');
    $('admin-tab-chat').classList.toggle('hidden', tabName !== 'chat');
    $('admin-tab-manage').classList.toggle('hidden', tabName !== 'manage');

    if (tabName === 'chat') {
      requestAdminChatRooms();
    } else if (tabName === 'manage') {
      switchManageSubtab(state.adminManageSubtab || 'devices');
    }
  }

  function switchManageSubtab(subtabName) {
    const valid = ['devices', 'keys', 'settings'].includes(subtabName)
      ? subtabName
      : 'devices';
    state.adminManageSubtab = valid;

    document.querySelectorAll('[data-manage-subtab]').forEach((btn) => {
      const active = btn.dataset.manageSubtab === valid;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    const panes = {
      devices: $('manage-pane-devices'),
      keys: $('manage-pane-keys'),
      settings: $('manage-pane-settings'),
    };
    Object.entries(panes).forEach(([name, el]) => {
      if (el) el.classList.toggle('hidden', name !== valid);
    });
  }

  function setDeviceFilter(filterName) {
    state.adminDeviceFilter = filterName || 'all';
    document.querySelectorAll('.filter-chip[data-device-filter]').forEach((c) => {
      c.classList.toggle('active', c.dataset.deviceFilter === state.adminDeviceFilter);
    });
    renderAdminApprovedList();
  }

  function setKeyFilter(filterName) {
    state.adminKeyFilter = filterName || 'all';
    document.querySelectorAll('.filter-chip[data-key-filter]').forEach((c) => {
      c.classList.toggle('active', c.dataset.keyFilter === state.adminKeyFilter);
    });
    renderAdminKeysList();
  }

  function updateAdminKpiCards(data) {
    const stats = (data && data.stats) || {};
    const settings = (data && data.settings) || {};
    const online = stats.onlineCount ?? 0;
    const maxOnline = settings.maxOnlineUsers ?? 50;
    const keyDevices = stats.keyDevicesCount ?? 0;
    const keyOnline = stats.keyOnlineCount ?? 0;
    const refDevices = stats.referralDevicesCount ?? 0;
    const refOnline = stats.referralOnlineCount ?? 0;
    const pending = stats.pendingCount ?? 0;
    const totalKeys = stats.totalKeys ?? 0;
    const unusedKeys = stats.unusedKeys ?? 0;
    const activeKeys = stats.activeKeys ?? 0;
    const lockedKeys = stats.lockedKeys ?? 0;
    const activeKeySessions = stats.activeKeySessionsCount ?? 0;
    const approvedTotal = stats.approvedCount ?? keyDevices + refDevices;

    const setText = (id, val) => {
      const el = $(id);
      if (el) el.textContent = String(val);
    };

    setText('kpi-online-val', `${online} / ${maxOnline}`);
    setText('kpi-online-sub', `${keyOnline} Key • ${refOnline} Mã GT`);

    setText('kpi-key-devices-val', keyDevices);
    setText('kpi-key-devices-sub', `${activeKeySessions} phiên đang mở`);

    setText('kpi-ref-devices-val', refDevices);
    setText(
      'kpi-ref-devices-sub',
      pending > 0 ? `${refOnline} online • ${pending} chờ` : `${refOnline} đang online`
    );

    setText('kpi-keys-total-val', totalKeys);
    setText(
      'kpi-keys-total-sub',
      lockedKeys > 0
        ? `${unusedKeys} mới • ${activeKeys} dùng • ${lockedKeys} khóa`
        : `${unusedKeys} mới • ${activeKeys} đang dùng`
    );

    setText('subtab-devices-count', approvedTotal);
    setText('subtab-keys-count', totalKeys);
  }

  function openAdminDrawer(preferredTab = '') {
    let targetTab = preferredTab;
    if (!targetTab) {
      if (state.pendingCount > 0) {
        targetTab = 'requests';
      } else if (state.unreadChatCount > 0) {
        targetTab = 'chat';
      } else {
        targetTab = state.adminActiveTab || 'manage';
      }
    }
    openModal('modal-admin-panel');
    switchAdminTab(targetTab);
    updateAdminPushUI();
    loadAdminOverview();
    requestAdminChatRooms();
  }

  async function loadAdminOverview() {
    try {
      const data = await apiJson('/api/admin/overview');
      state.adminOverview = data;
      state.pendingCount = data.stats.pendingCount || 0;
      state.unreadChatCount = data.stats.unreadChatCount || 0;
      state.totalNotifications =
        data.stats.totalNotifications ?? state.pendingCount + state.unreadChatCount;
      state.onlineCount = data.stats.onlineCount ?? state.onlineCount;
      state.maxOnlineUsers = data.settings.maxOnlineUsers ?? state.maxOnlineUsers;
      state.apps = data.apps || state.apps;
      state.adminKeys = Array.isArray(data.keys) ? data.keys : [];

      if (Array.isArray(data.devices)) {
        const currentDev = data.devices.find((d) => d.deviceId === state.deviceId);
        state.device = currentDev
          ? {
              deviceId: currentDev.deviceId,
              nickname: currentDev.nickname,
              os: currentDev.os,
              status: currentDev.status,
              lastActive: currentDev.lastActive,
            }
          : null;
      }

      $('admin-panel-stats').textContent =
        `Online ${data.stats.onlineCount}/${data.settings.maxOnlineUsers} • Chờ ${data.stats.pendingCount} • Chat ${data.stats.unreadChatCount}`;

      $('setting-referral').value = data.settings.referralCode || '';
      $('setting-max-online').value = String(data.settings.maxOnlineUsers || 50);

      updateAdminKpiCards(data);
      updateAdminFabAlertUI();
      updatePortalMetaUI();
      renderAdminRequestsList();
      renderAdminKeysList();
      renderAdminApprovedList();
      renderAppsGrid();
    } catch (err) {
      if (err.status === 401) {
        closeModal('modal-admin-panel');
        showToast('Phiên Admin đã hết hạn. Vui lòng đăng nhập lại.', true);
        await bootstrap();
        return;
      }
      showToast(err.message || 'Không thể tải dữ liệu quản trị.', true);
    }
  }

  function renderNewlyGeneratedKeys(keys) {
    const box = $('generated-keys-box');
    const title = $('generated-keys-title');
    const list = $('generated-keys-items');
    if (!box || !title || !list) return;

    state.lastGeneratedKeys = Array.isArray(keys) ? keys : [];
    if (state.lastGeneratedKeys.length === 0) {
      box.classList.add('hidden');
      list.innerHTML = '';
      return;
    }

    title.textContent = `Đã xuất ${state.lastGeneratedKeys.length} Key mới (1 phiên • 3 lượt)`;
    list.innerHTML = state.lastGeneratedKeys
      .map(
        (k) => `
        <div class="generated-key-row">
          <span class="key-code-badge">${escapeHtml(k.code)}</span>
          <button type="button" class="pill-btn pill-btn-outline pill-btn-sm" data-copy-key="${escapeHtml(k.code)}">
            Sao chép
          </button>
        </div>
      `
      )
      .join('');
    box.classList.remove('hidden');
  }

  function renderAdminKeysList() {
    const container = $('admin-keys-list');
    const summaryEl = $('admin-keys-summary');
    if (!container) return;

    const allKeys = Array.isArray(state.adminKeys) ? state.adminKeys : [];
    const unusedCount = allKeys.filter((k) => k.status === 'unused').length;
    const activeCount = allKeys.filter((k) => k.status === 'active').length;
    const lockedCount = allKeys.filter((k) => k.status === 'locked').length;
    const revokedCount = allKeys.filter((k) => k.status === 'revoked').length;

    const setCount = (id, val) => {
      const el = $(id);
      if (el) el.textContent = String(val);
    };
    setCount('key-filter-all-count', allKeys.length);
    setCount('key-filter-unused-count', unusedCount);
    setCount('key-filter-active-count', activeCount);
    setCount('key-filter-locked-count', lockedCount);
    setCount('key-filter-revoked-count', revokedCount);

    if (summaryEl) {
      summaryEl.textContent = `${allKeys.length} Key`;
    }

    const query = String(state.adminKeySearch || '').trim().toLowerCase();
    const filtered = allKeys.filter((k) => {
      if (state.adminKeyFilter !== 'all' && k.status !== state.adminKeyFilter) {
        return false;
      }
      if (!query) return true;
      const haystack = [
        k.code,
        k.rawCode,
        k.note,
        k.boundNickname,
        k.boundDeviceCode,
        k.lastOs,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });

    if (filtered.length === 0) {
      const emptyLabels = {
        unused: 'Không có Key chưa dùng nào.',
        active: 'Chưa có Key nào đang hoạt động.',
        locked: 'Không có Key nào bị khóa do hết lượt kích hoạt.',
        revoked: 'Không có Key nào bị khóa vĩnh viễn.',
        all: 'Chưa có Key nào được xuất. Nhập số lượng phía trên rồi bấm "Xuất Key".',
      };
      const emptyMsg = query
        ? `Không tìm thấy mã Key khớp với "${escapeHtml(query)}".`
        : emptyLabels[state.adminKeyFilter] || emptyLabels.all;
      container.innerHTML = `<div class="empty-list-state">${emptyMsg}</div>`;
      return;
    }

    container.innerHTML = '';
    for (const k of filtered) {
      const row = document.createElement('div');
      row.className = 'admin-item-card';

      let statusBadge = `<span class="mini-pill pending"><span class="status-dot status-dot-amber"></span>Chưa dùng</span>`;
      if (k.status === 'active') {
        statusBadge = `<span class="mini-pill online"><span class="status-dot status-dot-green"></span>Hoạt động</span>`;
      } else if (k.status === 'locked') {
        statusBadge = `<span class="mini-pill locked"><span class="status-dot status-dot-amber"></span>Đã khóa</span>`;
      } else if (k.status === 'revoked') {
        statusBadge = `<span class="mini-pill revoked"><span class="status-dot status-dot-red"></span>Thu hồi</span>`;
      }

      const actCount = typeof k.activationCount === 'number' ? k.activationCount : 0;
      const maxAct = typeof k.maxActivations === 'number' ? k.maxActivations : 3;
      const countBadge = `<span class="mini-pill mono-text">Lượt ${actCount}/${maxAct}</span>`;
      const noteBadge = k.note ? `<span class="mini-pill">${escapeHtml(k.note)}</span>` : '';

      const osDeviceText =
        k.lastOs || k.boundDeviceCode
          ? `${escapeHtml(k.lastOs || 'Chưa rõ')}${k.boundDeviceCode ? ` • ${escapeHtml(k.boundDeviceCode)}` : ''}`
          : 'Chưa kích hoạt';
      const lastActText = k.lastActiveAt
        ? formatRelativeTime(k.lastActiveAt)
        : k.activatedAt
          ? formatRelativeTime(k.activatedAt)
          : formatRelativeTime(k.createdAt);
      const sessionHtml = k.hasActiveSession
        ? `<span style="color: var(--status-green);">● Đang có phiên</span>`
        : `<span style="color: var(--ink-muted);">Chưa mở phiên</span>`;

      const metaGridHtml =
        k.status === 'unused' && actCount === 0 && !k.boundNickname
          ? `<div class="admin-meta-grid">
               <div class="admin-meta-cell">
                 <span class="admin-meta-label">Trạng thái</span>
                 <span class="admin-meta-val">Sẵn sàng gửi học viên</span>
               </div>
               <div class="admin-meta-cell">
                 <span class="admin-meta-label">Tạo lúc</span>
                 <span class="admin-meta-val">${escapeHtml(formatRelativeTime(k.createdAt))}</span>
               </div>
             </div>`
          : `<div class="admin-meta-grid">
               <div class="admin-meta-cell">
                 <span class="admin-meta-label">Học viên</span>
                 <span class="admin-meta-val">${escapeHtml(k.boundNickname || '—')}</span>
               </div>
               <div class="admin-meta-cell">
                 <span class="admin-meta-label">Thiết bị / OS</span>
                 <span class="admin-meta-val">${osDeviceText}</span>
               </div>
               <div class="admin-meta-cell">
                 <span class="admin-meta-label">Phiên sống</span>
                 <span class="admin-meta-val">${sessionHtml}</span>
               </div>
               <div class="admin-meta-cell">
                 <span class="admin-meta-label">Hoạt động gần nhất</span>
                 <span class="admin-meta-val">${escapeHtml(lastActText)}</span>
               </div>
             </div>`;

      const kickBtnHtml = k.hasActiveSession
        ? `<button type="button" class="pill-btn pill-btn-soft pill-btn-sm" data-key-action="kick-session" data-key-id="${k._id}">Đá phiên</button>`
        : `<button type="button" class="pill-btn pill-btn-soft pill-btn-sm" data-key-action="kick-session" data-key-id="${k._id}" disabled title="Hiện không có phiên sống">Đá phiên</button>`;

      const revokeBtnHtml =
        k.status !== 'revoked'
          ? `<button type="button" class="pill-btn pill-btn-danger pill-btn-sm" data-key-action="revoke" data-key-id="${k._id}">Khóa vĩnh viễn</button>`
          : `<button type="button" class="pill-btn pill-btn-danger pill-btn-sm" disabled>Đã khóa</button>`;

      row.innerHTML = `
        <div class="admin-card-head-row">
          <div class="admin-card-head-main">
            <span class="key-code-badge">${escapeHtml(k.code)}</span>
            <div class="admin-card-badges">
              ${statusBadge}
              ${countBadge}
              ${noteBadge}
            </div>
          </div>
          <button type="button" class="pill-btn pill-btn-outline key-copy-mini-btn" data-copy-key="${escapeHtml(k.code)}">
            Sao chép
          </button>
        </div>
        ${metaGridHtml}
        <div class="admin-key-actions-grid">
          <button type="button" class="pill-btn pill-btn-outline pill-btn-sm" data-key-action="reset-activations" data-key-id="${k._id}">
            Reset lượt
          </button>
          ${kickBtnHtml}
          ${revokeBtnHtml}
          <button type="button" class="pill-btn pill-btn-soft pill-btn-sm" data-key-action="delete" data-key-id="${k._id}">
            Xóa
          </button>
        </div>
      `;
      container.appendChild(row);
    }
  }

  function renderAdminRequestsList() {
    const container = $('admin-requests-list');
    if (!container || !state.adminOverview) return;

    const pendingDevices = (state.adminOverview.devices || []).filter(
      (d) => d.status === 'pending'
    );

    if (pendingDevices.length === 0) {
      container.innerHTML = `<div class="empty-list-state">Hiện không có yêu cầu đăng nhập nào đang chờ cấp phép.</div>`;
      return;
    }

    container.innerHTML = '';
    for (const dev of pendingDevices) {
      const row = document.createElement('div');
      row.className = 'admin-item-card';
      row.innerHTML = `
        <div class="admin-card-head-row">
          <div class="admin-card-head-main">
            <div class="admin-item-title">
              <span>${escapeHtml(dev.nickname)}</span>
            </div>
            <div class="admin-card-badges">
              <span class="mini-pill pending"><span class="status-dot status-dot-amber"></span>Chờ duyệt</span>
              <span class="mini-pill auth-ref">Mã giới thiệu</span>
            </div>
          </div>
        </div>
        <div class="admin-meta-grid">
          <div class="admin-meta-cell">
            <span class="admin-meta-label">Thiết bị / OS</span>
            <span class="admin-meta-val">${escapeHtml(dev.os)} • ${shortDeviceCode(dev.deviceId)}</span>
          </div>
          <div class="admin-meta-cell">
            <span class="admin-meta-label">Gửi lúc</span>
            <span class="admin-meta-val">${escapeHtml(formatRelativeTime(dev.createdAt))}</span>
          </div>
        </div>
        <div class="admin-device-actions-row">
          <button type="button" class="pill-btn pill-btn-primary pill-btn-sm" data-device-action="approve" data-device-db-id="${dev._id}">
            Cấp phép
          </button>
          <button type="button" class="pill-btn pill-btn-danger pill-btn-sm" data-device-action="delete" data-device-db-id="${dev._id}">
            Từ chối
          </button>
        </div>
      `;
      container.appendChild(row);
    }
  }

  function renderAdminApprovedList() {
    const container = $('admin-approved-list');
    if (!container || !state.adminOverview) return;

    const approvedDevices = (state.adminOverview.devices || []).filter(
      (d) => d.status === 'approved'
    );

    const onlineDevicesCount = approvedDevices.filter((d) => d.isOnline).length;
    const keyDevicesCount = approvedDevices.filter(
      (d) => d.authType === 'key' || Boolean(d.accessKeyCode)
    ).length;
    const refDevicesCount = approvedDevices.length - keyDevicesCount;

    const setCount = (id, val) => {
      const el = $(id);
      if (el) el.textContent = String(val);
    };
    setCount('dev-filter-all-count', approvedDevices.length);
    setCount('dev-filter-online-count', onlineDevicesCount);
    setCount('dev-filter-key-count', keyDevicesCount);
    setCount('dev-filter-ref-count', refDevicesCount);

    const query = String(state.adminDeviceSearch || '').trim().toLowerCase();
    const filtered = approvedDevices.filter((d) => {
      const isKey = d.authType === 'key' || Boolean(d.accessKeyCode);
      if (state.adminDeviceFilter === 'online' && !d.isOnline) return false;
      if (state.adminDeviceFilter === 'key' && !isKey) return false;
      if (state.adminDeviceFilter === 'referral' && isKey) return false;

      if (!query) return true;
      const haystack = [
        d.nickname,
        d.os,
        d.deviceId,
        shortDeviceCode(d.deviceId),
        d.accessKeyCode,
        isKey ? 'key' : 'mã giới thiệu referral',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });

    if (filtered.length === 0) {
      const emptyLabels = {
        online: 'Hiện không có thiết bị nào đang online.',
        key: 'Chưa có thiết bị nào đăng nhập bằng Mã Key.',
        referral: 'Chưa có thiết bị nào được duyệt bằng Mã giới thiệu.',
        all: 'Chưa có thiết bị nào được cấp phép.',
      };
      const emptyMsg = query
        ? `Không tìm thấy thiết bị khớp với "${escapeHtml(query)}".`
        : emptyLabels[state.adminDeviceFilter] || emptyLabels.all;
      container.innerHTML = `<div class="empty-list-state">${emptyMsg}</div>`;
      return;
    }

    container.innerHTML = '';
    for (const dev of filtered) {
      const row = document.createElement('div');
      row.className = 'admin-item-card';

      const isKey = dev.authType === 'key' || Boolean(dev.accessKeyCode);

      const statusBadge = dev.isOnline
        ? `<span class="mini-pill online"><span class="status-dot status-dot-green"></span>Online</span>`
        : `<span class="mini-pill offline"><span class="status-dot status-dot-gray"></span>Ngoại tuyến</span>`;

      const authBadge = isKey
        ? `<span class="mini-pill auth-key mono-text">Key: ${escapeHtml(dev.accessKeyCode || '—')}</span>`
        : `<span class="mini-pill auth-ref">Mã giới thiệu</span>`;

      const activityLabel = dev.lastActive
        ? formatRelativeTime(dev.lastActive)
        : formatRelativeTime(dev.createdAt);

      const primaryActionBtn = isKey
        ? `<button type="button" class="pill-btn pill-btn-soft pill-btn-sm" data-device-action="kick-key-device" data-device-db-id="${dev._id}" data-key-id="${escapeHtml(dev.accessKeyId || '')}">Đá phiên</button>`
        : `<button type="button" class="pill-btn pill-btn-soft pill-btn-sm" data-device-action="revoke" data-device-db-id="${dev._id}">Thu hồi</button>`;

      row.innerHTML = `
        <div class="admin-card-head-row">
          <div class="admin-card-head-main">
            <div class="admin-item-title">
              <span>${escapeHtml(dev.nickname)}</span>
            </div>
            <div class="admin-card-badges">
              ${statusBadge}
              ${authBadge}
            </div>
          </div>
        </div>
        <div class="admin-meta-grid">
          <div class="admin-meta-cell">
            <span class="admin-meta-label">Thiết bị / OS</span>
            <span class="admin-meta-val">${escapeHtml(dev.os)} • ${shortDeviceCode(dev.deviceId)}</span>
          </div>
          <div class="admin-meta-cell">
            <span class="admin-meta-label">Hoạt động gần nhất</span>
            <span class="admin-meta-val">${escapeHtml(activityLabel)}</span>
          </div>
        </div>
        <div class="admin-device-actions-row">
          ${primaryActionBtn}
          <button type="button" class="pill-btn pill-btn-danger pill-btn-sm" data-device-action="delete" data-device-db-id="${dev._id}">
            Xóa máy
          </button>
        </div>
      `;
      container.appendChild(row);
    }
  }

  // --- Admin Chat Tab Functions ---
  function requestAdminChatRooms() {
    if (!state.socket || !state.isAdmin) return;
    state.socket.emit('admin:get_chat_rooms', (res) => {
      if (!res || !res.ok) return;
      state.adminChatRooms = Array.isArray(res.rooms) ? res.rooms : [];
      if (res.notifications) {
        state.pendingCount = res.notifications.pendingCount ?? state.pendingCount;
        state.unreadChatCount = res.notifications.unreadChatCount ?? 0;
        state.totalNotifications = res.notifications.totalCount ?? 0;
        updateAdminFabAlertUI();
      }
      renderAdminChatRoomsStrip();

      if (
        state.adminActiveRoomId &&
        state.adminChatRooms.some((r) => r.deviceId === state.adminActiveRoomId)
      ) {
        openAdminChatRoom(state.adminActiveRoomId);
      } else if (state.adminChatRooms.length > 0) {
        openAdminChatRoom(state.adminChatRooms[0].deviceId);
      } else {
        state.adminActiveRoomId = '';
        state.adminActiveRoom = null;
        renderAdminActiveChatRoom();
      }
    });
  }

  function renderAdminChatRoomsStrip() {
    const strip = $('admin-chat-rooms-strip');
    const emptyEl = $('admin-chat-empty');
    if (!strip || !emptyEl) return;

    if (!state.adminChatRooms || state.adminChatRooms.length === 0) {
      strip.innerHTML = '';
      emptyEl.classList.remove('hidden');
      $('admin-chat-stage').classList.add('hidden');
      return;
    }

    emptyEl.classList.add('hidden');
    strip.innerHTML = '';

    for (const room of state.adminChatRooms) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `admin-room-chip${room.deviceId === state.adminActiveRoomId ? ' active' : ''}`;
      chip.dataset.openAdminRoom = room.deviceId;

      const dotClass = room.userOnline ? 'status-dot-green' : 'status-dot-gray';
      const unreadHtml =
        room.unreadByAdmin > 0
          ? `<span class="tab-badge">${room.unreadByAdmin}</span>`
          : '';

      chip.innerHTML = `
        <div class="admin-room-chip-top">
          <span class="admin-room-chip-name">
            <span class="status-dot ${dotClass}"></span>
            <span>${escapeHtml(room.nickname)} (${escapeHtml(room.os)})</span>
          </span>
          ${unreadHtml}
        </div>
        <div class="admin-room-chip-sub">⏳ Còn ${formatRemainingMinutes(room.expiresAt)} • ${escapeHtml(room.roomCode)}</div>
      `;
      strip.appendChild(chip);
    }
  }

  function openAdminChatRoom(deviceId) {
    if (!state.socket || !deviceId) return;
    state.adminActiveRoomId = deviceId;
    renderAdminChatRoomsStrip();

    state.socket.emit('admin:open_chat_room', { deviceId }, (res) => {
      if (!res || !res.ok || !res.room) {
        state.adminActiveRoomId = '';
        state.adminActiveRoom = null;
        renderAdminActiveChatRoom();
        return;
      }
      state.adminActiveRoom = res.room;
      renderAdminActiveChatRoom();
    });
  }

  function updateAdminActiveRoomMeta() {
    if (!state.adminActiveRoom) return;
    const room = state.adminActiveRoom;
    const onlineText = room.userOnline ? 'Đang online' : 'Ngoại tuyến';
    $('admin-active-room-title').textContent = `Phòng chat: ${room.nickname} (${room.os})`;
    $('admin-active-room-meta').textContent =
      `${onlineText} • ${room.roomCode} • ⏳ Tự xóa sau ${formatRemainingMinutes(room.expiresAt)}`;
    $('input-admin-chat-text').placeholder = `Nhập tin nhắn trả lời ${room.nickname}...`;
    $('admin-chat-privacy-note').textContent =
      `Cuộc trò chuyện riêng tư giữa Admin và ${room.nickname}`;
  }

  function renderAdminActiveChatMessages() {
    const container = $('admin-chat-messages');
    if (!container || !state.adminActiveRoom) return;

    const messages = state.adminActiveRoom.messages || [];
    if (messages.length === 0) {
      container.innerHTML = `<div class="chat-empty-hint">Chưa có tin nhắn nào trong phòng này.</div>`;
      return;
    }

    container.innerHTML = messages
      .map((msg) => buildMessageBubbleHtml(msg, 'admin'))
      .join('');
    container.scrollTop = container.scrollHeight;
  }

  function renderAdminActiveChatRoom() {
    const stage = $('admin-chat-stage');
    if (!stage) return;

    if (!state.adminActiveRoom) {
      stage.classList.add('hidden');
      $('admin-chat-typing').classList.add('hidden');
      return;
    }

    stage.classList.remove('hidden');
    $('admin-chat-typing').classList.add('hidden');
    updateAdminActiveRoomMeta();
    renderAdminActiveChatMessages();
  }

  function clearAdminChatDraftImage() {
    state.adminChatDraftImage = null;
    $('input-admin-chat-image').value = '';
    $('admin-image-preview').classList.add('hidden');
    $('admin-image-preview-img').removeAttribute('src');
  }

  // --- Fullscreen Protected Blob Iframe Viewer ---
  function ensureClientIframeGuard(htmlText) {
    if (htmlText.includes("if (window.self === window.top) window.location.replace('/');")) {
      return htmlText;
    }
    if (/<head\b[^>]*>/i.test(htmlText)) {
      return htmlText.replace(/<head\b[^>]*>/i, (m) => `${m}\n${IFRAME_GUARD_SCRIPT}\n`);
    }
    return `${IFRAME_GUARD_SCRIPT}\n${htmlText}`;
  }

  function revokeActiveBlobUrl() {
    if (state.currentBlobUrl) {
      URL.revokeObjectURL(state.currentBlobUrl);
      state.currentBlobUrl = null;
    }
  }

  function closeViewer() {
    const overlay = $('viewer-overlay');
    const iframe = $('app-iframe');
    const loading = $('viewer-loading');

    if (iframe) iframe.src = 'about:blank';
    revokeActiveBlobUrl();
    if (loading) loading.classList.add('hidden');
    if (overlay) overlay.classList.add('hidden');

    const anyModal = document.querySelector('.modal-backdrop:not(.hidden)');
    if (!anyModal && !state.userChatOpen) {
      document.body.style.overflow = '';
    }
  }

  async function openAppInProtectedIframe(app) {
    if (!app.hasContent) {
      if (state.isAdmin) {
        openAppEditModal(app);
      } else {
        showToast(`Môn "${app.title}" đang được Admin cập nhật nội dung.`);
      }
      return;
    }

    if (!state.isAdmin && state.overCapacity) {
      showToast('Hệ thống đang đạt giới hạn người online đồng thời. Vui lòng thử lại sau.', true);
      return;
    }

    const overlay = $('viewer-overlay');
    const iframe = $('app-iframe');
    const loading = $('viewer-loading');
    const loadingText = $('viewer-loading-text');

    revokeActiveBlobUrl();
    iframe.src = 'about:blank';
    loadingText.textContent = `Đang mở "${app.title}"...`;
    loading.classList.remove('hidden');
    overlay.classList.remove('hidden');
    document.body.style.overflow = 'hidden';

    try {
      const res = await fetch(`/api/apps/${encodeURIComponent(app._id)}/content`, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          'X-Device-Id': state.deviceId,
          ...(state.keySessionId ? { 'X-Session-Id': state.keySessionId } : {}),
        },
      });

      if (!res.ok) {
        let errMessage = 'Không thể tải nội dung ứng dụng.';
        let errJson = null;
        try {
          errJson = await res.json();
          if (errJson && errJson.error) errMessage = errJson.error;
        } catch {
          // ignore
        }
        if (res.status === 401 && errJson && errJson.code === 'SESSION_REPLACED') {
          await handleSessionReplaced(errMessage);
          return;
        }
        throw new Error(errMessage);
      }

      const rawHtml = await res.text();
      const htmlText = ensureClientIframeGuard(rawHtml);

      const blob = new Blob([htmlText], { type: 'text/html' });
      const blobUrl = URL.createObjectURL(blob);
      state.currentBlobUrl = blobUrl;

      iframe.onload = () => {
        loading.classList.add('hidden');
      };
      iframe.src = blobUrl;

      setTimeout(() => {
        loading.classList.add('hidden');
      }, 2200);
    } catch (err) {
      closeViewer();
      showToast(err.message || 'Lỗi khi mở ứng dụng học tập.', true);
    }
  }

  // --- Admin App Edit Popup ---
  function updateEditSourcePanels(sourceType) {
    state.editDraft.sourceType = sourceType;
    document.querySelectorAll('.seg-btn[data-source-type]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.sourceType === sourceType);
    });

    $('edit-panel-url').classList.toggle('hidden', sourceType !== 'url');
    $('edit-panel-html').classList.toggle('hidden', sourceType !== 'html_file');
    $('edit-panel-empty').classList.toggle('hidden', sourceType !== 'empty');
  }

  function openAppEditModal(app) {
    showInlineError('app-edit-error', '');
    $('edit-app-id').value = app._id;
    $('edit-app-title').value = app.title || '';
    $('edit-app-desc').value = app.description || '';
    $('edit-app-url').value = app.url || '';
    $('edit-app-file').value = '';

    state.editDraft = {
      appId: app._id,
      sourceType: app.sourceType || 'empty',
      htmlContent: '',
      htmlFileName: app.htmlFileName || '',
      existingHtmlSize: app.htmlSize || 0,
    };

    $('dropzone-label').textContent = 'Chọn tệp .html hoặc kéo thả vào đây';
    $('dropzone-sub').textContent = 'Tối đa 12MB • Lưu trực tiếp trong trường htmlContent';

    const chip = $('stored-html-chip');
    if (app.sourceType === 'html_file' && app.htmlSize > 0) {
      $('stored-html-info').textContent = `Đang lưu trong DB: ${app.htmlFileName || 'index.html'} (${formatBytes(app.htmlSize)})`;
      chip.classList.remove('hidden');
    } else {
      chip.classList.add('hidden');
    }

    const initialSource = app.sourceType === 'empty' ? 'url' : app.sourceType;
    updateEditSourcePanels(initialSource);
    openModal('modal-app-edit');
  }

  async function handleHtmlFileSelection(file) {
    showInlineError('app-edit-error', '');
    if (!file) return;

    const lowerName = (file.name || '').toLowerCase();
    if (!lowerName.endsWith('.html') && !lowerName.endsWith('.htm') && file.type !== 'text/html') {
      showInlineError('app-edit-error', 'Vui lòng chọn tệp có định dạng .html hoặc .htm.');
      return;
    }

    if (file.size > MAX_HTML_FILE_BYTES) {
      showInlineError('app-edit-error', 'Dung lượng tệp vượt quá giới hạn tối đa 12MB.');
      return;
    }

    try {
      const content = await file.text();
      if (!content.trim()) {
        showInlineError('app-edit-error', 'Tệp HTML đang trống.');
        return;
      }

      state.editDraft.htmlContent = content;
      state.editDraft.htmlFileName = file.name;

      $('dropzone-label').textContent = `Đã chọn: ${file.name}`;
      $('dropzone-sub').textContent = `Dung lượng ${formatBytes(file.size)} • Sẵn sàng lưu vào MongoDB`;
      $('stored-html-info').textContent = `Tệp mới: ${file.name} (${formatBytes(file.size)})`;
      $('stored-html-chip').classList.remove('hidden');
    } catch {
      showInlineError('app-edit-error', 'Không thể đọc nội dung tệp HTML đã chọn.');
    }
  }

  // --- Event Binding ---
  function bindEvents() {
    // Đóng modal
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });

    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) {
          closeModal(backdrop.id);
        }
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeAllModals();
      }
    });

    // Click phóng to bất kỳ hình ảnh nào trong chat
    document.addEventListener('click', (e) => {
      const img = e.target.closest('img[data-zoom-img="true"]');
      if (!img) return;
      $('lightbox-img').src = img.src;
      openModal('modal-image-lightbox');
    });

    // Nút Admin mặt người 2D góc trên phải
    document.querySelectorAll('.admin-trigger-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (state.isAdmin) {
          openAdminDrawer();
          return;
        }
        showInlineError('admin-login-error', '');
        $('input-admin-password').value = '';
        openModal('modal-admin-login');
        setTimeout(() => $('input-admin-password').focus(), 80);
      });
    });

    // Hiện/ẩn mật khẩu Admin
    $('btn-toggle-password').addEventListener('click', () => {
      const input = $('input-admin-password');
      const isPassword = input.type === 'password';
      input.type = isPassword ? 'text' : 'password';
      $('eye-icon-open').classList.toggle('hidden', isPassword);
      $('eye-icon-closed').classList.toggle('hidden', !isPassword);
    });

    // Submit đăng ký thiết bị bằng mã giới thiệu
    $('form-register').addEventListener('submit', async (e) => {
      e.preventDefault();
      showInlineError('register-error', '');

      const referralCode = $('input-referral').value.trim();
      const nickname = $('input-nickname').value.trim();

      if (!referralCode) {
        showInlineError('register-error', 'Vui lòng nhập Mã giới thiệu.');
        $('input-referral').focus();
        return;
      }
      if (nickname.length < 2) {
        showInlineError('register-error', 'Vui lòng nhập Biệt danh (tối thiểu 2 ký tự).');
        $('input-nickname').focus();
        return;
      }

      const submitBtn = $('btn-register-submit');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Đang gửi yêu cầu...';

      try {
        const res = await apiJson('/api/devices/register', {
          method: 'POST',
          body: {
            referralCode,
            nickname,
            deviceId: state.deviceId,
            os: state.detectedOs,
          },
        });
        showToast(res.message || 'Đã gửi yêu cầu duyệt thiết bị.');
        await bootstrap();
        reconnectSocket();
      } catch (err) {
        showInlineError('register-error', err.message || 'Không thể gửi yêu cầu.');
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Xác nhận';
      }
    });

    // Chuyển qua lại giữa "Mã giới thiệu" và "Đăng nhập Key" trên màn hình chào
    const switchWelcomeMode = (mode) => {
      state.welcomeMode = mode === 'key' ? 'key' : 'referral';
      updateWelcomeKeyTabUI();
      showInlineError('register-error', '');
      showInlineError('key-error', '');
    };

    document.querySelectorAll('[data-welcome-mode]').forEach((btn) => {
      btn.addEventListener('click', () => switchWelcomeMode(btn.dataset.welcomeMode));
    });

    // Nút sao chép link trên hộp chặn In-App Browser (Zalo / Messenger / Facebook...)
    const inAppCopyBtn = $('btn-inapp-copy-link');
    if (inAppCopyBtn) {
      inAppCopyBtn.addEventListener('click', async () => {
        const url = window.location.origin;
        try {
          await navigator.clipboard.writeText(url);
          showToast(`Đã sao chép link! Hãy dán vào ${state.detectedOs === 'iOS' ? 'Safari' : 'Chrome'}.`);
        } catch {
          showToast(url);
        }
      });
    }

    // Tự động định dạng Key XXXX-XXXX khi người dùng gõ/dán
    $('input-access-key').addEventListener('input', (e) => {
      const formatted = formatKeyInputDisplay(e.target.value);
      if (e.target.value !== formatted) {
        e.target.value = formatted;
      }
    });

    // Submit kích hoạt / đăng nhập bằng Key (Single Active Session + maxActivations = 3)
    $('form-key-activate').addEventListener('submit', async (e) => {
      e.preventDefault();
      showInlineError('key-error', '');

      if (isInAppWebView()) {
        updateWelcomeKeyTabUI();
        return;
      }

      const keyCode = $('input-access-key').value.trim();
      const nickname = $('input-key-nickname').value.trim();

      if (!keyCode || keyCode.replace(/[^A-Za-z0-9]/g, '').length < 6) {
        showInlineError('key-error', 'Vui lòng nhập mã Key hợp lệ (VD: K7M9-P4X2).');
        $('input-access-key').focus();
        return;
      }

      if (nickname.length < 2) {
        showInlineError('key-error', 'Vui lòng nhập Biệt danh (tối thiểu 2 ký tự).');
        $('input-key-nickname').focus();
        return;
      }

      const btn = $('btn-key-submit');
      btn.disabled = true;
      btn.textContent = 'Đang xác thực Key...';

      try {
        if (!state.deviceFingerprint) {
          state.deviceFingerprint = await computeDeviceFingerprint();
        }
        const res = await apiJson('/api/keys/activate', {
          method: 'POST',
          body: {
            keyCode,
            nickname,
            deviceId: state.deviceId,
            deviceFingerprint: state.deviceFingerprint,
            os: state.detectedOs,
          },
        });

        if (res.sessionId) {
          await saveKeySessionIdEverywhere(res.sessionId);
        }

        showToast(res.message || 'Kích hoạt Key thành công!');
        await bootstrap();
        reconnectSocket();
      } catch (err) {
        showInlineError('key-error', err.message || 'Không thể kích hoạt Key.');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Kích hoạt & Vào học';
      }
    });

    // Nút kiểm tra lại trạng thái trên màn hình chờ
    $('btn-check-status').addEventListener('click', async () => {
      const btn = $('btn-check-status');
      btn.disabled = true;
      btn.textContent = 'Đang kiểm tra...';
      try {
        await bootstrap();
        if (state.device && state.device.status === 'pending' && !state.isAdmin) {
          showToast('Thiết bị vẫn đang chờ Admin cấp phép (10–30 phút).');
        }
      } finally {
        btn.disabled = false;
        btn.textContent = 'Kiểm tra trạng thái';
      }
    });

    $('btn-pending-reset').addEventListener('click', () => {
      openModal('modal-switch-device');
    });

    $('btn-pending-enable-push').addEventListener('click', () => {
      ensureStudentPushSubscribed(false);
    });

    // Submit đăng nhập Admin -> về trang chính + kết nối lại Socket.io với Cookie Admin
    $('form-admin-login').addEventListener('submit', async (e) => {
      e.preventDefault();
      showInlineError('admin-login-error', '');
      const password = $('input-admin-password').value;

      if (!password) {
        showInlineError('admin-login-error', 'Vui lòng nhập mật khẩu quản trị.');
        return;
      }

      const btn = $('btn-admin-login-submit');
      btn.disabled = true;
      btn.textContent = 'Đang xác thực...';

      try {
        await apiJson('/api/admin/login', {
          method: 'POST',
          body: { password },
        });
        closeModal('modal-admin-login');
        showToast('Đăng nhập quản trị thành công.');
        await bootstrap();
        reconnectSocket();
      } catch (err) {
        showInlineError('admin-login-error', err.message || 'Đăng nhập thất bại.');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Đăng nhập hệ thống';
      }
    });

    // Đăng xuất
    $('btn-logout').addEventListener('click', async () => {
      if (state.isAdmin) {
        try {
          await apiJson('/api/admin/logout', { method: 'POST' });
          closeAllModals();
          closeViewer();
          closeStudentChat();
          showToast('Đã đăng xuất khỏi chế độ quản trị.');
          await bootstrap();
          reconnectSocket();
        } catch (err) {
          showToast(err.message || 'Không thể đăng xuất.', true);
        }
      } else {
        openModal('modal-switch-device');
      }
    });

    // Click lưới môn học (Open Web hoặc bút sửa)
    $('apps-grid').addEventListener('click', (e) => {
      const editBtn = e.target.closest('[data-edit-app]');
      if (editBtn) {
        const app = state.apps.find((a) => a._id === editBtn.dataset.editApp);
        if (app) openAppEditModal(app);
        return;
      }

      const openBtn = e.target.closest('[data-open-app]');
      if (openBtn) {
        const app = state.apps.find((a) => a._id === openBtn.dataset.openApp);
        if (app) openAppInProtectedIframe(app);
      }
    });

    $('btn-viewer-back').addEventListener('click', () => closeViewer());

    // Đổi thiết bị
    $('btn-switch-device').addEventListener('click', () => {
      openModal('modal-switch-device');
    });

    $('btn-confirm-switch').addEventListener('click', async () => {
      const btn = $('btn-confirm-switch');
      btn.disabled = true;
      btn.textContent = 'Đang xử lý...';
      try {
        await apiJson('/api/devices/switch', { method: 'POST' });
        await clearKeySessionIdEverywhere();
        state.deviceId = await getOrCreateDeviceId(true);
        closeModal('modal-switch-device');
        closeViewer();
        closeStudentChat();
        showToast('Đã ngắt thiết bị cũ. Bạn có thể đăng nhập lại.');
        await bootstrap();
        reconnectSocket();
      } catch (err) {
        showToast(err.message || 'Không thể thực hiện đổi thiết bị.', true);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Xác nhận đổi';
      }
    });

    // Nút Hỗ trợ -> mở khung Chat 1-on-1 riêng biệt với Admin
    $('btn-support').addEventListener('click', () => {
      openStudentChat();
    });

    $('btn-chat-back').addEventListener('click', () => {
      closeStudentChat();
    });

    // Học viên chọn ảnh gửi hỗ trợ
    $('input-user-chat-image').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const prepared = await prepareImageAttachment(file);
        if (!prepared) return;
        state.userChatDraftImage = prepared;
        $('user-image-preview-img').src = prepared.dataUrl;
        $('user-image-preview-name').textContent = prepared.name;
        $('user-image-preview').classList.remove('hidden');
      } catch (err) {
        showToast(err.message || 'Không thể đính kèm hình ảnh.', true);
        clearUserChatDraftImage();
      }
    });

    $('btn-user-clear-image').addEventListener('click', clearUserChatDraftImage);

    // Học viên đang gõ tin nhắn
    $('input-user-chat-text').addEventListener('input', () => {
      if (!state.socket || !state.userChatOpen) return;
      state.socket.emit('chat:user_typing', { isTyping: true });
      clearTimeout(state.userTypingSendTimeout);
      state.userTypingSendTimeout = setTimeout(() => {
        if (state.socket) state.socket.emit('chat:user_typing', { isTyping: false });
      }, 1800);
    });

    // Học viên gửi tin nhắn chữ / hình ảnh
    $('form-user-chat').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = $('input-user-chat-text');
      const text = input.value.trim();
      const img = state.userChatDraftImage;

      if (!text && !img) return;
      if (!state.socket || !state.socket.connected) {
        showToast('Đang kết nối lại Realtime, vui lòng thử lại sau giây lát.', true);
        return;
      }

      const sendBtn = $('btn-user-chat-send');
      sendBtn.disabled = true;

      state.socket.emit(
        'chat:user_send',
        {
          text,
          imageDataUrl: img ? img.dataUrl : '',
          imageName: img ? img.name : '',
        },
        (res) => {
          sendBtn.disabled = false;
          if (!res || !res.ok) {
            showToast((res && res.error) || 'Không thể gửi tin nhắn.', true);
            return;
          }
          input.value = '';
          clearUserChatDraftImage();
          state.socket.emit('chat:user_typing', { isTyping: false });
        }
      );
    });

    // Nút tròn nổi Admin ở góc dưới phải -> mở Drawer 3 tab
    $('admin-fab').addEventListener('click', () => {
      openAdminDrawer();
    });

    // Chuyển tab trong Admin Drawer
    document.querySelectorAll('.admin-tab[data-admin-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchAdminTab(btn.dataset.adminTab));
    });

    $('btn-admin-refresh').addEventListener('click', () => loadAdminOverview());
    $('btn-admin-refresh-manage').addEventListener('click', () => loadAdminOverview());

    // Chuyển mục con trong Tab Thiết bị & Mã (Thiết bị / Mã Key / Cài đặt)
    document.querySelectorAll('[data-manage-subtab]').forEach((btn) => {
      btn.addEventListener('click', () => switchManageSubtab(btn.dataset.manageSubtab));
    });

    // Bấm vào 4 ô KPI thống kê nhanh -> nhảy thẳng tới danh sách & bộ lọc tương ứng
    document.querySelectorAll('[data-kpi-jump]').forEach((card) => {
      card.addEventListener('click', () => {
        const [targetSubtab, targetFilter] = String(card.dataset.kpiJump || '').split(':');
        if (targetSubtab === 'devices') {
          switchManageSubtab('devices');
          setDeviceFilter(targetFilter || 'all');
        } else if (targetSubtab === 'keys') {
          switchManageSubtab('keys');
          setKeyFilter(targetFilter || 'all');
        }
      });
    });

    // Bộ lọc & tìm kiếm danh sách Thiết bị
    document.querySelectorAll('.filter-chip[data-device-filter]').forEach((chip) => {
      chip.addEventListener('click', () => setDeviceFilter(chip.dataset.deviceFilter));
    });

    const devSearchInput = $('input-device-search');
    if (devSearchInput) {
      devSearchInput.addEventListener('input', (e) => {
        state.adminDeviceSearch = e.target.value || '';
        renderAdminApprovedList();
      });
    }

    // Cấp phép / Thu hồi / Đá phiên máy Key / Từ chối / Xóa thiết bị (cả Tab 1 và Tab 3)
    const handleDeviceActionClick = async (e) => {
      const btn = e.target.closest('[data-device-action]');
      if (!btn) return;
      const action = btn.dataset.deviceAction;
      const dbId = btn.dataset.deviceDbId;
      const keyId = btn.dataset.keyId || '';
      if (!dbId) return;

      btn.disabled = true;
      try {
        if (action === 'approve') {
          await apiJson(`/api/admin/devices/${dbId}`, {
            method: 'PATCH',
            body: { status: 'approved' },
          });
          showToast('Đã cấp phép! Thiết bị học viên đã được mở khóa tức thì.');
        } else if (action === 'kick-key-device') {
          if (keyId) {
            const res = await apiJson(
              `/api/admin/keys/${encodeURIComponent(keyId)}/kick-session`,
              { method: 'PATCH' }
            );
            showToast(res.message || 'Đã đá phiên thiết bị dùng Key.');
          } else {
            await apiJson(`/api/admin/devices/${dbId}`, {
              method: 'PATCH',
              body: { status: 'pending' },
            });
            showToast('Đã đá phiên thiết bị dùng Key.');
          }
        } else if (action === 'revoke') {
          await apiJson(`/api/admin/devices/${dbId}`, {
            method: 'PATCH',
            body: { status: 'pending' },
          });
          showToast('Đã thu hồi quyền truy cập thiết bị.');
        } else if (action === 'delete') {
          await apiJson(`/api/admin/devices/${dbId}`, { method: 'DELETE' });
          showToast('Đã xóa thiết bị khỏi hệ thống.');
        }
        await loadAdminOverview();
      } catch (err) {
        showToast(err.message || 'Thao tác thất bại.', true);
        btn.disabled = false;
      }
    };

    $('admin-requests-list').addEventListener('click', handleDeviceActionClick);
    $('admin-approved-list').addEventListener('click', handleDeviceActionClick);

    // Chọn phòng chat trong Admin Drawer (Tab Chat hỗ trợ)
    $('admin-chat-rooms-strip').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-open-admin-room]');
      if (!chip) return;
      openAdminChatRoom(chip.dataset.openAdminRoom);
    });

    // Admin dọn phòng chat thủ công
    $('btn-admin-clear-room').addEventListener('click', () => {
      if (!state.socket || !state.adminActiveRoomId) return;
      state.socket.emit(
        'admin:clear_chat_room',
        { deviceId: state.adminActiveRoomId },
        (res) => {
          if (res && res.ok) {
            showToast('Đã xóa sạch dữ liệu phòng chat.');
          }
        }
      );
    });

    // Admin chọn ảnh trả lời chat
    $('input-admin-chat-image').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const prepared = await prepareImageAttachment(file);
        if (!prepared) return;
        state.adminChatDraftImage = prepared;
        $('admin-image-preview-img').src = prepared.dataUrl;
        $('admin-image-preview-name').textContent = prepared.name;
        $('admin-image-preview').classList.remove('hidden');
      } catch (err) {
        showToast(err.message || 'Không thể đính kèm hình ảnh.', true);
        clearAdminChatDraftImage();
      }
    });

    $('btn-admin-clear-image').addEventListener('click', clearAdminChatDraftImage);

    // Admin đang nhập trả lời
    $('input-admin-chat-text').addEventListener('input', () => {
      if (!state.socket || !state.adminActiveRoomId) return;
      state.socket.emit('admin:typing', {
        deviceId: state.adminActiveRoomId,
        isTyping: true,
      });
      clearTimeout(state.adminTypingSendTimeout);
      state.adminTypingSendTimeout = setTimeout(() => {
        if (state.socket && state.adminActiveRoomId) {
          state.socket.emit('admin:typing', {
            deviceId: state.adminActiveRoomId,
            isTyping: false,
          });
        }
      }, 1800);
    });

    // Admin gửi tin nhắn trả lời (chữ + ảnh)
    $('form-admin-chat').addEventListener('submit', (e) => {
      e.preventDefault();
      if (!state.adminActiveRoomId) return;
      const input = $('input-admin-chat-text');
      const text = input.value.trim();
      const img = state.adminChatDraftImage;

      if (!text && !img) return;
      if (!state.socket || !state.socket.connected) {
        showToast('Đang kết nối lại Realtime, vui lòng thử lại sau giây lát.', true);
        return;
      }

      const sendBtn = $('btn-admin-chat-send');
      sendBtn.disabled = true;

      state.socket.emit(
        'admin:send_chat',
        {
          deviceId: state.adminActiveRoomId,
          text,
          imageDataUrl: img ? img.dataUrl : '',
          imageName: img ? img.name : '',
        },
        (res) => {
          sendBtn.disabled = false;
          if (!res || !res.ok) {
            showToast((res && res.error) || 'Không thể gửi phản hồi.', true);
            return;
          }
          input.value = '';
          clearAdminChatDraftImage();
          state.socket.emit('admin:typing', {
            deviceId: state.adminActiveRoomId,
            isTyping: false,
          });
        }
      );
    });

    // Sao chép & lưu cài đặt Settings (Tab 3)
    $('btn-copy-referral').addEventListener('click', async () => {
      const code = $('setting-referral').value.trim();
      if (!code) return;
      try {
        await navigator.clipboard.writeText(code);
        showToast(`Đã sao chép mã giới thiệu: ${code}`);
      } catch {
        showToast(`Mã giới thiệu: ${code}`);
      }
    });

    $('form-admin-settings').addEventListener('submit', async (e) => {
      e.preventDefault();
      showInlineError('admin-settings-error', '');
      const referralCode = $('setting-referral').value.trim();
      const maxOnlineUsers = Number.parseInt($('setting-max-online').value, 10);

      const btn = $('btn-save-settings');
      btn.disabled = true;
      btn.textContent = 'Đang lưu...';
      try {
        const res = await apiJson('/api/admin/settings', {
          method: 'PUT',
          body: { referralCode, maxOnlineUsers },
        });
        showToast(res.message || 'Đã lưu cài đặt.');
        await loadAdminOverview();
      } catch (err) {
        showInlineError('admin-settings-error', err.message || 'Không thể lưu cài đặt.');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Lưu cài đặt hệ thống';
      }
    });

    // Popup chỉnh sửa thẻ môn học
    document.querySelectorAll('.seg-btn[data-source-type]').forEach((btn) => {
      btn.addEventListener('click', () => {
        showInlineError('app-edit-error', '');
        updateEditSourcePanels(btn.dataset.sourceType);
      });
    });

    $('edit-app-file').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) handleHtmlFileSelection(file);
    });

    const dropzone = $('html-dropzone');
    ['dragenter', 'dragover'].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzone.classList.add('is-dragover');
      });
    });
    ['dragleave', 'drop'].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        dropzone.classList.remove('is-dragover');
      });
    });
    dropzone.addEventListener('drop', (e) => {
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) handleHtmlFileSelection(file);
    });

    $('form-app-edit').addEventListener('submit', async (e) => {
      e.preventDefault();
      showInlineError('app-edit-error', '');

      const appId = $('edit-app-id').value;
      const title = $('edit-app-title').value.trim();
      const description = $('edit-app-desc').value.trim();
      const sourceType = state.editDraft.sourceType;

      if (!title) {
        showInlineError('app-edit-error', 'Vui lòng nhập tên môn học.');
        return;
      }

      const payload = { title, description, sourceType };

      if (sourceType === 'url') {
        const url = $('edit-app-url').value.trim();
        if (!url) {
          showInlineError('app-edit-error', 'Vui lòng dán đường dẫn URL tĩnh.');
          return;
        }
        payload.url = url;
      } else if (sourceType === 'html_file') {
        if (!state.editDraft.htmlContent && state.editDraft.existingHtmlSize <= 0) {
          showInlineError('app-edit-error', 'Vui lòng chọn tệp .html để tải lên.');
          return;
        }
        if (state.editDraft.htmlContent) {
          payload.htmlContent = state.editDraft.htmlContent;
          payload.htmlFileName = state.editDraft.htmlFileName || 'index.html';
        }
      }

      const saveBtn = $('btn-app-edit-save');
      saveBtn.disabled = true;
      saveBtn.textContent = 'Đang lưu...';

      try {
        const res = await apiJson(`/api/admin/apps/${encodeURIComponent(appId)}`, {
          method: 'PUT',
          body: payload,
        });
        const idx = state.apps.findIndex((a) => a._id === appId);
        if (idx !== -1 && res.app) {
          state.apps[idx] = res.app;
        }
        renderAppsGrid();
        closeModal('modal-app-edit');
        showToast(res.message || 'Đã cập nhật thẻ môn học.');
      } catch (err) {
        showInlineError('app-edit-error', err.message || 'Không thể lưu thay đổi.');
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Lưu thay đổi';
      }
    });

    // Bật / gửi thử / tắt thông báo nổi Web Push trên máy Admin
    $('btn-admin-enable-push').addEventListener('click', () => {
      ensureAdminPushSubscribed(false);
    });
    $('btn-admin-test-push').addEventListener('click', () => {
      sendAdminTestPush();
    });
    $('btn-admin-disable-push').addEventListener('click', () => {
      disableAdminWebPush();
    });

    // Admin Xuất Key cấp tài khoản (nhập số lượng -> xuất Key ngắn khóa 1 máy)
    $('form-admin-keys').addEventListener('submit', async (e) => {
      e.preventDefault();
      showInlineError('admin-keys-error', '');

      const count = Number.parseInt($('key-gen-count').value, 10);
      const note = $('key-gen-note').value.trim();

      if (!Number.isFinite(count) || count < 1 || count > 50) {
        showInlineError('admin-keys-error', 'Vui lòng nhập số lượng từ 1 đến 50.');
        $('key-gen-count').focus();
        return;
      }

      const btn = $('btn-generate-keys');
      btn.disabled = true;
      btn.textContent = 'Đang xuất Key...';

      try {
        const res = await apiJson('/api/admin/keys/generate', {
          method: 'POST',
          body: { count, note },
        });
        renderNewlyGeneratedKeys(res.keys || []);
        $('key-gen-note').value = '';
        showToast(res.message || 'Đã xuất Key mới thành công.');
        await loadAdminOverview();
      } catch (err) {
        showInlineError('admin-keys-error', err.message || 'Không thể xuất Key.');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Xuất Key';
      }
    });

    // Sao chép tất cả các Key vừa xuất
    $('btn-copy-all-keys').addEventListener('click', async () => {
      if (!state.lastGeneratedKeys || state.lastGeneratedKeys.length === 0) return;
      const text = state.lastGeneratedKeys.map((k) => k.code).join('\n');
      try {
        await navigator.clipboard.writeText(text);
        showToast(`Đã sao chép ${state.lastGeneratedKeys.length} Key!`);
      } catch {
        showToast(text);
      }
    });

    // Bộ lọc, tìm kiếm & làm mới danh sách Key
    document.querySelectorAll('.filter-chip[data-key-filter]').forEach((chip) => {
      chip.addEventListener('click', () => setKeyFilter(chip.dataset.keyFilter));
    });

    const keySearchInput = $('input-key-search');
    if (keySearchInput) {
      keySearchInput.addEventListener('input', (e) => {
        state.adminKeySearch = e.target.value || '';
        renderAdminKeysList();
      });
    }

    $('btn-admin-refresh-keys').addEventListener('click', () => loadAdminOverview());

    // Sao chép từng Key (cả hộp vừa xuất lẫn danh sách Key) & Gỡ khóa / Xóa Key
    const handleKeyBoxClick = async (e) => {
      const copyBtn = e.target.closest('[data-copy-key]');
      if (copyBtn) {
        const code = copyBtn.dataset.copyKey;
        try {
          await navigator.clipboard.writeText(code);
          showToast(`Đã sao chép Key: ${code}`);
        } catch {
          showToast(`Key: ${code}`);
        }
        return;
      }

      const actionBtn = e.target.closest('[data-key-action]');
      if (!actionBtn) return;

      const action = actionBtn.dataset.keyAction;
      const keyId = actionBtn.dataset.keyId;
      if (!keyId) return;

      actionBtn.disabled = true;
      try {
        if (action === 'reset-activations') {
          const res = await apiJson(
            `/api/admin/keys/${encodeURIComponent(keyId)}/reset-activations`,
            { method: 'PATCH' }
          );
          showToast(res.message || 'Đã Reset lượt kích hoạt về 0.');
        } else if (action === 'kick-session') {
          const res = await apiJson(
            `/api/admin/keys/${encodeURIComponent(keyId)}/kick-session`,
            { method: 'PATCH' }
          );
          showToast(res.message || 'Đã đá phiên đăng nhập hiện tại.');
        } else if (action === 'revoke') {
          const res = await apiJson(
            `/api/admin/keys/${encodeURIComponent(keyId)}/revoke`,
            { method: 'PATCH' }
          );
          showToast(res.message || 'Đã khóa vĩnh viễn mã Key.');
        } else if (action === 'unbind') {
          const res = await apiJson(`/api/admin/keys/${encodeURIComponent(keyId)}/unbind`, {
            method: 'PATCH',
          });
          showToast(res.message || 'Đã đặt lại Key.');
        } else if (action === 'delete') {
          const res = await apiJson(`/api/admin/keys/${encodeURIComponent(keyId)}`, {
            method: 'DELETE',
          });
          showToast(res.message || 'Đã xóa Key.');
        }
        await loadAdminOverview();
      } catch (err) {
        showToast(err.message || 'Thao tác Key thất bại.', true);
        actionBtn.disabled = false;
      }
    };

    $('generated-keys-items').addEventListener('click', handleKeyBoxClick);
    $('admin-keys-list').addEventListener('click', handleKeyBoxClick);

    // Cài đặt WebAPK / PWA không bị Play Protect chặn
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      updateInstallButtonsUI();
    });

    window.addEventListener('appinstalled', async () => {
      state.deferredInstallPrompt = null;
      await markAppInstalledEverywhere();
      showToast('Đã cài đặt Portal Học Tập lên màn hình chính!');
    });

    $('btn-install-welcome').addEventListener('click', () => triggerInstallApp());
    $('btn-install-portal').addEventListener('click', () => triggerInstallApp());
    document.querySelectorAll('[data-trigger-install="true"]').forEach((el) => {
      el.addEventListener('click', () => triggerInstallApp());
    });
    $('btn-copy-app-url').addEventListener('click', async () => {
      const url = window.location.origin;
      try {
        await navigator.clipboard.writeText(url);
        showToast(`Đã sao chép link: ${url}`);
      } catch {
        showToast(url);
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !views.portal.classList.contains('hidden')) {
        apiJson('/api/devices/heartbeat', { method: 'POST' })
          .then(async (res) => {
            if (!res.isAdmin && res.status !== 'approved') {
              await bootstrap();
              return;
            }
            state.onlineCount = res.onlineCount ?? state.onlineCount;
            updatePortalMetaUI();
          })
          .catch(async (err) => {
            if (isSessionReplacedError(err)) {
              await handleSessionReplaced(err.message);
            }
          });
      }
    });

    window.addEventListener('beforeunload', () => {
      revokeActiveBlobUrl();
      disconnectSocket();
    });
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data && event.data.type === 'PUSH_NAVIGATE') {
          handlePushNavigationData(event.data.data || {});
        }
      });
      state.swReadyPromise = navigator.serviceWorker
        .register('/sw.js')
        .then(() => navigator.serviceWorker.ready)
        .catch(() => null);
    }
  }

  async function init() {
    state.deviceId = await getOrCreateDeviceId(false);
    state.keySessionId = await loadKeySessionId();
    state.detectedOs = detectClientOs();
    state.deviceFingerprint = await computeDeviceFingerprint();
    await detectAppInstalledState();
    bindEvents();
    startCountdownTicker();
    registerServiceWorker();
    bootstrap();
  }

  init();
})();
