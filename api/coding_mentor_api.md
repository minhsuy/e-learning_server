# TMDEMY — AI Socratic Code Mentor Backend API Reference (`MENTOR-01`)

> **Base Path:** `/api/coding-exercises/:id/submissions/:submissionId/ai-mentor`  
> **Authentication:** Required (`Authorization: Bearer <access_token>`) on all endpoints.  
> **Caching Header:** All responses set `Cache-Control: private, no-store`.  
> **Persistence & Caching:** Feedback is cached 1-1 per `submissionId` in PostgreSQL (`coding_mentor_feedbacks`). Repeated calls on the same `submissionId` return immediately with `cached: true`, `$0` Gemini cost, and zero daily quota deduction.

---

## 1. Architecture, Security & Rate-Limit Invariants

1. **On-Demand Execution (Non-Blocking Submit):** AI Code Mentor is intentionally decoupled from `POST /api/coding-exercises/:id/submit` so grading stays fast (`~1.5–3s`) and resilient even if upstream Gemini APIs are temporarily degraded.
2. **Zero-Trust Hidden Test Protection:** Hidden test case `input`, `expectedOutput`, `actualOutput`, and `stdout` are **never** sent to Gemini and are scanned/redacted post-generation. `referenceSolution` is never queried or injected.
3. **Rate Limiting & Daily Quota:**
   - **Burst Rate Limiter (per `userId`):**
     - `POST .../ai-mentor`: `6` requests / `60s` (`429 Too Many Requests` with `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`).
     - `GET .../ai-mentor`: `30` requests / `60s`.
   - **Daily Quota (PostgreSQL, `Asia/Ho_Chi_Minh`):** `AI_CODE_MENTOR_DAILY_LIMIT` (default `25` fresh uncached generations per user per day). Cached reads (`GET` or cached `POST`) **never** count against quota and remain accessible even after the daily quota is reached.
   - **In-Flight Singleflight Deduplication:** Concurrent `POST` requests for the same `submissionId` share a single upstream Gemini call.
4. **Anti-Farming Clean Code Bonus XP:**
   - Awarded **at most once per `(userId, exerciseId)`** via deterministic `XPTransaction.eventKey = coding-clean-code-bonus:{userId}:{exerciseId}` (`XPTransactionType.CODING_CLEAN_CODE_BONUS`).
   - Fixed backend amounts (never chosen by LLM): `EASY = +5 XP`, `MEDIUM = +10 XP`, `HARD = +15 XP`.
   - Eligibility: `submission.status === 'ACCEPTED'` AND `scorecard.cleanCodeScore >= 8` AND `scorecard.isOptimalComplexity === true`.

---

## 2. Endpoints

### 2.1. `POST /api/coding-exercises/:id/submissions/:submissionId/ai-mentor`

Generates AI Socratic Code Mentor feedback for an eligible graded submission, or returns the persisted 1-1 cached result if already generated.

- **Path Params:**
  - `id` (UUID): Coding Exercise ID.
  - `submissionId` (UUID): Coding Submission ID belonging to `id`.
- **Authorization:**
  - Submission owner (`submission.userId === req.user.userId`) can generate and read feedback.
  - `ADMIN` and the Course Author (`TEACHER` where `course.authorId === req.user.userId`) have **read-only** access (returns cached feedback if present; returns `403 Forbidden` if uncached).
- **Mode Selection (Automatic from `submission.status`):**
  - `ACCEPTED` → `CLEAN_CODE_REVIEW`
  - `WRONG_ANSWER` | `TIME_LIMIT_EXCEEDED` | `MEMORY_LIMIT_EXCEEDED` | `RUNTIME_ERROR` | `COMPILATION_ERROR` → `SOCRATIC_DEBUG`
  - `PENDING` | `RUNNING` | `INTERNAL_ERROR` → `400 Bad Request`

