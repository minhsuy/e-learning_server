# BÁO CÁO KIỂM TOÁN TOÀN DIỆN & KẾ HOẠCH NÂNG CẤP HỆ THỐNG STREAK (`STREAK-00`)

**Ngày kiểm toán:** 01/12/2026  
**Phạm vi:** Read-Only Full-Stack Audit — Backend (`D:\e-learning-project\e-learning_server`) & Frontend (`D:\e-learning-project\e-learning`) + Đối chiếu Read-Only trên PostgreSQL `tmdemy`  
**Trạng thái:** 100% Read-Only (không chỉnh sửa mã nguồn, không ghi dữ liệu vào PostgreSQL `tmdemy`)

---

## 1. Tóm tắt Đánh giá Hiện trạng (Executive Summary & Health Score)

### Điểm Sức khỏe Tổng thể (Overall Health Score): **5.2 / 10 (Cần Nâng cấp Trọng điểm)**

| Hạng mục Kiểm toán | Điểm | Trạng thái | Nhận định Cốt lõi |
| :--- | :---: | :---: | :--- |
| **1. Database Schema & Mô hình Dữ liệu** | 5.0 / 10 | ⚠️ Thiếu hụt | Chỉ có 3 cột snapshot trên `User` (`currentStreak`, `longestStreak`, `lastActivityAt`); chưa có bảng lịch sử ngày học (`UserDailyStreakLog`) và chưa hỗ trợ Streak Freeze. |
| **2. Write Path, Triggers & Timezone Math** | 6.5 / 10 | ⚠️ Có lỗ hổng Race | Logic múi giờ `Asia/Ho_Chi_Minh` (`UTC+7`) chuẩn xác và chỉ kích hoạt ở 3 hành vi học thực tế (không bị login làm nhiễu), **nhưng** tồn tại lỗi race condition nghiêm trọng (`25P02` làm sập transaction quiz khi trùng ngày), thiếu row lock `FOR UPDATE`, và lỗi ghi lùi `lastActivityAt` khi `diffInDays < 0`. |
| **3. Read Path & Tính nhất quán API** | 3.0 / 10 | 🔴 Nghiêm trọng | Toàn bộ 4 API đọc (`GET /api/users/me/streak`, `/xp-summary`, `/leaderboard`, `/leaderboard-position`) trả thẳng `users.current_streak` thô từ DB mà không kiểm tra hết hạn. **67/69 người dùng (97.1%) trong DB `tmdemy` hiện đang hiển thị streak "ảo" đã gãy.** |
| **4. Tích hợp Study Reminder V2** | 7.0 / 10 | ⚠️ Rò rỉ hiển thị | Điều kiện kích hoạt `STREAK_AT_RISK` (`diff === 1`) chính xác và không bị streak gãy đánh lừa, **nhưng** email `INACTIVITY_NUDGE` / `DAILY_STUDY` vẫn truyền `userMeta.currentStreak` thô (đã gãy) vào badge email `🔥 Chuỗi học hiện tại: N ngày liên tiếp`, gây mâu thuẫn trực tiếp với nội dung nhắc quay lại học. |
| **5. Frontend Streak UX & Đồng bộ State** | 4.5 / 10 | 🔴 Nghiêm trọng | Lịch tuần `T2..CN` trên Home Dashboard dùng 100% `mockDashboardData.weeklyActivity`; flash số `14` giả lúc loading; không đồng bộ Header Badge sau khi hoàn thành bài/quiz/coding; không có toast chúc mừng hay cảnh báo "Sắp mất streak". |

### Bằng chứng Dữ liệu Thực tế trên PostgreSQL `tmdemy` (Read-Only `SELECT`, 01/12/2026)

```json
{
  "users": {
    "total_users": 135,
    "users_with_streak": 69,
    "studied_today": 1,
    "at_risk_yesterday": 1,
    "stale_broken_streaks": 67,
    "orphan_streak_null_activity": 0,
    "invariant_violations": 0
  },
  "xpTransactions": [
    { "type": "coding_exercise_completed", "cnt": 17 },
    { "type": "daily_streak", "cnt": 1476 },
    { "type": "lesson_completed", "cnt": 3568 },
    { "type": "quiz_completed", "cnt": 636 }
  ],
  "userCourseActivities": { "cnt": 3 }
}
```

> **Kết luận chấn động từ DB thực tế:** Trong 69 học viên đang có `users.current_streak > 0`, có tới **67 học viên (97.1%)** đã không học từ 2 ngày trở lên (`diff > 1` theo `Asia/Ho_Chi_Minh`) nhưng toàn bộ hệ thống API và UI vẫn hiển thị chuỗi streak cũ như thể họ vẫn đang duy trì chuỗi! Điểm tích cực là `invariant_violations = 0` (`longest_streak >= current_streak` luôn được bảo toàn) và có sẵn **1.476 bản ghi `xp_transactions` (`type = 'daily_streak'`)** mang `event_key = daily-streak:{userId}:{YYYY-MM-DD}` có thể dùng để backfill lịch sử ngày học an toàn mà không bịa dữ liệu.

---

## 2. Sơ đồ Luồng Dữ liệu Hiện tại & Các Điểm Gãy (Current Data Flow & Failure Points)

