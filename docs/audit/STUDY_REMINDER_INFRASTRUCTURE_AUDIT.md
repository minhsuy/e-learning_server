# TMdemy — Study Reminders Infrastructure Audit Report (`REM-00`)

**Document ID:** `REM-00-INFRA-AUDIT`  
**Audit Mode:** 100% Read-Only (zero code/schema/database mutations)  
**Primary Workspace:** `D:\e-learning-project\e-learning_server` (Express 5.1.0, Prisma 6.4.1, PostgreSQL 16.11, TypeScript 5.8.3 strict)  
**Cross-Checked Frontend:** `D:\e-learning-project\e-learning` (Next.js App Router — read-only)  
**Audit Date:** 2026-11-27  

---

## 1. Executive Summary & Readiness Assessment

TMdemy already possesses **~75% of the underlying infrastructure** required to deliver a production-grade, multi-channel **Study Reminders** system (In-App + Socket.IO, Email, and optional Telegram) integrated with `LearningPath` (`REC-12`) and daily streaks.

### What Already Exists vs. What Must Be Built

| Capability | Current Status | Reusable Assets Found | Gap for `REM-01` / `REM-02` |
| :--- | :---: | :--- | :--- |
| **Activity & Streak Signals** | **READY** | `User.lastActivityAt`, `User.currentStreak`, `User.longestStreak`; `Progress` (`completed`, `updatedAt`); `Enrollment` (`progress`, `status`, `updatedAt`); `streak.service.ts` (`getHoChiMinhDateString`, `getDayDifference`) | Combine `lastActivityAt` with `Progress`/`Enrollment` fallback; add batched learner inactivity query. |
| **Learning Path Context (`REC-12`)** | **READY** | `LearningPath`, `LearningPathItem`, `getActiveLearningPathService()` computing `UP_NEXT`, `IN_PROGRESS`, `remainingEstimatedHours` | Add lightweight batch query for active paths / next steps during scheduler sweeps to avoid N+1 per user. |
| **In-App Notifications + Realtime** | **READY** | `Notification` table (`metadata: Json?`), `pushNotificationService()`, `GET /api/notifications`, `PATCH /api/notifications/read/:id`, Socket.IO room `io.to(receiverId).emit('new_notification', ...)` | Optionally add `STUDY_REMINDER` to `ENotificationType` enum (or use `SYSTEM` + `metadata`) and teach frontend `getNotificationTargetUrl` to route reminder clicks to `/roadmap` or `/learn/[slug]`. |
| **Timezone & Scheduling Engine** | **READY** | `analyticsDateRange.ts` (`Asia/Ho_Chi_Minh` UTC+7 helpers, `calculateNextRunAt`, `calculateSubsequentRunAt`); lifecycle worker pattern (`telegramReportScheduler.ts`, `commissionReleaseWorker.service.ts`); `node-cron` 4.2.1 | Add dedicated `StudyReminderPreference` & `StudyReminderDelivery` tables (atomic claim/dedup per `(userId, reminderType, periodKey)`) and a lifecycle-managed `studyReminderWorker` hooked into `src/index.ts`. |
| **Email Delivery (SMTP)** | **PARTIAL** | `src/utils/nodeMailer.ts` (`sendEmail`), `src/styles/sendEmailTemplate.ts` (HTML card templates), Gmail SMTP (`EMAIL_NAME`, `EMAIL_APP_PASSWORD`) | `sendEmail()` currently throws on failure and has no rate-limiting/retry. Must wrap in fail-open dispatcher with per-user isolation, HTML escaping, and bounded batch concurrency. |
| **Telegram Delivery (`TG-01`–`TG-05`)** | **ROLE-RESTRICTED** | `TelegramAccount` (`userId @unique`), `TelegramLinkToken`, `getTelegramBotInstance()`, grammY `InlineKeyboard().url(...)`, `telegramPayoutNotification.service.ts` | **Blocker for Student Telegram:** `telegramTeacher.service.ts` strictly restricts linking to `TEACHER` and `ADMIN` roles (`UserRole.USER` is rejected at lines 129, 151, 347, 458). Ship `REM-01`/`REM-02` with **In-App + Email first**, and optionally open student Telegram linking in a dedicated phase if desired. |
| **Frontend UI Hook-Ins** | **READY** | Header streak pill + `<NotificationPopover />`, `/notifications`, `/roadmap`, and `/settings` **`thong-bao` tab already containing a mock `studyReminder` toggle** | Wire `/settings` notification tab + `/roadmap` reminder banner to real `/api/study-reminders/settings` endpoints; update `notification-utils.ts` for reminder icons/deep links. |

