# BÁO CÁO KIỂM TOÁN & TÀI LIỆU KIẾN TRÚC KỸ THUẬT: HỆ THỐNG NHẮC NHỞ HỌC TẬP TỰ ĐỘNG (STUDY REMINDER V2 — `REMINDER-00`)

> **Phạm vi kiểm toán:** Read-only 100% trên mã nguồn (`e-learning_server`, `e-learning`) và truy vấn chỉ đọc (`SELECT` / aggregate) trên PostgreSQL `tmdemy`.  
> **Ngày thực hiện:** 2026-12-04  
> **Trạng thái thực thi:** Không chỉnh sửa mã nguồn, không thay đổi `prisma/schema.prisma`, không ghi dữ liệu vào database.

---

## 1. Tóm tắt Đánh giá Tổng quan (Executive Summary & Architecture Score)

### 1.1. Tổng quan Hệ thống Study Reminder V2
Hệ thống **Study Reminder V2** của TMdemy là một kiến trúc nhắc nhở học tập định kỳ **bám sát hoàn toàn vào các khóa học đã ghi danh thực tế (Strictly Enrollment-Grounded)** — đã loại bỏ triệt để mọi phụ thuộc V1 vào `LearningPath` / `/roadmap`. Mỗi lần kích hoạt, hệ thống chọn **duy nhất 1 khóa học đủ điều kiện** và gửi đồng nhất cùng một thông điệp + CTA (`/courses/:slug`) qua các kênh học viên đã bật (`IN_APP` + `EMAIL`).

Những điểm mạnh kiến trúc nổi bật đã được kiểm chứng trong mã nguồn:
- **Ghi nhận hoạt động theo từng khóa học (`UserCourseActivity`)**: Tách biệt rạch ròi với `User.lastActivityAt` ở cấp tài khoản; học Khóa A hôm nay chỉ đánh dấu Khóa A đã học, không làm sai lệch số ngày bỏ dở của Khóa B.
- **Thuật toán chọn khóa đơn định & xoay vòng (Deterministic Single-Course Selector + Rotation)**: Luôn ưu tiên khóa `IN_PROGRESS` (`0 < progress < 100`) trước `NOT_STARTED` (`progress === 0`), sắp xếp theo hoạt động cũ nhất và lần nhắc xa nhất (`lastRemindedAt`), giúp xoay vòng tự nhiên giữa nhiều khóa đang học.
- **Độ tin cậy vận hành cao (Idempotency & Distributed Lock)**: Sử dụng khóa hàng trong DB (`processingLockedAt` / `processingLockId`), khóa chống trùng lặp ở tầng PostgreSQL `@@unique([userId, reminderType, channel, periodKey])`, và tự thu hồi bản ghi `CLAIMED` bị treo quá 5 phút (`STALE_CLAIM_RECOVERED`).
- **Tích hợp chặt với Streak V2 (`computeEffectiveStreakState`)**: Loại bỏ hoàn toàn báo động giả `STREAK_AT_RISK` đối với 68 tài khoản có `currentStreak > 0` đã đứt chuỗi từ nhiều ngày trước.
- **Tích hợp Frontend đầy đủ (Zero Mock)**: `e-learning` đã nối thật cả 5 REST endpoints (`/api/study-reminders/*`), có Live Target Preview, Isolated Test Trigger, lịch sử gửi, chuông thông báo + real-time Socket.IO toast.

### 1.2. Bảng Điểm Kiến trúc & Mức độ Hoàn thiện (Architecture Score)

| Chiều kiểm toán | Điểm | Đánh giá | Điểm nhấn & Hạn chế chính |
|---|---:|---|---|
| **1. Schema, Tracking Tables & Indexes** | **88 / 100** | Rất tốt | 3 bảng V2 chuẩn hóa + unique/composite indexes đầy đủ; cần chuyển `upsertUserCourseActivity` sang atomic `ON CONFLICT` để chống race condition `P2002`. |
| **2. Trigger Rules & Personalization** | **84 / 100** | Tốt | Ma trận ưu tiên 3 tầng sạch (`INACTIVITY_NUDGE > STREAK_AT_RISK > DAILY_STUDY`), chọn khóa chuẩn; thiếu deep-link thẳng tới `nextLessonId` (`/learn/:slug?lesson=...`) và trigger `ALMOST_COMPLETED`. |
| **3. Scheduler, Timezone & Concurrency** | **82 / 100** | Tốt | Múi giờ `Asia/Ho_Chi_Minh` chính xác không lệch UTC, có overlap guard + DB distributed lock + graceful shutdown; giới hạn `50` user/tick chưa có drain loop cho khung giờ cao điểm `20:00`. |
| **4. Anti-Spam, Quiet Hours & Idempotency** | **74 / 100** | Khá | Idempotency theo `periodKey = YYYY-MM-DD` xuất sắc; **chưa có Quiet Hours**, **chưa có Fatigue Backoff / Weekly Cap**, và **`POST /test-trigger` chưa có rate-limit** (nguy cơ spam SMTP). |
| **5. Multi-Channel Fan-Out & Fault Isolation** | **76 / 100** | Khá | `IN_APP` (DB + Socket.IO) và `EMAIL` (HTML escaped) cô lập lỗi độc lập; **lỗi logic khiến `FAILED` email không tự retry trong ngày** vì `nextRunAt` đã bị đẩy sang ngày mai; Nodemailer thiếu timeout; chưa có kênh Telegram cho học viên. |
| **6. Frontend UI & Automated Test Coverage** | **92 / 100** | Xuất sắc | 100% nối API thật, UI trực quan, 28/28 tests toàn diện trong `scripts/test_rem_v2_suite.ts`. |
| **TỔNG ĐIỂM KIẾN TRÚC (WEIGHTED)** | **83 / 100** | **PRODUCTION-CAPABLE (HARDENING RECOMMENDED)** | Kiến trúc lõi vững chắc, an toàn dữ liệu; cần vá 3 lỗi `HIGH` về retry/SMTP timeout/rate-limit trước khi mở rộng quy mô người dùng. |

---

## 2. Sơ đồ Kiến trúc & Luồng Xử lý End-to-End