```mermaid
flowchart TD
    subgraph MeaningfulLearning ["Hành vi Học Thực tế (Write Triggers)"]
        L["POST /api/progress/complete\nprogress.service.ts:93"]
        Q["POST /api/submissions\nquizSubmission.service.ts:159"]
        C["POST /api/coding-exercises/:id/submit\ncodingSubmission.service.ts:496"]
    end

    L -->|"try/catch {} im lặng\nKhông cùng Tx với upsertProgress"| S["recordLearningActivityStreak()\nstreak.service.ts:132"]
    Q -->|"Truyền clientTx ngoài\n[GÃY #1] P2002 gây 25P02 abort cả Quiz Tx"| S
    C -->|"try/catch {} im lặng\nChỉ gọi khi ACCEPTED"| S

    S -->|"Không SELECT FOR UPDATE\n[GÃY #2] Lost-update khi đồng thời\n[GÃY #3] diff<0 vẫn ghi lùi lastActivityAt"| DB[("PostgreSQL: users\ncurrent_streak, longest_streak,\nlast_activity_at")]
    S -->|"eventKey: daily-streak:uid:YYYY-MM-DD"| XP[("PostgreSQL:\nxp_transactions (+20 XP)")]

    DB -->|"Đọc thô KHÔNG kiểm tra hết hạn\n[GÃY #4] 67/69 users trả streak ảo"| R1["GET /api/users/me/streak\nGET /api/users/me/xp-summary"]
    DB -->|"SQL SELECT current_streak thô\n[GÃY #4] Leaderboard hiển thị streak ảo"| R2["GET /api/leaderboard\nGET /api/users/me/leaderboard-position"]
    DB -->|"diff===1 chuẩn cho STREAK_AT_RISK\n[GÃY #5] Truyền raw currentStreak vào Email"| REM["studyReminder.service.ts\n& sendEmailTemplate.ts"]

    R1 --> FE["Frontend: useGamificationOverview()\n[GÃY #6] Local state không sync sau khi học\n[GÃY #7] Home Calendar dùng mockDashboardData\n[GÃY #8] Flash mock 14 ngày lúc loading"]
```

---

## 3. Phân tích Chi tiết Theo 6 Chiều Kiểm toán

### Chiều 1: Database Schema & Mô hình Dữ liệu (`prisma/schema.prisma`)

1. **Các trường & bảng liên quan đến Streak hiện có:**
   - **`User`** (`prisma/schema.prisma:251-255`):
     - `currentStreak Int @default(0) @map("current_streak")`
     - `longestStreak Int @default(0) @map("longest_streak")`
     - `lastActivityAt DateTime? @map("last_activity_at")`
   - **`XPTransaction`** (`prisma/schema.prisma:135`, `model XPTransaction`):
     - Enum `XPTransactionType.DAILY_STREAK @map("daily_streak")`.
     - Ràng buộc `@unique` trên `eventKey` với định dạng `daily-streak:{userId}:{YYYY-MM-DD}` (`src/services/xp.service.ts:465-466`).
   - **`UserCourseActivity`** (`prisma/schema.prisma:1528-1545`):
     - `@@unique([userId, courseId])`, `lastActivityAt`, `lastActivityType`, `lastRemindedAt` — theo dõi hoạt động học ở mức từng khóa học cho Study Reminder V2.
   - **`StudyReminderSetting`** (`prisma/schema.prisma:1556`):
     - `streakAtRiskEnabled Boolean @default(true) @map("streak_at_risk_enabled")`.

2. **Đánh giá Năng lực Phân biệt của Schema Hiện tại:**
   - **Hoạt động thụ động (login/browsing) vs. Học tập thực tế:** Hiện tại `User.lastActivityAt` **chỉ** được ghi bởi `updateUserStreakAndXp` (`src/repositories/xp.repository.ts:180-202`), không bị auth/login chạm vào. Tuy nhiên, tên cột `lastActivityAt` quá mơ hồ (dễ gây hiểu nhầm cho lập trình viên tương lai dùng làm "last seen/login" và làm hỏng toàn bộ hệ thống streak + reminder).
   - **Streak đang sống vs. Streak đã gãy (hết hạn ≥ 2 ngày):** Schema chỉ lưu snapshot tĩnh `currentStreak` tại lần học gần nhất mà không có cột lưu trạng thái hoặc ngày nghiệp vụ (`lastStreakDate`). Không có cron reset nửa đêm và cũng không có tính toán hiệu lực lúc đọc (`computeEffectiveStreak`), dẫn tới dữ liệu DB bị "đóng băng" ở giá trị cũ vô thời hạn.
   - **Lịch sử ngày học & Bảo vệ Streak (Freeze):** Hoàn toàn **không có bảng `UserDailyStreakLog`** hay các cột `streakFreezeCount` / `lastFrozenDate`. Bảng `xp_transactions` chỉ ghi nhận sự kiện cộng `+20 XP` một lần/ngày, không lưu tổng số bài/quiz/coding trong ngày, không đánh chỉ mục theo `(userId, activityDate)` để vẽ lịch 7/30 ngày, và không phân biệt được ngày học thật (`COMPLETED`) với ngày dùng lá chắn (`FROZEN`).

---

### Chiều 2: Write Path — Tính toán Streak, Triggers, Timezone & Concurrency (Backend)

1. **Kiểm tra toàn bộ điểm ghi (`Trigger Points`):**
   - Toàn bộ codebase chỉ có **1 hàm ghi duy nhất** là `updateUserStreakAndXp()` (`src/repositories/xp.repository.ts:180`) được gọi duy nhất từ `recordLearningActivityStreak()` (`src/services/streak.service.ts:132`).
   - **Xác nhận an toàn với hành vi thụ động:** Đã audit toàn bộ `src/services/user.service.ts`, `src/repositories/user.repository.ts`, `src/controller/user.controller.ts` — các luồng `login`, `googleLogin`, `getMe`, `refreshToken`, và duyệt danh sách khóa học **KHÔNG** chạm vào `currentStreak`, `longestStreak`, hay `lastActivityAt`.
   - **3 điểm kích hoạt học tập thực tế:**
     1. **Hoàn thành bài học** — `src/services/progress.service.ts:90-97` (`markLessonCompleteService`): Chỉ gọi khi `!wasAlreadyCompleted`. Bọc trong `try { ... } catch {}` im lặng (không log lỗi), chạy **ngoài** transaction với `upsertProgress` và **không** trả về `streak` trong `ServiceResponse.data` (chỉ trả `{ progress: percent }`).
     2. **Nộp bài Quiz** — `src/services/quizSubmission.service.ts:157-167` (`submitQuizService`): Gọi **bên trong** `prisma.$transaction` cùng `createSubmissionWithAnswers`, `awardQuizCompletionXP`, và `recordCourseLearningActivityService`. **Không** trả `streak` trong response.
     3. **Nộp bài Coding Exercise (ACCEPTED)** — `src/services/codingSubmission.service.ts:494-514`: Chỉ gọi khi bài đạt `ACCEPTED`, chạy ngoài transaction completion, bọc `try/catch {}` im lặng, **có** trả `streak: streakInfo` về cho Frontend.