---

## 2. Exact Prisma Schema Extracts (`prisma/schema.prisma`)

### 2.1 `User` Model (`prisma/schema.prisma`, lines 228–301)

```prisma
enum UserRole {
  ADMIN   @map("admin")
  USER    @map("user")
  TEACHER @map("teacher")
}

enum UserStatus {
  ACTIVE   @map("active")
  INACTIVE @map("inactive")
}

model User {
  id                   String     @id @default(uuid()) @db.Uuid
  username             String     @db.VarChar(100)
  email                String     @unique @db.VarChar(255)
  password             String     @db.VarChar(255)
  status               UserStatus @default(ACTIVE)
  role                 UserRole   @default(USER)
  avatar               String     @default("")
  phone                String?    @db.VarChar(30)
  isVerified           Boolean    @default(false) @map("is_verified")
  createdAt            DateTime   @default(now()) @map("created_at")
  updatedAt            DateTime   @updatedAt @map("updated_at")

  // XP, Streak & Gamification Foundation
  xpTotal        Int       @default(0) @map("xp_total")
  currentStreak  Int       @default(0) @map("current_streak")
  longestStreak  Int       @default(0) @map("longest_streak")
  lastActivityAt DateTime? @map("last_activity_at")

  // Relevant Relations
  enrollments             Enrollment[]
  progress                Progress[]
  certificates            Certificate[]
  receivedNotifications   Notification[]           @relation("NotificationReceiver")
  telegramAccount         TelegramAccount?
  telegramLinkTokens      TelegramLinkToken[]
  telegramReportSchedules TelegramReportSchedule[]
  learningPaths           LearningPath[]

  @@index([role])
  @@index([status])
  @@index([isVerified])
  @@index([xpTotal])
  @@map("users")
}
```

- **Important Observations:**
  - `User` has **no** preference, timezone, or study-reminder fields — those belong in a dedicated normalized `StudyReminderSetting` table (`1:1` with `User`).
  - Eligibility filter for sending reminders: `user.status === 'ACTIVE' && user.isVerified === true`.
  - **`User.lastActivityAt`** (`DateTime?`) is already maintained atomically by `recordLearningActivityStreak()` (`src/services/streak.service.ts`, lines 132–257) whenever a learner completes a lesson (`progress.service.ts:81`), quiz, or coding exercise.

### 2.2 Course, Chapter, Lesson, Enrollment & Lesson Progress Models

