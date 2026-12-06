# Báo Cáo Kiểm Toán Kiến Trúc & Thuật Toán Hệ Thống Nhắc Nhở Học Tập Thông Minh (`REM-01` & `REM-02`)

**Mã tài liệu:** `REM01-02-ARCH-AUDIT`  
**Phạm vi kiểm toán:** Backend `D:\e-learning-project\e-learning_server` (Express 5.1.0, Prisma ORM 6.4.1, PostgreSQL 16.11, TypeScript 5.8.3 strict)  
**Chế độ thực hiện:** 100% Read-Only trên mã nguồn & cơ sở dữ liệu `tmdemy`  
**Ngày kiểm toán:** 2026-11-30  

---

## 1. Tổng quan Kiến trúc & Mục tiêu Thiết kế (Executive Overview & Architecture)

### 1.1 Mục tiêu Thiết kế
Hệ thống **Context-Aware Study Reminders (`REM-01` & `REM-02`)** được thiết kế để tự động thúc đẩy thói quen học tập đều đặn trên nền tảng TMdemy bằng cách kết hợp 3 nguồn ngữ cảnh thời gian thực của học viên:
1. **Lịch sử hoạt động & chuỗi ngày học liên tục (`Streak`)**: `User.lastActivityAt`, `User.currentStreak`, `User.longestStreak` theo múi giờ nghiệp vụ `Asia/Ho_Chi_Minh` (`UTC+7`).
2. **Lộ trình học tập cá nhân hóa (`REC-12 LearningPath`)**: Tự động xác định bước đang học dở (`IN_PROGRESS`) hoặc bước kế tiếp (`UP_NEXT`) để gắn liên kết sâu (`metadata.targetUrl`).
3. **Phân phối đa kênh bền vững (`Fail-Open Multi-Channel Delivery`)**: Kết hợp thông báo trong ứng dụng (**In-App + Socket.IO** thời gian thực) và **HTML Email**, đảm bảo chống gửi trùng tuyệt đối ở tầng cơ sở dữ liệu (**Atomic Idempotency**) và không làm gián đoạn vòng quét khi gặp lỗi SMTP/Socket.

### 1.2 Sơ đồ Kiến trúc & Luồng Phụ thuộc (Mermaid)

```mermaid
flowchart TD
    Client["Next.js Frontend (REM-03)"] -->|"JWT Bearer + REST"| Router["src/routes/studyReminder.route.ts (/api/study-reminders)"]
    Router -->|"verifyAccessToken + express-validator"| Controller["src/controller/studyReminder.controller.ts"]
    Controller -->|"Cache-Control: private, no-store"| Service["src/services/studyReminder.service.ts"]

    ServerBoot["src/index.ts (SIGINT/SIGTERM)"] -->|"start/stop (60s interval, unref)"| Worker["src/jobs/studyReminderWorker.ts (concurrency = 5)"]
    Worker -->|"runStudyReminderSweep()"| Service

    Service --> Schedule["src/utils/studyReminderSchedule.ts (UTC+7 Next-Slot)"]
    Service --> Streak["src/services/streak.service.ts (HoChiMinh Date & Diff)"]
    Service --> Repo["src/repositories/studyReminder.repository.ts (Functional Prisma)"]
    Service --> InApp["src/services/notification.service.ts (pushNotificationService)"]
    Service --> EmailTpl["src/styles/sendEmailTemplate.ts (studyReminderEmail + escapeHtml)"]
    Service --> Mailer["src/utils/nodeMailer.ts (sendEmail Fail-Open)"]

    Repo --> PG[("PostgreSQL 16.11 (tmdemy)")]
    InApp --> PG
    InApp --> Socket["Socket.IO (io.to(userId).emit('new_notification'))"]
    Mailer --> SMTP["Gmail SMTP (465 TLS)"]
```

### 1.3 Ràng buộc Kiến trúc Bất biến (`AGENTS.md`)
- **Kiến trúc đơn hướng chuẩn mực:** `Router → Middleware → Controller → Service → Functional Repository → Prisma Singleton → PostgreSQL`.
- **Functional Repository thuần túy:** Không dùng Class hay `BaseRepository`; mọi hàm repository trong `studyReminder.repository.ts` đều nhận tham số tùy chọn `tx?: PrismaTransactionClient`.
- **Cô lập Test & Production (`src/app.ts` vs `src/index.ts`):** `createApp()` trong `src/app.ts` không khởi chạy worker hay timer nào; vòng đời `startStudyReminderWorker()` / `stopStudyReminderWorker()` chỉ gắn duy nhất tại `src/index.ts`.
- **An toàn kiểu TypeScript Strict:** `0` lỗi `tsc --noEmit`, `0` lỗi `eslint`, không phát sinh `any` hay ép kiểu `as any`.
- **Cô lập phân quyền Telegram:** Không chạm vào `src/services/telegramTeacher.service.ts` và giữ nguyên hoàn toàn rào cản phân quyền `TEACHER`/`ADMIN` của Telegram Bot.

