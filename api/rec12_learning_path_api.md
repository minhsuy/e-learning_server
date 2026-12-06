# TMdemy Recommendation System — REC-12 Personalized Learning Path API Specification

**Version:** 1.0.0  
**Target Audience:** Next.js Frontend Engineers (`REC-13`), Mobile Developers  
**Base URL:** `/api/learning-paths`  
**Protocol:** HTTP/1.1, JSON  
**Backend:** Node.js + Express + Prisma (Gateway to Python REC-11 FastAPI Engine)  

---

## 1. Security, Authentication & Caching Invariants

- **Mandatory Authentication:** All 5 endpoints require a valid JWT access token via `Authorization: Bearer <access_token>` (`verifyAccessToken`).
- **Strict Identity Isolation:** `userId` is extracted exclusively from the verified JWT payload (`req.user.userId`). Client-supplied user IDs are never accepted.
- **No-Cache Policy:** Every response sets `Cache-Control: private, no-store`.
- **Zero PII Leakage:** Hydrated `course.author` objects strictly expose `{ id, _id, username, avatar, role }` and **never** include `author.email`.
- **Internal Infrastructure Shielding:** Python microservice host/port details and `X-API-Key` are never exposed in responses.

| Method | Endpoint | Access | Success Status | Purpose |
| :--- | :--- | :---: | :---: | :--- |
| `GET` | `/api/learning-paths/context` | Private (JWT) | `200 OK` | Retrieve learner history summary & auto-detected start level |
| `POST` | `/api/learning-paths/generate` | Private (JWT) | `200 OK` | Preview a hydrated learning path without saving |
| `POST` | `/api/learning-paths` | Private (JWT) | `201 Created` | Generate (or save validated steps) and persist as active path |
| `GET` | `/api/learning-paths/me` | Private (JWT) | `200 OK` | Retrieve active saved learning path with real-time progress sync |
| `DELETE` | `/api/learning-paths/:pathId` | Private (JWT) | `200 OK` | Delete a saved learning path owned by the learner |

---

## 2. Shared Request & Response Contracts

### 2.1 Generation Request Body (`POST /generate` & `POST /`)

| Field | Type | Required | Default | Constraints | Description |
| :--- | :--- | :---: | :---: | :--- | :--- |
| `target_goal` | `string \| null` | Conditional* | `null` | Max `300` chars | Free-text career or learning goal (e.g. `"Trở thành Fullstack React & Node.js Developer"`). |
| `preferred_category_names` | `string[] \| string` | Conditional* | `[]` | Max `10` items, each max `100` chars | Category names (array or comma-separated string). |
| `preferred_topics` | `string[] \| string` | Conditional* | `[]` | Max `10` items, each max `100` chars | Technology/topic keywords (array or comma-separated string). |
| `current_level` | `enum` | No | Auto (`recommendedStartLevel`) | `"BEGINNER" \| "INTERMEDIATE" \| "ADVANCED"` | Starting proficiency level (difficulty floor). When omitted, auto-detected via `GET /api/learning-paths/context`. |
| `weekly_hours` | `number` | No | `6.0` | `1` to `60` | Weekly study commitment for week estimation. |
| `max_courses` | `integer` | No | `6` | `2` to `15` | Maximum number of sequential courses in the path. |
| `strategy_used` | `string` | No (`POST /` only) | Auto | Max `50` chars | Optional strategy label when saving pre-generated `steps`. |
| `steps` | `SubmittedStep[]` | No (`POST /` only) | — | `1` to `15` items | Optional preview steps to persist directly (all `course_id` values are re-verified against live `APPROVED` non-destroyed PostgreSQL courses). |

> [!IMPORTANT]
> **\*Minimum Signal Rule:** When generating a path (no `steps` submitted), at least one of `target_goal`, `preferred_category_names`, `preferred_topics`, or existing learner activity (`enrollments` / `ratings` / `favorites` / `certificates`) must be present; otherwise returns `400 Bad Request`.

### 2.2 Hydrated Step Object (`HydratedLearningPathStep`)

| Field | Type | Description |
| :--- | :--- | :--- |
| `id` | `string` (optional) | `LearningPathItem` UUID (present on saved paths). |
| `step_order` | `integer` | Monotonic 1-based sequence index (`1..N`). |
| `stage_index` | `integer` | Pedagogical stage index (`1`, `2`, `3`). |
| `stage_label` | `string` | Display label (e.g., `"Giai đoạn 1: Nền tảng (Beginner)"`). |
| `course_id` | `string` (UUID) | Course primary key UUID. |
| `course` | `HydratedRecommendationCourse` | Live PostgreSQL course card DTO (`id`, `_id`, `title`, `slug`, `image`, `price`, `oldPrice`, `level`, `type`, `view`, `sold`, `category`, `author` without `email`). |
| `estimated_hours` | `number` | Baseline estimated study hours for this step. |
| `relevance_score` | `number` | Hybrid relevance score (`0..1`, rounded to 4 decimals). |
| `explanation` | `string` | Vietnamese explanation of why this course fits the step. |
| `isEnrolled` | `boolean` | `true` if learner has an active/completed enrollment or certificate. |
| `isCompleted` | `boolean` | `true` if enrollment is `COMPLETED`, `progress >= 100`, `completedAt != null`, or certificate exists. |
| `currentProgress` | `number` | Live completion percentage (`0..100`). |
| `remainingEstimatedHours` | `number` | `0` if completed, else `round(estimated_hours * (1 - currentProgress / 100), 1)`. |
| `stepStatus` | `enum` | `"COMPLETED" \| "IN_PROGRESS" \| "UP_NEXT" \| "LOCKED_RECOMMENDED"` |