```prisma
model Course {
  id          String       @id @default(uuid()) @db.Uuid
  title       String       @db.VarChar(255)
  slug        String       @unique @db.VarChar(255)
  price       Decimal      @default(0) @db.Decimal(12, 2)
  status      CourseStatus @default(PENDING)
  level       CourseLevel  @default(BEGINNER)
  isDestroyed Boolean      @default(false) @map("is_destroyed")
  // Note: NO cached totalDuration or lessonCount column on Course.
  // Computed via lessons (Lesson.duration Int @default(0)) and chapters (Chapter.isDestroyed Boolean).
  @@index([status, isDestroyed])
  @@map("courses")
}

model Chapter {
  id          String   @id @default(uuid()) @db.Uuid
  courseId    String   @map("course_id") @db.Uuid
  order       Int      @default(0)
  isDestroyed Boolean  @default(false) @map("is_destroyed")
  @@index([courseId, order])
  @@map("chapters")
}

model Lesson {
  id        String     @id @default(uuid()) @db.Uuid
  title     String     @db.VarChar(255)
  slug      String     @db.VarChar(255)
  chapterId String     @map("chapter_id") @db.Uuid
  courseId  String     @map("course_id") @db.Uuid
  order     Int        @default(0)
  duration  Int        @default(0) // Stored per lesson (seconds/minutes per lesson schema)
  type      LessonType @default(VIDEO)
  @@unique([slug, courseId])
  @@index([chapterId, order])
  @@index([courseId])
  @@map("lessons")
}

model Enrollment {
  id          String            @id @default(uuid()) @db.Uuid
  userId      String            @map("user_id") @db.Uuid
  courseId    String            @map("course_id") @db.Uuid
  progress    Int               @default(0) // 0..100 integer percent
  status      EEnrollmentStatus @default(ACTIVE) // ACTIVE | COMPLETED | CANCELED
  enrolledAt  DateTime          @default(now()) @map("enrolled_at")
  completedAt DateTime?         @map("completed_at")
  createdAt   DateTime          @default(now()) @map("created_at")
  updatedAt   DateTime          @updatedAt @map("updated_at")
  @@unique([userId, courseId])
  @@index([courseId])
  @@map("enrollments")
}

model Progress {
  id        String   @id @default(uuid()) @db.Uuid
  userId    String   @map("user_id") @db.Uuid
  courseId  String   @map("course_id") @db.Uuid
  lessonId  String   @map("lesson_id") @db.Uuid
  completed Boolean  @default(false)
  createdAt DateTime @default(now()) @map("created_at")
  updatedAt DateTime @updatedAt @map("updated_at")
  @@unique([userId, lessonId])
  @@index([courseId])
  @@map("progress")
}
```

#### Activity & Inactivity Signal Analysis
| Question | Primary Signal | Fallback / Secondary Signals | Computation Utility |
| :--- | :--- | :--- | :--- |
| **"Did the learner study today?"** (`Asia/Ho_Chi_Minh`) | `User.lastActivityAt` mapped via `getHoChiMinhDateString(lastActivityAt) === getHoChiMinhDateString(now)` | `Progress` rows with `userId` & `completed = true` & `updatedAt >= todayStartVn`, or `XPTransaction` with `createdAt >= todayStartVn` | `getHoChiMinhDateString()` & `getDayDifference()` in `src/services/streak.service.ts` (lines 30–45) |
| **"How many days since last study activity?"** | `getDayDifference(getHoChiMinhDateString(user.lastActivityAt), getHoChiMinhDateString(now))` | If `lastActivityAt` is `null`: `MAX(Progress.updatedAt)` or `MAX(Enrollment.updatedAt)` | Same helpers in `streak.service.ts` |
| **"How many lessons / minutes remain in next course?"** | `count(Lesson WHERE courseId = X AND chapter.isDestroyed = false)` minus `count(Progress WHERE userId = U AND courseId = X AND completed = true)` | `SUM(Lesson.duration)` for uncompleted lessons, or `LearningPathItem.estimatedHours * (1 - currentProgress / 100)` | `countLessons()`, `countCompletedLessons()` in `lesson.repository.ts` & `progress.repository.ts` |

> [!NOTE]
> `Progress` has `@@unique([userId, lessonId])` (leading `userId` index) and `@@index([courseId])`, but does **not** have a composite index on `(userId, updatedAt)`. Using `User.lastActivityAt` as the primary daily-activity check avoids scanning `progress` during batch reminder sweeps.

### 2.3 `LearningPath` & `LearningPathItem` Models (`REC-12`, lines 1474–1518)

