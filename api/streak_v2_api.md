# TMDEMY — Streak V2 Backend API Reference (Phases 1 & 2)

> **Timezone Standard:** `Asia/Ho_Chi_Minh` (`UTC+7`) for all calendar day boundaries, effective streak expiry, Monday–Sunday (`T2..CN`) weekly grids, and historical calendars.
> **Authentication:** Required (`Authorization: Bearer <access_token>`) on all `/api/users/me/*` endpoints.
> **Caching:** All personal gamification read endpoints return `Cache-Control: private, no-store`.
> **Architecture:** `Router -> Middleware (verifyAccessToken + express-validator) -> Controller -> Service -> Functional Repository -> Prisma/PostgreSQL`.

---

## 1. Status Enums & Business Rules

### 1.1. Effective Streak Health Status (`StreakStatus`)

Computed dynamically at read time via `computeEffectiveStreakState()` in `Asia/Ho_Chi_Minh` (eliminating stale broken streaks without a midnight cron):

| Value | Condition (`diffInDays` from `lastActivityAt` to today) | `currentStreak` | `hasStudiedToday` | `isAtRisk` | `expiresAt` |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `NEW` | `lastActivityAt === null` (or `diff === 1` with `stored === 0`) | `0` | `false` | `false` | `null` |
| `ACTIVE_TODAY` | `diff <= 0` (studied today) | `stored` | `true` | `false` | Tomorrow `23:59:59.999+07:00` (if `stored > 0`) |
| `AT_RISK` | `diff === 1` and `stored > 0` (studied yesterday, not yet today) | `stored` | `false` | `true` | Today `23:59:59.999+07:00` |
| `BROKEN` | `diff >= 2` (missed at least 1 full calendar day) | `0` | `false` | `false` | `null` (`longestStreak` preserved) |

### 1.2. Weekly & Calendar Day Statuses

- **`StreakDayStatus` (persisted in `user_daily_streak_logs`):**
  - `COMPLETED` — Learner completed at least 1 meaningful learning activity (`LESSON_COMPLETED`, `QUIZ_COMPLETED`, or `CODING_EXERCISE_COMPLETED`) on that calendar date.
  - `FROZEN` — Streak shield protected that calendar date (reserved for Streak Freeze).
- **`StreakWeeklyDayStatus` (`weeklyActivity[]` in `GET /api/users/me/streak`):**
  - `COMPLETED` | `FROZEN` | `TODAY_PENDING` | `MISSED` | `FUTURE`
- **`StreakCalendarDayStatus` (`days[]` in `GET /api/users/me/streak/calendar`):**
  - `COMPLETED` | `FROZEN` | `TODAY_PENDING` | `MISSED`

### 1.3. Day Labels (`dayLabel`)

Ordered Monday through Sunday in Vietnamese:
`T2` (Mon), `T3` (Tue), `T4` (Wed), `T5` (Thu), `T6` (Fri), `T7` (Sat), `CN` (Sun).

### 1.4. Milestones (`milestones`)

- `thresholds`: `[3, 7, 14, 30, 60, 100]`
- `achievedMilestones`: all thresholds `<= Math.max(currentStreak, longestStreak)`
- `nextMilestone`: smallest threshold strictly `> currentStreak` (or `null` when `currentStreak >= 100`)
- `daysToNextMilestone`: `nextMilestone !== null ? nextMilestone - currentStreak : 0`

---

## 2. Read Endpoints

### 2.1. `GET /api/users/me/streak`

Returns the authenticated learner's effective streak state, real Monday–Sunday (`T2..CN`) weekly activity for the current `Asia/Ho_Chi_Minh` week, and milestone progression.

- **Auth:** Bearer Access Token (`401 Unauthorized` if missing/invalid)
- **Headers:** `Cache-Control: private, no-store`