2. **Kiểm tra Toán học Múi giờ & Ranh giới Ngày (`Asia/Ho_Chi_Minh` `UTC+7`):**
   - `getHoChiMinhDateString(date)` (`src/services/streak.service.ts:30-32`) dùng `new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(date)` -> sinh chuỗi chuẩn `YYYY-MM-DD` theo giờ Việt Nam (`UTC+7`).
   - `getDayDifference(fromYmd, toYmd)` (`src/services/streak.service.ts:38-45`) tách `y, m, d` và tính `Math.round((Date.UTC(y2, m2-1, d2) - Date.UTC(y1, m1-1, d1)) / 86_400_000)`.
   - **Kết luận Timezone:** Toán học chuyển đổi ranh giới `00:00` giờ Việt Nam là **chính xác**, không bị lỗi lệch `07:00 AM` do server UTC hay lỗi 24 giờ trượt (học `23:55` hôm trước và `00:05` hôm sau tính đúng `diffInDays = 1`; học `00:05` và `23:55` cùng ngày tính đúng `diffInDays = 0`).

3. **Lỗ hổng Concurrency, Idempotency & Edge Cases trên Write Path:**
   - **Lỗi #1 (`CRITICAL`) — Transaction Abort `25P02` khi truyền `tx` ngoài (`streak.service.ts:232-242`):**
     - Khi `submitQuizService` gọi `recordLearningActivityStreak({ userId }, clientTx)` trong một PostgreSQL transaction và xảy ra đụng độ đồng thời `P2002` trên `xp_transactions.event_key` (ví dụ học viên bấm hoàn thành bài học và nộp quiz cùng lúc trong hoạt động đầu ngày), block `catch` ở dòng 235 gọi lại `executeAtomicStreak(tx, true)` trên **chính `tx` đã bị PostgreSQL đánh dấu `aborted`**. Không có `SAVEPOINT`, PostgreSQL sẽ ném lỗi `25P02: current transaction is aborted` và **rollback toàn bộ bài nộp Quiz của học viên**!
   - **Lỗi #2 (`CRITICAL`) — Lost Update & Double-Increment không có Row Lock (`streak.service.ts:159-215`):**
     - `getUserStreakInfo(userId, clientTx)` chạy `findUnique` thông thường (mức cô lập `READ COMMITTED`, không có `SELECT ... FOR UPDATE`). Hai request chạy đồng thời vào đầu ngày mới có thể cùng đọc trạng thái `lastActivityAt = hôm qua, currentStreak = 5`. Dù `XPTransaction.eventKey` chặn việc cộng 2 lần `+20 XP` nhờ unique index, nếu `P2002` retry rơi vào đúng khe hở hoặc trong trường hợp `skipDailyXpAttempt` chạy, hàm vẫn ghi đè `users` mà không khóa dòng. Hơn nữa, nếu một nhánh bị lỗi `P2002` trước khi nhánh kia commit xong `updateUserStreakAndXp`, nhánh retry ở dòng 252 vẫn có thể đọc snapshot cũ hoặc ghi đè lẫn nhau.
   - **Lỗi #3 (`HIGH`) — `diffInDays < 0` làm lùi `User.lastActivityAt` (`streak.service.ts:109-114, 211`):**
     - Khi nhận `activityDate` cũ hơn `user.lastActivityAt` (do sự kiện đến trễ / backfill / clock skew), `calculateStreakTransition` giữ nguyên `currentStreak` và trả `isFirstActivityToday: false`, **nhưng** dòng 211 vẫn ghi đè vô điều kiện `lastActivityAt: activityDate` vào DB — kéo lùi mốc hoạt động mới nhất về quá khứ và làm sai lệch ngày kế tiếp!
   - **Lỗi #4 (`MEDIUM`) — Không đồng bộ nguyên tử giữa `User.lastActivityAt` và `UserCourseActivity.lastActivityAt`:**
     - Trong `progress.service.ts` và `codingSubmission.service.ts`, hai hàm `recordCourseLearningActivityService` và `recordLearningActivityStreak` chạy ở hai `try/catch` tách biệt; nếu một trong hai lỗi, dữ liệu hoạt động cấp khóa học và cấp tài khoản sẽ vênh nhau.

---

### Chiều 3: Read Path — Lỗi Stale `currentStreak` & Tính nhất quán API

Toàn bộ các endpoint trả dữ liệu streak đã được rà soát từng dòng:

| Endpoint | File & Dòng | Cách lấy `currentStreak` | Dính lỗi Stale Streak? | `Cache-Control: private, no-store` |
| :--- | :--- | :--- | :---: | :---: |
| `GET /api/users/me/streak` | `src/services/streak.service.ts:277` | Trả thẳng `user.currentStreak \|\| 0` | 🔴 **CÓ** | ❌ Thiếu |
| `GET /api/users/me/xp-summary` | `src/services/xp.service.ts:619` | Trả thẳng `user.currentStreak \|\| 0` | 🔴 **CÓ** | ❌ Thiếu |
| `GET /api/leaderboard` | `src/repositories/leaderboard.repository.ts:50` | SQL `current_streak AS "currentStreak"` | 🔴 **CÓ** | ❌ Thiếu (Public) |
| `GET /api/users/me/leaderboard-position` | `src/repositories/leaderboard.repository.ts:84` | SQL `current_streak AS "currentStreak"` | 🔴 **CÓ** | ❌ Thiếu |
| `GET /api/users/me` | `src/repositories/user.repository.ts` | Không trả các trường streak | N/A | N/A |