```prisma
model LearningPath {
  id                     String   @id @default(uuid()) @db.Uuid
  userId                 String   @map("user_id") @db.Uuid
  targetGoal             String?  @map("target_goal") @db.VarChar(300)
  currentLevel           String   @map("current_level") @db.VarChar(20)
  weeklyHours            Float    @default(6.0) @map("weekly_hours")
  preferredCategoryNames String[] @default([]) @map("preferred_category_names")
  preferredTopics        String[] @default([]) @map("preferred_topics")
  strategyUsed           String   @map("strategy_used") @db.VarChar(50)
  isActive               Boolean  @default(true) @map("is_active")
  createdAt              DateTime @default(now()) @map("created_at")
  updatedAt              DateTime @updatedAt @map("updated_at")

  user  User               @relation(fields: [userId], references: [id], onDelete: Cascade)
  items LearningPathItem[]

  @@index([userId, isActive])
  @@map("learning_paths")
}

model LearningPathItem {
  id             String @id @default(uuid()) @db.Uuid
  learningPathId String @map("learning_path_id") @db.Uuid
  courseId       String @map("course_id") @db.Uuid
  stepOrder      Int    @map("step_order")
  stageIndex     Int    @map("stage_index")
  stageLabel     String @map("stage_label") @db.VarChar(120)
  estimatedHours Float  @map("estimated_hours")
  relevanceScore Float  @map("relevance_score")
  explanation    String @db.Text

  learningPath LearningPath @relation(fields: [learningPathId], references: [id], onDelete: Cascade)
  course       Course       @relation(fields: [courseId], references: [id], onDelete: Cascade)

  @@unique([learningPathId, stepOrder])
  @@unique([learningPathId, courseId])
  @@map("learning_path_items")
}
```

- **How `src/services/learningPath.service.ts` computes `UP_NEXT` and `IN_PROGRESS` (lines 410–442):**
  1. Loads `findActiveLearningPathByUserId(userId)` (`items` sorted by `stepOrder ASC`).
  2. Batches `findApprovedCoursesByIdsForLearningPath(courseIds)` + `findUserCourseProgressSignals(userId, courseIds)` (`enrollments` + `certificates`).
  3. Iterates steps `1..N` sequentially:
     - `isCompleted` (`hasCert || status === 'COMPLETED' || progress >= 100 || completedAt !== null`) → **`COMPLETED`** (`remainingEstimatedHours = 0`)
     - Else if `isEnrolled && currentProgress > 0` → **`IN_PROGRESS`** (`remainingEstimatedHours = round1(estimated_hours * (1 - currentProgress / 100))`)
     - Else if first unassigned step → **`UP_NEXT`**
     - Else → **`LOCKED_RECOMMENDED`**
  - **Direct Value for Study Reminders:** A reminder can immediately highlight either the learner's active `IN_PROGRESS` course (e.g., *"Tiếp tục khóa học đang đạt 45%"*) or the `UP_NEXT` course in their active `LearningPath` with a direct CTA link (`/learn/[slug]` or `/roadmap`)!

### 2.4 Existing Notification & Telegram Tables

- **`Notification` (`notifications`, lines 826–843):** `id`, `senderId?`, `receiverId`, `type` (`ENotificationType`: `COMMENT | RATING | ORDER | MESSAGE | SYSTEM | COURSE | LESSON | COMMENT_REPLY | QUIZ`), `message` (`Text`), `relatedId?`, `metadata` (`Json?`), `isRead`, `createdAt`, `updatedAt`. Index: `@@index([receiverId, isRead, createdAt])`.
- **`TelegramAccount` (`telegram_accounts`, lines 1043–1058):** `id`, `userId @unique`, `telegramUserId @unique`, `telegramChatId`, `telegramUsername?`, `telegramFirstName?`, `linkedAt`, `updatedAt`.
- **`TelegramLinkToken` (`telegram_link_tokens`, lines 1060–1076):** `id`, `userId`, `tokenHash @unique`, `expiresAt`, `isConsumed`, `consumedAt?`, `consumedByTelegramId?`.
- **`TelegramReportSchedule` & `TelegramReportDelivery` (`telegram_report_schedules`, `telegram_report_deliveries`, lines 1082–1128):** Proven reference schema for user-configured timezone schedules (`deliveryTime`, `dayOfWeek`, `timezone`, `nextRunAt`, `lastRunAt`, `lastStatus`) + atomic idempotency delivery log (`@@unique([scheduleId, periodKey])`).
- **Missing:** No `NotificationSetting`, `StudyReminderSetting`, or `StudyReminderDelivery` table exists yet.

---

## 3. Notification, Scheduler, Email & Telegram Capability Matrix

### 3.1 Existing In-App Notification System (`e-learning_server`)