**Response `200 OK`:**
```json
{
  "success": true,
  "message": "Fetched user streak successfully",
  "data": {
    "userId": "8f3c2d10-1111-4222-8333-444455556666",
    "currentStreak": 3,
    "longestStreak": 12,
    "lastActivityAt": "2026-12-01T08:30:00.000Z",
    "timezone": "Asia/Ho_Chi_Minh",
    "status": "ACTIVE_TODAY",
    "hasStudiedToday": true,
    "isAtRisk": false,
    "expiresAt": "2026-12-02T16:59:59.999Z",
    "weeklyActivity": [
      {
        "date": "2026-11-30",
        "dayLabel": "T2",
        "status": "COMPLETED",
        "activityCount": 2,
        "lessonCount": 2,
        "quizCount": 0,
        "codingCount": 0,
        "xpAwarded": 20,
        "isToday": false
      },
      {
        "date": "2026-12-01",
        "dayLabel": "T3",
        "status": "COMPLETED",
        "activityCount": 2,
        "lessonCount": 1,
        "quizCount": 1,
        "codingCount": 0,
        "xpAwarded": 20,
        "isToday": true
      },
      {
        "date": "2026-12-02",
        "dayLabel": "T4",
        "status": "FUTURE",
        "activityCount": 0,
        "lessonCount": 0,
        "quizCount": 0,
        "codingCount": 0,
        "xpAwarded": 0,
        "isToday": false
      }
    ],
    "milestones": {
      "thresholds": [3, 7, 14, 30, 60, 100],
      "achievedMilestones": [3, 7],
      "nextMilestone": 7,
      "daysToNextMilestone": 4
    }
  }
}
```

---

### 2.2. `GET /api/users/me/streak/calendar`

Returns the authenticated learner's real daily streak calendar over an inclusive trailing window ending today (`Asia/Ho_Chi_Minh`).

- **Auth:** Bearer Access Token (`401 Unauthorized` if missing/invalid)
- **Headers:** `Cache-Control: private, no-store`
- **Query Parameters:**
  - `days` (optional integer): `7..90`, default `30`. Returns `400 Bad Request` if outside `7..90` or non-integer.

**Response `200 OK`:**
```json
{
  "success": true,
  "message": "Fetched streak calendar successfully",
  "data": {
    "startDate": "2026-11-02",
    "endDate": "2026-12-01",
    "timezone": "Asia/Ho_Chi_Minh",
    "totalActiveDays": 9,
    "currentStreak": 3,
    "longestStreak": 12,
    "days": [
      {
        "date": "2026-11-02",
        "dayLabel": "T2",
        "status": "COMPLETED",
        "streakDayNumber": 1,
        "activityCount": 2,
        "lessonCount": 2,
        "quizCount": 0,
        "codingCount": 0,
        "xpAwarded": 20,
        "isToday": false
      },
      {
        "date": "2026-12-01",
        "dayLabel": "T3",
        "status": "TODAY_PENDING",
        "streakDayNumber": 0,
        "activityCount": 0,
        "lessonCount": 0,
        "quizCount": 0,
        "codingCount": 0,
        "xpAwarded": 0,
        "isToday": true
      }
    ]
  }
}
```

**Error Responses:**
- `400 Bad Request`: Invalid `days` query parameter (`{ "errors": { "days": "days must be an integer between 7 and 90" } }`).
- `401 Unauthorized`: Missing or invalid JWT access token.
- `404 Not Found`: User record does not exist.

---

### 2.3. Related Consistent Read Endpoints

- `GET /api/users/me/xp-summary` — Returns effective `currentStreak` via `computeEffectiveStreakState()` with `Cache-Control: private, no-store`.
- `GET /api/leaderboard` & `GET /api/users/me/leaderboard-position` — Computes effective `currentStreak` in PostgreSQL SQL using `Asia/Ho_Chi_Minh` (`<= 1` calendar day).

---

## 3. Write-Path Additive `streak` Payloads (For Instant Frontend Sync)

All three meaningful learning triggers atomically update `users` (streak + XP), `user_course_activities`, and `user_daily_streak_logs` and include an additive `streak` object in their response `data`:

1. `POST /api/progress/complete` (when completing a lesson for the first time) -> `data.streak`
2. `POST /api/submissions` (quiz submission) -> `data.streak`
3. `POST /api/coding-exercises/:id/submit` (when submission status is `ACCEPTED`) -> `data.streak`

**Shape of `data.streak` (when present):**
```json
{
  "currentStreak": 4,
  "longestStreak": 12,
  "dailyXpAwarded": 20,
  "isFirstActivityToday": true,
  "lastActivityAt": "2026-12-01T08:30:00.000Z"
}
```
> Frontend Phase 3 can inspect `data.streak.isFirstActivityToday === true` to show a celebration toast (`+1 ngày Streak! +20 XP`) and immediately refresh `GamificationContext` without waiting for a full page reload.
