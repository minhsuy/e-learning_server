# Study Reminder V1 Audit, Decommission Plan & V2 Architecture Design (Phase 1)

**Date:** 2026-11-30  
**Scope:** Full Replacement across Backend (`D:\e-learning-project\e-learning_server`) and Frontend (`D:\e-learning-project\e-learning`)  
**Status:** Phase 1 Complete — Ready for Phase 2 Decommission & Phase 3 V2 Build  

---

## 1. Audit of V1 Components & Dependencies

### 1.1 V1-Exclusive Backend Files (To Remove)
| File | V1 Role | Decommission Action |
| :--- | :--- | :--- |
| `src/jobs/studyReminderWorker.ts` | V1 60s polling worker invoking V1 LearningPath-coupled sweep | **DELETE** (unwire from `src/index.ts`) |
| `src/services/studyReminder.service.ts` | V1 LearningPath target selection, `/roadmap` fallback, `User.lastActivityAt` suppression | **DELETE** |
| `src/repositories/studyReminder.repository.ts` | V1 Prisma queries loading `LearningPath` and V1 tables | **DELETE** |
| `src/controller/studyReminder.controller.ts` | V1 Express controller for `/api/study-reminders/*` | **DELETE** |
| `src/routes/studyReminder.route.ts` | V1 router mounted at `/api/study-reminders` | **DELETE** (unwire from `src/routes/index.route.ts`) |
| `src/models/studyReminder.model.ts` | V1 Zod schemas & DTOs | **DELETE** |
| `src/utils/studyReminderSchedule.ts` | V1 schedule calculator | **DELETE** |
| `scripts/test_rem01_study_reminder_suite.ts` | V1 test suite asserting `/roadmap` fallback & LearningPath priority | **DELETE** |
| `api/rem01_study_reminders_api.md` | Obsolete V1 API specification | **DELETE** |

### 1.2 Backend Shared Files With V1 Touchpoints (Preserve Shared Functionality)
| File | V1 Touchpoint | Shared Functionality to Preserve |
| :--- | :--- | :--- |
| `src/index.ts` | Imports & starts/stops V1 `studyReminderWorker` | Keep HTTP server, Socket.IO, Telegram Bot, Telegram Report Scheduler, SePay Worker, Commission Release Worker |
| `src/routes/index.route.ts` | Mounts `/api/study-reminders` | Keep all 27 other routers (Auth, Courses, LearningPaths, Notifications, Payments, etc.) |
| `src/styles/sendEmailTemplate.ts` | `studyReminderEmail()` containing `targetGoal` (LearningPath) | Keep `welcomeEmail`, `resetPasswordEmail`, `newCoursePendingEmail`, `escapeHtml`; replace `studyReminderEmail` with V2 enrollment-only `studyReminderV2Email` |
| `prisma/schema.prisma` | `StudyReminderSetting`, `StudyReminderDelivery` | Keep `User`, `Course`, `Enrollment`, `Progress`, `Certificate`, `LearningPath`, `LearningPathItem`, `Notification`, `ENotificationType.STUDY_REMINDER` |

### 1.3 Live PostgreSQL (`tmdemy`) Impact Audit
Verified read-only against `tmdemy`:
- `study_reminder_settings`: `3` rows (V1-exclusive; zero references from any non-V1 module).
- `study_reminder_deliveries`: `12` rows (V1-exclusive; zero references from any non-V1 module).
- `notifications` (`type = 'study_reminder'`): `9` rows (**SHARED TABLE — DO NOT DELETE**; keep `ENotificationType.STUDY_REMINDER` enum value intact).
- `enrollments`: `608` rows (**SHARED TABLE — DO NOT MODIFY**).

**Migration Strategy:** Create a **new** Prisma migration (`replace_study_reminders_with_v2`) without touching any historical migration file:
1. Drop V1-exclusive `study_reminder_deliveries` and `study_reminder_settings`.
2. Create V2 tables: `user_course_activities`, `study_reminder_v2_settings`, and `study_reminder_v2_deliveries`.
3. Retain `ENotificationType.STUDY_REMINDER` and all shared tables untouched.