---

## 2. Danh mục File Triển khai & Phân tầng Trách nhiệm

| Tầng (Layer) | Đường dẫn File | Trạng thái | Trách nhiệm & Thành phần Chính |
| :--- | :--- | :---: | :--- |
| **Schema & Enum** | `prisma/schema.prisma` (L103–114, L295–298, L1520–1566) | Cập nhật | Thêm `ENotificationType.STUDY_REMINDER`, quan hệ trên `User`, và 2 bảng `StudyReminderSetting`, `StudyReminderDelivery`. |
| **Migration SQL** | `prisma/migrations/20261127121021_add_study_reminders/migration.sql` | Mới | Migration #23: `ALTER TYPE`, tạo 2 bảng, 4 index (gồm 2 unique index), và 3 khóa ngoại `ON DELETE CASCADE`. |
| **Shared Enum** | `src/types/enum.ts` (L57–68) | Cập nhật | Đồng bộ `ENotificationType.STUDY_REMINDER = 'study_reminder'`. |
| **Models & Zod** | `src/models/studyReminder.model.ts` | Mới | `REMINDER_TIME_REGEX`, `UpdateStudyReminderSettingSchema`, enums (`StudyReminderType`, `StudyReminderChannel`, `StudyReminderDeliveryStatus`), và các DTO (`StudyReminderSettingDTO`, `StudyReminderDeliveryDTO`, `StudyReminderSweepSummary`). |
| **Schedule Utility** | `src/utils/studyReminderSchedule.ts` | Mới | `normalizeDaysOfWeek()`, `computeNextReminderRunAt()` tính mốc `nextRunAt` theo `Asia/Ho_Chi_Minh`. |
| **Repository** | `src/repositories/studyReminder.repository.ts` | Mới | 9 hàm Prisma thuần (`findDueStudyReminderSettings`, `findLearnerReminderContextBatch`, `claimStudyReminderDelivery`, `finalizeStudyReminderDelivery`, CRUD settings/history). |
| **Email Template** | `src/styles/sendEmailTemplate.ts` (L202–310) | Cập nhật | `escapeHtml()` chống XSS và `studyReminderEmail()` sinh `{ subject, text, html }` kèm CTA URL. |
| **Domain Service** | `src/services/studyReminder.service.ts` | Mới | `resolveReminderTarget()`, `buildReminderPlan()`, `processDueStudyReminderForUser()`, và 4 public services (`get/updateSettings`, `getHistory`, `triggerTest`). |
| **Background Worker** | `src/jobs/studyReminderWorker.ts` | Mới | `runStudyReminderSweep()`, `startStudyReminderWorker()`, `stopStudyReminderWorker()`, `isStudyReminderWorkerRunning()`. |
| **Server Lifecycle** | `src/index.ts` (L10, L33–34, L45) | Cập nhật | Khởi động worker khi HTTP server lắng nghe và dừng an toàn trong `handleShutdown` (`SIGINT`/`SIGTERM`). |
| **Controller** | `src/controller/studyReminder.controller.ts` | Mới | 4 controller (`get/updateSettings`, `getHistory`, `triggerTest`), đặt `Cache-Control: private, no-store`, trích xuất `userId` từ `req.user`. |
| **Router** | `src/routes/studyReminder.route.ts` & `src/routes/index.route.ts` (L27, L38) | Mới / Cập nhật | Mount `/api/study-reminders`, gắn `verifyAccessToken`, `express-validator`, `handleValidationErrors`. |
| **API Spec** | `api/rem01_study_reminders_api.md` | Mới | Tài liệu chuẩn hợp đồng REST, DTOs, `metadata.targetUrl`, và mã lỗi cho Frontend `REM-03`. |
| **Isolated Test Suite** | `scripts/test_rem01_study_reminder_suite.ts` | Mới | Bộ kiểm thử tự cô lập 18 kịch bản trên DB tạm `tmdemy_rem_test_*`. |