#### `stepStatus` State Machine Rules
Evaluated sequentially across steps `1..N`:
1. `isCompleted === true` → **`COMPLETED`**
2. Else if `isEnrolled && currentProgress > 0` → **`IN_PROGRESS`**
3. Else if no earlier step has been assigned `UP_NEXT` → **`UP_NEXT`**
4. Else → **`LOCKED_RECOMMENDED`**

---

## 3. Endpoint Details

### 3.1 `POST /api/learning-paths/generate` — Preview Learning Path

Generates a hydrated learning path preview via Python REC-11 without writing to PostgreSQL.

#### Example Request
```http
POST /api/learning-paths/generate HTTP/1.1
Authorization: Bearer <access_token>
Content-Type: application/json

{
  "target_goal": "Trở thành Fullstack React & Node.js Developer",
  "preferred_category_names": ["Lập trình web"],
  "preferred_topics": ["React", "Node.js", "TypeScript"],
  "current_level": "BEGINNER",
  "weekly_hours": 8,
  "max_courses": 6
}
```

#### Example Response (`200 OK`)
```json
{
  "success": true,
  "statusCode": 200,
  "data": {
    "strategy_used": "hybrid_goal_profile_path",
    "current_level": "BEGINNER",
    "target_goal": "Trở thành Fullstack React & Node.js Developer",
    "weekly_hours": 8,
    "preferred_category_names": ["Lập trình web"],
    "preferred_topics": ["React", "Node.js", "TypeScript"],
    "total_courses": 3,
    "total_estimated_hours": 40,
    "estimated_weeks": 5,
    "total_estimated_price": 1499000,
    "milestones": [
      {
        "stage_index": 1,
        "stage_label": "Giai đoạn 1: Nền tảng (Beginner)",
        "target_level": "BEGINNER",
        "course_count": 1,
        "estimated_hours": 10,
        "estimated_weeks": 1.3
      }
    ],
    "steps": [
      {
        "step_order": 1,
        "stage_index": 1,
        "stage_label": "Giai đoạn 1: Nền tảng (Beginner)",
        "course_id": "ded08074-6374-5c71-9d28-6141fdf02531",
        "course": {
          "id": "ded08074-6374-5c71-9d28-6141fdf02531",
          "_id": "ded08074-6374-5c71-9d28-6141fdf02531",
          "title": "Nền tảng React & TypeScript",
          "slug": "nen-tang-react-typescript",
          "image": "https://cdn.tmdemy.vn/courses/react-ts.jpg",
          "price": 299000,
          "oldPrice": 499000,
          "level": "BEGINNER",
          "type": "PAID",
          "view": 120,
          "sold": 45,
          "category": {
            "id": "fc5d66a4-7468-5328-a6a9-16c3a9e49881",
            "_id": "fc5d66a4-7468-5328-a6a9-16c3a9e49881",
            "name": "Lập trình web",
            "slug": "lap-trinh-web"
          },
          "author": {
            "id": "13608f92-8acf-53e3-adcb-0d832e9cb1d4",
            "_id": "13608f92-8acf-53e3-adcb-0d832e9cb1d4",
            "username": "teacher02",
            "avatar": "",
            "role": "TEACHER"
          }
        },
        "estimated_hours": 10,
        "relevance_score": 0.9512,
        "explanation": "Khóa học nền tảng phù hợp với mục tiêu Fullstack.",
        "isEnrolled": false,
        "isCompleted": false,
        "currentProgress": 0,
        "remainingEstimatedHours": 10,
        "stepStatus": "UP_NEXT"
      }
    ],
    "models_used": ["bm25", "e5_small"],
    "inference_latency_ms": 4.25
  }
}
```

---

### 3.2 `POST /api/learning-paths` — Save Active Learning Path

Atomically deactivates any previously active path (`is_active = false`) for the authenticated user and persists the newly generated (or submitted and verified) learning path as active (`201 Created`).

