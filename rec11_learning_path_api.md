# TMdemy Recommendation Service — REC-11 Personalized Learning Path API Specification

**Version:** 1.0.0  
**Service:** `tmdemy-recommendation-service`  
**Endpoint:** `POST /api/v1/recommendations/learning-path`  
**Protocol:** HTTP/1.1, JSON  
**Authentication:** Mandatory Shared Secret Header (`X-API-Key`)  
**Interactive Docs:** Swagger UI at `/docs`, ReDoc at `/redoc`  

---

## 1. Overview

The **REC-11 Personalized Learning Path** endpoint generates a structured, monotonically sequenced multi-stage curriculum tailored to a learner's career goal, topic/category preferences, starting proficiency level, weekly study commitment, and historical course progress.

Key algorithmic guarantees:
1. **Strict Monotonic Pedagogical Progression:** A lower-difficulty course never appears after a higher-difficulty course (`BEGINNER` $\le$ `INTERMEDIATE` $\le$ `ADVANCED`), respecting the learner's starting `current_level`.
2. **Dual-Channel Retrieval + RRF Fusion:** Combines BM25 lexical matching and 384-d Multilingual E5 Small semantic similarity (`depth=120`) fused via Reciprocal Rank Fusion ($k=60$).
3. **Completion Exclusion & In-Progress Prioritization:** Strictly excludes completed courses (`progress >= 100` or `status == "COMPLETED"`) and places relevant in-progress courses (`0 < progress < 100`, non-canceled) at the beginning of their matching stage with remaining study hours scaled by `(1 - current_progress / 100)`.
4. **Within-Stage MMR Diversification:** Applies Maximal Marginal Relevance ($\lambda = 0.75$) within each stage to ensure consecutive courses teach complementary skills rather than near-duplicate topics.
5. **Zero Duplicate Memory Footprint:** Reuses the preloaded `HybridRecommenderService` singleton artifacts in `app.state`.

---


## 2. Authentication & Headers

| Header | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `X-API-Key` | String | Yes | Must match `RECOMMENDATION_API_KEY` configured in `.env`. Verified via constant-time `secrets.compare_digest`. |
| `Content-Type` | String | Yes | `application/json` |

---

## 3. Endpoint Reference

### `POST /api/v1/recommendations/learning-path`

#### 3.1 Request Schema (`LearningPathRequest`)

| Field | Type | Required | Default | Constraints | Description |
| :--- | :--- | :---: | :---: | :--- | :--- |
| `target_goal` | `string \| null` | Conditional* | `null` | Max 300 chars | Free-text learning or career goal (e.g. `"Trở thành Fullstack React & Node.js Developer"`). |
| `preferred_category_names` | `string[]` | Conditional* | `[]` | Trimmed non-empty strings | Explicit preferred category names (e.g. `["Lập trình web"]`). |
| `preferred_topics` | `string[]` | Conditional* | `[]` | Trimmed non-empty strings | Explicit technology or topic keywords (e.g. `["React", "Node.js"]`). |
| `current_level` | `enum` | No | `"BEGINNER"` | `"BEGINNER" \| "INTERMEDIATE" \| "ADVANCED"` | Starting proficiency level; establishes the difficulty floor. |
| `weekly_hours` | `float` | No | `6.0` | $1.0 \le \text{weekly\_hours} \le 60.0$ | Weekly study time commitment for timeline estimation. |
| `max_courses` | `int` | No | `6` | $2 \le \text{max\_courses} \le 15$ | Maximum number of sequential courses in the path. |
| `profile` | `LearnerProfile \| null` | Conditional* | `null` | Same schema as REC-06/REC-08 | Learner interaction history (`interactions`, `completed_course_ids`, preferences). |

> [!IMPORTANT]
> **\*Minimum Signal Validation:** At least one of `target_goal`, `preferred_category_names`, `preferred_topics`, or non-empty `profile.interactions` / profile preferences must be provided; otherwise FastAPI returns **HTTP 422**.

#### 3.2 Example Request Payload

```json
{
  "target_goal": "Lập trình Web Fullstack với React và Node.js",
  "preferred_category_names": ["Lập trình web"],
  "preferred_topics": ["React", "Node.js", "TypeScript"],
  "current_level": "BEGINNER",
  "weekly_hours": 6.0,
  "max_courses": 6,
  "profile": {
    "user_id": "usr-learner-fullstack-01",
    "preferred_category_names": ["Lập trình web"],
    "interactions": [
      {
        "course_id": "ded08074-6374-5c71-9d28-6141fdf02531",
        "progress": 45,
        "status": "ACTIVE",
        "rating": 5
      }
    ]
  }
}
```

#### 3.3 Response Schema (`LearningPathResponse`)