```mermaid
flowchart TD
    subgraph ACT["1. Meaningful Learning Activity Tracking"]
        L1["Lesson Complete<br/>progress.service.ts"]
        L2["Quiz Submit<br/>quizSubmission.service.ts"]
        L3["Coding Accepted<br/>codingSubmission.service.ts"]
        L1 & L2 & L3 --> ST["recordMeaningfulLearningActivity()<br/>streak.service.ts"]
        ST --> UCA[("user_course_activities<br/>(userId, courseId, lastActivityAt)")]
        ST --> DSL[("user_daily_streak_logs<br/>+ users.currentStreak")]
    end

    subgraph SCHED["2. Scheduler & Concurrency Control (src/index.ts -> studyReminderWorker.ts)"]
        T["setInterval 60s (timer.unref)"] --> OG{"isSweepRunning?"}
        OG -- Yes --> SKIP1["Skip Tick"]
        OG -- No --> REC["markAbandonedClaimsAsFailed()<br/>(CLAIMED > 5 min -> FAILED)"]
        REC --> DUE["findDueStudyReminderSettings()<br/>(isEnabled=true, nextRunAt<=now,<br/>user ACTIVE & isVerified, take 50)"]
        DUE --> BATCH["findReminderBatchDataForUsers()<br/>(5 parallel batch queries, Zero N+1)"]
        BATCH --> POOL["5 Concurrent Worker Lanes"]
    end

    subgraph ENGINE["3. Per-User Lock, Decision Engine & Anti-Spam (studyReminder.service.ts)"]
        POOL --> LOCK["acquireSettingProcessingLock()<br/>(DB CAS lock, 5m lease)"]
        LOCK --> SEL["selectReminderCourseFromBatchData()<br/>Tier 1: IN_PROGRESS > Tier 2: NOT_STARTED<br/>Sort: oldest activity -> oldest reminded -> oldest enroll"]
        SEL --> ELIG{"Eligible Course?"}
        ELIG -- No --> SK_NO["Record SYSTEM / SKIPPED<br/>(NO_ELIGIBLE_ENROLLMENT)"]
        ELIG -- Yes --> PRIO["Trigger Priority:<br/>1. INACTIVITY_NUDGE (>= threshold)<br/>2. STREAK_AT_RISK (effectiveStreak diff===1)<br/>3. DAILY_STUDY"]
        PRIO --> TODAY{"Course Studied Today<br/>(Asia/Ho_Chi_Minh)?"}
        TODAY -- Yes --> SK_TD["Record SYSTEM / SKIPPED<br/>(COURSE_STUDIED_TODAY)"]
        TODAY -- No --> COPY["buildSharedReminderCopy()<br/>Shared payload + /courses/:slug"]
    end

    subgraph FANOUT["4. Atomic Deduplication & Multi-Channel Dispatch"]
        COPY --> CLAIM["claimOrRecoverDelivery()<br/>@@unique(userId, reminderType, channel, periodKey)<br/>periodKey = YYYY-MM-DD (VN)"]
        CLAIM --> CH1["IN_APP Adapter<br/>pushNotificationService()"]
        CLAIM --> CH2["EMAIL Adapter<br/>studyReminderEmail() -> sendEmail()"]
        CH1 --> DBN[("notifications table<br/>type=STUDY_REMINDER")]
        CH1 --> SOCK["Socket.IO Room<br/>io.to(userId).emit('new_notification')"]
        CH2 --> SMTP["Gmail SMTP (465 SSL)<br/>nodeMailer.ts"]
        CH1 & CH2 --> FIN["finalizeDelivery(DELIVERED | FAILED)<br/>Update lastRemindedAt & nextRunAt"]
    end

    subgraph FE["5. Frontend Experience (e-learning)"]
        SOCK --> CTX["NotificationProvider<br/>Toast + Sound + Unread Badge"]
        DBN --> BELL["NotificationPopover / NotificationItem"]
        CTX & BELL --> NAV["getNotificationTargetUrl()<br/>-> /courses/:slug (fallback /my-courses)"]
        SET["/settings (Tab Thông báo)<br/>StudyReminderSettingsForm"] --> API["/api/study-reminders/*<br/>(settings, preview, history, test-trigger)"]
    end
```

---

## 3. Thống kê Dữ liệu Thực tế trên PostgreSQL `tmdemy`

Kết quả truy vấn `SELECT` chỉ đọc trực tiếp trên database `tmdemy` tại thời điểm kiểm toán (`2026-12-04`, theo múi giờ `Asia/Ho_Chi_Minh`):

### 3.1. Tổng quan Telemetry các bảng Study Reminder V2 & Notifications
| Bảng / Chỉ số | Giá trị thực tế | Ghi chú vận hành |
|---|---:|---|
| `study_reminder_settings` (Tổng / Đang bật / Đang tắt) | **2** / **2** / **0** | Tính năng opt-in; 2/2 bật `IN_APP`, 1/2 bật `EMAIL`, 2/2 bật `streakAtRiskEnabled`, `inactivityDaysThreshold = 3`, `timezone = 'Asia/Ho_Chi_Minh'`, khung giờ: `20:00` (×1) và `20:34` (×1). |
| `study_reminder_settings` đang giữ lock (`processing_locked_at IS NOT NULL`) | **0** | Không có lock kẹt. |
| `user_course_activities` (Tổng bản ghi / Số user / Có `last_reminded_at`) | **6** / **4** / **2** | Phân loại hoạt động: `LESSON_COMPLETED` (**4**), `CODING_EXERCISE_COMPLETED` (**2**). |
| `study_reminder_deliveries` (Tổng / `SCHEDULED` / `TEST:*`) | **28** / **10** / **18** | Đã ghi nhận cả 3 loại trigger (`DAILY_STUDY`, `STREAK_AT_RISK`, `INACTIVITY_NUDGE`) và cả 2 kênh (`IN_APP`, `EMAIL`). |
| `notifications` (Tổng / `type = 'study_reminder'` / Đã đọc) | **250** / **30** / **10** | Tỷ lệ đọc thông báo nhắc học đạt **33.3%** (`10/30`). |