- **Hệ quả thực tế:** Nếu học viên đạt chuỗi `7 ngày` cách đây 5 ngày rồi nghỉ học, **cả 4 API trên đều vẫn trả về `currentStreak: 7`** thay vì `0`. Số liệu trên `tmdemy` chứng minh **67/69 người dùng có streak > 0 hiện đang nhận dữ liệu sai sự thật**.
- **Tính toàn vẹn `longestStreak`:** Công thức `Math.max(longestStreak || 0, newCurrent)` đã được áp dụng nhất quán ở mọi nhánh tăng/reset streak (trừ nhánh `diffInDays < 0`), và kiểm tra DB xác nhận `0` bản ghi vi phạm `current_streak > longest_streak`.
- **Dư thừa cuộc gọi Read:** `GET /api/users/me/xp-summary` đã trả `currentStreak`, `longestStreak`, `lastActivityAt`, nhưng Frontend `useGamificationOverview()` vẫn gọi song song cả `getXpSummary()` lẫn `getStreak()` cho 3 trường trùng hệt nhau (chỉ khác đúng field `timezone`).

---

### Chiều 4: Tích hợp với Study Reminder V2 (`src/services/studyReminder.service.ts`)

1. **Điểm hoạt động đúng:**
   - Logic đánh giá `STREAK_AT_RISK` tại `src/services/studyReminder.service.ts:234-241`:
     ```ts
     const isStreakAtRisk =
       setting.streakAtRiskEnabled &&
       userMeta.currentStreak > 0 &&
       userMeta.lastActivityAt !== null &&
       getDayDifference(getHoChiMinhDateString(userMeta.lastActivityAt), todayYmd) === 1
     ```
   - Vì kiểm tra chặt `diff === 1` theo `Asia/Ho_Chi_Minh`:
     - Học viên có streak gãy (`diff > 1`) **không** bị gửi nhầm cảnh báo `STREAK_AT_RISK`.
     - Học viên đã học hôm nay (`diff === 0`) **không** bị gửi `STREAK_AT_RISK`.
     - Vì login/browsing **không** cập nhật `User.lastActivityAt`, việc học viên đăng nhập hôm nay nhưng chưa học bài **không** làm vô hiệu hóa `STREAK_AT_RISK`.

2. **Lỗi logic rò rỉ dữ liệu phát hiện được (`HIGH`):**
   - Tại `src/services/studyReminder.service.ts:671, 681, 1058, 1068`, hệ thống truyền thẳng `dueSetting.user.currentStreak` / `userMeta.currentStreak` thô từ DB vào `SharedReminderPayload.currentStreak`, sau đó đưa vào:
     - `studyReminderEmail` (`src/styles/sendEmailTemplate.ts:243-246`):
       ```ts
       if (typeof params.currentStreak === 'number' && params.currentStreak > 0) {
         contextRows.push(`<p ...>🔥 <strong>Chuỗi học hiện tại:</strong> ${params.currentStreak} ngày liên tiếp</p>`)
       }
       ```
     - `Notification.metadata.currentStreak` (`studyReminder.service.ts:512`).
   - **Tình huống lỗi:** Học viên đạt streak `10 ngày`, sau đó nghỉ học **4 ngày**. Khi hệ thống gửi email `INACTIVITY_NUDGE` với tiêu đề *"Đã 4 ngày bạn chưa học khóa X"*, ngay bên dưới thẻ ngữ cảnh email lại in: **`🔥 Chuỗi học hiện tại: 10 ngày liên tiếp`**! Đây là lỗi mâu thuẫn ngữ nghĩa trực diện do thiếu hàm chuẩn hóa `computeEffectiveStreak` dùng chung giữa `streak.service.ts` và `studyReminder.service.ts`.

---

### Chiều 5: Frontend Streak Display & UX (`D:\e-learning-project\e-learning` — Read-Only)

Đã kiểm tra toàn bộ các tệp liên quan trong `D:\e-learning-project\e-learning\src`:
- `src/hooks/use-gamification.ts`
- `src/components/layout/dashboard-header.tsx`
- `src/app/page.tsx`
- `src/app/leaderboard/page.tsx`
- `src/app/learn/[slug]/page.tsx`
- `src/app/profile/page.tsx`
- `src/types/gamification.ts`

**Các lỗi UI/UX & đồng bộ hóa phát hiện:**

1. **Lịch "Chuỗi chuyên cần" (`T2..CN`) trên Home Dashboard 100% là dữ liệu giả (`src/app/page.tsx:526-569`):**
   - Khối lịch tuần render trực tiếp từ `mockDashboardData.weeklyActivity.map(...)` (dòng 548) với `'T7'` bị hardcode tô tím (`day.day === 'T7'`, dòng 552) kể cả khi người dùng đã đăng nhập — hoàn toàn không phản ánh ngày học thực tế!
2. **Flash số `14` giả (mock) khi đang tải trang Home (`src/app/page.tsx:485`):**
   - Biểu thức `{user && streak !== null ? streak.currentStreak : mockDashboardData.streakDays}` khiến người dùng đã đăng nhập trong lúc chờ API `getStreak()` trả về (`streak === null`) bị hiển thị nhấp nháy con số giả **`14`** (`mockDashboardData.streakDays = 14`), sau đó giật về `0` hoặc `1`.