| Component | Path | Exact Endpoints / Signatures |
| :--- | :--- | :--- |
| **Routes** | `src/routes/notification.route.ts` (mounted at `/api/notifications`) | `GET /api/notifications` (paginated, optional `type` filter); `PATCH /api/notifications/read/:id` (mark single read). *(Note: `markAllNotificationsReadService` exists in service/repo but is not mounted on a route yet.)* |
| **Push Helper** | `src/services/notification.service.ts` (lines 170–227) | `pushNotificationService({ senderId?, receiverId, type, message, relatedId?, metadata?, tx? }): Promise<ServiceResponse>` |
| **Socket.IO** | `src/socket/initSocket.ts` (lines 17–65) | Strict JWT handshake (`socket.handshake.auth.token` or `Authorization: Bearer`). On connect, auto-joins personal room `socket.join(String(userId))`. `pushNotificationService` calls `getIO().to(receiverId).emit('new_notification', formatted)` inside a fail-open `try/catch`. |
| **Unread Count** | `src/repositories/notification.repository.ts` | Indexed by `@@index([receiverId, isRead, createdAt])`. Frontend currently computes `unreadCount` client-side from fetched notifications. |

> [!TIP]
> `pushNotificationService` is **100% ready for Study Reminders** — it persists the notification to PostgreSQL (with `metadata` JSON) AND emits realtime `'new_notification'` via Socket.IO in a non-blocking `try/catch` (safe even when `io` is not initialized in unit tests).

### 3.2 Background Schedulers, Cron Jobs & Timezone Handling

- **Installed Packages (`package.json`):** `node-cron: ^4.2.1`, `nodemailer: ^7.0.6`, `grammy: ^1.46.0`, `zod: ^3.24.2`, `express-validator: ^7.2.1`.
- **Two Existing Worker Patterns in `src/index.ts` (lines 1–51):**
  1. *Legacy side-effect cron imports* (`src/cronJobs/deleteUnverifiedUsers.ts`, `src/cronJobs/aiJobReconciliation.cron.ts`): schedule `node-cron` at module import time. Only imported by `src/index.ts` (never by `src/app.ts`).
  2. *Modern lifecycle-managed workers* (**RECOMMENDED for `REM-01`/`REM-02`**):
     - `src/jobs/telegramReportScheduler.ts`: `startTelegramReportScheduler(intervalMs = 60_000)` / `stopTelegramReportScheduler()` / `checkAndDispatchDueReports(referenceDate, options)`. Uses overlap guard (`isChecking`), `timer.unref()`, and DI hooks for unit testing.
     - `src/services/commissionReleaseWorker.service.ts` & `sepayWebhookWorker.service.ts`: Self-scheduling `setTimeout` + `timer.unref()` + graceful drain on `SIGINT`/`SIGTERM` (`Promise.all([stop...(), io.close()])` in `src/index.ts:44`).
- **Test Safety (`src/app.ts`, lines 7–8):** `createApp()` starts **zero** HTTP servers, cron jobs, workers, or Telegram polling — isolated test suites importing `createApp()` never spawn duplicate timers.
- **Timezone Utilities (`Asia/Ho_Chi_Minh`, fixed `UTC+7`, no DST):**
  - `src/utils/analyticsDateRange.ts`:
    - `getVietnamCalendarDate(date)` → `{ year, month, day, dayOfWeek, hours, minutes, seconds }`
    - `createVietnamDate(year, month, day)` → UTC `Date` for `00:00:00.000+07:00`
    - `createVietnamDateTime(year, month, day, hours, minutes)` → UTC `Date` for `HH:mm+07:00`
    - `calculateNextRunAt(reportType, deliveryTime, dayOfWeek?, referenceDate?)`
    - `calculateSubsequentRunAt(reportType, deliveryTime, dayOfWeek?, referenceDate?)` (guarantees next period advancement, preventing double-fire)
    - `resolveDailySnapshotRange(referenceDate)` → `periodKey: "DAILY:YYYY-MM-DD"`
  - `src/services/streak.service.ts`:
    - `getHoChiMinhDateString(date)` → `"YYYY-MM-DD"`
    - `getDayDifference(fromYmd, toYmd)` → integer calendar days difference

