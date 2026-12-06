# TMDEMY — Study Reminder V2 Backend Implementation Report

**Date:** 2026-11-30
**Repository:** `D:\e-learning-project\e-learning_server`
**Status:** **COMPLETED & VERIFIED (`28/28` REM-V2 Suite PASS | `26/26` REC-12 Learning Path Suite PASS | `0` Prisma / TypeScript / ESLint errors)**

---

## 1. Executive Summary

Study Reminder V2 has been designed and implemented from scratch in `e-learning_server` as a strictly **Enrollment-grounded**, **single-course**, **course-activity-tracked** reminder engine with **zero LearningPath / Roadmap coupling**.

- **Real Enrollment Only:** Every reminder target is resolved solely from active user `Enrollment` records (`status = ACTIVE`, `0 <= progress < 100`, `completedAt = null`, linked `Course.status = APPROVED`, `isDestroyed = false`, non-empty `slug`, and zero completion `Certificate` for `(userId, courseId)`). If no eligible enrollment exists, the execution records `SKIPPED` (`NO_ELIGIBLE_ENROLLMENT`) and dispatches zero In-App notifications and zero emails.
- **Deterministic Single-Course Selection:** At most ONE eligible enrolled course is chosen per execution using Priority 1 (`IN_PROGRESS`) -> Priority 2 (`NOT_STARTED`) with strict tie-breaking (`lastActivityAt ASC` -> `lastRemindedAt ASC` -> `Enrollment.createdAt ASC` -> `courseId ASC`) and shared across In-App and Email (`/courses/:slug`).
- **Course-Specific Activity Tracking:** Meaningful learning endpoints (lesson completion/progress, quiz submission, accepted coding exercise completion) upsert `user_course_activities` per `(userId, courseId)` so studying Course A never suppresses reminders for Course B, and browsing never fabricates activity.

---

## 2. Database Schema & Migration