3. **Hiển thị Streak ảo & thông điệp sai ngữ cảnh trên Header / Home / Leaderboard:**
   - `dashboard-header.tsx:138`, `page.tsx:167`, `leaderboard/page.tsx:299,349,388,436,616` hiển thị thẳng `streak?.currentStreak`. Khi học viên đã đứt chuỗi 5 ngày trước (Backend trả `7`), Home Banner hiện: *"Chuỗi học hiện tại: 7 ngày • Vào học để giữ chuỗi!"* — sai hoàn toàn vì chuỗi đã gãy.
   - Kể cả khi `currentStreak === 0`, banner dòng 167 vẫn hiện *"Chuỗi học hiện tại: 0 ngày • Vào học để giữ chuỗi!"* thay vì *"Bắt đầu chuỗi ngày học đầu tiên của bạn hôm nay!"*.
4. **Không cập nhật Realtime & Không có phản hồi cảm xúc sau khi hoàn thành bài học/quiz/coding:**
   - `useGamificationOverview()` (`src/hooks/use-gamification.ts:127`) giữ `useState` cục bộ ở từng component (`DashboardHeader` gọi 3 API, `HomePage` lại gọi lại 3 API y hệt nhau — nhân đôi request mạng!).
   - Trong toàn bộ `src/app/learn/[slug]/page.tsx` và các component làm quiz/coding, **không hề gọi refresh gamification hay hiển thị toast/modal chúc mừng tăng streak (`+1 ngày Streak! +20 XP`)**. Badge trên Header bị đứng yên ở số cũ cho tới khi người dùng F5 tải lại toàn trang.
5. **Thiếu trạng thái "Streak At Risk" (Sắp mất chuỗi hôm nay):**
   - `use-gamification.ts:188` chỉ tính `hasStudiedToday` (`boolean`), không phân biệt giữa người dùng **có chuỗi đang gặp nguy hiểm** (`lastActivityAt === hôm qua && effectiveStreak > 0`) với người dùng **chưa có chuỗi / đã đứt chuỗi**. Do đó không có badge cảnh báo khẩn hoặc đồng hồ đếm ngược đến `23:59` giờ Việt Nam.
6. **Lệch kiểu dữ liệu & Thiếu hiển thị trên Profile:**
   - `src/types/gamification.ts:72` khai báo `XPTransactionType = 'LESSON_COMPLETED' | 'QUIZ_COMPLETED' | 'DAILY_STREAK'`, thiếu `'CODING_EXERCISE_COMPLETED'` mà Backend đã sinh ra (`17` giao dịch trong DB).
   - `src/app/profile/page.tsx` không hiển thị thống kê Streak / Kỷ lục dài nhất (`longestStreak`).

---

## 4. Bảng Tổng hợp Lỗi & Rủi ro Kỹ thuật (`CRITICAL` / `HIGH` / `MEDIUM`)