### 3.3 Email Delivery Infrastructure

- **Mailer Utility (`src/utils/nodeMailer.ts`, lines 1–25):**
  - Transport: `nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: process.env.EMAIL_NAME, pass: process.env.EMAIL_APP_PASSWORD } })`.
  - Signature: `export const sendEmail = async ({ to, subject, html, text }: SendEmailOptions): Promise<void>`.
  - Sender header: `"E-Learning App" <${process.env.EMAIL_NAME}>`.
  - Environment variables (`.env.example`, lines 13, 22–23): `URL_CLIENT`, `EMAIL_NAME`, `EMAIL_APP_PASSWORD`.
- **HTML Template Pattern (`src/styles/sendEmailTemplate.ts`):**
  - Functions (`welcomeEmail`, `resetPasswordEmail`, `newCoursePendingEmail`) return `{ subject, text, html }` using inline CSS, `600px` centered card layout, brand purple/indigo gradient header, CTA button, and footer.
- **Critical Gaps to Guard Against in `REM-02`:**
  1. `sendEmail` **throws** raw SMTP/auth errors (not fail-open) and skips checking whether `EMAIL_NAME`/`EMAIL_APP_PASSWORD` are configured.
  2. No retry, no rate limiting/throttling (Gmail SMTP enforces ~500 emails/day and per-minute burst caps).
  3. Existing templates interpolate strings directly — Study Reminder templates MUST HTML-escape dynamic values (`username`, `courseTitle`, `targetGoal`) to prevent HTML injection.

### 3.4 Telegram Bot Infrastructure (`TG-01` – `TG-05`)

- **Bot Singleton (`src/telegram/bot.ts`):**
  - `getTelegramBotInstance()` returns `Bot<TeacherBotContext> | null`.
  - Outbound sending: `bot.api.sendMessage(chatId, text, { parse_mode: 'Markdown', reply_markup })` — supports grammY `new InlineKeyboard().url('Học ngay', url)` deep-link buttons!
  - Fail-open reference implementation: `src/services/telegramPayoutNotification.service.ts` (`notifyAdminsNewPayoutRequest`, `escapeTelegramMarkdown`, `Promise.allSettled`, test-injection hook `setTelegramPayoutNotificationSenderForTest`).
- **CRITICAL ROLE CONSTRAINT (`src/services/telegramTeacher.service.ts`):**
  - Database schema (`TelegramAccount.userId`) supports any `User`, **however** application services explicitly restrict linking to `TEACHER` and `ADMIN`:
    - `generateTeacherLinkTokenService` (line 129): `if (role !== 'teacher') return 403`
    - `generateAdminLinkTokenService` (line 151): `if (role !== 'admin') return 403`
    - `consumeLinkTokenAndBindService` (line 347): `if (role !== 'teacher' && role !== 'admin')` rejects with error
    - `getLinkedProfileByTelegramIdService` (line 458): returns `null` if `role !== 'teacher' && role !== 'admin'`
  - **Implication:** Learners (`UserRole.USER`) cannot currently link Telegram. Supporting Telegram as a learner study reminder channel would require extending `telegramTeacher.service.ts` (or adding learner link endpoints + bot command branches for `USER`) in a dedicated scope.

---

## 4. Frontend Hook-In Points (`D:\e-learning-project\e-learning`)

Read-only inspection of the Next.js frontend revealed **4 immediate integration points**:

1. **Settings Page — Notification Tab (`src/app/settings/page.tsx`, lines 12, 51–56):**
   - Already defines `SettingsTab = 'tai-khoan' | 'thong-bao' | ...` and already renders a **`studyReminder` toggle** (`const [studyReminder, setStudyReminder] = useState(data.preferences.studyReminder)`) currently backed by `src/data/mock-settings.ts`!
   - Also renders a `timezone` selector on the account tab. This is the primary home for Study Reminder Settings (enable/disable, preferred time `HH:mm`, days of week, channels: In-App / Email, inactivity threshold, streak-at-risk toggle).