---

## 3. Thiết kế Cơ sở Dữ liệu & Cơ chế Chống Gửi Trùng Nguyên Tử

### 3.1 Cấu trúc Bảng & Chỉ mục (`migration.sql` #23)

1. **Mở rộng Enum `ENotificationType`:**
   ```sql
   ALTER TYPE "ENotificationType" ADD VALUE 'study_reminder';
   ```
   *(Thay đổi additive hoàn toàn tương thích ngược với dữ liệu thông báo cũ).*

2. **Bảng `study_reminder_settings` (`StudyReminderSetting`):**
   | Cột SQL | Kiểu dữ liệu | Mặc định / Ràng buộc | Vai trò |
   | :--- | :--- | :--- | :--- |
   | `id` | `UUID` | `PRIMARY KEY` | Khóa chính bản ghi cấu hình |
   | `user_id` | `UUID` | `NOT NULL`, `UNIQUE`, FK → `users(id) ON DELETE CASCADE` | Quan hệ `1:1` với học viên |
   | `is_enabled` | `BOOLEAN` | `false` | Công tắc bật/tắt nhắc nhở tự động |
   | `reminder_time` | `VARCHAR(5)` | `'20:00'` | Giờ nhắc định dạng 24h `HH:mm` |
   | `days_of_week` | `INTEGER[]` | `[1,2,3,4,5,6,7]` | Danh sách thứ ISO (`1` = Thứ 2 .. `7` = Chủ nhật) |
   | `timezone` | `VARCHAR(50)` | `'Asia/Ho_Chi_Minh'` | Múi giờ học viên |
   | `channel_in_app` | `BOOLEAN` | `true` | Bật/tắt kênh thông báo In-App + Socket.IO |
   | `channel_email` | `BOOLEAN` | `false` | Bật/tắt kênh Email |
   | `streak_at_risk_enabled` | `BOOLEAN` | `true` | Ưu tiên cảnh báo bảo vệ chuỗi Streak |
   | `inactivity_days_threshold` | `INTEGER` | `3` | Ngưỡng số ngày không học (`2..14`) kích hoạt `INACTIVITY_NUDGE` |
   | `next_run_at` | `TIMESTAMP(3)` | `NULL` | Mốc UTC lần chạy kế tiếp (được index cùng `is_enabled`) |
   | `last_reminded_at` | `TIMESTAMP(3)` | `NULL` | Mốc UTC gửi thành công gần nhất |
   | `created_at` / `updated_at` | `TIMESTAMP(3)` | `CURRENT_TIMESTAMP` / `@updatedAt` | Dấu thời gian kiểm toán |

   - **Composite Index tối ưu Sweep:** `CREATE INDEX "study_reminder_settings_is_enabled_next_run_at_idx" ON "study_reminder_settings"("is_enabled", "next_run_at");` giúp truy vấn `WHERE is_enabled = true AND next_run_at <= $now ORDER BY next_run_at ASC LIMIT 50` thực thi dạng Index Range Scan mà không cần quét toàn bảng.

3. **Bảng `study_reminder_deliveries` (`StudyReminderDelivery`):**
   | Cột SQL | Kiểu dữ liệu | Mặc định / Ràng buộc | Vai trò |
   | :--- | :--- | :--- | :--- |
   | `id` | `UUID` | `PRIMARY KEY` | Khóa chính bản ghi lịch sử gửi |
   | `setting_id` | `UUID` | FK → `study_reminder_settings(id) ON DELETE CASCADE` | Tham chiếu cấu hình |
   | `user_id` | `UUID` | FK → `users(id) ON DELETE CASCADE` | Học viên nhận |
   | `reminder_type` | `VARCHAR(30)` | `DAILY_STUDY` \| `STREAK_AT_RISK` \| `INACTIVITY_NUDGE` | Loại ngữ cảnh nhắc nhở |
   | `channel` | `VARCHAR(20)` | `IN_APP` \| `EMAIL` | Kênh phân phối |
   | `period_key` | `VARCHAR(80)` | `DAILY:YYYY-MM-DD`, `STREAK:YYYY-MM-DD`, `INACTIVE:YYYY-MM-DD`, `TEST:<uuid>` | Khóa chu kỳ chống trùng |
   | `status` | `VARCHAR(20)` | `'CLAIMED'` (`CLAIMED` \| `DELIVERED` \| `SKIPPED` \| `FAILED`) | Vòng đời trạng thái gửi |
   | `error_message` | `TEXT` | `NULL` | Thông báo lỗi an toàn (đã lọc secret) nếu `FAILED` |
   | `metadata` | `JSONB` | `NULL` | Ngữ cảnh đính kèm (`targetUrl`, `courseId`, `courseSlug`, `learningPathId`, `currentStreak`, `reason`) |
   | `sent_at` | `TIMESTAMP(3)` | `NULL` | Thời điểm phân phối thành công |

   - **Chỉ mục lịch sử:** `study_reminder_deliveries_user_id_created_at_idx(user_id, created_at)`.
   - **Chỉ mục duy nhất chống gửi trùng:**
     ```sql
     CREATE UNIQUE INDEX "study_reminder_deliveries_user_id_reminder_type_channel_per_key"
     ON "study_reminder_deliveries"("user_id", "reminder_type", "channel", "period_key");
     ```

