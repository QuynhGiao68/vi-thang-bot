# Ví tháng này – bot Telegram quản lý chi tiêu

Bot chia tiền tháng ra từng ngày, ghi chi tiêu bằng tin nhắn ("45k ăn trưa"), báo khi gần chạm mốc hoặc vượt mức, có quỹ dư bù ngày tiêu nhiều, tự cắt các ngày sau khi đi chơi, và tối nào cũng hỏi "mai có đi đâu không".

Chạy miễn phí trên Cloudflare Workers. Không cần Claude.

---

## Cài đặt (khoảng 30 phút, làm một lần)

### Bước 1. Tạo bot trên Telegram
1. Mở Telegram, tìm **@BotFather** (có dấu tích xanh).
2. Gõ `/newbot`, đặt tên (ví dụ `Ví tháng này`), rồi đặt username kết thúc bằng `bot` (ví dụ `vithang_giao_bot`).
3. BotFather gửi một đoạn **token** dạng `123456789:ABC...`. Lưu lại, **không gửi cho ai**.
4. Đặt ảnh hồng cho bot: gõ `/setuserpic`, chọn bot, gửi file `avatar.png` (gửi dạng ảnh).
5. Đặt lời chào: gõ `/setdescription`, chọn bot, gửi: `🌸 Ví tháng này – ghi chi tiêu, chia tiền từng ngày`

### Bước 2. Đưa code lên GitHub
1. Đăng nhập github.com, bấm **New repository**, đặt tên `vi-thang-bot`, chọn **Private**, bấm **Create**.
2. Bấm **uploading an existing file**, kéo vào: thư mục `src` (có file `index.js`), file `wrangler.toml`, file `README.md` (file `avatar.png` không cần đưa lên). Bấm **Commit changes**.

### Bước 3. Tạo kho dữ liệu trên Cloudflare
1. Tạo tài khoản miễn phí ở dash.cloudflare.com.
2. Menu trái: **Storage & Databases → KV** (có thể tên là **Workers KV**). Bấm **Create**, đặt tên `vi-thang-data`.
3. Copy **ID** của kho vừa tạo.
4. Quay lại GitHub, mở file `wrangler.toml`, bấm cây bút để sửa, thay `DIEN_ID_KV_VAO_DAY` bằng ID vừa copy. Bấm **Commit changes**.

### Bước 4. Cho Cloudflare chạy code từ GitHub
1. Trên Cloudflare: **Workers & Pages → Create → Import a repository** (nối với GitHub).
2. Chọn repo `vi-thang-bot`, để các ô mặc định, bấm **Deploy**.
3. Xong sẽ có địa chỉ dạng `https://vi-thang-bot.<ten-giao>.workers.dev`. Lưu lại.

### Bước 5. Đặt 3 mã bí mật
Trong Worker vừa tạo: **Settings → Variables and Secrets → Add**, chọn kiểu **Secret**:

| Tên | Giá trị |
|---|---|
| `BOT_TOKEN` | token ở bước 1 |
| `WEBHOOK_SECRET` | tự đặt một chuỗi khó đoán, chỉ dùng chữ và số, ví dụ `giaoVi2026abcXYZ` |
| `CHAT_ID` | tạm để `0`, bước 6 sẽ sửa |

### Bước 6. Nối bot và lấy mã chat
1. Mở trình duyệt, vào: `https://vi-thang-bot.<ten-giao>.workers.dev/setup?key=<WEBHOOK_SECRET>`
   Thấy chữ **"Đã nối bot thành công"** là được.
2. Mở Telegram, tìm bot của Giao, gõ `/id`. Bot trả về **mã chat**.
3. Quay lại Cloudflare, sửa secret `CHAT_ID` thành mã đó. Từ giờ chỉ mình Giao dùng được bot.

### Bước 7. Dùng thử
Nhắn cho bot: `tháng mới 4 triệu`

---

## Cách dùng hằng ngày

| Muốn làm gì | Gõ |
|---|---|
| Bắt đầu tháng | `tháng mới 4 triệu` |
| Ghi chi tiêu | `45k ăn trưa` |
| Ghi kèm loại | `30k #Đi lại` |
| Ghi cho hôm qua | `hôm qua 30k cafe` |
| Nạp thêm tiền trong tháng | `nạp 500k` |
| Khoản lớn (trừ trước) | `lớn 300k sửa xe` |
| Hẹn đi chơi | `đi chơi mai 400k Vũng Tàu` hoặc `đi chơi 20/12 300k` |
| Xem hôm nay | `xem` |
| Xem 7 ngày tới | `lịch` |
| Tổng kết tháng | `tháng` |
| Xoá khoản vừa ghi | `xoá` (hoặc `xoá lớn`, `xoá đi chơi`) |
| Xem hướng dẫn | `?` |

Số tiền gõ kiểu `45k`, `1 triệu`, `1,5tr`, `1tr2`, `150.000` đều được. Gõ `45` bot hiểu là 45k.
Loại chi tiêu bot tự đoán theo chữ (ăn, cafe → Ăn uống; xăng, grab → Đi lại…). Không đoán được thì để trống.

## Quy tắc tính tiền
- Tiền tháng trừ khoản lớn, phần còn lại chia đều cho các ngày.
- Nhập khoản lớn hoặc nạp thêm giữa tháng: chia lại cho các ngày từ hôm đó tới cuối tháng.
- Hết ngày mà tiêu ít hơn mức: phần dư vào **quỹ dư**.
- Tiêu quá mức: lấy quỹ dư bù trước, thiếu thì cắt đều các ngày còn lại.
- Đi chơi tốn hơn mức ngày đó: phần thêm cắt vào mấy ngày ngay sau, mỗi ngày vẫn giữ ít nhất 60% mức.
- 20:00 mỗi tối bot gửi tổng kết và hỏi mai có đi đâu không.

## Muốn đổi
- Đổi giờ hỏi buổi tối: sửa dòng `crons` trong `wrangler.toml`. Giờ UTC = giờ Việt Nam trừ 7. Ví dụ 21:00 thì ghi `"0 14 * * *"`.
- Đổi mức giữ 60% hoặc mức báo 80%: sửa `KEEP_RATIO`, `WARN_RATIO` ở đầu `src/index.js`.
Sửa trên GitHub xong, Cloudflare tự chạy bản mới.