2. **Global Header & Notification Bell (`src/components/layout/dashboard-header.tsx` & `src/components/notification/notification-popover.tsx`):**
   - `DashboardHeader` (lines 114–147) already renders:
     - Live Streak Badge (`hasStudiedToday`, `streak?.currentStreak`, warning tooltip when `!hasStudiedToday`).
     - `<NotificationPopover />` powered by `NotificationProvider` (`src/contexts/notification-context.tsx`), which fetches `/api/notifications`, listens to Socket.IO `'new_notification'`, plays sound, and pops a toast automatically!
3. **Notification Routing & Metadata (`src/lib/notification-utils.ts` & `src/types/notification.ts`):**
   - `NotificationType` already supports extensible string types (`| (string & {})`).
   - `getNotificationTypeMeta()` and `getNotificationTargetUrl()` currently fall through `SYSTEM` to generic icon + `return null` (unclickable). Adding a `STUDY_REMINDER` case (or reading `metadata.targetUrl`) makes reminder notifications clickable directly to `/roadmap` or `/learn/[courseSlug]`.
4. **Learning Roadmap Page & Dashboard Card (`src/app/roadmap/page.tsx`, `src/components/roadmap/roadmap-active-timeline.tsx`, `src/components/home/learning-path-dashboard-card.tsx`):**
   - Ideal location for a compact **"Nhắc nhở học tập"** status badge / quick-configure modal right alongside the active Learning Path's `UP_NEXT` and `IN_PROGRESS` steps and `weekly_hours` commitment!

---

## 5. Architectural & Convention Checklist for `REM-01` & `REM-02`

### 5.1 Mandatory Repository Conventions (`AGENTS.md` & Active Codebase)

1. **Strict Layered Architecture:**
   `Router (src/routes/)` → `Middleware (verifyAccessToken + express-validator + handleValidationErrors)` → `Controller (src/controller/)` → `Service (src/services/)` → `Functional Repository (src/repositories/)` → `Prisma Singleton (src/config/prisma.ts)`.
2. **Functional Repositories Only:** Export standalone async functions accepting optional `tx?: PrismaTransactionClient`. No classes, no generic `BaseRepository`, no Prisma calls in controllers or middlewares.
3. **Strict TypeScript (`tsc --noEmit` = 0 errors):** Zero new `any`, zero `as any` / `as unknown as` casts. Use `Prisma.*GetPayload` and Zod `z.infer`.
4. **Security & Privacy Invariants:**
   - All `/api/study-reminders/*` routes protected by `verifyAccessToken`; extract `userId` exclusively from verified JWT (`req.user.userId || req.user.id`).
   - Set `Cache-Control: private, no-store` on all user-specific responses.
   - Standard JSON response envelope: `{ success, statusCode, message?, data? }`.
   - Validate all route UUID params with `validateRouteUUIDParam()` from `src/utils/uuid.ts`.
   - Never expose PII (`author.email`), SMTP credentials, or raw stack traces in responses or logs.
5. **Isolated Ephemeral DB Testing:** Follow the self-isolating pattern in `scripts/test_rec12_learning_path_suite.ts` and `scripts/test_admin_telegram_payout_alerts.ts` (`CREATE DATABASE tmdemy_rem_test_<hex>` → `prisma migrate deploy` → `--worker` → `DROP DATABASE`) so local `tmdemy` is never mutated during tests.

### 5.2 Recommended Schema Design for `REM-01`

Add two normalized tables (mirroring the proven `TelegramReportSchedule` + `TelegramReportDelivery` design):