### 3.2 Cơ chế Atomic Claim Pattern & Chống Gửi Trùng (Strict Idempotency)

Để đảm bảo tuyệt đối **không bao giờ gửi trùng** một lời nhắc trong cùng chu kỳ ngày/loại/kênh — kể cả khi nhiều instance backend cùng chạy song song, server khởi động lại đột ngột, hoặc `next_run_at` bị reset — hệ thống áp dụng mẫu **Claim-Before-Send**:

```mermaid
sequenceDiagram
    participant W as StudyReminderWorker
    participant R as claimStudyReminderDelivery()
    participant DB as PostgreSQL Unique Index
    participant C as Channel (In-App / Email)

    W->>R: INSERT (userId, reminderType, channel, periodKey, status='CLAIMED')
    R->>DB: Execute INSERT
    alt Thành công (Chưa có bản ghi chu kỳ này)
        DB-->>R: Trả về delivery.id
        R-->>W: { claimed: true, id }
        W->>C: Thực thi gửi thực tế (Socket.IO / SMTP)
        C-->>W: Kết quả thành công hoặc lỗi fail-open
        W->>DB: UPDATE status = 'DELIVERED' (hoặc 'FAILED')
    else Vi phạm Unique Constraint (Prisma P2002)
        DB-->>R: Lỗi P2002 (Unique constraint failed)
        R-->>W: { claimed: false }
        Note over W: Bỏ qua hoàn toàn (status = DUPLICATE), KHÔNG gửi lại!
    end
```

Cài đặt cụ thể tại `src/repositories/studyReminder.repository.ts` (L338–363):
- Chỉ cần bắt tường minh `err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'` và trả `{ claimed: false }`.
- Vì khóa duy nhất bao gồm cả `channel`, việc kênh `IN_APP` và kênh `EMAIL` cùng được gửi cho một học viên trong ngày hoàn toàn độc lập nhau và không chặn lẫn nhau.

---

## 4. Đặc tả Chi tiết Các Thuật toán Cốt lõi (Core Algorithms)

### 4.1 Thuật toán Tính Lịch Kế Tiếp theo `UTC+7` (`computeNextReminderRunAt`)
Triển khai tại `src/utils/studyReminderSchedule.ts` (L14–66), tái sử dụng hằng số `VIETNAM_OFFSET_MS = 7 * 3600 * 1000` (không có DST) và hai hàm thuần `getVietnamCalendarDate()`, `createVietnamDateTime()` từ `src/utils/analyticsDateRange.ts`:

1. **Chuẩn hóa tập thứ:** `normalizeDaysOfWeek(daysOfWeek)` lọc các số nguyên hợp lệ $d \in \{1, 2, 3, 4, 5, 6, 7\}$ (ISO: Thứ 2 = `1`, ..., Chủ nhật = `7`), loại trùng và sắp tăng dần. Nếu tập rỗng $\Rightarrow$ trả `null`.
2. **Phân tách giờ phút:** Khớp `reminderTime` với `/^([01]\d|2[0-3]):([0-5]\d)$/` (mặc định `'20:00'`), tách `(targetHours, targetMinutes)`.
3. **Quy đổi tọa độ lịch Việt Nam:** Tính `(refVn.year, refVn.month, refVn.day)` từ `referenceDate + 7h`.
4. **Duyệt vòng tìm mốc sớm nhất ($\text{offset} \in [0..7]$):**
   - Tạo mốc UTC ứng với `HH:mm+07:00` của ngày `refVn.day + offset`:
     $$t_{\text{candidate}} = \text{Date.UTC}(y, m, d + \text{offset}, H, M, 0, 0) - 7 \times 3600 \times 1000$$
   - Chuyển thứ JS (`0` = Chủ nhật) sang chuẩn ISO: $\text{isoDay} = (\text{dayOfWeek} === 0) ? 7 : \text{dayOfWeek}$.
   - Kiểm tra $\text{isoDay} \in \text{daySet}$ và điều kiện so sánh thời gian:
     - Khi `strictFuture = true`: yêu cầu $t_{\text{candidate}} > t_{\text{reference}}$ (tránh tái kích hoạt ngay trong cùng phút vừa chạy).
     - Khi `strictFuture = false`: cho phép $t_{\text{candidate}} \ge t_{\text{reference}}$.
   - Trả về `candidateUtc` đầu tiên thỏa mãn; độ phức tạp thời gian $O(1)$ (tối đa 8 vòng lặp).