| Field | Type | Description |
| :--- | :--- | :--- |
| `strategy_used` | `enum` | `"goal_driven_path"`, `"profile_guided_path"`, or `"hybrid_goal_profile_path"` |
| `current_level` | `string` | Learner starting proficiency level |
| `target_goal` | `string \| null` | Echoed cleaned target goal |
| `total_courses` | `int` | Total number of courses in `steps` |
| `total_estimated_hours` | `float` | Sum of remaining `estimated_hours` across all steps |
| `estimated_weeks` | `float` | `round(total_estimated_hours / weekly_hours, 1)` |
| `total_estimated_price` | `float` | Sum of course prices across all steps (VND) |
| `milestones` | `LearningPathMilestone[]` | Aggregated stage summaries (`stage_index`, `stage_label`, `target_level`, `course_count`, `estimated_hours`, `estimated_weeks`) |
| `steps` | `LearningPathStep[]` | Monotonically sequenced course steps (`step_order`, `stage_index`, `stage_label`, `course_id`, `title`, `category_name`, `category_id`, `level`, `price`, `is_in_progress`, `current_progress`, `estimated_hours`, `relevance_score`, `explanation`) |
| `models_used` | `string[]` | `["bm25", "e5_small"]` |
| `inference_latency_ms` | `float` | Internal sequencing computation latency in milliseconds |

#### 3.4 Example Response Payload (`200 OK`)

```json
{
  "strategy_used": "hybrid_goal_profile_path",
  "current_level": "BEGINNER",
  "target_goal": "Lập trình Web Fullstack với React và Node.js",
  "total_courses": 6,
  "total_estimated_hours": 68.4,
  "estimated_weeks": 11.4,
  "total_estimated_price": 2744000.0,
  "milestones": [
    {
      "stage_index": 1,
      "stage_label": "Giai đoạn 1: Nền tảng (Beginner)",
      "target_level": "BEGINNER",
      "course_count": 2,
      "estimated_hours": 12.4,
      "estimated_weeks": 2.1
    },
    {
      "stage_index": 2,
      "stage_label": "Giai đoạn 2: Ứng dụng thực tế (Intermediate)",
      "target_level": "INTERMEDIATE",
      "course_count": 2,
      "estimated_hours": 24.0,
      "estimated_weeks": 4.0
    },
    {
      "stage_index": 3,
      "stage_label": "Giai đoạn 3: Chuyên sâu (Advanced)",
      "target_level": "ADVANCED",
      "course_count": 2,
      "estimated_hours": 32.0,
      "estimated_weeks": 5.3
    }
  ],
  "steps": [
    {
      "step_order": 1,
      "stage_index": 1,
      "stage_label": "Giai đoạn 1: Nền tảng (Beginner)",
      "course_id": "ded08074-6374-5c71-9d28-6141fdf02531",
      "title": "xây dựng restful api chuyên nghiệp với node.js, express và typescript",
      "category_name": "Lập trình web",
      "category_id": "fc5d66a4-7468-5328-a6a9-16c3a9e49881",
      "level": "BEGINNER",
      "price": 299000.0,
      "is_in_progress": true,
      "current_progress": 45.0,
      "estimated_hours": 4.4,
      "relevance_score": 0.9921,
      "explanation": "Tiếp tục hoàn thành khóa học bạn đang học dở (45% tiến độ) ở Giai đoạn 1 (Nền tảng (Beginner)) thuộc danh mục Lập trình web để củng cố kiến thức trước khi chuyển sang bước tiếp theo."
    }
  ],
  "models_used": ["bm25", "e5_small"],
  "inference_latency_ms": 3.61
}
```
---

## 4. Error Status Codes

| Status Code | Error Condition | Response Shape |
| :---: | :--- | :--- |
| **`400`** | Application-level `ValueError` | `{"detail": "..."}` |
| **`401`** | Missing or invalid `X-API-Key` header | `{"detail": "Missing required API key in X-API-Key header."}` |
| **`422`** | Empty goal + profile, out-of-range `weekly_hours` / `max_courses`, invalid `current_level`, or `target_goal > 300` chars | `{"detail": "Request validation failed", "validation_errors": [...]}` |
| **`500`** | Unhandled internal server error (sanitized, no trace leakage) | `{"detail": "An unexpected internal error occurred while processing the recommendation request."}` |
| **`503`** | Engine not initialized or failed startup | `{"detail": "Recommendation engine is currently unavailable or failed initialization."}` |

---

## 5. cURL & PowerShell Examples

### cURL
```bash
curl -X POST "http://127.0.0.1:8000/api/v1/recommendations/learning-path" \
  -H "X-API-Key: $RECOMMENDATION_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "target_goal": "Lập trình Web Fullstack với React và Node.js",
    "preferred_category_names": ["Lập trình web"],
    "current_level": "BEGINNER",
    "weekly_hours": 6.0,
    "max_courses": 6
  }'
```

### Windows PowerShell
```powershell
$headers = @{
    "X-API-Key"    = $env:RECOMMENDATION_API_KEY
    "Content-Type" = "application/json"
}
$body = @{
    target_goal   = "Lập trình Web Fullstack với React và Node.js"
    current_level = "BEGINNER"
    weekly_hours  = 6.0
    max_courses   = 6
} | ConvertTo-Json

Invoke-RestMethod -Uri "http://127.0.0.1:8000/api/v1/recommendations/learning-path" `
    -Method Post -Headers $headers -Body $body
```