### 3.2. Chi tiết Nhật ký Gửi (`study_reminder_deliveries`) theo Chế độ, Trigger, Kênh & Trạng thái
| Chế độ (`mode`) | `reminder_type` | `channel` | `status` | `skip_or_failure_reason` | Số lượng | `max_attempts` |
|---|---|---|---|---|---:|---:|
| `TEST` | `STREAK_AT_RISK` | `IN_APP` | `FAILED` | `STALE_CLAIM_RECOVERED` | **11** | 1 |
| `SCHEDULED` | `STREAK_AT_RISK` | `IN_APP` | `DELIVERED` | `null` | **3** | 1 |
| `SCHEDULED` | `DAILY_STUDY` | `IN_APP` | `DELIVERED` | `null` | **2** | 1 |
| `TEST` | `DAILY_STUDY` | `IN_APP` | `DELIVERED` | `null` | **2** | 1 |
| `TEST` | `INACTIVITY_NUDGE` | `EMAIL` | `DELIVERED` | `null` | **2** | 1 |
| `TEST` | `INACTIVITY_NUDGE` | `IN_APP` | `DELIVERED` | `null` | **2** | 1 |
| `SCHEDULED` | `DAILY_STUDY` | `EMAIL` | `DELIVERED` | `null` | **1** | 1 |
| `SCHEDULED` | `DAILY_STUDY` | `SYSTEM` | `SKIPPED` | `COURSE_STUDIED_TODAY` | **1** | 1 |
| `SCHEDULED` | `INACTIVITY_NUDGE` | `IN_APP` | `DELIVERED` | `null` | **1** | 1 |
| `SCHEDULED` | `STREAK_AT_RISK` | `EMAIL` | `DELIVERED` | `null` | **1** | 1 |
| `SCHEDULED` | `STREAK_AT_RISK` | `IN_APP` | `FAILED` | `STALE_CLAIM_RECOVERED` | **1** | 1 |
| `TEST` | `DAILY_STUDY` | `EMAIL` | `DELIVERED` | `null` | **1** | 1 |

> **Phát hiện thực tế từ log `STALE_CLAIM_RECOVERED`:** Có **12/28 bản ghi** (`11 TEST` + `1 SCHEDULED`, đều là `STREAK_AT_RISK` / `IN_APP`) từng bị treo ở trạng thái `CLAIMED` (do lỗi runtime hoặc restart tiến trình trước khi `finalizeDelivery`) và đã được worker V2 tự động thu hồi thành `FAILED` với lý do `STALE_CLAIM_RECOVERED` sau 5 phút. `max_attempts = 1` ở bản ghi `SCHEDULED` bị lỗi cũng **chứng thực thêm lỗ hổng `REM-01`**: sau khi thu hồi `FAILED`, hệ thống không tự retry trong ngày vì `nextRunAt` đã đẩy sang ngày hôm sau.

### 3.3. Phân bố Trạng thái Ngừng hoạt động & Streak của Học viên (`role = 'user'`, 112 học viên)
| Nhóm trạng thái học viên (tính theo ngày `Asia/Ho_Chi_Minh`) | Số học viên | Tỷ trọng | Ý nghĩa với Reminder Engine |
|---|---:|---:|---|
| Tổng số học viên (`role = 'user'`) | **112** | 100% | Trong đó **66** học viên (`58.9%`) có ít nhất 1 khóa `Enrollment` đủ điều kiện nhắc |
| Chưa từng có hoạt động (`last_activity_at IS NULL`) | **37** | 33.0% | Sẽ nhận `DAILY_STUDY` / `INACTIVITY_NUDGE` dựa trên `enrolled_at` nếu đã ghi danh |
| Đã học hôm nay (`inactive_days = 0`) | **0** | 0.0% | Sẽ bị chặn `COURSE_STUDIED_TODAY` ở khóa vừa học |
| Tạm nghỉ 1–2 ngày (`inactive_days IN [1, 2]`) | **1** | 0.9% | Đủ điều kiện `DAILY_STUDY` hoặc `STREAK_AT_RISK` (nếu `diff === 1`) |
| Tạm nghỉ 3–7 ngày (`inactive_days IN [3, 7]`) | **1** | 0.9% | Kích hoạt `INACTIVITY_NUDGE` (ngưỡng mặc định 3 ngày) |
| Tạm nghỉ > 7 ngày (`inactive_days > 7`) | **73** | 65.2% | Kích hoạt `INACTIVITY_NUDGE` (cần cơ chế fatigue backoff tránh nhắc lặp vô hạn) |
| **Streak thực sự có nguy cơ đứt (`current_streak > 0` & `diff === 1`)** | **0** | 0.0% | Chỉ nhóm này mới được bật `STREAK_AT_RISK` |
| **Stored Streak đã đứt nhưng chưa reset (`current_streak > 0` & `diff >= 2`)** | **68** | 60.7% | **Được Streak V2 chặn hoàn toàn khỏi báo động giả `STREAK_AT_RISK`** |
| Học viên chưa xác thực email hoặc bị khóa (`is_verified = false` hoặc `status != 'active'`) | **26** | 23.2% | Tự động bị loại ngay ở câu truy vấn `findDueStudyReminderSettings()` |

**Phân bố 199 bản ghi `Enrollment` đủ điều kiện (theo Tier khóa học):**
- `IN_PROGRESS` (`0 < progress < 100`): **43** enrollments (`3` nghỉ 3–7 ngày, `40` nghỉ > 7 ngày).
- `NOT_STARTED` (`progress = 0`): **156** enrollments (`156` nghỉ > 7 ngày kể từ `enrolled_at`).

---

## 4. Phân tích Chi tiết Kiến thức & Kỹ thuật Đã Áp dụng Theo 6 Chiều Kiểm toán

### Chiều 1: Database Schema, Tracking Tables & Indexes (`prisma/schema.prisma`)
Hệ thống Study Reminder V2 vận hành trên **3 bảng chuyên dụng mới** kết hợp với các bảng cốt lõi (`users`, `enrollments`, `progress`, `certificates`, `notifications`, `user_daily_streak_logs`):

1. **`UserCourseActivity` (`user_course_activities`, dòng 1533–1550):**
   - Cột chính: `userId`, `courseId`, `lastActivityAt`, `lastActivityType` (`LESSON_COMPLETED`, `LESSON_PROGRESS_UPDATED`, `QUIZ_COMPLETED`, `CODING_EXERCISE_COMPLETED`), `lastRemindedAt`.
   - Ràng buộc & Index: `@@unique([userId, courseId])`, `@@index([userId, lastActivityAt])`, `@@index([courseId])`.
   - **Nguồn ghi hợp nhất:** Mọi hành động học tập có nghĩa đều chảy qua `recordMeaningfulLearningActivity()` trong `src/services/streak.service.ts:551` (từ `progress.service.ts:89`, `quizSubmission.service.ts:165`, `codingSubmission.service.ts:489`) hoặc gọi trực tiếp `recordCourseLearningActivityService()` (`progress.service.ts:108`), đảm bảo cập nhật đồng bộ cùng transaction với Streak V2 và tuyệt đối không ghi khi user chỉ lướt trang chủ/xem preview.
   - **Tích hợp chống thoái lui thời gian:** `upsertUserCourseActivity()` (`src/repositories/studyReminderActivity.repository.ts:44`) giữ `max(existing.lastActivityAt, input.activityAt)` nên sự kiện đến trễ (out-of-order) không bao giờ làm lùi mốc hoạt động.