#### Response `200 OK` — Mode 1: `SOCRATIC_DEBUG`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Generated AI Mentor feedback successfully",
  "data": {
    "id": "b1f2c3d4-0000-4000-8000-000000000001",
    "submissionId": "a1b2c3d4-0000-4000-8000-000000000002",
    "exerciseId": "c1d2e3f4-0000-4000-8000-000000000003",
    "cached": false,
    "mode": "SOCRATIC_DEBUG",
    "diagnosis": {
      "summary": "Hàm hiện tại dùng hai vòng lặp lồng nhau nên dễ vượt quá giới hạn thời gian khi đầu vào lớn.",
      "errorCategory": "ALGORITHMIC_COMPLEXITY",
      "suspectedArea": {
        "lineRange": "L3-L9",
        "construct": "Vòng lặp for lồng nhau tìm cặp tổng"
      }
    },
    "socraticQuestions": [
      "Khi đang xét phần tử x, có cấu trúc dữ liệu nào giúp kiểm tra (target - x) đã xuất hiện chưa trong O(1) không?",
      "Nếu mảng chứa hai phần tử giống nhau cùng tạo thành target, bạn nên kiểm tra bảng băm trước hay ghi vào bảng băm trước?"
    ],
    "nextStepHint": "Thử lưu các giá trị đã đi qua kèm chỉ số vào một Map trong một lần duyệt duy nhất.",
    "complexity": {
      "currentTime": "O(n^2)",
      "currentSpace": "O(1)",
      "targetTime": "O(n)",
      "targetSpace": "O(n)"
    },
    "bonusXp": {
      "eligible": false,
      "awarded": 0,
      "alreadyClaimed": false
    },
    "meta": {
      "modelId": "gemini-3.1-flash-lite",
      "promptVersion": "v1",
      "latencyMs": 1420,
      "createdAt": "2026-12-02T12:55:00.000Z",
      "dailyQuotaUsed": 1,
      "dailyQuotaLimit": 25
    }
  }
}
```

#### Response `200 OK` — Mode 2: `CLEAN_CODE_REVIEW`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Generated AI Mentor feedback successfully",
  "data": {
    "id": "b1f2c3d4-0000-4000-8000-000000000010",
    "submissionId": "a1b2c3d4-0000-4000-8000-000000000020",
    "exerciseId": "c1d2e3f4-0000-4000-8000-000000000003",
    "cached": false,
    "mode": "CLEAN_CODE_REVIEW",
    "scorecard": {
      "cleanCodeScore": 9,
      "maxScore": 10,
      "isOptimalComplexity": true,
      "estimatedTimeComplexity": "O(n)",
      "estimatedSpaceComplexity": "O(n)",
      "summary": "Lời giải đạt độ phức tạp tối ưu O(n), cấu trúc rõ ràng và xử lý tốt trường hợp biên."
    },
    "strengths": [
      "Sử dụng Map để giảm độ phức tạp thời gian xuống O(n).",
      "Kiểm tra điều kiện rỗng gọn gàng ngay đầu hàm."
    ],
    "refactoringSuggestions": [
      {
        "title": "Đặt tên biến tường minh hơn",
        "detail": "Đổi tên biến 'm' thành 'indexByValue' để tăng khả năng đọc hiểu.",
        "lineRange": "L2-L6"
      }
    ],
    "bonusXp": {
      "eligible": true,
      "awarded": 10,
      "alreadyClaimed": false,
      "reason": "Đạt Clean Code Score >= 8/10 và độ phức tạp tối ưu (+10 XP)!"
    },
    "meta": {
      "modelId": "gemini-3.1-flash-lite",
      "promptVersion": "v1",
      "latencyMs": 1280,
      "createdAt": "2026-12-02T12:56:00.000Z",
      "dailyQuotaUsed": 2,
      "dailyQuotaLimit": 25
    }
  }
}
```

---

### 2.2. `GET /api/coding-exercises/:id/submissions/:submissionId/ai-mentor`

Fetches cached AI Mentor feedback for a submission without triggering Gemini or deducting daily quota.

- **Authorization:** Submission owner, `ADMIN`, or Course Author (`TEACHER`).
- **Response `200 OK` (Cached):** Same `data` shape as `POST` above with `cached: true`.
- **Response `200 OK` (Not yet generated):**
```json
{
  "success": true,
  "statusCode": 200,
  "message": "No AI Mentor feedback cached for this submission yet",
  "data": null
}
```

---

## 3. HTTP Status Codes & Error Contract

| Status Code | Meaning | Typical Cause |
| :---: | :--- | :--- |
| `200` | OK | Feedback returned (fresh or cached), or `data: null` on `GET` miss. |
| `400` | Bad Request | Invalid UUID param, or submission status is `PENDING` / `RUNNING` / `INTERNAL_ERROR`. |
| `401` | Unauthorized | Missing or expired JWT Bearer token. |
| `403` | Forbidden | Requester is not the submission owner / Admin / Course Author, or read-only viewer tried `POST` on an uncached submission. |
| `404` | Not Found | Submission does not exist or does not belong to `:id` exercise. |
| `429` | Too Many Requests | Burst rate limit (`6/min` POST, `30/min` GET) or daily uncached quota (`25/day`) exceeded. |
| `502` | Bad Gateway | Upstream Gemini returned malformed/non-schema JSON or invalid credentials. |
| `503` | Service Unavailable | Upstream Gemini API overloaded (`503`), rate-limited (`429`), or timed out (`AI_CODE_MENTOR_TIMEOUT_MS`). |

---

## 4. Enum Reference for Frontend Phase 2

- **`mode`:** `'SOCRATIC_DEBUG' | 'CLEAN_CODE_REVIEW'`
- **`diagnosis.errorCategory`:** `'ALGORITHMIC_COMPLEXITY' | 'LOGIC_EDGE_CASE' | 'RUNTIME_BUG' | 'SYNTAX_ERROR'`
- **`XPTransactionType` (extended):** `'LESSON_COMPLETED' | 'QUIZ_COMPLETED' | 'DAILY_STREAK' | 'CODING_EXERCISE_COMPLETED' | 'CODING_CLEAN_CODE_BONUS'`
