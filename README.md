# Portal Học Tập

Phần lõi hệ thống Web Portal học tập (Backend Node.js Express + Mongoose trên MongoDB Atlas, Frontend HTML/CSS/JS thuần chuẩn Mobile & PWA) với giao diện tối giản tông kem giấy ấm (`#F5EFE6` / `#FAF6F0`), thẻ viền mảnh và nút bấm màu nâu đậm (`#2C1E16`).

## Cấu trúc thư mục

```text
portal-hoc-tap/
├── server.js                    # Khởi chạy Express, kết nối MongoDB Atlas & phục vụ PWA
├── package.json
├── .env.example                 # Mẫu biến môi trường (MONGODB_URI, REFERRAL_CODE, ADMIN_PASSWORD...)
├── src/
│   ├── config/db.js             # Kết nối Mongoose & tự khởi tạo Settings + 5 thẻ môn học mặc định
│   ├── models/
│   │   ├── Settings.js          # Collection Settings (referralCode, maxOnlineUsers, VAPID push)
│   │   ├── Device.js            # Collection Devices (deviceId, nickname, os, status, lastActive)
│   │   ├── AppItem.js           # Collection Apps (title, description, sourceType, url, htmlContent)
│   │   └── AccessKey.js         # Collection AccessKeys (Key ngắn 8 ký tự XXXX-XXXX khóa cứng 1 thiết bị)
│   ├── services/
│   │   ├── chatStore.js         # Lưu tạm phòng chat 1-on-1 (chữ + ảnh) trên RAM, tự xóa sau 45 phút
│   │   └── pushService.js       # Gửi Web Push (VAPID) thông báo nổi lên điện thoại ngay cả khi đóng app
│   ├── realtime/
│   │   └── socketServer.js      # Socket.io: mở khóa thiết bị tức thì, phát sáng nút Admin & chat riêng tư
│   ├── middleware/auth.js       # Xác thực Admin bằng HttpOnly Cookie ký HMAC & đếm online
│   ├── utils/
│   │   ├── htmlSecurity.js      # Chèn script chặn mở ngoài iframe & tải HTML ẩn liên kết gốc
│   │   └── osDetect.js          # Chuẩn hóa OS thiết bị ('iOS' | 'Android' | 'Windows' | 'macOS' | 'Linux' | 'PC')
│   └── routes/
│       ├── portal.js            # API đăng ký thiết bị, heartbeat 20s, đổi thiết bị & tải HTML bảo mật
│       └── admin.js             # API đăng nhập Admin, cấp phép thiết bị, cài đặt & sửa/upload HTML thẻ môn
└── public/
    ├── index.html               # Giao diện Mobile-first & PWA
    ├── manifest.json            # Cấu hình PWA
    ├── sw.js                    # Service Worker (chỉ cache app shell, không cache API bảo mật)
    ├── css/styles.css           # Thiết kế tông kem giấy ấm
    ├── js/app.js                # Logic Client thuần JS (Heartbeat 20s, Blob RAM iframe, Admin UI)
    └── icons/                   # Biểu tượng PWA (SVG & PNG)
```

## Cấu hình biến môi trường

Sao chép `.env.example` thành `.env` (hoặc khai báo trực tiếp trong **Environment Variables** trên Render):

```env
PORT=3000
MONGODB_URI=mongodb+srv://<user>:<password>@<cluster>.mongodb.net/portal_hoc_tap?retryWrites=true&w=majority
REFERRAL_CODE=123456
MAX_ONLINE_USERS=50
ADMIN_PASSWORD=your-strong-admin-password
ADMIN_SESSION_SECRET=your-long-random-session-secret
NODE_ENV=production
```

## Deploy lên Render & MongoDB Atlas

1. **MongoDB Atlas -> Network Access:** Thêm IP **`0.0.0.0/0`** (*Allow Access from Anywhere*) để server Render kết nối được vào MongoDB Atlas.
2. **Render -> New Web Service:** Kết nối tới repository GitHub (`npm install` / `npm start`) và nhập đủ 6 biến vào **Environment Variables**:
   - `MONGODB_URI`
   - `ADMIN_PASSWORD`
   - `ADMIN_SESSION_SECRET`
   - `REFERRAL_CODE`
   - `MAX_ONLINE_USERS`
   - `NODE_ENV=production`

## Chạy cục bộ

```bash
npm install
npm start
```

Mở trình duyệt tại `http://localhost:3000` (hoặc link LAN hiển thị trong terminal cho điện thoại cùng Wi-Fi).