2. **`StudyReminderSetting` (`study_reminder_settings`, dòng 1552–1576):**
   - 1-1 với `User` (`userId @unique`). Lưu `isEnabled` (mặc định `false`), `reminderTime` (`"20:00"`), `daysOfWeek` (`Int[] @default([1,2,3,4,5,6,7])`), `timezone` (`"Asia/Ho_Chi_Minh"`), `channelInApp` (`true`), `channelEmail` (`false`), `streakAtRiskEnabled` (`true`), `inactivityDaysThreshold` (`3`), `nextRunAt`, `lastRemindedAt`, cùng 2 cột khóa phân tán `processingLockedAt` & `processingLockId`.
   - Index tối ưu cho Worker: `@@index([isEnabled, nextRunAt])` và `@@index([processingLockedAt])`.
3. **`StudyReminderDelivery` (`study_reminder_deliveries`, dòng 1578–1604):**
   - Nhật ký gửi kiêm bảng chống trùng lặp nguyên tử.
   - Ràng buộc chống trùng cốt lõi: `@@unique([userId, reminderType, channel, periodKey])`.
   - Index hỗ trợ lịch sử & thu hồi claim treo: `@@index([userId, createdAt])`, `@@index([status, claimedAt])`, `@@index([selectedCourseId])`.
4. **`Notification` (`notifications`, dòng 835–852):**
   - Sử dụng enum `ENotificationType.STUDY_REMINDER` (`@map("study_reminder")`), lưu `relatedId = courseId` và trường JSON `metadata` chứa `{ version: 2, reminderType, targetUrl, courseId, courseSlug, courseTitle, courseProgress, selectionTier, currentStreak, courseInactiveDays?, isTest? }`.

### Chiều 2: Trigger Rules, Ma trận Ưu tiên & Cá nhân hóa Sư phạm
Kiểm tra chi tiết tại `src/services/studyReminderCourseSelector.service.ts` và `src/services/studyReminder.service.ts`:

- **6 Tiêu chí lọc khóa học đủ điều kiện (`isEnrollmentEligibleForReminder`, dòng 64–76):**
  1. Có bản ghi `Enrollment` thực tế.
  2. `enrollment.status === 'ACTIVE'` (loại `COMPLETED` và `CANCELED`).
  3. `0 <= enrollment.progress < 100`.
  4. `enrollment.completedAt === null`.
  5. `course.status === 'APPROVED'` và `course.isDestroyed === false` và `slug` không rỗng.
  6. Chưa có bản ghi `Certificate` nào cho `(userId, courseId)`.
- **Thuật toán Chọn đúng 1 Khóa học (`selectReminderCourse`, dòng 102–193):**
  - **Tier 1 (`IN_PROGRESS`, `0 < progress < 100`) luôn thắng Tier 2 (`NOT_STARTED`, `progress === 0`):**
    1. `lastCourseActivityAt` tăng dần (`null` lên đầu — ưu tiên khóa bị bỏ quên lâu nhất). *Lưu ý:* `lastCourseActivityAt` được hợp nhất từ `MAX(UserCourseActivity.lastActivityAt, Progress.updatedAt WHERE completed = true)` nên ngay cả khóa học trước khi V2 ra mắt vẫn có mốc thời gian chính xác!
    2. `lastRemindedAt` tăng dần (`null` lên đầu — xoay vòng khóa chưa được nhắc gần đây).
    3. `Enrollment.createdAt` tăng dần -> cuối cùng `courseId.localeCompare` để đảm bảo hoàn toàn đơn định (deterministic).
  - **Tier 2 (`NOT_STARTED`, `progress === 0`):** Sắp xếp theo `lastRemindedAt` tăng dần (`null` đầu) -> `Enrollment.createdAt` tăng dần -> `courseId`.
- **Ma trận Ưu tiên Trigger (`evaluateStudyReminderDecision`, dòng 191–281):**
  Chỉ chọn **duy nhất 1 trigger** theo thứ tự ưu tiên tuyệt đối:
  1. **`INACTIVITY_NUDGE`** (Ưu tiên 1): Khi `courseInactiveDays >= setting.inactivityDaysThreshold` (mặc định 3 ngày, cấu hình `2..14`; mốc tính là `lastCourseActivityAt ?? enrolledAt` so với ngày VN hiện tại).
  2. **`STREAK_AT_RISK`** (Ưu tiên 2): Khi không thỏa (1), `setting.streakAtRiskEnabled === true`, và `computeEffectiveStreakState(...)` trả về `isAtRisk === true` (tức `storedCurrentStreak > 0` VÀ hoạt động gần nhất của tài khoản là **đúng ngày hôm qua** theo `Asia/Ho_Chi_Minh`, `dayDiff === 1`).
  3. **`DAILY_STUDY`** (Ưu tiên 3 — mặc định): Tách 2 giọng văn sư phạm riêng cho khóa `NOT_STARTED` (*"Bắt đầu bài học đầu tiên"*) và `IN_PROGRESS` (*"Tiếp tục khóa học đang ở mức X%"*).
- **Các điều kiện bỏ qua (`Skip Reasons`) & Edge Cases:**
  - `0` enrollment hoặc đã hoàn thành/có chứng chỉ toàn bộ khóa -> `SKIPPED` (`NO_ELIGIBLE_ENROLLMENT`), 0 thông báo, 0 email, tuyệt đối không rơi về `/roadmap`.
  - Cả 2 kênh bị tắt -> `SKIPPED` (`ALL_CHANNELS_DISABLED`).
  - Khóa học được chọn đã có hoạt động học trong hôm nay (`Asia/Ho_Chi_Minh`) -> `SKIPPED` (`COURSE_STUDIED_TODAY`) trong luồng scheduled (`ignoreStudiedToday: false`), nhưng được bỏ qua điều kiện này khi chạy test thủ công (`POST /test-trigger` đặt `ignoreStudiedToday: true`).
  - User bị khóa (`status !== 'ACTIVE'`) hoặc chưa xác thực email (`isVerified === false`) -> bị lọc bỏ trực tiếp tại `findDueStudyReminderSettings()`.