#### Example Response (`201 Created`)
```json
{
  "success": true,
  "statusCode": 201,
  "data": {
    "id": "8a4f0a34-2e8c-4b75-9a90-2b305d213d9e",
    "_id": "8a4f0a34-2e8c-4b75-9a90-2b305d213d9e",
    "user_id": "123e4567-e89b-12d3-a456-426614174000",
    "target_goal": "Trở thành Fullstack React & Node.js Developer",
    "current_level": "BEGINNER",
    "weekly_hours": 8,
    "preferred_category_names": ["Lập trình web"],
    "preferred_topics": ["React", "Node.js", "TypeScript"],
    "strategy_used": "hybrid_goal_profile_path",
    "is_active": true,
    "created_at": "2026-11-24T13:55:00.000Z",
    "updated_at": "2026-11-24T13:55:00.000Z",
    "total_courses": 3,
    "total_estimated_hours": 40,
    "estimated_weeks": 5,
    "total_estimated_price": 1499000,
    "completedCoursesCount": 0,
    "overallProgressPercent": 0,
    "remainingHours": 40,
    "remainingWeeks": 5,
    "milestones": [],
    "steps": []
  }
}
```

---

### 3.3 `GET /api/learning-paths/me` — Get Active Learning Path with Live Progress Sync

Loads the user's currently active saved learning path, batch-hydrates live approved courses, and computes real-time progress metrics from `enrollments` and `certificates`.

- **When no active path exists (`200 OK`):**
```json
{
  "success": true,
  "statusCode": 200,
  "data": {
    "path": null
  }
}
```

- **When an active path exists (`200 OK`):**
```json
{
  "success": true,
  "statusCode": 200,
  "data": {
    "path": {
      "id": "8a4f0a34-2e8c-4b75-9a90-2b305d213d9e",
      "_id": "8a4f0a34-2e8c-4b75-9a90-2b305d213d9e",
      "total_courses": 3,
      "completedCoursesCount": 1,
      "overallProgressPercent": 33.3,
      "remainingHours": 30,
      "remainingWeeks": 3,
      "milestones": [],
      "steps": []
    }
  }
}
```

---

### 3.4 `DELETE /api/learning-paths/:pathId` — Delete Saved Learning Path

Verifies strict `(pathId, userId)` ownership and cascade-deletes all child `learning_path_items`.

#### Example Response (`200 OK`)
```json
{
  "success": true,
  "statusCode": 200,
  "message": "Learning path deleted successfully.",
  "data": {
    "deletedPathId": "8a4f0a34-2e8c-4b75-9a90-2b305d213d9e"
  }
}
```

---

### 3.5 `GET /api/learning-paths/context` — Learner Profile Context & Auto-Detected Start Level

Summarizes the authenticated learner's approved course interactions (`enrollments`, `certificates`, `ratings`, `favorite_courses`) and computes a smart `recommendedStartLevel` to pre-fill the REC-13 Learning Path wizard.

#### Auto-Detection Mapping
| `highestCompletedLevel` | `recommendedStartLevel` |
| :---: | :---: |
| `null` (no completed courses) | `"BEGINNER"` |
| `"BEGINNER"` | `"INTERMEDIATE"` |
| `"INTERMEDIATE"` | `"ADVANCED"` |
| `"ADVANCED"` | `"ADVANCED"` |

#### Example Request
```http
GET /api/learning-paths/context HTTP/1.1
Authorization: Bearer <access_token>
```

#### Example Response (`200 OK`)
```json
{
  "success": true,
  "statusCode": 200,
  "data": {
    "hasLearningHistory": true,
    "interactionCount": 4,
    "completedCoursesCount": 2,
    "inProgressCoursesCount": 1,
    "highestCompletedLevel": "BEGINNER",
    "recommendedStartLevel": "INTERMEDIATE",
    "detectionReason": "AI nhận diện bạn đã hoàn thành 2 khóa Cơ bản — gợi ý tiếp nối ở mức Trung cấp (Intermediate).",
    "topCategories": ["Lập trình web"]
  }
}
```

---

## 4. Error Status Codes

| Status Code | Trigger Condition | Example Response |
| :---: | :--- | :--- |
| **`400`** | Validation error (`express-validator`), missing minimum signal, or invalid UUID `:pathId` | `{"errors": {"weekly_hours": "weekly_hours must be a number between 1 and 60"}}` or `{"success": false, "statusCode": 400, "message": "..."}` |
| **`401`** | Missing, invalid, or expired Bearer JWT | `{"success": false, "error": "Access Token is missing!"}` |
| **`404`** | Learning path not found or not owned by authenticated user | `{"success": false, "statusCode": 404, "message": "Learning path not found."}` |
| **`502`** | Upstream Python microservice returned malformed JSON, schema mismatch, or 5xx | `{"success": false, "statusCode": 502, "message": "Recommendation service returned an upstream error."}` |
| **`503`** | Recommendation service disabled, unreachable, missing API key, or not ready | `{"success": false, "statusCode": 503, "message": "Recommendation service is temporarily unavailable."}` |
| **`504`** | Python microservice request exceeded `RECOMMENDATION_TIMEOUT_MS` | `{"success": false, "statusCode": 504, "message": "Recommendation service request timed out after 5000ms."}` |