### 4.2 Cổng Chống Spam "Đã Học Hôm Nay" (`Already-Studied-Today Suppression`)
Triển khai tại `src/services/studyReminder.service.ts` (L321–324, L432–474):
- Quy đổi `referenceDate` và `user.lastActivityAt` về chuỗi ngày lịch Việt Nam `YYYY-MM-DD` thông qua `getHoChiMinhDateString()` (`src/services/streak.service.ts:30`):
  $$\text{hasStudiedToday} \iff \text{lastActivityAt} \neq \text{null} \;\land\; \text{VNDate}(\text{lastActivityAt}) = \text{VNDate}(\text{referenceDate})$$
- Nếu `!isManualTest && hasStudiedToday`:
  1. Claim bản ghi delivery và cập nhật trạng thái **`SKIPPED`** với `metadata.reason = "ALREADY_STUDIED_TODAY"` (để kiểm toán minh bạch và không ghi trùng `SKIPPED` nếu worker quét lại).
  2. **Không** gọi `pushNotificationService` và **không** gửi Email.
  3. **Bắt buộc** tịnh tiến `nextRunAt = computeNextReminderRunAt(reminderTime, daysOfWeek, referenceDate, true)` để học viên không bị quét lặp lại ở chu kỳ 60 giây tiếp theo.

### 4.3 Thuật toán Phân loại Mức Ưu tiên Kích hoạt (`Trigger Priority`)
Triển khai tại `buildReminderPlan()` (`src/services/studyReminder.service.ts`, L324–346). Gọi:
$$\text{inactiveDays} = \begin{cases} \max(0, \text{getDayDifference}(\text{lastActivityYmd}, \text{todayYmd})) & \text{nếu } \text{lastActivityAt} \neq \text{null} \\ \text{null} & \text{ngược lại} \end{cases}$$

Hệ thống phân loại theo thứ tự ưu tiên giảm dần nghiêm ngặt:

| Thứ tự | `reminderType` | Điều kiện kích hoạt chính xác | `periodKey` (Scheduled) | Ý nghĩa sư phạm |
| :---: | :--- | :--- | :--- | :--- |
| **1** | `INACTIVITY_NUDGE` | `inactiveDays !== null && inactiveDays >= setting.inactivityDaysThreshold && (target.hasInProgressCourse || Boolean(context.activeLearningPath))` | `INACTIVE:YYYY-MM-DD` | Kéo học viên quay lại khi đã gián đoạn nhiều ngày và đang có lộ trình/khóa học dang dở |
| **2** | `STREAK_AT_RISK` | `setting.streakAtRiskEnabled === true && user.currentStreak > 0` | `STREAK:YYYY-MM-DD` | Bảo vệ chuỗi ngày học liên tiếp trước mốc nửa đêm `00:00+07:00` |
| **3** | `DAILY_STUDY` | Mặc định (khi không rơi vào 2 trường hợp trên) | `DAILY:YYYY-MM-DD` | Nhắc nhở học tập định kỳ theo lịch hẹn của học viên |

*(Với lệnh kiểm thử thủ công `POST /test-trigger`, `periodKey` luôn mang dạng `TEST:<randomUUID>`).*

### 4.4 Thuật toán Xác định Đích Điều hướng Ngữ cảnh (`resolveReminderTarget`)
Triển khai tại `src/services/studyReminder.service.ts` (L191–304). Mọi khóa học ứng viên đều được kiểm tra công khai hợp lệ (`status === 'APPROVED' && isDestroyed === false`) và loại trừ khóa đã hoàn thành (`certificateCourseIds.has(courseId)` hoặc `status === 'COMPLETED'` hoặc `progress >= 100` hoặc `completedAt !== null`):

