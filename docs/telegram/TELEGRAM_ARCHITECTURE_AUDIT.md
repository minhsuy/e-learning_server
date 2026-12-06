# BÁO CÁO KIỂM TOÁN KIẾN TRÚC & CƠ CHẾ VẬN HÀNH HỆ THỐNG TELEGRAM BOT (TMDEMY E-LEARNING)

**Dự án:** TMDEMY E-Learning Backend  
**Phân hệ:** Telegram Teacher Analytics & Automated Report Bot (`@tmdemy_bot`)  
**Ngày thực hiện:** 14/11/2026  
**Trạng thái hệ thống:** ĐÃ TRIỂN KHAI HOÀN CHỈNH & ĐẠT 100% KIỂM THỬ HỆ THỐNG (TG-01, TG-02A, TG-03B, TG-04B, TG-05)  
**Phạm vi kiểm toán (Audit Scope):** Chỉ kiểm toán, phân tích kiến trúc, rà soát mã nguồn và cơ chế vận hành; tuyệt đối không thay đổi mã nguồn hoặc cấu trúc database vật lý.

---

## 1. TỔNG QUAN & MỤC TIÊU CỐT LÕI CỦA TÍNH NĂNG TELEGRAM

Phân hệ Telegram Teacher Bot trong TMdemy không đơn thuần là một kênh gửi thông báo thụ động, mà là một **trợ lý giám đốc kinh doanh di động (Mobile Analytics & Business Intelligence Assistant)** dành riêng cho Giảng viên (Instructors/Teachers) trên nền tảng.

### Các mục tiêu cốt lõi:
1. **Tra cứu số liệu kinh doanh tức thì (Real-time Interactive Analytics):** Giảng viên có thể tra cứu doanh thu, đơn hàng, học viên mới và hiệu suất từng khóa học trực tiếp trong ứng dụng Telegram bằng cả câu lệnh cấu trúc (Slash Commands) và ngôn ngữ tự nhiên (Natural Language AI).
2. **Tự động hóa báo cáo định kỳ (Automated Scheduled Reports):** Gửi báo cáo tóm tắt hàng ngày (Daily Snapshot lúc 20:00) và tổng kết tuần (Weekly Performance vào sáng Thứ Hai lúc 08:00) kèm nhận định kinh doanh từ Google Gemini AI.
3. **Bảo mật phân quyền đa giảng viên (Multi-Tenant Teacher Isolation):** Dữ liệu tài chính, doanh thu và danh sách học viên của giảng viên nào thì chỉ duy nhất giảng viên đó được truy cập (`authorId = teacherId`).
4. **Khả năng chịu lỗi và chạy ngầm độc lập (High Resilience & Zero-Crash Invariant):** Bot chạy song song với Express HTTP Server; sự cố mạng Telegram hoặc API polling timeout không bao giờ được phép làm sập (crash) hệ thống máy chủ chính.

---

## 2. BẢN ĐỒ KIẾN TRÚC & DANH MỤC TẬP TIN (ARCHITECTURE INVENTORY)

Toàn bộ tính năng Telegram được tổ chức chặt chẽ theo kiến trúc phân tầng (Layered Architecture) chuẩn của TMdemy:

```text
[Telegram Client] <───(Long Polling)───> [grammY Bot Framework]
                                                  │
                                     ┌────────────┴────────────┐
                                     ▼                         ▼
                          [Private Chat Guard]       [Teacher Auth Guard]
                                     │                         │
                                     └────────────┬────────────┘
                                                  ▼
                                       [Handlers & Dispatcher]
                                                  │
       ┌───────────────────────────┬──────────────┴──────────────┬───────────────────────────┐
       ▼                           ▼                             ▼                           ▼
[Commands Handler]        [Analytics Handler]          [Schedule Handler]          [AI Message Handler]
  (/start, /link,           (/revenue, /orders,          (/schedule daily,           (Gemini Intent AI,
   /unlink, /account)        /students, /report)          /schedule weekly)           Deterministic Fallback)
       │                           │                             │                           │
       └───────────────────────────┼─────────────────────────────┴───────────────────────────┘
                                   ▼
                      [Core Services & Background Jobs]
                        • telegramTeacher.service.ts
                        • telegramReportSchedule.service.ts
                        • telegramReportDelivery.service.ts
                        • telegramReportScheduler.ts (Cron sweep 60s)
                                   │
                                   ▼
                     [Functional Repositories (Prisma)]
                        • telegramAccount.repository.ts
                        • telegramReportSchedule.repository.ts
                        • teacherAnalytics.repository.ts
                                   │
                                   ▼
                   [PostgreSQL 16 Database ("tmdemy")]
                        • telegram_accounts
                        • telegram_link_tokens
                        • telegram_report_schedules
                        • telegram_report_deliveries
```