| Mã | Mức độ | Tệp & Vị trí | Mô tả Lỗi Hiện tại | Kịch bản Tái hiện (Reproduction) |
| :---: | :---: | :--- | :--- | :--- |
| **STK-01** | **CRITICAL** | `src/services/streak.service.ts:277`<br>`src/services/xp.service.ts:619`<br>`src/repositories/leaderboard.repository.ts:50,84` | **Stale `currentStreak` trên toàn bộ Read APIs:** Trả trực tiếp cột `users.current_streak` mà không xét hết hạn theo `lastActivityAt` (`Asia/Ho_Chi_Minh`). | Học viên học 7 ngày liên tiếp đến ngày 20/11, nghỉ đến 01/12 -> gọi `GET /api/users/me/streak` và `GET /api/leaderboard` vẫn trả `currentStreak: 7` thay vì `0`. (**Đang xảy ra ở 67/69 user trên `tmdemy`.**) |
| **STK-02** | **CRITICAL** | `src/services/streak.service.ts:154-256` | **Concurrency Race & PostgreSQL `25P02` Transaction Abort:** Thiếu `SELECT ... FOR UPDATE`; khi `submitQuizService` truyền `clientTx` và đụng `P2002` trên `xp_transactions.event_key`, catch retry trên cùng `tx` không có `SAVEPOINT` làm vỡ luôn transaction nộp bài Quiz. | Học viên mở 2 tab trong hoạt động đầu ngày: bấm hoàn thành bài học và nộp bài quiz cùng lúc -> `daily-streak:{uid}:{today}` đụng `P2002` -> nhánh `submitQuizService` rơi vào `25P02` và thất bại nộp bài. |
| **STK-03** | **CRITICAL** | `D:\e-learning-project\e-learning\src\app\page.tsx:548-568` | **Hardcoded Mock Weekly Streak Calendar:** Lịch chuyên cần `T2..CN` trên Home Dashboard dùng `mockDashboardData.weeklyActivity` tĩnh và hardcode `T7`, hoàn toàn giả mạo. | Đăng nhập bất kỳ tài khoản mới (0 ngày học) -> Home Dashboard vẫn hiện 6/7 ngày tuần đã tick xanh hoàn thành! |
| **STK-04** | **HIGH** | `src/services/studyReminder.service.ts:671,681,1058,1068`<br>`src/styles/sendEmailTemplate.ts:243-246` | **Rò rỉ Streak đã gãy vào Email & Metadata nhắc học:** Email `INACTIVITY_NUDGE` ("Đã 4 ngày bạn chưa học") vẫn in badge `🔥 Chuỗi học hiện tại: N ngày liên tiếp` vì dùng raw `userMeta.currentStreak`. | User có `currentStreak = 5`, `lastActivityAt = 4 ngày trước` -> nhận email `INACTIVITY_NUDGE` vừa báo nghỉ 4 ngày vừa khoe đang có streak 5 ngày. |
| **STK-05** | **HIGH** | `src/services/streak.service.ts:109-114,211` | **Ghi lùi `User.lastActivityAt` khi `diffInDays < 0`:** Nhánh sự kiện trễ giữ nguyên số streak nhưng dòng 211 vẫn ghi đè `lastActivityAt: activityDate` về quá khứ. | Gọi `recordLearningActivityStreak({ userId, activityDate: 3_days_ago })` khi user đã học hôm nay -> `lastActivityAt` bị kéo lùi về 3 ngày trước, làm ngày mai tính nhầm là gãy streak. |
| **STK-06** | **HIGH** | `D:\e-learning-project\e-learning\src\app\page.tsx:485` | **Flash số Streak giả (`14`) khi đang loading:** Render `mockDashboardData.streakDays` (`14`) khi `user` đã có nhưng `streak === null` (đang fetch). | User mới (`streak = 0`) tải trang `/` với mạng chậm -> thấy số `14` xuất hiện rồi nhảy xuống `0`. |
| **STK-07** | **HIGH** | `D:\e-learning-project\e-learning\src\hooks\use-gamification.ts`<br>`src/app/learn/[slug]/page.tsx` | **Mất đồng bộ State & Thiếu phản hồi sau hành động học:** Hoàn thành bài học/quiz/coding không cập nhật Header Badge và không hiển thị toast chúc mừng tăng streak; gọi trùng 3 API trên cả Header lẫn HomePage. | Vào `/learn/[slug]` hoàn thành bài học đầu tiên trong ngày -> Header vẫn hiện `0 ngày Streak` và không có bất kỳ thông báo chúc mừng nào cho tới khi reload trang. |
| **STK-08** | **MEDIUM** | `src/services/progress.service.ts:89-97`<br>`src/services/quizSubmission.service.ts:206-214` | **Nuốt lỗi im lặng (`catch {}`) & Thiếu `streak` payload trả về:** Không log lỗi khi streak update thất bại; Lesson & Quiz API không trả kèm `streak` / `isFirstActivityToday` / `dailyXpAwarded` như Coding API. | Hoàn thành bài học đầu ngày -> Frontend nhận `{ progress: 25 }`, không biết streak vừa tăng hay được `+20 XP` để bật hiệu ứng ăn mừng. |
| **STK-09** | **MEDIUM** | `src/controller/gamification.controller.ts:13-33` | **Thiếu `Cache-Control: private, no-store` trên các personal read APIs** (`/me/streak`, `/me/xp-summary`, `/me/xp-history`). | Proxy/browser cache có thể giữ response streak cũ ngay sau khi người dùng vừa học xong. |
| **STK-10** | **MEDIUM** | `D:\e-learning-project\e-learning\src\types\gamification.ts:72`<br>`src/app/profile/page.tsx` | **Thiếu `CODING_EXERCISE_COMPLETED` trong union type Frontend; thiếu trạng thái `AT_RISK` và thiếu thẻ Streak trên trang Profile.** | Xem lịch sử XP có giao dịch coding -> type không khớp; user có streak sắp đứt lúc 21h chỉ thấy trạng thái chung "Hôm nay chưa học". |

---

## 5. Đề xuất Kiến trúc Nâng cấp Streak V2 Toàn diện

Mục tiêu của **Streak V2** là biến Streak từ một bộ đếm tĩnh dễ lỗi thành **động cơ giữ chân học viên chính xác tuyệt đối, nhất quán xuyên suốt Backend – Study Reminder V2 – Frontend**, không cần cron job nửa đêm để reset dữ liệu, và nâng cấp trải nghiệm động lực học tập rõ rệt.

### 5.1. Nâng cấp Cơ sở dữ liệu (Additive, Zero Breaking Changes)

1. **Thêm bảng `UserDailyStreakLog` (`user_daily_streak_logs`):**
   ```prisma
   enum StreakDayStatus {
     COMPLETED @map("completed")
     FROZEN    @map("frozen")

     @@map("streak_day_statuses")
   }

   model UserDailyStreakLog {
     id              String          @id @default(uuid()) @db.Uuid
     userId          String          @map("user_id") @db.Uuid
     activityDate    String          @map("activity_date") @db.VarChar(10) // YYYY-MM-DD (Asia/Ho_Chi_Minh)
     status          StreakDayStatus @default(COMPLETED)
     streakDayNumber Int             @default(1) @map("streak_day_number")
     activityCount   Int             @default(1) @map("activity_count")
     lessonCount     Int             @default(0) @map("lesson_count")
     quizCount       Int             @default(0) @map("quiz_count")
     codingCount     Int             @default(0) @map("coding_count")
     xpAwarded       Int             @default(0) @map("xp_awarded")
     firstActivityAt DateTime        @default(now()) @map("first_activity_at")
     lastActivityAt  DateTime        @default(now()) @map("last_activity_at")
     createdAt       DateTime        @default(now()) @map("created_at")
     updatedAt       DateTime        @updatedAt @map("updated_at")

     user User @relation(fields: [userId], references: [id], onDelete: Cascade)

     @@unique([userId, activityDate])
     @@index([userId, activityDate])
     @@map("user_daily_streak_logs")
   }
   ```
2. **Mở rộng tùy chọn trên `User` (cho Streak Freeze — Phase 2):**
   - `streakFreezeCount Int @default(1) @map("streak_freeze_count")` (tặng sẵn 1 lá chắn cho mỗi học viên; thưởng thêm 1 lá chắn mỗi khi đạt mốc `7 ngày` liên tiếp, tối đa `2`).
   - `lastStreakDate String? @map("last_streak_date") @db.VarChar(10)` (tùy chọn chuẩn hóa nhanh cho SQL Leaderboard).