| Ưu tiên | Điều kiện | `targetUrl` trả về | `ctaLabel` | Dữ liệu đính kèm trong `metadata` |
| :---: | :--- | :--- | :--- | :--- |
| **1** | Bước đầu tiên thuộc `activeLearningPath.items` (`stepOrder ASC`) có enrollment `ACTIVE` và `0 < progress < 100` (`IN_PROGRESS`) | `/courses/<course.slug>` | `Tiếp tục học ngay` | `courseId`, `courseSlug`, `learningPathId`, `currentProgress`, `remainingHours` |
| **2** | Bước chưa hoàn thành đầu tiên thuộc `activeLearningPath.items` (`UP_NEXT`) | `/roadmap` | `Mở lộ trình học tập` | `courseId`, `courseSlug`, `learningPathId`, `remainingHours` |
| **3** | Khóa `Enrollment` ở trạng thái `ACTIVE` cập nhật gần nhất (`updatedAt DESC`) chưa hoàn thành (`0 <= progress < 100`) | `/courses/<course.slug>` | `Tiếp tục khóa học` | `courseId`, `courseSlug`, `currentProgress` |
| **4** | Không có lộ trình active và không có khóa đang học | `/roadmap` | `Khám phá lộ trình học tập` | `courseId: null`, `courseSlug: null` |

### 4.5 Truy vấn Gom Lô Không N+1 (`findLearnerReminderContextBatch`)
Triển khai tại `src/repositories/studyReminder.repository.ts` (L208–331):
- Khi worker phát hiện $N$ học viên đến hạn ($N \le 50$), thay vì thực hiện $3N$ truy vấn đơn lẻ trong vòng lặp, hệ thống gọi **duy nhất 1 lệnh `Promise.all` gồm 3 truy vấn batch** với mệnh đề `userId: { in: userIds }`:
  1. `learningPath.findMany` (`isActive: true`, `orderBy: { createdAt: 'desc' }`, kèm `items` sắp `stepOrder ASC` và `course` snippet).
  2. `enrollment.findMany` (`status: { in: ['ACTIVE', 'COMPLETED'] }`, `orderBy: { updatedAt: 'desc' }`, kèm `course` snippet).
  3. `certificate.findMany` (`select: { userId, courseId }`).
- Gom kết quả trên bộ nhớ vào `Map<string, LearnerReminderBatchContext>` với độ phức tạp $O(N)$ (hằng số 3 round-trip DB cho cả batch 50 học viên, **0 truy vấn N+1**).

---

## 5. Cơ chế Tiến trình Nền & Phân phối Đa kênh Fail-Open

### 5.1 Vòng đời Background Worker (`src/jobs/studyReminderWorker.ts` & `src/index.ts`)
- **Tham số vận hành:**
  - Chu kỳ mặc định: `intervalMs = 60_000` ms (1 phút/lần), có thêm lượt quét khởi động sau 8 giây (`bootTimer`) để chờ server hoàn tất boot.
  - Giới hạn mỗi lượt quét: `SWEEP_BATCH_LIMIT = 50` học viên đến hạn.
  - Mức đồng thời giới hạn (**Bounded Concurrency**): `SWEEP_CONCURRENCY = 5` worker slot chạy song song trên con trỏ chia sẻ `cursor` (tránh làm quá tải kết nối DB và SMTP).
- **Bảo vệ chồng lấn (`Overlap Guard`):** Biến cờ `isSweeping` đảm bảo nếu lượt quét trước chưa kết thúc, lượt mới lập tức trả về rỗng; luôn giải phóng cờ trong khối `finally`.
- **Quản lý vòng đời tiến trình sạch:**
  - Cả `bootTimer` và `workerTimer` đều gọi `.unref()` để không giữ tiến trình Node sống ngoài ý muốn.
  - Khởi động tại `src/index.ts:34` (`startStudyReminderWorker()`) và tắt đồng bộ tại `src/index.ts:45` (`stopStudyReminderWorker()`) khi nhận `SIGINT`/`SIGTERM`.
  - Hoàn toàn vắng mặt trong `src/app.ts` nên các bài test HTTP sử dụng `createApp()` không bao giờ tạo timer nền thừa.