- **Điểm cần lưu ý về Context Resolution:** Hiện tại CTA của V2 là `/courses/${winner.slug}` (trang giới thiệu khóa học) thay vì truy vấn `nextLessonId` chưa hoàn thành để dẫn thẳng vào `/learn/${winner.slug}?lesson=${nextLessonId}`.

### Chiều 3: Kiến trúc Scheduler, Độ chính xác Múi giờ & An toàn Đồng thời
Kiểm tra tại `src/index.ts:34,48`, `src/jobs/studyReminderWorker.ts`, và `src/utils/studyReminderSchedule.ts`:

- **Vòng đời Worker (`studyReminderWorker.ts`):**
  - Chỉ gắn duy nhất trong `src/index.ts` (không gắn trong `src/app.ts` nên integration test không bị chạy nền ngoài ý muốn).
  - Dùng `setInterval(..., 60_000)` (quét mỗi 60 giây), **không** chạy ngay tức khắc lúc boot (`runOnInit = false`, tick đầu tiên sau 60s), gọi `sweepTimer.unref()` để không giữ sống tiến trình Node.js khi shutdown.
  - **Graceful Shutdown:** `src/index.ts:41-57` bắt `SIGINT`/`SIGTERM`, gọi `stopStudyReminderWorker()` — xóa interval và `await activeSweepPromise` để hoàn tất nốt batch đang chạy trước khi `prisma.$disconnect()`.
- **Xử lý Múi giờ (`Asia/Ho_Chi_Minh` — `UTC+7`):**
  - Toàn bộ phép tính ngày và giờ hẹn (`studyReminderSchedule.ts` + `analyticsDateRange.ts` + `streak.service.ts`) đều quy đổi qua `getVietnamCalendarDate()` và `createVietnamDateTime()` (cộng offset cố định `+7h`, không phụ thuộc timezone của server OS, không lỗi lệch ngày lúc `00:00–06:59` giờ VN).
  - `computeNextReminderRunAt(reminderTime, daysOfWeek, referenceDate, true)` duyệt `offset = 0..7` ngày theo lịch VN, ánh xạ Chủ Nhật (`0 -> 7`) sang chuẩn ISO (`1=Mon..7=Sun`), và chọn mốc UTC nhỏ nhất thỏa `candidateMs > refMs`.
- **Phân trang Batch & Bảo vệ Chống Chồng lấn (Re-entrancy & Multi-Instance Safety):**
  - **Chống chồng lấn trong 1 tiến trình:** Cờ `isSweepRunning` trả rỗng ngay nếu tick trước chưa xong.
  - **Batch Loading Zero N+1:** `findDueStudyReminderSettings(referenceDate, 50)` lấy tối đa `50` user đến hạn, sau đó `findReminderBatchDataForUsers(userIds)` chạy **đúng 5 truy vấn song song (`Promise.all`)** cho cả 50 user (Enrollment, Certificate, UserCourseActivity, `Progress.groupBy`, `StudyReminderDelivery.groupBy`).
  - **Bounded Concurrency Pool:** Xử lý 50 user qua đúng `5` worker lanes song song (`SWEEP_CONCURRENCY = 5`).
  - **Khóa phân tán đa instance (DB Lock):** Mỗi user được khóa bằng `updateMany` có điều kiện `processingLockedAt IS NULL OR processingLockedAt < now - 5 min` gắn `lockId = rem-v2-${pid}-${uuid}`, sau đó giải phóng có điều kiện `where: { id, processingLockId: lockId }` trong khối `finally`.

### Chiều 4: Anti-Spam Guardrails, Quiet Hours, Frequency Caps & Idempotency
- **Idempotency & Chống gửi trùng (Mạnh nhất hệ thống):**
  - Mọi lịch gửi định kỳ đều dùng `periodKey = getHoChiMinhDateString(referenceDate)` (dạng `YYYY-MM-DD`).
  - Ràng buộc vật lý PostgreSQL `@@unique([userId, reminderType, channel, periodKey])` đảm bảo kể cả khi server restart, chạy nhiều replica hoặc cron quét lại trong cùng ngày, mỗi `(user, trigger, channel, ngày VN)` chỉ có thể claim thành công **1 lần duy nhất**; lỗi `P2002` được `claimOrRecoverDelivery()` bắt gọn và trả `DUPLICATE` (hoặc thu hồi CAS bằng `updateMany` kèm optimistic lock `where: { id, status, attemptCount }` nếu bản ghi cũ là `CLAIMED > 5 phút` hoặc `FAILED` với `attemptCount < 3`).
  - Riêng `POST /api/study-reminders/test-trigger` dùng `periodKey = TEST:${crypto.randomUUID()}` để cô lập hoàn toàn với lịch ngày thật, không sửa `nextRunAt` và không sửa `UserCourseActivity.lastRemindedAt`.
- **Giới hạn Tần suất (Frequency Cap) & Xoay vòng:**
  - Tối đa **1 lần nhắc định kỳ / ngày** (vì mỗi lần chạy xong đẩy `nextRunAt` sang ngày lịch hợp lệ kế tiếp và `periodKey` theo ngày).
  - Xoay vòng khóa học nhờ cập nhật `UserCourseActivity.lastRemindedAt` sau khi gửi thành công.
- **Các hàng rào Anti-Spam HIỆN CHƯA CÓ (Cần bổ sung):**
  1. **Không có Quiet Hours (Giờ yên tĩnh):** Hệ thống cho phép user đặt bất kỳ giờ nào từ `00:00` đến `23:59` mà không có cấu hình khung giờ yên tĩnh (VD: `22:00–07:00`) hay tự dời sang sáng hôm sau.
  2. **Không có Fatigue Backoff / Weekly Cap:** Học viên bỏ học 30 ngày bật lịch 7 ngày/tuần sẽ bị gửi `INACTIVITY_NUDGE` liên tục 30 ngày liền dù không mở đọc thông báo nào.
  3. **Không có Rate-Limit cho `POST /api/study-reminders/test-trigger`:** Có thể bấm gửi thử liên tục gây spam Gmail SMTP.

### Chiều 5: Multi-Channel Dispatch Pipeline & Cô lập Lỗi (Fault Isolation)
Kiểm tra tại `src/services/studyReminder.service.ts:365-582`, `src/services/notification.service.ts:170-227`, `src/styles/sendEmailTemplate.ts:202-300`, và `src/utils/nodeMailer.ts`:

1. **Kênh 1 — In-App (`IN_APP`):**
   - Gọi `pushNotificationService()` tạo bản ghi bền vững trong bảng `notifications` (`type = STUDY_REMINDER`, `relatedId = courseId`, `metadata` đầy đủ).
   - Sau khi ghi DB, phát sự kiện real-time qua Socket.IO tới room cá nhân `io.to(receiverId).emit('new_notification', formatted)` trong khối `try/catch` riêng (fail-open: lỗi Socket.IO không làm hỏng giao dịch lưu thông báo).
2. **Kênh 2 — Email (`EMAIL`):**
   - Kiểm tra cấu hình SMTP (`process.env.EMAIL_NAME` & `process.env.EMAIL_APP_PASSWORD`) trước khi gọi gửi.
   - Render mẫu HTML responsive bằng `studyReminderEmail()` (`sendEmailTemplate.ts:228`) với **`escapeHtml()` bảo vệ toàn bộ trường động** (`username`, `headline`, `bodyMessage`, `ctaLabel`, `ctaUrl`, `courseTitle`, `progressBadge`), kèm bản plain-text fallback.
   - Gửi qua `nodemailer` tới `smtp.gmail.com:465` (`secure: true`). **Thiếu cấu hình timeout (`connectionTimeout` / `socketTimeout`)** nên kết nối SMTP treo có thể làm nghẽn lane worker.
3. **Kênh 3 — Telegram Bot (`grammy`):**
   - **Hiện KHÔNG được tích hợp cho Study Reminder học viên** (`StudyReminderChannelEnum` chỉ gồm `['IN_APP', 'EMAIL']`). Hệ thống Telegram Bot hiện tại chỉ phục vụ **Teacher Analytics** và **Admin Payout Notifications** (và toàn bộ module Telegram đó đã được chuẩn hóa sang `parse_mode: 'HTML'` + `escapeTelegramHtml` + fallback plain-text). Nếu mở rộng kênh Telegram cho học viên ở V3, bắt buộc tái sử dụng `safeSendMessageHtml` và `escapeTelegramHtml` từ `src/telegram/utils/telegramFormatting.ts`, đồng thời xử lý riêng mã lỗi `403 Forbidden: bot was blocked by the user` để tự động tắt kênh Telegram của user đó.
4. **Đánh giá Cô lập Lỗi (Fault Isolation):**
   - Mỗi adapter (`dispatchInAppAdapter`, `dispatchEmailAdapter`) đều bọc `try/catch` nội bộ và trả `{ ok: true } | { ok: false, reason }` (không throw ra ngoài).
   - Do đó, lỗi SMTP Email **không bao giờ làm hỏng In-App Notification** và **không làm dừng vòng lặp các user còn lại trong batch** (trả outcome `PARTIAL_FAILURE` khi 1 kênh thành công, 1 kênh lỗi).
   - **Tuy nhiên:**
     - Các kênh đang chạy tuần tự bằng `for (const channel of channels)` thay vì `Promise.allSettled`, nên độ trễ SMTP kéo dài trực tiếp thời gian giữ khóa `processingLockedAt` của user.
     - Quan trọng hơn, lỗi **không tự động retry trong ngày (`REM-01`)** do `finally` vẫn đẩy `nextRunAt` sang ngày hôm sau ngay cả khi `outcome` là `FAILED` hoặc `PARTIAL_FAILURE`!

### Chiều 6: Trải nghiệm Frontend Settings UI, Notification Bell & Deep Links (`e-learning`)
- **Settings UI (`e-learning/src/app/settings/page.tsx:406`, `src/components/study-reminders/study-reminder-settings-form.tsx`, `src/hooks/use-study-reminders.ts`, `src/services/study-reminder.service.ts`):**
  - **100% nối API thật** (`GET/PUT /api/study-reminders/settings`, `GET /preview-target`, `GET /history`, `POST /test-trigger`) với `cache: 'no-store'` và Bearer JWT; có auth guard nghiêm ngặt (khách chưa đăng nhập không phát sinh bất kỳ request nào).
  - Giao diện hoàn thiện gồm: Master Switch + thời gian `nextRunAt` (GMT+7), Live Enrolled-Course Target Preview (`StudyReminderTargetPreview`), chọn giờ 24h + preset giờ, chọn thứ 1..7 + preset ngày, bật/tắt `IN_APP` / `EMAIL` (kèm client validation chặn bật lịch mà tắt hết kênh), bật/tắt `streakAtRiskEnabled`, chọn ngưỡng `inactivityDaysThreshold` (`2..14` ngày), nút **Gửi nhắc nhở thử ngay** hiển thị kết quả từng kênh + link khóa học, và danh sách lịch sử `StudyReminderHistoryList`.
  - **Khớp Contract 100%** với Backend — không có sai lệch trường dữ liệu hay mock state còn sót lại trong luồng Study Reminder V2.
- **Trải nghiệm Chuông thông báo & Real-time Push (`notification-context.tsx:258-359`, `notification-item.tsx`, `notification-utils.ts:279-296`):**
  - Khi Socket.IO nhận `new_notification` có `type = 'STUDY_REMINDER'`: tự chống trùng theo `notifId`, phát âm thanh nhẹ (`playNotificationSound`), cập nhật badge chưa đọc, và hiện Toast kéo dài **6 giây** với nút hành động `"Vào học ngay →"` + tự đánh dấu đã đọc khi click.
  - Hàm `getNotificationTargetUrl()` kiểm tra an toàn `metadata.targetUrl` / `metadata.ctaUrl` (chỉ chấp nhận đường dẫn bắt đầu bằng `/courses/` và không bắt đầu bằng `//` chống Open Redirect!), sau đó fallback sang `/courses/${courseSlug}` và cuối cùng là `/my-courses` (**tuyệt đối không có `/roadmap`**).
- **Khả năng Deep-Link vào Lớp học (`/learn/[slug]/page.tsx:154`):**
  - Trang học `/learn/[slug]` đã đọc sẵn `searchParams.get('lesson')` (và hỗ trợ cả `?tab=qa`, `?tab=coding`). Tuy nhiên hiện tại `STUDY_REMINDER` mới chỉ điều hướng tới `/courses/:slug`, chưa tận dụng được `?lesson=<nextLessonId>`.

---

## 5. Bảng Tổng hợp Rủi ro, Điểm Nghẽn & Đề xuất Cải tiến