3. **Chiến lược Backfill An toàn (Không bịa dữ liệu):**
   - Tạo script migration/backfill một lần đọc từ `1.476` bản ghi `xp_transactions` (`type = 'daily_streak'`), tách `YYYY-MM-DD` từ `event_key` (`daily-streak:{userId}:{YYYY-MM-DD}`) để nạp `UserDailyStreakLog` lịch sử cho các ngày đã được hệ thống ghi nhận thực tế trước đây.

### 5.2. Kiến trúc Backend Streak V2 Engine (`src/services/streak.service.ts`)

1. **Hàm thuần tính toán Effective Streak lúc đọc (`computeEffectiveStreakState`):**
   - **Không cần cron job nửa đêm.** Mọi luồng đọc (API Streak, XP Summary, Leaderboard, Study Reminder V2) đều đi qua duy nhất một hàm chuẩn:
     ```ts
     export type StreakHealthStatus = 'ACTIVE_TODAY' | 'AT_RISK' | 'BROKEN' | 'NEW'

     export function computeEffectiveStreakState(params: {
       storedCurrentStreak: number
       longestStreak: number
       lastActivityAt: Date | null
       referenceDate?: Date
     }): EffectiveStreakState
     ```
   - **Quy tắc tính toán (`Asia/Ho_Chi_Minh`):**
     - `lastActivityAt === null` -> `effectiveCurrentStreak = 0`, `status = 'NEW'`, `hasStudiedToday = false`, `isAtRisk = false`.
     - `diff === 0` (đã học hôm nay) -> `effectiveCurrentStreak = storedCurrentStreak`, `status = 'ACTIVE_TODAY'`, `hasStudiedToday = true`, `isAtRisk = false`.
     - `diff === 1` (học hôm qua, hôm nay chưa học) -> `effectiveCurrentStreak = storedCurrentStreak`, `status = 'AT_RISK'`, `hasStudiedToday = false`, `isAtRisk = storedCurrentStreak > 0`, trả kèm `expiresAt` (`23:59:59.999+07:00` hôm nay).
     - `diff > 1` (nghỉ ≥ 2 ngày) -> `effectiveCurrentStreak = 0`, `status = 'BROKEN'`, `hasStudiedToday = false`, `isAtRisk = false` (vẫn bảo toàn `longestStreak = Math.max(longestStreak, storedCurrentStreak)`).
   - **Cho SQL Leaderboard (`leaderboard.repository.ts`):**
     - Thay `current_streak AS "currentStreak"` bằng biểu thức SQL nhất quán múi giờ:
       ```sql
       CASE
         WHEN last_activity_at IS NOT NULL
          AND (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
            - (last_activity_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date <= 1
         THEN current_streak
         ELSE 0
       END AS "currentStreak"
       ```
     - Chỉ 6 dòng SQL loại bỏ ngay 100% tình trạng 67 học viên hiển thị streak ảo trên Bảng xếp hạng mà không tốn thêm query phụ!

2. **Sửa triệt để Concurrency & Transaction Safety trên Write Path:**
   - Trong `recordLearningActivityStreak`:
     - Khóa hàng `User` ngay đầu transaction bằng `SELECT id, current_streak, longest_streak, last_activity_at, xp_total FROM users WHERE id = $1::uuid FOR UPDATE` -> tuần tự hóa tuyệt đối mọi request đồng thời của cùng một học viên, triệt tiêu hoàn toàn lost-update và `P2002` race!
     - Nếu nhận `tx` từ bên ngoài (như `submitQuizService`), dùng `INSERT ... ON CONFLICT (event_key) DO NOTHING` (hoặc `createMany({ skipDuplicates: true })`) thay vì `try/catch P2002` để **không bao giờ** kích hoạt lỗi `25P02` làm sập transaction cha!
     - **Chặn ghi lùi timestamp (`Monotonic Guard`):** Khi `diffInDays < 0`, giữ nguyên `user.lastActivityAt`, tuyệt đối không ghi đè mốc thời gian cũ hơn.
     - Upsert đồng thời `UserDailyStreakLog` (tăng `activityCount`, `lessonCount`/`quizCount`/`codingCount`, lưu `streakDayNumber`, `lastActivityAt`).
   - **Tích hợp sạch với Study Reminder V2:**
     - Tạo helper điều phối `recordMeaningfulLearningActivity({ userId, courseId, activityType }, tx)` cập nhật nhất quán cả `UserCourseActivity` lẫn `recordLearningActivityStreak` + `UserDailyStreakLog` ở cả 3 nguồn (`progress.service.ts`, `quizSubmission.service.ts`, `codingSubmission.service.ts`).
     - Trong `studyReminder.service.ts`, dùng `computeEffectiveStreakState(userMeta).effectiveCurrentStreak` cho `SharedReminderPayload.currentStreak` -> triệt tiêu hoàn toàn lỗi **STK-04** (email nhắc quay lại sau 4 ngày nghỉ sẽ không bao giờ in `🔥 Chuỗi học hiện tại: N ngày`).
   - **Cải tiến Response & HTTP Headers:**
     - Thêm `Cache-Control: private, no-store` cho toàn bộ endpoint cá nhân trong `gamification.controller.ts`.
     - Bổ sung field mở rộng (tương thích ngược 100% API Contract) vào `GET /api/users/me/streak`: `status` (`ACTIVE_TODAY | AT_RISK | BROKEN | NEW`), `hasStudiedToday`, `isAtRisk`, `expiresAt`, `longestStreak`, `weeklyActivity` (7 ngày thực tế `T2..CN` tuần hiện tại theo `Asia/Ho_Chi_Minh`), `milestones` (`nextMilestone`, `daysToNextMilestone`), `streakFreezeCount`.
     - Trả thêm `streak` (additive, không phá contract cũ) từ `markLessonCompleteService` và `submitQuizService` giống hệt `codingSubmission.service.ts`.
     - Thêm endpoint tùy chọn `GET /api/users/me/streak/calendar?days=30` phục vụ biểu đồ chuyên cần 30 ngày trên trang Profile/Stats.