### 1.4 V1 Frontend Components & Touchpoints (`D:\e-learning-project\e-learning`)
| File | V1 Coupling | Decommission / Replacement Action |
| :--- | :--- | :--- |
| `src/app/roadmap/page.tsx` | Mounts `useStudyReminders()`, `StudyReminderStatusButton`, `StudyReminderSettingsModal` | **REMOVE** all Study Reminder references from `/roadmap` (Roadmap has no role in V2) |
| `src/components/roadmap/roadmap-active-timeline.tsx` | Renders `StudyReminderStatusButton` inside Roadmap timeline banner | **REMOVE** Study Reminder props/button |
| `src/components/home/learning-path-dashboard-card.tsx` | Renders `StudyReminderQuickTrigger` inside LearningPath card | **REMOVE** Study Reminder pill from LearningPath card |
| `src/types/study-reminder.ts` | V1 types referencing `learningPathId`, `/roadmap` | **REPLACE** with V2 types (`targetCourse`, `skipReason`, `failureReason`, `/courses/:slug`) |
| `src/services/study-reminder.service.ts` | Calls V1 `/api/study-reminders/*` | **REPLACE** with V2 `/api/v2/study-reminders/*` (incl. `/target-preview`) |
| `src/hooks/use-study-reminders.ts` | V1 hook | **REPLACE** with V2 hook including `targetPreview` state |
| `src/components/study-reminders/*` | V1 form/modal/trigger mentioning `/roadmap` & LearningPath | **REPLACE** with V2 UI displaying selected enrolled course, enrollment-only eligibility, V2 skip/failure details, and `/courses/:slug` CTA |
| `src/app/settings/page.tsx` | Notification tab had mock `studyReminder` toggle | **WIRE** real V2 `StudyReminderSettingsForm` into `/settings` notification tab |
| `src/app/my-courses/page.tsx` | Enrolled courses hub | **ADD** V2 `StudyReminderQuickTrigger` button in header (real enrollment context) |
| `src/lib/notification-utils.ts` | `STUDY_REMINDER` fell back to `/roadmap` | **UPDATE** to route strictly to `/courses/:slug` (or `/my-courses` if historical row lacks course slug; NEVER `/roadmap`) |

---

## 2. Proposed Study Reminder V2 Architecture

- **Real Enrollment Only:** Queries active `Enrollment` (`status = ACTIVE`, `0 <= progress < 100`, `completedAt IS NULL`) joined with `Course` (`status = APPROVED`, `isDestroyed = false`) excluding any course with a `Certificate`. Zero references to `LearningPath` or `Roadmap`.
- **Course-Specific Activity Tracking (`UserCourseActivity` + `courseActivity.service.ts`):** Records meaningful course-level learning activity on lesson completion (`progress.service.ts`), quiz submission (`quizSubmission.service.ts`), and coding exercise completion (`codingSubmission.service.ts`). Never relies on `User.lastActivityAt` as proof that every enrolled course was studied.
- **Deterministic Single-Course Selection (`studyReminderCourseSelection.service.ts`):**
  - Priority 1 (`0 < progress < 100`): oldest course-specific activity → least recently reminded → oldest `enrolledAt` → `courseId` ASC.
  - Priority 2 (`progress === 0`): least recently reminded → oldest `enrolledAt` → `courseId` ASC.
  - No eligible course → typed `NO_ELIGIBLE_ENROLLMENT` skip (zero In-App, zero Email, zero `/roadmap` fallback).
- **Trigger Priority:** `INACTIVITY_NUDGE` (course-specific inactive days ≥ threshold) → `STREAK_AT_RISK` (only when `currentStreak > 0` and `lastActivityAt` was yesterday in `Asia/Ho_Chi_Minh`) → `DAILY_STUDY`.
- **Shared Single-Course Payload & Independent Channel Adapters (`studyReminderV2Delivery.service.ts`):** Selects one course once, builds one payload (`targetUrl = /courses/${slug}`), and delivers independently via `inAppDeliveryAdapter` and `emailDeliveryAdapter` with atomic `(userId, channel, periodKey)` deduplication, stale-lock recovery, and bounded retries.
- **Single Active Worker (`studyReminderV2Worker.ts`):** Scheduling & orchestration only, overlap guard, bounded concurrency (`5`), batch limit (`50`), `timer.unref()`, and graceful shutdown drain.