- **Cô lập lỗi theo từng học viên:** Lỗi bất ngờ ở một học viên được bắt trong `try/catch` riêng của từng slot, ghi log và tuyệt đối không dừng việc xử lý các học viên còn lại trong batch.

### 5.2 Phân phối Đa kênh Độc lập (`Fail-Open Multi-Channel`)
1. **Kênh In-App (`channel === 'IN_APP'`):**
   - Gọi `pushNotificationService()` (`src/services/notification.service.ts:170`) với `type: ENotificationType.STUDY_REMINDER`, `message`, `relatedId: target.courseId ?? target.learningPathId ?? null`, và `metadata` (chứa `reminderType`, `targetUrl`, `courseId`, `courseSlug`, `learningPathId`, `currentStreak`, `inactiveDays`, `isTest`).
   - Lưu bền vững vào bảng `notifications` và phát sự kiện Socket.IO `io.to(receiverId).emit('new_notification', formatted)` trong khối `try/catch` fail-open (an toàn ngay cả khi Socket.IO chưa khởi tạo trong môi trường test).
2. **Kênh Email (`channel === 'EMAIL'`):**
   - Kiểm tra cấu hình `EMAIL_NAME` & `EMAIL_APP_PASSWORD` (trừ khi test truyền DI `deps.emailSender`). Nếu thiếu cấu hình, đánh dấu bản ghi delivery là `FAILED` mà không ném ngoại lệ.
   - Sinh nội dung bằng `studyReminderEmail()` (`src/styles/sendEmailTemplate.ts:229`):
     - Mọi dữ liệu động (`username`, `headline`, `bodyMessage`, `ctaLabel`, `ctaUrl`, `courseTitle`, `targetGoal`) đều đi qua **`escapeHtml()`** (L202) để chống HTML/XSS injection (`&`, `<`, `>`, `"`, `'`).
     - Nút CTA nối từ `URL_CLIENT` (mặc định `http://localhost:3000`) + `targetUrl`.
   - Gửi qua `sendEmail()` (`src/utils/nodeMailer.ts`) nằm trong khối `try/catch`: nếu SMTP lỗi, log chi tiết ở server-side (`console.error`), cập nhật trạng thái delivery là `FAILED` với thông điệp an toàn `'Email delivery failed due to an upstream SMTP error.'` (không lộ email/mật khẩu SMTP), **không ảnh hưởng kênh `IN_APP`** và vẫn tịnh tiến `nextRunAt` đúng hạn.

---

## 6. Bảo mật, API Endpoints & Kết quả Kiểm thử Tự động

### 6.1 Bảo mật & Danh sách 4 Endpoint `/api/study-reminders/*`
Tất cả 4 endpoint (mount tại `src/routes/index.route.ts:38`) đều:
- Bắt buộc `verifyAccessToken` (trả `401` nếu thiếu/sai/hết hạn JWT); `userId` lấy duy nhất từ `req.user.userId || req.user.id`.
- Gắn header **`Cache-Control: private, no-store`** ở tầng controller (`src/controller/studyReminder.controller.ts`) ngăn proxy lưu đệm dữ liệu cá nhân.
- Xác thực chặt 2 tầng (`express-validator` tại route + `UpdateStudyReminderSettingSchema` Zod tại service).

| Method & Path | Trạng thái | Luật Validation & Hành vi Chính |
| :--- | :---: | :--- |
| `GET /api/study-reminders/settings` | `200 OK` | Trả cấu hình đã lưu hoặc bộ mặc định (`isEnabled: false`, `reminderTime: "20:00"`, `daysOfWeek: [1..7]`, `channelInApp: true`, `channelEmail: false`, `streakAtRiskEnabled: true`, `inactivityDaysThreshold: 3`). |
| `PUT /api/study-reminders/settings` | `200 OK` / `400` | Kiểm tra `isEnabled`, `channelInApp`, `channelEmail`, `streakAtRiskEnabled` (`isBoolean({ strict: true })`), `reminderTime` regex `HH:mm`, `daysOfWeek` mảng `1..7` không trùng, `inactivityDaysThreshold` `2..14`. Bắt buộc có ít nhất 1 kênh bật khi `isEnabled: true`. Tự động tính lại `nextRunAt` (`null` khi tắt). |
| `GET /api/study-reminders/history` | `200 OK` / `400` | Trả lịch sử delivery mới nhất của chính `userId` (cô lập tuyệt đối); query `?limit=1..50` (mặc định `20`). |
| `POST /api/study-reminders/test-trigger` | `200 OK` / `404` | Gửi ngay 1 lời nhắc theo ngữ cảnh thực tế của học viên với `periodKey = "TEST:<uuid>"` (mặc định dùng `IN_APP` nếu cả 2 kênh đang tắt), **không làm thay đổi `nextRunAt`** và **không chặn/va chạm** với lịch chạy tự động cùng ngày (lý tưởng cho demo thực tế). |