### 5.3. Nâng cấp Trải nghiệm Frontend UX (`D:\e-learning-project\e-learning`)

1. **Hợp nhất `GamificationContext` (`src/contexts/gamification-context.tsx`):**
   - Chuyển `useGamificationOverview()` đọc từ 1 Context chung duy nhất (tránh gọi trùng 6 API giữa `DashboardHeader` và `HomePage`).
   - Cung cấp hàm `applyStreakUpdate(streakPayload)` / `refreshGamification()` để `learn/[slug]/page.tsx`, quiz runner, và coding runner cập nhật **tức thì** Header Badge ngay khi học viên hoàn thành bài mà không cần reload trang.
2. **Thay thế hoàn toàn Mock Data trên Home Dashboard (`src/app/page.tsx`):**
   - Lịch tuần `T2..CN` hiển thị dữ liệu thật từ `streak.weeklyActivity`: phân biệt rõ ngày đã học (tím/xanh + số hoạt động trong tooltip), ngày dùng Freeze (xanh băng ❄️), hôm nay chưa học (viền cam nhấp nháy), ngày đã bỏ lỡ (xám mờ), ngày tương lai (chưa đến).
   - Loại bỏ flash số `14` giả (`mockDashboardData.streakDays`): khi `isAuthenticated && isLoading`, hiển thị skeleton loader thay vì số mock!
3. **3 Trạng thái Trực quan + Cảnh báo "Sắp mất chuỗi" (`AT_RISK`):**
   - `ACTIVE_TODAY`: Ngọn lửa vàng cam rực rỡ (`🔥 5 ngày • Đã giữ chuỗi hôm nay ✓`).
   - `AT_RISK`: Badge cam viền cảnh báo + tooltip/banner nhỏ trên Home: *"⚠️ Chuỗi 5 ngày của bạn sẽ hết hạn lúc 23:59 hôm nay — hoàn thành 1 bài học để bảo vệ!"* (kèm nút CTA dẫn thẳng tới khóa học mục tiêu từ Study Reminder V2).
   - `NEW` / `BROKEN`: Thông điệp khích lệ tích cực (*"Bắt đầu chuỗi học mới ngay hôm nay!"* / *"Kỷ lục của bạn là 12 ngày — cùng chinh phục lại nhé!"*) thay vì câu cũ *"Chuỗi học hiện tại: 0 ngày • Vào học để giữ chuỗi!"*.
4. **Hiệu ứng Ăn mừng & Mốc Thành tích (Celebration Toast / Milestone Modal):**
   - Khi hoàn thành bài học/quiz/coding và API trả về `streak.isFirstActivityToday === true`:
     - Ngày thường -> Hiển thị Toast chúc mừng nổi bật: **`🔥 Chuỗi học tăng lên X ngày! (+20 XP Chuyên cần)`**.
     - Đạt cột mốc (`3`, `7`, `14`, `30`, `60`, `100` ngày) -> Hiển thị Celebration Modal ngắn gọn kèm huy hiệu cột mốc và phần thưởng Streak Freeze (nếu kích hoạt Phase 2).
5. **Bổ sung Streak Card trên Profile & Sửa Type:**
   - Thêm `'CODING_EXERCISE_COMPLETED'` vào `XPTransactionType` trong `src/types/gamification.ts`.
   - Hiển thị thẻ thống kê `currentStreak`, `longestStreak`, và biểu đồ 30 ngày học thật trên `src/app/profile/page.tsx`.

### 5.4. Lộ trình Triển khai Đề xuất (3 Phase An toàn)

| Giai đoạn | Phạm vi | Rủi ro | Giá trị Mang lại Ngay |
| :--- | :--- | :---: | :--- |
| **Phase 1 — Core Accuracy & Reliability (Backend)** | Thêm `computeEffectiveStreakState`, sửa 4 Read APIs (gồm SQL Leaderboard), khóa `FOR UPDATE` + `createMany(skipDuplicates)` chống `25P02`/race, chặn ghi lùi `lastActivityAt`, sửa lỗi rò rỉ `currentStreak` trong `studyReminder.service.ts`, thêm `Cache-Control: private, no-store`, trả `streak` từ Lesson/Quiz APIs + test suite cô lập. | Thấp | Xử lý 100% lỗi `CRITICAL` & `HIGH` trên Backend (`STK-01`, `STK-02`, `STK-04`, `STK-05`, `STK-08`, `STK-09`). |
| **Phase 2 — Daily Log & Real Calendar (DB + Backend)** | Migration additive tạo `user_daily_streak_logs`, backfill an toàn từ `1.476` dòng `xp_transactions (daily_streak)`, ghi log theo ngày trong `recordLearningActivityStreak`, trả `weeklyActivity` (`T2..CN`) trong `GET /api/users/me/streak` và thêm `GET /api/users/me/streak/calendar`. | Thấp | Có lịch sử ngày học thực tế 100%, chuẩn bị nền tảng cho Streak Freeze & Milestone. |
| **Phase 3 — Frontend UX & Streak Freeze** | `GamificationContext` đồng bộ realtime, thay mock calendar `T2..CN` & xóa flash số `14`, UI 3 trạng thái (`ACTIVE_TODAY` / `AT_RISK` / `NEW|BROKEN`), Toast/Modal ăn mừng tăng streak, Profile 30-day calendar, và cơ chế Streak Freeze tự bảo vệ khi nghỉ 1 ngày. | Trung bình | Xử lý triệt để `STK-03`, `STK-06`, `STK-07`, `STK-10` và nâng mạnh tỷ lệ giữ chân học viên. |
