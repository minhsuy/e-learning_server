# TMDEMY — Study Reminder V2 Backend API Reference

> **Base Path:** `/api/study-reminders`
> **Authentication:** Required (`Authorization: Bearer <access_token>`) on all endpoints.
> **Caching:** All responses set `Cache-Control: private, no-store`.
> **Architecture:** `Router -> Middleware (verifyAccessToken + express-validator) -> Controller -> Service -> Functional Repository -> Prisma/PostgreSQL`.

---

## Non-Negotiable V2 Business Rules

1. **Real Enrollment Only:** Target courses MUST come exclusively from active user `Enrollment` records (`status = ACTIVE`, `0 <= progress < 100`, `completedAt = null`, `Course.status = APPROVED`, `Course.isDestroyed = false`, non-empty `slug`, and no completion `Certificate` for `(userId, courseId)`).
2. **Zero LearningPath / Roadmap Coupling:** `LearningPath` and `Roadmap` courses without an eligible enrollment are never targeted, and CTA links NEVER fall back to `/roadmap`.
3. **One Course Per Execution:** At most ONE eligible enrolled course is deterministically selected per execution and shared across both In-App (`metadata.targetUrl = "/courses/" + slug`) and Email (`${URL_CLIENT}/courses/${slug}`):
   - **Priority 1 (`IN_PROGRESS`, `0 < progress < 100`):** Oldest course-specific `lastActivityAt` ASC (`null` first) -> least recent `lastRemindedAt` ASC (`null` first) -> oldest `Enrollment.createdAt` ASC -> `courseId` ASC.
   - **Priority 2 (`NOT_STARTED`, `progress === 0`):** Least recent `lastRemindedAt` ASC (`null` first) -> oldest `Enrollment.createdAt` ASC -> `courseId` ASC.
4. **Course-Specific Activity:** Meaningful learning actions (lesson completion/progress update, quiz submission, coding exercise completion) update `user_course_activities` per `(userId, courseId)`. Studying Course A never suppresses reminders for Course B.
5. **Trigger Priority:** `1. INACTIVITY_NUDGE` (selected course inactive `>= inactivityDaysThreshold` days) > `2. STREAK_AT_RISK` (verified streak `> 0` with `User.lastActivityAt` strictly yesterday in `Asia/Ho_Chi_Minh`) > `3. DAILY_STUDY` (due schedule & selected course not studied today).

---

## Endpoints

### 1. `GET /api/study-reminders/settings`

Returns the authenticated user's Study Reminder V2 settings (or defaults if not yet saved).

**Response `200 OK`:**
```json
{
  "success": true,
  "message": "Fetched study reminder settings successfully",
  "data": {
    "id": "uuid-or-null",
    "userId": "uuid",
    "isEnabled": true,
    "reminderTime": "20:00",
    "daysOfWeek": [1, 2, 3, 4, 5, 6, 7],
    "timezone": "Asia/Ho_Chi_Minh",
    "channelInApp": true,
    "channelEmail": false,
    "streakAtRiskEnabled": true,
    "inactivityDaysThreshold": 3,
    "nextRunAt": "2026-12-01T13:00:00.000Z",
    "lastRemindedAt": null,
    "createdAt": "2026-11-30T13:00:00.000Z",
    "updatedAt": "2026-11-30T13:00:00.000Z"
  }
}
```

---

### 2. `PUT /api/study-reminders/settings`

Creates or updates the authenticated user's Study Reminder V2 settings and recomputes `nextRunAt` in `Asia/Ho_Chi_Minh`.

**Request Body:**
```json
{
  "isEnabled": true,
  "reminderTime": "20:30",
  "daysOfWeek": [1, 3, 5],
  "channelInApp": true,
  "channelEmail": true,
  "streakAtRiskEnabled": true,
  "inactivityDaysThreshold": 3
}
```

**Validation (`400 Bad Request` on violation):**
- `reminderTime`: 24-hour `HH:mm` (`00:00`–`23:59`).
- `daysOfWeek`: Array of `1..7` unique ISO weekdays (`1 = Mon` … `7 = Sun`).
- `inactivityDaysThreshold`: Integer `2..14`.
- When `isEnabled = true`, at least one of `channelInApp` or `channelEmail` must be `true`.

---

### 3. `GET /api/study-reminders/preview-target`

Shows which enrolled course Study Reminder V2 currently prioritizes, the projected trigger type, and the selection explanation (read-only; creates zero activity or delivery rows).

**Response `200 OK`:**
```json
{
  "success": true,
  "message": "Computed study reminder target preview successfully",
  "data": {
    "hasEligibleCourse": true,
    "eligibleCourseCount": 2,
    "selectedCourse": {
      "courseId": "uuid",
      "slug": "nextjs-masterclass",
      "title": "Next.js Masterclass",
      "image": "https://...",
      "progress": 45,
      "ctaUrl": "/courses/nextjs-masterclass",
      "selectionTier": "IN_PROGRESS",
      "selectionReason": "Prioritized in-progress enrolled course (45%) with oldest course activity / least recent reminder.",
      "enrolledAt": "2026-11-15T08:00:00.000Z",
      "lastCourseActivityAt": "2026-11-26T09:00:00.000Z",
      "lastRemindedAt": null
    },
    "projectedTriggerType": "INACTIVITY_NUDGE",
    "wouldSkipReason": null,
    "selectionExplanation": "Prioritized in-progress enrolled course (45%) with oldest course activity / least recent reminder."
  }
}
```

When the learner has no eligible enrollment: `hasEligibleCourse: false`, `selectedCourse: null`, `wouldSkipReason: "NO_ELIGIBLE_ENROLLMENT"`.

---

### 4. `GET /api/study-reminders/history?limit=20`

Returns the authenticated user's recent delivery & skip audit entries (`limit` bounded `1..50`, default `20`). Each entry includes `selectedCourse` (`id`, `title`, `slug`, `image`), `reminderType`, `channel` (`IN_APP | EMAIL | SYSTEM`), `periodKey`, `status` (`CLAIMED | DELIVERED | SKIPPED | FAILED`), `attemptCount`, `skipOrFailureReason`, `metadata`, `claimedAt`, and `sentAt`.

---

### 5. `POST /api/study-reminders/test-trigger`

Triggers an isolated test execution using a unique `TEST:<uuid>` `periodKey` without mutating scheduled `nextRunAt` or `UserCourseActivity.lastRemindedAt`.

- Strictly enforces real `Enrollment` eligibility: if the user has no eligible enrolled course, returns `200 OK` with `outcome: "SKIPPED"`, `skipReason: "NO_ELIGIBLE_ENROLLMENT"`, `targetUrl: null`, `courseId: null`, `courseSlug: null`, `selectedCourse: null`, and sends zero In-App or Email notifications.
- When an eligible course exists, dispatches the identical `/courses/:slug` payload across enabled channels independently and returns both top-level `targetUrl: "/courses/" + slug` (plus `courseId`, `courseSlug`) and `selectedCourse` (`ctaUrl: "/courses/" + slug`) with per-channel outcomes.