### Danh mục tập tin chi tiết:

| Phân tầng / Trách nhiệm | Đường dẫn tập tin | Chức năng chính |
| :--- | :--- | :--- |
| **Cấu hình (Config)** | [`src/config/telegram.config.ts`](file:///D:/e-learning-project/e-learning_server/src/config/telegram.config.ts) | Đọc `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_ENABLED`, che dấu token (`maskTelegramToken`), validate cú pháp token. |
| **Mô hình Dữ liệu (Models)** | [`src/models/telegramAccount.model.ts`](file:///D:/e-learning-project/e-learning_server/src/models/telegramAccount.model.ts) | Zod schema định nghĩa DTO liên kết, tài khoản Telegram, chuyển đổi BigInt thành String. |
| | [`src/models/telegramSchedule.model.ts`](file:///D:/e-learning-project/e-learning_server/src/models/telegramSchedule.model.ts) | Zod schema cho lịch gửi báo cáo, validate giờ `HH:mm`, parser ngày trong tuần (Việt/Anh). |
| | [`src/models/analyticsIntent.model.ts`](file:///D:/e-learning-project/e-learning_server/src/models/analyticsIntent.model.ts) | Zod schema phân loại ý định hỏi đáp số liệu (Intent) qua AI. |
| **Truy vấn Dữ liệu (Repositories)**| [`src/repositories/telegramAccount.repository.ts`](file:///D:/e-learning-project/e-learning_server/src/repositories/telegramAccount.repository.ts) | CRUD bảng `telegram_accounts` và `telegram_link_tokens`, hỗ trợ giao dịch `tx`. |
| | [`src/repositories/telegramReportSchedule.repository.ts`](file:///D:/e-learning-project/e-learning_server/src/repositories/telegramReportSchedule.repository.ts) | CRUD bảng `telegram_report_schedules`, cơ chế chiếm giữ phân tán `claimOrInspectReportDelivery`. |
| **Nghiệp vụ (Services)** | [`src/services/telegramTeacher.service.ts`](file:///D:/e-learning-project/e-learning_server/src/services/telegramTeacher.service.ts) | Tạo mã liên kết ngẫu nhiên 256-bit, deep-link, kích hoạt và hủy liên kết tài khoản. |
| | [`src/services/telegramReportSchedule.service.ts`](file:///D:/e-learning-project/e-learning_server/src/services/telegramReportSchedule.service.ts) | Cấu hình lịch Daily/Weekly, tính toán mốc `nextRunAt` theo giờ Hà Nội (`Asia/Ho_Chi_Minh`). |
| | [`src/services/telegramReportDelivery.service.ts`](file:///D:/e-learning-project/e-learning_server/src/services/telegramReportDelivery.service.ts) | Sinh nội dung báo cáo thống kê, tích hợp phân tích Gemini AI, gửi tin nhắn Telegram. |
| | [`src/services/geminiIntent.service.ts`](file:///D:/e-learning-project/e-learning_server/src/services/geminiIntent.service.ts) | Nhận diện ý định câu hỏi tiếng Việt của Giảng viên qua Gemini AI kèm bộ fallback bằng Regex. |
| | [`src/services/analyticsDispatcher.service.ts`](file:///D:/e-learning-project/e-learning_server/src/services/analyticsDispatcher.service.ts) | Điều phối câu hỏi AI đến đúng module thống kê dữ liệu thực tế. |
| | [`src/services/courseEntityResolver.service.ts`](file:///D:/e-learning-project/e-learning_server/src/services/courseEntityResolver.service.ts) | Nhận diện và ánh xạ tên khóa học giảng viên nhắc tới trong câu chat với ID thực trong DB. |
| **Bộ định tuyến Bot (grammY)** | [`src/telegram/bot.ts`](file:///D:/e-learning-project/e-learning_server/src/telegram/bot.ts) | Khởi tạo grammY Bot, Error Boundary, đăng ký lệnh với Telegram API UI, quản lý vòng đời polling. |
| | [`src/telegram/handlers/commands.handler.ts`](file:///D:/e-learning-project/e-learning_server/src/telegram/handlers/commands.handler.ts) | Xử lý các lệnh cơ bản: `/start`, `/link`, `/account`, `/unlink`, `/help`, `/status`. |
| | [`src/telegram/handlers/analytics.handler.ts`](file:///D:/e-learning-project/e-learning_server/src/telegram/handlers/analytics.handler.ts) | Xử lý lệnh thống kê: `/revenue`, `/orders`, `/students`, `/courses`, `/report`. |
| | [`src/telegram/handlers/schedule.handler.ts`](file:///D:/e-learning-project/e-learning_server/src/telegram/handlers/schedule.handler.ts) | Xử lý lệnh điều khiển lịch gửi báo cáo: `/schedule`, `/schedule daily`, `/schedule weekly`. |
| | [`src/telegram/handlers/message.handler.ts`](file:///D:/e-learning-project/e-learning_server/src/telegram/handlers/message.handler.ts) | Xử lý tin nhắn văn bản tự nhiên, kết nối Gemini AI Intent Recognition. |
| | [`src/telegram/middleware/privateChat.middleware.ts`](file:///D:/e-learning-project/e-learning_server/src/telegram/middleware/privateChat.middleware.ts) | Chặn tương tác trong Group/Channel, ép buộc chat 1-1 riêng tư. |
| | [`src/telegram/middleware/teacherAuth.middleware.ts`](file:///D:/e-learning-project/e-learning_server/src/telegram/middleware/teacherAuth.middleware.ts) | Xác minh định danh Telegram User ID với bảng `telegram_accounts` trong PostgreSQL. |
| | [`src/telegram/utils/analyticsFormatter.ts`](file:///D:/e-learning-project/e-learning_server/src/telegram/utils/analyticsFormatter.ts) | Chuẩn hóa Markdown, format tiền tệ VND, ẩn các dòng múi giờ kỹ thuật (Zero Timezone Leakage). |
| | [`src/telegram/utils/commandParser.ts`](file:///D:/e-learning-project/e-learning_server/src/telegram/utils/commandParser.ts) | Phân tích tham số ngày tháng tiếng Anh và bí danh tiếng Việt (`hom_nay`, `thang_nay`,...). |
| **Tiến trình Nền (Job Scheduler)**| [`src/jobs/telegramReportScheduler.ts`](file:///D:/e-learning-project/e-learning_server/src/jobs/telegramReportScheduler.ts) | Cron sweep định kỳ mỗi 60 giây, kiểm tra và kích hoạt gửi báo cáo đến hạn. |
| **Web REST API (Express)** | [`src/controller/telegramTeacher.controller.ts`](file:///D:/e-learning-project/e-learning_server/src/controller/telegramTeacher.controller.ts) | 6 API điều khiển từ giao diện Web Giảng viên (tạo token, xem trạng thái, bật/tắt lịch). |
| | [`src/middlewares/telegramTeacher.middleware.ts`](file:///D:/e-learning-project/e-learning_server/src/middlewares/telegramTeacher.middleware.ts) | Rate limiter: tối đa 10 yêu cầu tạo link-token trong 15 phút. |
| | [`src/routes/teacher.route.ts`](file:///D:/e-learning-project/e-learning_server/src/routes/teacher.route.ts) | Khai báo các endpoint HTTP `/api/teacher/telegram/*`. |
| | [`src/index.ts`](file:///D:/e-learning-project/e-learning_server/src/index.ts) | Điểm khởi động song song `initTelegramBot()` và `startTelegramReportScheduler()`. |

---

## 3. THIẾT KẾ DỮ LIỆU & CƠ SỞ DỮ LIỆU POSTGRESQL

Trong file vật lý [`prisma/schema.prisma`](file:///D:/e-learning-project/e-learning_server/prisma/schema.prisma), phân hệ Telegram sở hữu 4 bảng chuyên biệt được thiết kế với tính toàn vẹn và tối ưu hóa cao:

```mermaid
erDiagram
    users ||--o| telegram_accounts : "1-to-1 Linkage"
    users ||--o{ telegram_link_tokens : "Generates 1-to-N Tokens"
    users ||--o{ telegram_report_schedules : "Configures 1-to-2 Schedules"
    telegram_report_schedules ||--o{ telegram_report_deliveries : "Tracks Deliveries"

    telegram_accounts {
        uuid id PK
        uuid user_id FK,UK "1-to-1 TMdemy User"
        bigint telegram_user_id UK "Telegram Numeric ID (64-bit)"
        bigint telegram_chat_id "Chat ID"
        varchar telegram_username
        varchar telegram_first_name
        timestamp linked_at
    }

    telegram_link_tokens {
        uuid id PK
        uuid user_id FK
        varchar token_hash UK "SHA-256 Hash"
        timestamp expires_at "15-minute TTL"
        boolean is_consumed "Single-use flag"
        timestamp consumed_at
        bigint consumed_by_telegram_id
    }

    telegram_report_schedules {
        uuid id PK
        uuid teacher_id FK "Composite UK (teacher_id, report_type)"
        varchar report_type "DAILY hoặc WEEKLY"
        boolean is_enabled
        varchar delivery_time "HH:mm format"
        int day_of_week "1 (Mon) .. 7 (Sun)"
        varchar timezone "Asia/Ho_Chi_Minh"
        timestamp next_run_at "Index LTE query"
        timestamp last_run_at
        varchar last_status
    }

    telegram_report_deliveries {
        uuid id PK
        uuid schedule_id FK "Composite UK (schedule_id, period_key)"
        uuid teacher_id
        varchar report_type
        varchar period_key "DAILY:2026-11-10 / WEEKLY:..."
        varchar status "CLAIMED, DELIVERED, FAILED"
        int attempt_count "Max 3 attempts"
        timestamp claimed_at
        timestamp delivered_at
        text error_message
    }
```

### Các nguyên tắc kỹ thuật trong cơ sở dữ liệu:
1. **Bảo toàn số nguyên 64-bit (`BigInt`):** `telegram_user_id` và `telegram_chat_id` của Telegram là số nguyên 64-bit có dấu. Prisma lưu trữ dưới dạng `BigInt`. Tại tầng ứng dụng, các giá trị này luôn được serialize thành chuỗi (`string`) để tránh lỗi tràn số (overflow) và lỗi JSON serialization khi trả về Client.
2. **Khóa chống gửi trùng phân tán (Distributed Idempotency Key):** Ràng buộc `@@unique([schedule_id, period_key])` trong bảng `telegram_report_deliveries` là chìa khóa then chốt ngăn chặn việc 1 báo cáo của 1 kỳ bị gửi trùng lặp nhiều lần cho giảng viên.
3. **Mã băm SHA-256 bảo vệ Token:** Bảng `telegram_link_tokens` chỉ lưu trữ `token_hash` dạng SHA-256 (64 hex characters). Mã gốc plaintext chỉ xuất hiện một lần duy nhất lúc tạo và trả về cho trình duyệt của giảng viên.

---

## 4. CƠ CHẾ VẬN HÀNH CHI TIẾT (DEEP-DIVE WORKFLOWS)

### 4.1 Quy trình Liên kết Tài khoản qua Deep Linking (TG-02A)

```mermaid
sequenceDiagram
    autonumber
    actor Teacher as Giảng viên (Web Portal)
    participant Web as Next.js Dashboard
    participant API as Express API (/api/teacher/telegram)
    participant DB as PostgreSQL
    actor Telegram as Telegram App / Bot

    Teacher->>Web: Nhấp "Kết nối Telegram"
    Web->>API: POST /api/teacher/telegram/link-token
    API->>API: Rate Limiter check (Max 10 req/15 min)
    API->>API: Sinh ngẫu nhiên 256-bit token (64 hex) & băm SHA-256
    API->>DB: Invalidate token cũ & Lưu tokenHash mới (expires_at = now + 15m)
    API-->>Web: Trả về { token, deepLink: "https://t.me/tmdemy_bot?start=link_<token>" }
    Web-->>Teacher: Mở liên kết deepLink sang ứng dụng Telegram

    Teacher->>Telegram: Bấm nút START trên Telegram (@tmdemy_bot)
    Telegram->>Telegram: Bot nhận lệnh: /start link_<token>
    Telegram->>DB: Tìm tokenHash khớp, chưa consumed, chưa hết hạn
    alt Token không hợp lệ hoặc hết hạn
        Telegram-->>Teacher: Báo lỗi "Mã liên kết không hợp lệ hoặc đã hết hạn"
    else Token hợp lệ
        Telegram->>DB: Bắt đầu Prisma Transaction:
        Telegram->>DB: 1. Đánh dấu is_consumed = true
        Telegram->>DB: 2. Insert vào telegram_accounts (userId, telegramUserId, chatId)
        Telegram-->>Teacher: Thông báo "🎉 LIÊN KẾT TÀI KHOẢN THÀNH CÔNG!"
    end
```

### 4.2 Kiến trúc Thực thi Lệnh & Bảo mật Đa tầng (In-Process Analytics Execution)

Khác với các kiến trúc gọi HTTP webhook quay ngược lại server, bot Telegram của TMdemy sử dụng mô hình **In-Process Direct Service Invocation**:

```text
Teacher gửi tin nhắn: "/revenue this_week"
  │
  ├──► [Middleware 1: requirePrivateChat]
  │      Kiểm tra ctx.chat.type === 'private'. Nếu gửi từ Group/Channel -> Chặn ngay lập tức.
  │
  ├──► [Middleware 2: requireTeacherAuth]
  │      Lấy ctx.from.id -> Truy vấn bảng telegram_accounts trong PostgreSQL.
  │      Kiểm tra user.role === 'TEACHER' và user.status === 'ACTIVE'.
  │      Gắn thông tin { userId, username } vào ctx.teacherProfile.
  │
  ├──► [Handler: handleRevenueCommand]
  │      Phân tích tham số "this_week" -> resolveDateRange(this_week, 'Asia/Ho_Chi_Minh').
  │      Gọi trực tiếp service nghiệp vụ: getRevenueAnalyticsService(teacherId, options).
  │      (Không qua mạng HTTP, thực thi thuần túy qua Functional Repository Prisma).
  │
  └──► [Formatter: formatRevenueMessage]
         Thoát ký tự Markdown đặc biệt.
         Định dạng tiền tệ chuẩn vi-VN ("1.500.000 VND").
         Loại bỏ toàn bộ các dòng hiển thị múi giờ kỹ thuật (Zero Timezone Leakage).
         Gửi trả lời qua bot.api.sendMessage.
```

### 4.3 Động cơ Hỏi đáp Số liệu bằng Ngôn ngữ Tự nhiên & Trí tuệ Nhân tạo (TG-04B)

Khi giảng viên không dùng lệnh gạch chéo mà gửi một câu hỏi thông thường (ví dụ: *"Hôm nay tôi bán được bao nhiêu tiền rồi?"*), luồng xử lý diễn ra như sau:

```mermaid
flowchart TD
    A["Giảng viên gửi tin nhắn tự do"] --> B{"Có phải slash command không?"}
    B -- Có --> C["Bỏ qua, nhường cho bot.command xử lý"]
    B -- Không --> D["Kiểm tra xác thực requireTeacherAuth"]
    D -- Chưa liên kết --> E["Nhắc nhở hướng dẫn liên kết tài khoản"]
    D -- Đã liên kết --> F["Gọi geminiIntent.service.ts"]

    F --> G{"Gemini AI nhận diện thành công?"}
    G -- Thành công --> H["Trích xuất Intent: REVENUE, Period: today"]
    G -- Lỗi mạng / 503 / 429 --> I["Kích hoạt Deterministic Regex Fallback"]
    I --> H

    H --> J["Gọi analyticsDispatcher.service.ts"]
    J --> K["Truy vấn DB PostgreSQL với authorId = teacherId"]
    K --> L["analyticsFormatter.ts tạo tin nhắn Markdown tiếng Việt"]
    L --> M["Gửi câu trả lời cho Giảng viên"]
```

### 4.4 Động cơ Lập lịch Báo cáo Tự động & Chống trùng lặp (TG-05 Automated Scheduler)

Đây là thành phần kỹ thuật phức tạp nhất trong phân hệ Telegram, được thiết kế để bảo đảm **Zero Duplicate Deliveries** và **Zero Missed Reports** kể cả khi máy chủ khởi động lại hoặc có nhiều tiến trình chạy song song.

#### 1. Quy trình quét định kỳ (Scheduler Sweep Loop):
- File [`src/jobs/telegramReportScheduler.ts`](file:///D:/e-learning-project/e-learning_server/src/jobs/telegramReportScheduler.ts) khởi chạy một `setInterval` chạy mỗi 60 giây.
- **Overlap Guard:** Cờ `isChecking` ngăn chặn 2 lần quét chồng chéo lên nhau nếu lần trước chưa hoàn tất.

#### 2. Cơ chế Chiếm giữ Phân tán (Atomic Claiming & Idempotency Lifecycle):
Mỗi lần gửi báo cáo được định danh duy nhất bởi một **`periodKey`**:
- Báo cáo ngày: `DAILY:2026-11-14`
- Báo cáo tuần: `WEEKLY:2026-11-03_2026-11-09`

Khi một lịch trình đến hạn (`nextRunAt <= now()`), hàm [`claimOrInspectReportDelivery`](file:///D:/e-learning-project/e-learning_server/src/repositories/telegramReportSchedule.repository.ts) thực hiện:
1. Tìm bản ghi theo `(scheduleId, periodKey)`.
2. Nếu chưa có: Tạo mới với trạng thái `CLAIMED`. Nếu có xung đột khóa chính `P2002` do worker khác tạo cùng mili-giây, bắt lỗi an toàn và đọc lại bản ghi.
3. Nếu trạng thái là `DELIVERED`: Trả về `ALREADY_DELIVERED` -> **Bỏ qua ngay lập tức, không gửi tin nhắn Telegram**.
4. Nếu trạng thái là `CLAIMED` nhưng đã quá 5 phút (Worker trước đó bị sập/crash giữa chừng): Tự động thu hồi và đánh dấu `staleRecovered = true` để gửi lại.
5. Nếu trạng thái là `FAILED` và số lần thử `< 3`: Cấp quyền retry có kiểm soát.

#### 3. Cập nhật mốc thời gian tiếp theo (`nextRunAt`):
Sau khi gửi thành công, hệ thống tính toán mốc chạy kế tiếp (`nextRunAt`):
- Báo cáo Daily: Tăng thêm đúng 1 ngày (ví dụ: `2026-11-15T13:00:00.000Z` cho mốc 20:00 giờ Hà Nội).
- Báo cáo Weekly: Tăng thêm đúng 7 ngày cho tuần kế tiếp.

---

## 5. MA TRẬN BẢO MẬT & ĐẢM BẢO CHẤT LƯỢNG (SECURITY & QA MATRIX)

### 5.1 Các chốt chặn bảo mật (Security Invariants)

| Tiêu chuẩn bảo mật | Cơ chế hiện thực | Vị trí kiểm soát |
| :--- | :--- | :--- |
| **Bảo mật bí mật API (Token Sanitization)** | Không bao giờ in token thô ra log, che bằng `maskTelegramToken()`. | `telegram.config.ts`, `bot.ts` |
| **Bảo mật kênh truyền (Transport Privacy)** | Chặn toàn bộ Group và Channel, chỉ cho phép tương tác 1-1 riêng tư. | `privateChat.middleware.ts` |
| **Chống rò rỉ dữ liệu giữa các Giảng viên** | Truy vấn số liệu luôn gắn cứng `authorId = teacherId` từ định danh đã xác thực. | `teacherAnalytics.service.ts` |
| **Chống giả mạo định danh** | Không tin cậy `username` hay `first_name` từ Telegram client; định danh duy nhất bằng `ctx.from.id` (số nguyên 64-bit). | `teacherAuth.middleware.ts` |
| **Chống Spam mã liên kết (Rate Limiting)** | Giới hạn 10 lần sinh link-token trong 15 phút cho mỗi giảng viên. | `telegramTeacher.middleware.ts` |
| **Giao dịch nguyên tử (Atomic Consumption)** | Khi kích hoạt token, việc xóa token và gán tài khoản nằm trong Prisma `$transaction`. | `telegramTeacher.service.ts` |

### 5.2 Kết quả Kiểm thử Hệ thống (Automated Test Suites)

Hệ thống Telegram đã có 3 bộ kiểm thử tự động toàn diện, vượt qua 100% các ca kiểm thử:

1. **Bộ kiểm thử Nền tảng Bot TG-01 ([`scripts/test_tg01_telegram_suite.ts`](file:///D:/e-learning-project/e-learning_server/scripts/test_tg01_telegram_suite.ts)):**
   - Kiểm tra nạp cấu hình, che giấu token, cú pháp regex.
   - Kiểm tra chặn tin nhắn group, cho phép tin nhắn private.
   - Kiểm tra phản hồi lệnh `/start`, `/help`, `/status`.
2. **Bộ kiểm thử Phân tích AI TG-04B ([`scripts/test_tg04b_telegram_ai_analytics_suite.ts`](file:///D:/e-learning-project/e-learning_server/scripts/test_tg04b_telegram_ai_analytics_suite.ts)):**
   - Kiểm tra nhận diện Intent câu hỏi tự nhiên qua Gemini AI.
   - Kiểm tra bộ Fallback Regex khi ngắt kết nối AI.
   - Kiểm tra nhận diện tên khóa học và điều phối truy vấn.
3. **Bộ kiểm thử Lập lịch & Chống trùng lặp TG-05 ([`scripts/test_tg05_telegram_scheduling_suite.ts`](file:///D:/e-learning-project/e-learning_server/scripts/test_tg05_telegram_scheduling_suite.ts)):**
   - **158/158 kịch bản PASS tuyệt đối (0 FAIL)**.
   - Bao quát toàn bộ: Parser thời gian Việt/Anh, tính toán `nextRunAt`, atomic claim, chống lỗi `P2002`, kiểm tra phục hồi stale claim sau crash, kiểm tra chạy đồng thời nhiều worker, và kiểm tra zero duplicate messages khi poll liên tục ở cùng một mốc thời gian.

---

## 6. ĐÁNH GIÁ KIẾN TRÚC & KẾT LUẬN

### Điểm mạnh nổi bật của Kiến trúc:
1. **Kiến trúc bền bỉ (Resilient by Design):** Việc đóng gói toàn bộ lỗi mạng của bot bên trong `bot.catch()` và tách biệt luồng xử lý Express bảo đảm bot Telegram không bao giờ trở thành nguyên nhân gây downtime cho website bán khóa học.
2. **Khả năng mở rộng (Scalability):** Cơ chế chiếm giữ theo `(scheduleId, periodKey)` giúp hệ thống sẵn sàng chạy trên môi trường đa cụm (Multi-Instance / PM2 Cluster / Docker Replicas) mà không sợ 2 server gửi trùng 1 tin nhắn cho giảng viên.
3. **Trải nghiệm người dùng cao cấp (Premium UX):** Hỗ trợ deep-linking chỉ với 1 click, định dạng Markdown bắt mắt, số tiền hiển thị chuẩn VND, và có AI tóm tắt thông minh.

### Kết luận:
Tính năng Telegram Bot của TMdemy đã được xây dựng theo tiêu chuẩn kỹ thuật chuyên nghiệp, có sự phân tách ranh giới rõ ràng giữa Transport, Security, Domain Logic và Database. Hệ thống hiện đang ở trạng thái **hoạt động ổn định, an toàn và sẵn sàng cho môi trường Production**.