1. **`StudyReminderSetting` (`@@map("study_reminder_settings")`):**
   - `id` (`UUID @id @default(uuid())`)
   - `userId` (`UUID @unique @map("user_id")`) → `User` (`onDelete: Cascade`)
   - `isEnabled` (`Boolean @default(false)`)
   - `reminderTime` (`String @default("20:00") @db.VarChar(5)`) — `HH:mm` in user's timezone
   - `daysOfWeek` (`Int[] @default([1, 2, 3, 4, 5, 6, 7])`) — ISO 1=Mon..7=Sun
   - `timezone` (`String @default("Asia/Ho_Chi_Minh") @db.VarChar(50)`)
   - `channelInApp` (`Boolean @default(true)`)
   - `channelEmail` (`Boolean @default(false)`)
   - `streakAtRiskEnabled` (`Boolean @default(true)`) — trigger evening nudge if `currentStreak > 0` and not studied today
   - `inactivityDaysThreshold` (`Int @default(3)`) — trigger re-engagement nudge after `N` inactive days (`2..14`)
   - `nextRunAt` (`DateTime? @map("next_run_at")`)
   - `lastRemindedAt` (`DateTime? @map("last_reminded_at")`)
   - `createdAt`, `updatedAt`
   - Index: `@@index([isEnabled, nextRunAt])`
2. **`StudyReminderDelivery` (`@@map("study_reminder_deliveries")`):**
   - `id` (`UUID @id @default(uuid())`)
   - `settingId` (`UUID @map("setting_id")`) → `StudyReminderSetting` (`onDelete: Cascade`)
   - `userId` (`UUID @map("user_id")`) → `User` (`onDelete: Cascade`)
   - `reminderType` (`String @db.VarChar(30)`) — `"DAILY_STUDY" | "STREAK_AT_RISK" | "INACTIVITY_NUDGE"`
   - `channel` (`String @db.VarChar(20)`) — `"IN_APP" | "EMAIL"`
   - `periodKey` (`String @db.VarChar(80)`) — e.g. `"DAILY:2026-11-27"`, `"STREAK:2026-11-27"`, `"INACTIVE:2026-11-27"`
   - `status` (`String @default("CLAIMED") @db.VarChar(20)`) — `"CLAIMED" | "DELIVERED" | "SKIPPED" | "FAILED"`
   - `errorMessage` (`String? @db.Text`)
   - `metadata` (`Json?`) — `{ courseId, courseSlug, learningPathId, currentStreak }`
   - `sentAt` (`DateTime? @map("sent_at")`)
   - `createdAt`, `updatedAt`
   - Constraints: `@@unique([userId, reminderType, channel, periodKey])` (guarantees strict idempotency even under overlapping restarts or multi-instance deployments!), `@@index([userId, createdAt])`.
3. **Optional Enum Extension:** Add `STUDY_REMINDER @map("study_reminder")` to `ENotificationType` in `prisma/schema.prisma` (non-breaking additive enum value) so in-app reminders have a dedicated type, filter tab, icon, and deep-link URL (`/roadmap` or `/learn/[slug]`).

### 5.3 Pitfalls to Avoid in `REM-01` & `REM-02`

1. **Do NOT use side-effect `cron.schedule()` imports for the reminder worker:** Use the `startStudyReminderWorker()` / `stopStudyReminderWorker()` lifecycle pattern wired into `src/index.ts` (never `src/app.ts`) with an `isSweeping` overlap guard, `timer.unref()`, and DI hooks for `referenceDate`, `emailSender`, and `notificationPusher`.
2. **Do NOT remind learners who already studied today:** Always check `getHoChiMinhDateString(user.lastActivityAt) === todayYmd` (and skip with `status = 'SKIPPED'` + advance `nextRunAt` to the next scheduled day) before dispatching daily or streak-at-risk reminders.
3. **Do NOT let SMTP failures abort in-app delivery or other users:** Wrap `sendEmail` in a fail-open try/catch, cap per-sweep batch size (e.g., `50` due settings per tick) and email concurrency, and record `FAILED` in `StudyReminderDelivery` independently from `IN_APP`.
4. **Do NOT break Teacher/Admin Telegram auth isolation:** Keep `telegramTeacher.service.ts` role guards intact; treat Telegram learner reminders as an optional later phase rather than relaxing `consumeLinkTokenAndBindService` hastily.
5. **Do NOT skip `nextRunAt` advancement on `SKIPPED` or `FAILED` runs:** Mirror `telegramReportDelivery.service.ts` — always advance `nextRunAt` via `calculateSubsequentRunAt` (or custom `daysOfWeek` next-slot calculator) so a skipped or failed user doesn't infinite-loop every 60 seconds!