- **Prisma Schema:** [schema.prisma](file:///D:/e-learning-project/e-learning_server/prisma/schema.prisma)
- **Applied Migration #25:** [migration.sql](file:///D:/e-learning-project/e-learning_server/prisma/migrations/20261130130500_add_study_reminder_v2/migration.sql) (`20261130130500_add_study_reminder_v2`)

| Model | Table | Key Columns & Constraints |
| :--- | :--- | :--- |
| `StudyReminderSetting` | `study_reminder_settings` | `userId` (`@unique`), `isEnabled`, `reminderTime`, `daysOfWeek` (`1..7`), `timezone` (`Asia/Ho_Chi_Minh`), `channelInApp`, `channelEmail`, `streakAtRiskEnabled`, `inactivityDaysThreshold` (`2..14`), `nextRunAt`, `lastRemindedAt`, `processingLockedAt`, `processingLockId`; indexes `[isEnabled, nextRunAt]`, `[processingLockedAt]` |
| `UserCourseActivity` | `user_course_activities` | `@@unique([userId, courseId])`, `lastActivityAt`, `lastActivityType`, `lastRemindedAt`; indexes `[userId, lastActivityAt]`, `[courseId]` |
| `StudyReminderDelivery` | `study_reminder_deliveries` | `userId`, `settingId`, `selectedCourseId` (nullable), `reminderType`, `channel` (`IN_APP \| EMAIL \| SYSTEM`), `periodKey`, `status` (`CLAIMED \| DELIVERED \| SKIPPED \| FAILED`), `attemptCount`, `skipOrFailureReason`, `metadata`, `claimedAt`, `sentAt`; `@@unique([userId, reminderType, channel, periodKey])` |

- Preserved `ENotificationType.STUDY_REMINDER`, `notifications`, `learning_paths`, `learning_path_items`, `enrollments`, `courses`, `users`, and all historical migration files untouched.

---

## 3. Clean Layered Backend Architecture

```text
Router (src/routes/studyReminder.route.ts)
  -> Middleware (verifyAccessToken + express-validator + handleValidationErrors)
    -> Controller (src/controller/studyReminder.controller.ts)
      -> Services
           ├── src/services/studyReminderActivity.service.ts        (Per-course activity & rotation tracking)
           ├── src/services/studyReminderCourseSelector.service.ts  (Pure deterministic single-course selector)
           └── src/services/studyReminder.service.ts                (Decision engine, channel adapters, REST APIs)
        -> Functional Repositories
             ├── src/repositories/studyReminderActivity.repository.ts
             └── src/repositories/studyReminder.repository.ts
          -> Prisma Client Singleton (src/config/prisma.ts) -> PostgreSQL
```

### Created & Modified Files

| Layer | File | Responsibility |
| :--- | :--- | :--- |
| Model / DTO | [studyReminder.model.ts](file:///D:/e-learning-project/e-learning_server/src/models/studyReminder.model.ts) | Zod validation schemas (`UpdateStudyReminderSettingSchema`), strict TypeScript DTOs, constants (`MAX_DELIVERY_RETRY_ATTEMPTS = 3`, `STALE_CLAIM_RECOVERY_MS = 300_000`) |
| Schedule Util | [studyReminderSchedule.ts](file:///D:/e-learning-project/e-learning_server/src/utils/studyReminderSchedule.ts) | Deterministic `Asia/Ho_Chi_Minh` (`UTC+7`) next-run calculator & weekday normalizer |
| Repository | [studyReminderActivity.repository.ts](file:///D:/e-learning-project/e-learning_server/src/repositories/studyReminderActivity.repository.ts) | `upsertUserCourseActivity` (monotonic `lastActivityAt`), `upsertUserCourseLastRemindedAt`, batch loaders |
| Repository | [studyReminder.repository.ts](file:///D:/e-learning-project/e-learning_server/src/repositories/studyReminder.repository.ts) | Settings CRUD, distributed lock acquisition/release, Enrollment/Certificate/Progress batch loader (zero LearningPath queries), atomic `claimOrRecoverDelivery`, `markAbandonedClaimsAsFailed`, history |
| Service | [studyReminderActivity.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/studyReminderActivity.service.ts) | Per-course learning activity & reminded timestamp service |
| Service | [studyReminderCourseSelector.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/studyReminderCourseSelector.service.ts) | Pure deterministic Priority 1 (`IN_PROGRESS`) & Priority 2 (`NOT_STARTED`) single-course selector |
| Service | [studyReminder.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/studyReminder.service.ts) | Trigger priority engine (`INACTIVITY_NUDGE > STREAK_AT_RISK > DAILY_STUDY`), fail-open In-App & HTML-escaped Email adapters, 5 public REST API services |
| Activity Hooks | [progress.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/progress.service.ts), [quizSubmission.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/quizSubmission.service.ts), [codingSubmission.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/codingSubmission.service.ts) | Record `LESSON_COMPLETED`/`LESSON_PROGRESS_UPDATED`, `QUIZ_COMPLETED` (atomic inside tx), and `CODING_EXERCISE_COMPLETED` per `(userId, courseId)` |
| Email Template | [sendEmailTemplate.ts](file:///D:/e-learning-project/e-learning_server/src/styles/sendEmailTemplate.ts) | Enrollment-course-only `studyReminderEmail` with strict HTML escaping via `escapeHtml` |
| Worker | [studyReminderWorker.ts](file:///D:/e-learning-project/e-learning_server/src/jobs/studyReminderWorker.ts) | Single active scheduler attached ONLY in [index.ts](file:///D:/e-learning-project/e-learning_server/src/index.ts): overlap guard, abandoned-claim recovery, bounded concurrency (`5`), batch limit (`50`), `timer.unref()`, graceful shutdown drain |
| Controller & Route | [studyReminder.controller.ts](file:///D:/e-learning-project/e-learning_server/src/controller/studyReminder.controller.ts), [studyReminder.route.ts](file:///D:/e-learning-project/e-learning_server/src/routes/studyReminder.route.ts), [index.route.ts](file:///D:/e-learning-project/e-learning_server/src/routes/index.route.ts) | Mounted at `/api/study-reminders/*` (`GET /settings`, `PUT /settings`, `GET /history`, `POST /test-trigger`, `GET /preview-target`) with `verifyAccessToken` and `Cache-Control: private, no-store` |
| API Docs & Tests | [rem_v2_study_reminders_api.md](file:///D:/e-learning-project/e-learning_server/api/rem_v2_study_reminders_api.md), [test_rem_v2_suite.ts](file:///D:/e-learning-project/e-learning_server/scripts/test_rem_v2_suite.ts) | API contract documentation & self-isolating 28-case verification suite |

---

## 4. Verification Evidence

| Verification Gate | Command | Result |
| :--- | :--- | :--- |
| Prisma Schema Validation | `npx prisma validate` | **PASS (`0` errors)** |
| Prisma Migration Deployment | `npx prisma migrate deploy` | **PASS (`25` migrations applied, up to date)** |
| ESLint (All V2 & Modified Files) | `npx eslint ...` | **PASS (`0` errors, `0` warnings)** |
| TypeScript Strict Check | `npx tsc --noEmit` | **PASS (`0` errors)** |
| Study Reminder V2 Isolated Suite | `npx tsx scripts/test_rem_v2_suite.ts` | **PASS (`28 / 28` passed, `0` failed; ephemeral DB dropped)** |
| Learning Path Regression (`REC-12`) | `npx tsx scripts/test_rec12_learning_path_suite.ts` | **PASS (`26 / 26` passed, `0` failed; ephemeral DB dropped)** |

### Test Coverage Breakdown (`scripts/test_rem_v2_suite.ts`)
- **Category A (A1–A4):** Zero enrollments skipped; LearningPath-only skipped with zero `/roadmap` fallback; CANCELED, COMPLETED, `progress=100`, `completedAt!=null`, Certified, PENDING, and Destroyed excluded; ACTIVE `IN_PROGRESS` & `NOT_STARTED` accepted.
- **Category B (B1–B5):** `IN_PROGRESS > NOT_STARTED`; oldest `lastActivityAt` -> least recent `lastRemindedAt` -> oldest `Enrollment.createdAt` -> `courseId ASC`; cross-day rotation verified via `UserCourseActivity.lastRemindedAt`.
- **Category C (C1–C5):** Lesson completion, atomic quiz submission, monotonic coding exercise completion, Course A vs Course B isolation, `COURSE_STUDIED_TODAY` suppression, and zero activity created by browsing/preview.
- **Category D (D1–D6):** In-App only, HTML-escaped Email only (`/courses/:slug`, no `/roadmap`), shared payload consistency across both channels, fail-open SMTP error isolation + sanitized reason + selective retry + retry cap (`3`), abandoned `CLAIMED` (>5 min) recovery vs fresh `CLAIMED` protection, and strict trigger priority (`INACTIVITY_NUDGE > STREAK_AT_RISK [diff === 1] > DAILY_STUDY`).
- **Category E (E1–E6):** `Asia/Ho_Chi_Minh` schedule math, disabled/future filtering, distributed lock contention, in-process overlap guard, graceful start/stop lifecycle, `TEST:<uuid>` isolation & eligibility enforcement, and full live HTTP REST API contract tests (`401`, `400`, `200`, `Cache-Control: private, no-store`).
- **Category F (F1–F2):** Exact PostgreSQL table inventory & UUID input validation guards.