| Mã | Mức độ | Hạng mục | Vị trí file / Hàm | Mô tả vấn đề cụ thể | Đề xuất khắc phục |
|---|---|---|---|---|---|
| **REM-01** | `HIGH` | Retry Logic Bug | `src/services/studyReminder.service.ts:746-760`, `src/repositories/studyReminder.repository.ts:452` | Dù `claimOrRecoverDelivery` hỗ trợ retry `FAILED` tối đa 3 lần, nhưng khi kênh `EMAIL` lỗi (`FAILED` hoặc `PARTIAL_FAILURE`), `executeStudyReminderForDueSetting` vẫn không throw -> `finally` đẩy `nextRunAt` sang ngày hôm sau, khiến **retry tự động trong ngày không bao giờ chạy**. | Khi `outcome === 'FAILED'` hoặc `'PARTIAL_FAILURE'` và vẫn còn kênh có `attemptCount < MAX_DELIVERY_RETRY_ATTEMPTS`, đặt `nextRunAt = now + backoff (5p -> 15p)` trong cùng ngày VN thay vì đẩy sang ngày mai (chỉ đẩy sang ngày mai khi đã hết 3 lần thử hoặc chuyển sang ngày mới). |
| **REM-02** | `HIGH` | Bảo mật / Anti-Spam | `src/routes/studyReminder.route.ts:64`, `src/services/studyReminder.service.ts:956-999` | `POST /api/study-reminders/test-trigger` sinh `TEST:<uuid>` mới mỗi lần gọi và **không có rate-limit** -> user có thể gọi liên tục làm cạn hạn mức Gmail SMTP (500 mail/ngày) và làm phình bảng `study_reminder_deliveries` / `notifications`. | Gắn middleware rate-limit theo `userId` (VD: tối đa **3 lần / 10 phút** và **10 lần / ngày** cho `/test-trigger`), trả `429 Too Many Requests` kèm `Retry-After`. |
| **REM-03** | `HIGH` | Fault Isolation & Timeout | `src/utils/nodeMailer.ts:7-15`, `src/services/studyReminder.service.ts:519-579` | Nodemailer không đặt `connectionTimeout`/`greetingTimeout`/`socketTimeout`; các kênh chạy tuần tự bằng vòng `for`. Nếu SMTP treo > 5 phút, lane worker bị chặn và lock DB hết hạn 5 phút có thể bị worker khác chiếm lại trong khi mail vẫn đang gửi. | Đặt timeout tường minh trên Nodemailer (`connectionTimeout: 10000`, `greetingTimeout: 10000`, `socketTimeout: 15000`); cân nhắc chạy độc lập các kênh bằng `Promise.allSettled` để SMTP chậm không làm trễ `IN_APP`. |
| **REM-04** | `MEDIUM` | Scalability (Peak 20:00) | `src/jobs/studyReminderWorker.ts:23,69` | Mỗi tick 60 giây chỉ quét cố định `SWEEP_BATCH_LIMIT = 50` settings. Khi có 500–1,000 học viên cùng đặt giờ `20:00`, nhóm cuối bị trễ 10–20 phút. | Bổ sung vòng lặp drain có giới hạn (VD: tối đa 10 batches = 500 user/tick hoặc đến khi `dueSettings.length < batchLimit` / quá 45 giây) trước khi kết thúc sweep. |
| **REM-05** | `MEDIUM` | Anti-Spam / Fatigue & Quiet Hours | `src/models/studyReminder.model.ts`, `src/services/studyReminder.service.ts` | Chưa có Quiet Hours (VD: cảnh báo/chặn khung `22:00–06:59`) và chưa có Fatigue Backoff (user nhận 5+ `INACTIVITY_NUDGE` liên tiếp không tương tác vẫn bị nhắc hàng ngày). | Bổ sung cảnh báo khung giờ khuya trên UI + tùy chọn Quiet Hours; áp dụng cooldown tự động cho `INACTIVITY_NUDGE` (sau 5 ngày liên tiếp không có activity mới, giãn nhịp nhắc còn 3–7 ngày/lần). |
| **REM-06** | `MEDIUM` | UX Deep-Link Lớp học | `src/services/studyReminderCourseSelector.service.ts:141`, `e-learning/src/lib/notification-utils.ts:285` | CTA hiện trỏ `/courses/:slug` (trang giới thiệu khóa học) thay vì mở trực tiếp bài học kế tiếp chưa hoàn thành tại `/learn/:slug?lesson=:lessonId` (dù FE `/learn/[slug]` đã hỗ trợ `?lesson=`). | Truy vấn `nextUncompletedLessonId` (chương/bài theo `order ASC` chưa có `Progress.completed = true`) trong batch loader để CTA mở thẳng phòng học `/learn/:slug?lesson=:lessonId` (cập nhật allowlist FE cho phép cả `/learn/` và `/courses/`). |
| **REM-07** | `MEDIUM` | Concurrency Edge Case | `src/repositories/studyReminderActivity.repository.ts:17-55` | `upsertUserCourseActivity()` dùng mô hình `findUnique` -> `create`/`update` thay vì atomic SQL `INSERT ... ON CONFLICT DO UPDATE SET last_activity_at = GREATEST(...)` -> có thể lỗi `P2002` nếu 2 sự kiện học đầu tiên của cùng 1 khóa xảy ra đồng thời. | Chuyển sang `prisma.$executeRaw` với `INSERT INTO user_course_activities ... ON CONFLICT (user_id, course_id) DO UPDATE SET last_activity_at = GREATEST(...)` (tương tự cơ chế atomic của Streak V2). |
| **REM-08** | `MEDIUM` | Silent Timezone Override | `src/services/studyReminder.service.ts:817` | Validator chấp nhận `timezone` từ client nhưng service luôn ghi đè cứng thành `'Asia/Ho_Chi_Minh'` mà không báo lỗi hoặc cảnh báo. | Giữ cố định `Asia/Ho_Chi_Minh` cho giai đoạn VN-only nhưng chuẩn hóa schema Zod chỉ chấp nhận `'Asia/Ho_Chi_Minh'` (hoặc triển khai `Intl.DateTimeFormat` đa múi giờ nếu mở rộng quốc tế). |

---

## 6. Tổng kết Phạm vi Kiểm thử Hiện có (`scripts/test_rem_v2_suite.ts`) & Khuyến nghị Vận hành

### 6.1. Tổng hợp 28 Kịch bản Kiểm thử Đã Có (`scripts/test_rem_v2_suite.ts`)
Bộ test V2 được tổ chức rất bài bản theo 6 nhóm (`A`–`F`), phủ gần như toàn bộ quy tắc nghiệp vụ và độ tin cậy phân tán:

- **Nhóm A — Enrollment Grounding & Exclusion (`A1`–`A4`, 4 tests):**
  - `A1`: User 0 enrollment -> `SKIPPED` (`NO_ELIGIBLE_ENROLLMENT`), 0 in-app, 0 email.
  - `A2`: User chỉ có `LearningPath` không có `Enrollment` -> `SKIPPED`, zero `/roadmap` fallback.
  - `A3`: Loại trừ đầy đủ `CANCELED`, `COMPLETED`, `progress = 100`, `completedAt != null`, đã có `Certificate`, khóa `PENDING`/`REJECTED`, khóa `isDestroyed = true`.
  - `A4`: Chấp nhận `ACTIVE` với `0 < progress < 100` và `progress = 0` trên khóa `APPROVED`.
- **Nhóm B — Deterministic Course Selection & Rotation (`B1`–`B5`, 5 tests):**
  - `B1`: `IN_PROGRESS` luôn thắng `NOT_STARTED` bất kể thời điểm đăng ký.
  - `B2`: Trong `IN_PROGRESS`, khóa có `lastCourseActivityAt` cũ nhất (`null` trước) thắng.
  - `B3`–`B4`: Kiểm chứng đầy đủ tie-breaker (`lastRemindedAt` -> `Enrollment.createdAt` -> `courseId ASC`) cho cả 2 tier.
  - `B5`: Sau khi gửi định kỳ thành công, `UserCourseActivity.lastRemindedAt` được cập nhật giúp ngày hôm sau xoay vòng sang khóa thứ 2.
- **Nhóm C — Course-Specific Learning Activity Isolation (`C1`–`C5`, 5 tests):**
  - `C1`–`C3`: Xác nhận `markLessonCompleteService`, `submitQuizService`, và `CODING_EXERCISE_COMPLETED` cập nhật đúng `UserCourseActivity` và không làm lùi timestamp khi có sự kiện cũ hơn.
  - `C4`: Học Khóa A hôm nay **không** chặn nhắc Khóa B (đã dừng 4 ngày -> `INACTIVITY_NUDGE`).
  - `C5`: Chỉ có 1 khóa và đã học hôm nay -> `SKIPPED` (`COURSE_STUDIED_TODAY`); xem preview không tạo bản ghi activity.
- **Nhóm D — Multi-Channel Parity, Fail-Open & Trigger Priority (`D1`–`D6`, 6 tests):**
  - `D1`–`D3`: Kiểm chứng gửi riêng `IN_APP`, gửi riêng `EMAIL` (có HTML escaping, zero `/roadmap`), và gửi đồng thời cả 2 kênh với cùng `selectedCourseId` & `/courses/:slug`.
  - `D4`: Lỗi SMTP -> `IN_APP` vẫn thành công, retry chỉ chạy lại `EMAIL` và chặn tối đa 3 lần.
  - `D5`: Thu hồi `CLAIMED` quá 5 phút và bỏ qua `CLAIMED` còn mới (< 5 phút).
  - `D6`: Thứ tự ưu tiên `INACTIVITY_NUDGE > STREAK_AT_RISK (diff === 1 only) > DAILY_STUDY`.
- **Nhóm E — Scheduler, Concurrency Locks, Test-Trigger & REST HTTP (`E1`–`E6`, 6 tests):**
  - `E1`: Tính toán `nextRunAt` theo `Asia/Ho_Chi_Minh` và lọc ISO weekdays.
  - `E2`: Bỏ qua lịch tắt/tương lai; lịch đến hạn tự cập nhật `nextRunAt` và nhả lock.
  - `E3`: Tranh chấp lock phân tán -> chỉ 1 worker giành được quyền gửi.
  - `E4`: Overlap guard (`isSweepRunning`) & start/stop graceful shutdown.
  - `E5`: `test-trigger` dùng `TEST:<uuid>`, không làm thay đổi `nextRunAt`.
  - `E6`: Full HTTP REST API cho cả 5 endpoints (gồm JWT payload chuẩn `req.user.userId`).
- **Nhóm F — Schema & Defensive Validation (`F1`–`F2`, 2 tests):**
  - `F1`: Xác minh tồn tại 3 bảng V2 trong PostgreSQL.
  - `F2`: Từ chối an toàn UUID không hợp lệ ở service layer.

### 6.2. Các Ca Kiểm thử Còn Thiếu & Khuyến nghị Vận hành
1. **Bổ sung 5 test case hardening trong lần nâng cấp kế tiếp:**
   - **Auto-retry end-to-end trong cùng ngày cho `PARTIAL_FAILURE` (`REM-01`)**: Xác nhận sau khi SMTP thất bại lần 1, `nextRunAt` được lùi 5–15 phút (thay vì ngày mai) và tick kế tiếp của worker thực sự gửi lại riêng kênh `EMAIL`.
   - **Rate-limit `429` cho `POST /api/study-reminders/test-trigger` (`REM-02`)**.
   - **SMTP Timeout test (`REM-03`)**: Giả lập SMTP treo 30s -> xác nhận adapter ngắt sau timeout cấu hình mà không treo worker lane quá 5 phút.
   - **Peak Batch Drain test (`REM-04`)**: Tạo 120 due settings ở cùng mốc `20:00` -> xác nhận tất cả 120 user được xử lý trong 1–2 phút thay vì 3 phút.
   - **Concurrent First-Activity Race test (`REM-07`)**: Gọi song song 2 `upsertUserCourseActivity` cho cùng `(userId, courseId)` chưa tồn tại -> 0 lỗi `P2002`.
2. **Khuyến nghị Giám sát Vận hành (Observability):**
   - Theo dõi định kỳ tỷ lệ `status = 'FAILED'` và `skip_or_failure_reason = 'STALE_CLAIM_RECOVERED'` trên `study_reminder_deliveries` (cảnh báo nếu > 5% trong 24h — hiện có 12 bản ghi lịch sử cần theo dõi xem có phát sinh mới không).
   - Đặt ngưỡng cảnh báo hạn mức Gmail SMTP hàng ngày (hoặc chuyển sang transactional email provider như Resend / AWS SES khi số học viên bật `channelEmail` vượt 150 người/ngày).
   - Khi mở rộng kênh **Telegram Study Reminder** cho học viên trong tương lai, bắt buộc sử dụng bộ helper `safeSendMessageHtml` + `escapeTelegramHtml` đã kiểm chứng và xử lý tự động hủy đăng ký khi gặp `403 Forbidden`.