### 6.2 Độ phủ Bộ Kiểm thử Tự động (`scripts/test_rem01_study_reminder_suite.ts`)
Bộ kiểm thử áp dụng cơ chế **Self-Isolating Ephemeral Database**: tự tạo DB tạm `tmdemy_rem_test_<hex>`, triển khai toàn bộ 23 migration bằng `prisma migrate deploy`, chạy tiến trình con `--worker` với HTTP server thực từ `createApp()` và `runStudyReminderSweep()`, rồi ngắt kết nối và `DROP DATABASE` trong khối `finally` — đảm bảo DB local `tmdemy` không bị ghi bất kỳ dữ liệu test nào.

| Nhóm Kịch bản | Các Test Case Đã Bao Phủ (18 / 18 PASS) |
| :--- | :--- |
| **Xác thực & Phân quyền (`#1`–`#4`)** | Từ chối `401 Unauthorized` khi không có JWT trên đủ 4 route (`GET /settings`, `PUT /settings`, `GET /history`, `POST /test-trigger`). |
| **Validation Đầu vào (`#5`–`#6`)** | Trả `400` với `reminderTime = "25:99"`, `daysOfWeek = [0, 8]` / `[1, 1]`, `inactivityDaysThreshold = 1` / `15`, và khi `isEnabled: true` nhưng cả `channelInApp` & `channelEmail` đều `false`. |
| **CRUD & Lịch `UTC+7` (`#7`–`#8`)** | Kiểm tra giá trị mặc định + `Cache-Control: private, no-store`; kiểm tra `PUT /settings` round-trip và tính toán chính xác `computeNextReminderRunAt()` (trong ngày, vượt sang Chủ nhật, mảng rỗng → `null`). |
| **Ngữ cảnh `targetUrl` (`#9`–`#11`)** | Kiểm chứng đủ 4 tầng ưu tiên: `IN_PROGRESS` trong `LearningPath` → `/courses/<slug>`, `UP_NEXT` trong `LearningPath` → `/roadmap`, `Enrollment` không có lộ trình → `/courses/<slug>`, và fallback mặc định → `/roadmap`. |
| **Anti-Spam & Phân loại Trigger (`#12`–`#14`)** | Học viên đã học hôm nay (`lastActivityAt` hôm nay theo `UTC+7`) bị `SKIPPED` (`0` notification, `nextRunAt` tịnh tiến); `STREAK_AT_RISK` (`currentStreak = 5`); `INACTIVITY_NUDGE` (`inactiveDays = 4 >= 3`) ưu tiên cao hơn `STREAK_AT_RISK`. |
| **Idempotency & Fail-Open (`#15`–`#16`)** | Chạy lại `runStudyReminderSweep()` cùng mốc thời gian sau khi reset `nextRunAt` vẫn chỉ gửi đúng 1 lần (`duplicateCount = 1`, bắt `P2002`); giả lập lỗi SMTP vẫn gửi `IN_APP` thành công, ghi `EMAIL FAILED` không lộ secret, và xác minh `escapeHtml()` vô hiệu hóa `<script>` trong `username`/`courseTitle`/`targetGoal`. |
| **Test-Trigger & History (`#17`–`#18`)** | `POST /test-trigger` tạo delivery `TEST:<uuid>` và thông báo `STUDY_REMINDER` tức thì; `GET /history` trả danh sách cô lập theo đúng `userId` kèm `Cache-Control: private, no-store`. |

### 6.3 Kết quả Kiểm chứng Tổng thể Đã Ghi nhận
- `npx prisma validate`: **0 lỗi** (23 migrations hợp lệ).
- `npx eslint` trên 11 file `src/` liên quan: **0 errors, 0 warnings**.
- `npx tsc --noEmit`: **0 lỗi**.
- `scripts/test_rem01_study_reminder_suite.ts`: **18 / 18 PASSED** (`0` failed).
- Hồi quy `scripts/test_rec12_learning_path_suite.ts`: **26 / 26 PASSED** (`0` failed).
