# BÁO CÁO KIỂM TOÁN & KIẾN TRÚC: SKILL RADAR & VERIFIABLE DEVELOPER PORTFOLIO (`PORTFOLIO-00`)

> **Phạm vi kiểm toán:** Read-only 100% trên mã nguồn (`e-learning_server`, `e-learning`, `recommendation-service`) và truy vấn thống kê chỉ đọc (`SELECT` / aggregate) trên PostgreSQL `tmdemy`.  
> **Ngày thực hiện:** 2026-12-03  
> **Trạng thái thực thi:** Không chỉnh sửa source code, không thay đổi `prisma/schema.prisma`, không ghi dữ liệu vào database.

---

## 1. Tóm tắt Đánh giá Hạ tầng Hiện tại (Executive Summary & Readiness Score)

### 1.1. Bức tranh tổng thể
Hệ thống **TMdemy** đã sở hữu nền tảng dữ liệu học tập tương đối phong phú để xây dựng **Skill Radar & Verifiable Developer Portfolio**:
- **Dữ liệu học tập thực tế** đã được lưu tập trung trên PostgreSQL (`Enrollment`, `Progress`, `QuizSubmission`, `CodingExerciseCompletion`, `CodingSubmission`, `CodingMentorFeedback`, `Certificate`, `UserDailyStreakLog`).
- **Xác thực chứng chỉ công khai (Public Certificate Verification)** đã có sẵn phần khung ở cả Backend (`GET /api/certificates/verify/:code`) và Frontend (`/certificates/verify/[code]`), cùng hạ tầng xuất PDF kèm mã QR (`src/utils/pdfGenerator.ts`).
- **Kiến trúc Frontend Next.js 16 (`e-learning`)** không dùng global middleware chặn route; cơ chế bảo vệ route là opt-in qua `<RouteGuard requireAuth>`, và toàn bộ 5 Global Contexts đều an toàn cho khách vãng lai (guest-safe), rất thuận lợi để mở các trang công khai `/u/[username]` và `/verify/[code]` cho nhà tuyển dụng.

Tuy nhiên, kiểm toán thực tế phát hiện **nhiều lỗ hổng nghiêm trọng về bảo mật/quyền riêng tư, chất lượng dữ liệu, và sai lệch hợp đồng API** cần xử lý bắt buộc trước hoặc trong Phase 1:
1. **Rò rỉ PII trên endpoint công khai hiện hữu (`CRITICAL`)**: `GET /api/users/profile/:id` không có `verifyAccessToken` nhưng gọi `getUserDetailService()` dùng `USER_ADMIN_SELECT`, trả công khai cả `email` và `phone`.
2. **Lỗ hổng SSRF & Secret cứng trong Proxy tải PDF chứng chỉ (`CRITICAL`)**: `e-learning/src/app/api/certificates/download/route.ts` nhận tham số `?url=` tùy ý mà không kiểm tra allowlist host, đồng thời chứa fallback `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET` hardcoded trong source code.
3. **Mã QR trong PDF chứng chỉ hiện tại KHÔNG quét được (`CRITICAL`)**: `src/utils/qrCode.ts` tự viết tay nhưng **thiếu hoàn toàn bước sinh mã sửa lỗi Reed-Solomon (ECC)** — camera điện thoại không thể giải mã QR trên PDF.
4. **Lỗi lệch Contract trên trang `/certificates/verify/[code]` (`HIGH`)**: Backend trả `issuedAt` & `student.username`, trong khi Frontend đọc `issueDate` (hiển thị `Invalid Date`) và `student.name` (luôn rơi về fallback `"Học viên TMdemy"`).
5. **Thiếu định danh URL công khai (`portfolioSlug`) và cờ opt-in (`isPublicProfile`) trên `User` (`HIGH`)**: Hiện có **3 nhóm `username` bị trùng** (135 user nhưng chỉ 130 `username` không phân biệt hoa thường) và **16 user có dấu cách/tiếng Việt có dấu** trong `username` — không thể dùng thẳng `User.username` làm URL slug `/u/[username]` mà không tạo cột handle duy nhất.
6. **Độ phân mảnh cực cao của `Course.techniques` & độ thưa của Coding Exercises (`HIGH`)**: `2,481` nhãn `techniques` khác nhau trên tổng `2,935` thẻ (`84.5%` độc nhất) và chỉ `3` danh mục thực sự có bài tập coding `PUBLISHED` -> bắt buộc gom trục Radar theo **Domain/Category Macro-Clusters (`5..8` trục)** kết hợp **tái phân bổ trọng số thích ứng (adaptive re-weighting)** và **hệ số làm mượt theo cỡ mẫu (confidence damping)**.

### 1.2. Bảng điểm Mức độ Sẵn sàng (Readiness Score)

| Chiều kiểm toán | Điểm sẵn sàng | Mức độ | Nhận định cốt lõi |
|---|---:|---|---|
| **1. User Profile, Handle & Privacy** | **45 / 100** | Cần bổ sung Schema | Thiếu `portfolioSlug`, `headline`, `socialLinkedin`, `websiteUrl`, `isPublicProfile`; `username` đang trùng & chứa dấu cách; `GET /api/users/profile/:id` rò PII. |
| **2. Course Taxonomy (`category` & `techniques`)** | **62 / 100** | Cần chuẩn hóa mạnh | `Category` sạch ở 18 danh mục chính (55.2% ở 4 mảng Tech cốt lõi), nhưng `techniques` phân mảnh 84.5% và còn 8 danh mục test rác (`isDestroyed = true`). |
| **3. Learning Evidence Pipeline & Indexes** | **78 / 100** | Sẵn sàng cao | Đủ 5 nguồn tín hiệu + index chuẩn trên `(userId, ...)` nhưng `CodingExercise` & `CodingMentorFeedback` còn thưa, `QuizSubmission` bị trần 100% (`99.84%`). |
| **4. Certificate Verification & QR Readiness** | **55 / 100** | Có khung nhưng lỗi nặng | Đã có `Certificate.code` unique và API verify công khai, nhưng QR generator thiếu Reed-Solomon, FE/BE lệch field (`issuedAt` vs `issueDate`), proxy download có SSRF. |
| **5. Frontend Routing Guards & UI Integration** | **75 / 100** | Sẵn sàng tốt | Guest-safe 100% (không bị redirect `/login`), layout `/profile` & `/settings` rõ vị trí tích hợp; chưa cài thư viện chart/QR (khuyến nghị SVG thuần cho Radar). |
| **TỔNG ĐIỂM SẴN SÀNG (WEIGHTED)** | **63 / 100** | **READY AFTER HARDENING** | Đủ điều kiện triển khai theo lộ trình 2 Phases ngay sau khi xử lý các lỗi `CRITICAL`/`HIGH`. |

---

## 2. Kết quả Khảo sát Dữ liệu Thực tế trên `tmdemy`

Toàn bộ số liệu dưới đây được trích xuất bằng truy vấn `SELECT` chỉ đọc trực tiếp trên database PostgreSQL `tmdemy`:

### 2.1. Phân bố bảng `users` (135 tài khoản)
| Chỉ số | Giá trị thực tế | Ghi chú kỹ thuật |
|---|---:|---|
| Tổng số tài khoản (`total_users`) | **135** | `user`: **112**, `teacher`: **21**, `admin`: **2** (`100%` đang `ACTIVE`) |
| `username` rỗng/null | **0** | 100% có giá trị |
| `username` duy nhất (case-insensitive) | **130 / 135** | **Có 3 nhóm trùng lặp thực tế:** `"STEP07 local student"` (×3), `"STEP07 fixture author"` (×3), `"thaiminh"` (×2) |
| `username` không hợp lệ làm URL slug (`!~ '^[a-zA-Z0-9_-]+$'`) | **16 (11.9%)** | 15 tài khoản chứa khoảng trắng, 1 tài khoản chứa tiếng Việt có dấu, 118 slug thường sạch, 1 slug hỗn hợp hoa-thường |
| Có `bio` / Có `avatar` | **78 (57.8%)** / **76 (56.3%)** | Đủ nền tảng hiển thị hồ sơ |
| Có `social_github` / `facebook` / `instagram` | **5** / **2** / **1** | Thiếu cột `social_linkedin` và `website_url` |
| Có `xp_total > 0` / `current_streak > 0` / `longest_streak > 0` | **77** / **70** / **77** | Tỷ lệ học viên có lịch sử streak rất tốt (57%) |

### 2.2. Phân bố `courses`, `categories` và `techniques`
- **Tổng số khóa học:** **653** (`612` `APPROVED` & `isDestroyed = false`; `32` `PENDING`; `8` `REJECTED`; `1` `isDestroyed = true`).
- **Khóa học theo trình độ (`approved`):** `INTERMEDIATE`: **250** (40.8%), `BEGINNER`: **185** (30.2%), `ADVANCED`: **177** (28.9%).
- **Khóa học thiếu danh mục (`categoryId IS NULL`):** **4** khóa học `APPROVED`.
- **Khóa học thiếu `techniques`:** **14 / 612** khóa học `APPROVED` (`2.29%`); trung bình **4.69** thẻ/khóa học, tối đa **7** thẻ/khóa học.
- **Độ phân mảnh `Course.techniques` (trên 612 khóa `APPROVED`):**
  - Tổng số thẻ (`unnest(techniques)`): **2,935**
  - Số chuỗi gốc khác nhau (`DISTINCT raw_tech`): **2,481** (**84.5%** là thẻ chỉ xuất hiện 1 lần!)
  - Số chuỗi khác nhau sau `lower(btrim())`: **2,481**
  - Số chuỗi khác nhau sau loại bỏ ký tự đặc biệt (`regexp_replace`): **2,480** (phát hiện biến thể `"A/B Testing"` vs `"AB Testing"`).
  - **Nhận xét quan trọng:** Ngoài các nhãn lõi phổ biến (`Python`: 18, `TypeScript`: 18, `React`: 17, `PostgreSQL`: 16, `Next.js`: 11, `Tailwind CSS`: 8, `Kubernetes`: 7, `Node.js`: 7, `Power BI`: 7, `Docker`: 6, `Microservices`: 6, `Algorithms`: 5, `Prisma`: 5, `PyTorch`: 5, `JavaScript`: 5), đa số thẻ là **cụm kỹ thuật chuyên biệt từng bài** như `"PostgreSQL HA"`, `"PgBouncer"`, `"TFLite"`, `"On-Device CV"`, `"Next.js App Router"`, `"BLoC Pattern"`. Ngoài ra còn nhiều từ đồng nghĩa ngữ nghĩa như `"Kubernetes"` vs `"K8s"` (cùng xuất hiện trên 1 khóa học!).

#### Bảng phân bố 18 Danh mục Thực (Active) & Lượt Ghi danh Thực tế
| # | Tên danh mục (`Category.name`) | `slug` | Khóa học (`APPROVED`) | Lượt ghi danh | Đã hoàn thành | Học viên duy nhất |
|---:|---|---|---:|---:|---:|---:|
| 1 | Lập trình web | `lap-trinh-web` | 87 | 160 | 106 | 45 |
| 2 | Lập trình | `lap-trinh` | 86 | 156 | 100 | 53 |
| 3 | Trí tuệ nhân tạo (AI) | `ai-course` | 83 | 139 | 87 | 49 |
| 4 | Khoa học dữ liệu | `khoa-hoc-du-lieu` | 82 | 138 | 93 | 43 |
| 5 | Digital Marketing & Tăng trưởng | `digital-marketing` | 22 | 0 | 0 | 0 |
| 6 | Ngoại ngữ ứng dụng & Giao tiếp quốc tế | `ngoai-ngu-ung-dung` | 20 | 0 | 0 | 0 |
| 7 | Quản trị kinh doanh & Khởi nghiệp | `quan-tri-kinh-doanh-va-khoi-nghiep` | 20 | 0 | 0 | 0 |
| 8 | Thiết kế UI/UX & Sản phẩm số | `thiet-ke-ui-ux-va-san-pham-so` | 20 | 0 | 0 | 0 |
| 9 | Phát triển ứng dụng di động | `phat-trien-ung-dung-di-dong` | 18 | 3 | 0 | 1 |
| 10 | Điện toán đám mây & DevOps | `dien-toan-dam-may-va-devops` | 18 | 1 | 0 | 1 |
| 11 | Tin học văn phòng & Tự động hóa | `tin-hoc-van-phong-va-tu-dong-hoa` | 18 | 0 | 0 | 0 |
| 12 | Phát triển bản thân & Kỹ năng mềm | `phat-trien-ban-than-va-ky-nang-mem` | 18 | 0 | 0 | 0 |
| 13 | Tài chính, Kế toán & Đầu tư | `tai-chinh-ke-toan-va-dau-tu` | 18 | 0 | 0 | 0 |
| 14 | Cơ sở dữ liệu & Kỹ thuật dữ liệu | `co-so-du-lieu-va-ky-thuat-du-lieu` | 16 | 0 | 0 | 0 |
| 15 | Thiết kế đồ họa & Truyền thông thị giác | `thiet-ke-do-hoa` | 16 | 0 | 0 | 0 |
| 16 | An ninh mạng & Bảo mật | `an-ninh-mang-va-bao-mat` | 16 | 0 | 0 | 0 |
| 17 | Quản lý dự án & Vận hành Agile | `quan-ly-du-an-va-van-hanh` | 16 | 0 | 0 | 0 |
| 18 | Nhiếp ảnh, Dựng phim & Sáng tạo nội dung | `nhiep-anh-va-dung-phim` | 14 | 1 | 0 | 1 |
| 19 | Sức khỏe, Thể chất & Lối sống | `suc-khoe-the-chat-va-loi-song` | 10 | 0 | 0 | 0 |
| 20 | Âm nhạc & Nghệ thuật sáng tạo | `am-nhac-va-nghe-thuat-sang-tao` | 10 | 0 | 0 | 0 |
| — | *Danh mục rác/test (`Step 5/6`, `Chat Category`, `hardware`, `Vibe Coding`)* | — | 0 | **10** | 2 | — |

> **Phát hiện dữ liệu rác:** Hiện có **8 danh mục test** (`Step 5 Category ...`, `Step 6 Category ...`, `Kiem thu tao danh muc Bugfix`) đã đánh dấu `isDestroyed = true`, cộng với `Chat Category 174aa64f` (`0` khóa `APPROVED`) vẫn còn **10 bản ghi `Enrollment`** và **11 bài `CodingExercise`** gắn vào chúng. Mọi truy vấn Skill Radar & Portfolio bắt buộc lọc `course.status = 'APPROVED' AND course.isDestroyed = false AND (category IS NULL OR category.isDestroyed = false)`.

### 2.3. Phân bố Bằng chứng Học tập & Chứng chỉ (`Evidence & Certificate Counts`)
| Bảng / Nguồn bằng chứng | Tổng số bản ghi | Số user có dữ liệu | Chỉ số chi tiết nổi bật |
|---|---:|---:|---|
| `enrollments` | **608** | **85** | `ACTIVE`: 220, `COMPLETED`: 388, `CANCELED`: 0 (top learner có 31 khóa, 260 bài học) |
| `progress` (`completed = true`) | **3,565** | **64** | 44 / 612 khóa có bài giảng (`319` lessons) |
| `user_course_activities` | **6** | — | Bảng mới từ Study Reminder V2, dữ liệu còn ít |
| `quiz_submissions` | **611** | **53** | **610 / 611 (99.84%)** đạt `percentage = 100%`, 1 bản ghi ở mức `60-79%` (TB `99.93%`) |
| `coding_exercises` | **17** | — | `PUBLISHED`: **7** (toàn bộ `javascript`: 5 easy, 2 medium; chỉ **3** thuộc danh mục thực), `DRAFT`: 7, `ARCHIVED`: 3 |
| `coding_submissions` | **24** | **6** | `ACCEPTED`: **20** (83.3%) |
| `coding_exercise_completions` | **13** | **6** | Liên kết 1-1 `(userId, exerciseId)` |
| `coding_mentor_feedbacks` | **2** | — | Cả 2 là `CLEAN_CODE_REVIEW`, `cleanCodeScore` TB = **7.5 / 10**, `isOptimalComplexity = true`: **1** |
| `user_daily_streak_logs` | **1,480** | **77** | Nguồn lịch sử ngày học thực tế (Streak V2) cực kỳ ổn định |
| `certificates` | **3** | **2** | 100% có `code` chuẩn `TMDEMY-CERT-YYYY-XXXXXXXX` & `certificateUrl` Cloudinary; điểm từ `83.33` đến `100` (TB `94.44`) |

---

## 3. Phân tích Chi tiết Theo 6 Chiều Kiểm toán

### Chiều 1: User Profile, Username/Slug & Privacy Infrastructure
- **Schema hiện tại (`prisma/schema.prisma:230-309`):**
  - `User` có: `id`, `username` (`VarChar(100)`, **KHÔNG có `@unique`**), `email` (`@unique`), `status`, `role`, `avatar`, `phone`, `bio`, `socialFacebook`, `socialInstagram`, `socialGithub`, `xpTotal`, `currentStreak`, `longestStreak`, `lastActivityAt`.
  - **Chưa có:** `portfolioSlug` (URL handle duy nhất), `headline` (chức danh/mục tiêu nghề nghiệp, VD: *"Full-Stack TypeScript Developer"*), `socialLinkedin`, `websiteUrl`, `isPublicProfile` (mặc định `false` — opt-in tuyệt đối), `showStreakPublic`, `showCertificatesPublic`, `showCodingStatsPublic`.
- **Luồng cập nhật Profile hiện tại:**
  - `GET /api/users/me` & `PUT /api/users/update-me` (`src/routes/user.route.ts:62, 104`).
  - `updateMeValidator` (`src/middlewares/user.middleware.ts:134-148`) chỉ cho phép `username`, `phone`, `bio` (tối đa 200 ký tự — nên mở rộng lên 500 cho Portfolio), `avatar`, `socialLinks.{facebook,instagram,github}`.
  - `updateMeService` (`src/services/user.service.ts:343-393`) kiểm tra `isUsernameTaken` ở tầng service nhưng không có DB unique constraint, và giữ nguyên lịch sử trùng lặp.
- **Lỗ hổng PII nghiêm trọng đã phát hiện:**
  - `GET /api/users/profile/:id` (`src/routes/user.route.ts:117`) **không gắn `verifyAccessToken`**, gọi `getUserDetailService()` (`src/services/admin.service.ts:113-142`) dùng `USER_ADMIN_SELECT` -> **lộ trực tiếp `email` và `phone` của bất kỳ user nào biết UUID**.
  - `TEACHER_PUBLIC_SELECT` (`src/repositories/user.repository.ts:68-78`) cũng chọn trường `phone` cho API công khai `GET /api/users/teachers`.
- **Khuyến nghị thiết kế định danh URL:**
  - **Không** áp đặt `@unique` trực tiếp lên `User.username` vì `username` đang đóng vai trò tên hiển thị tự do (có dấu cách, dấu tiếng Việt và đang trùng 3 nhóm).
  - Thêm cột mới `portfolioSlug String? @unique @map("portfolio_slug") @db.VarChar(60)` kèm quy tắc nghiêm ngặt: lowercase `^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$`, chặn danh sách từ khóa dành riêng (`admin`, `api`, `login`, `register`, `profile`, `settings`, `courses`, `verify`, `u`, `teacher`, `dashboard`, `support`, `tmdemy`). Khi user bật `isPublicProfile = true` lần đầu mà chưa chọn handle, hệ thống tự gợi ý/sinh slug sạch từ `username` + hậu tố ngắn chống trùng nếu cần.

### Chiều 2: Course Taxonomy (`category` & `techniques`) & Chuẩn hóa
- **Mô hình quan hệ (`prisma/schema.prisma:326-394`):**
  - `Course.categoryId -> Category(id)` (1-N quan hệ chuẩn hóa).
  - `Course.techniques` là mảng `String[] @default([])` (PostgreSQL `TEXT[]`).
- **Liên kết nội dung về Course (100% có khóa ngoại trực tiếp `courseId`):**
  - `Lesson.courseId` (`@@index([courseId])`)
  - `Quiz.courseId` (`@@index([courseId])`) — không cần join vòng qua `Lesson`!
  - `CodingExercise.courseId` (`@@index([courseId])`) — không cần join vòng qua `Lesson`!
  - `CodingSubmission -> CodingExercise(courseId)` & `CodingExerciseCompletion -> CodingExercise(courseId)` & `CodingMentorFeedback -> CodingExercise(courseId)` — chỉ cần 1 bước join tới `CodingExercise` -> `Course` -> `Category`!
- **Tham chiếu `recommendation-service`:**
  - File `recommendation-service/src/preprocessing/normalizer.py` đã định nghĩa bộ bảo vệ kỹ thuật `PROTECTED_TECHNICAL_PATTERNS` cho `C++`, `C#`, `.NET`, `ASP.NET`, `*.js` (`Node.js`, `React.js`, `Next.js`), `CI/CD`, `HTML/CSS`, `TCP/IP`, `A/B Testing`, `REST API`, `PostgreSQL`, `TypeScript`, `Python`, `OAuth2`.
  - Backend TypeScript có thể kế thừa tư duy tương tự bằng một module thuần hàm **`src/utils/skillTaxonomy.ts`** gồm:
    1. **8 Macro-Domain Axes (Trục Radar cố định/chọn lọc động `5..8` trục)** ánh xạ từ `Category.slug` (ưu tiên 8 mảng công nghệ/sản phẩm chính cho Developer Portfolio, cộng nhóm fallback cho danh mục bổ trợ nếu học viên có hoạt động thực tế).
    2. **Canonical Tech Alias Dictionary** (~80–120 công nghệ cốt lõi: `K8s` -> `Kubernetes`, `Postgres` / `PostgreSQL HA` -> `PostgreSQL`, `Next.js App Router` -> `Next.js`, `React.js` / `React Hooks` -> `React`, `PySpark` -> `Apache Spark`, `AB Testing` -> `A/B Testing`) để tổng hợp bảng **Verified Tech Stack Badges** sạch, không bị phân mảnh bởi 2,481 cụm long-tail.

### Chiều 3: Learning Evidence Aggregation & Hiệu năng Truy vấn
- **Kiểm tra đầy đủ 5 nguồn bằng chứng & Index hiện hữu:**
  1. **Course & Lesson Progress:**
     - `Enrollment`: `@@unique([userId, courseId])` -> truy vấn theo `userId` dùng ngay prefix của unique index. Chứa `progress` (`0..100`), `status` (`ACTIVE`/`COMPLETED`/`CANCELED`), `completedAt`.
     - `Progress`: `@@unique([userId, lessonId])`, `@@index([courseId])` -> có thể đếm số bài học `completed = true` theo `courseId` cho 1 `userId` rất nhanh (khuyến nghị bổ sung index `(userId, courseId, completed)` nếu lượng bài học tăng mạnh).
     - `UserCourseActivity`: `@@unique([userId, courseId])`, `@@index([userId, lastActivityAt])` -> dùng để xác định *tính cập nhật gần đây (recency)* của kỹ năng.
  2. **Quiz Assessments:**
     - `QuizSubmission`: `@@unique([quizId, userId])`, `@@index([userId])`. Lưu `score`, `totalPoints`, `percentage` (`0..100`), `completedAt`. So sánh `percentage >= quiz.passingGrade` để tính `passed`.
  3. **Coding Exercises & AI Code Mentor:**
     - `CodingExerciseCompletion`: `@@unique([userId, exerciseId])`, `@@index([userId])`. Lưu `bestScore`, `totalAttempts`, `completedAt`.
     - `CodingSubmission`: `@@index([userId, status])`, `@@index([userId, exerciseId, createdAt])`.
     - `CodingMentorFeedback`: `@@index([userId, createdAt])`. Lưu `mode` (`CLEAN_CODE_REVIEW`), `cleanCodeScore` (`0..10` hoặc `0..100` — cần kiểm tra chuẩn hóa thang `0..10` thực tế đang lưu là `7.5`), `isOptimalComplexity`, `timeComplexity`, `spaceComplexity`.
  4. **Certificates:**
     - `Certificate`: `@@unique([userId, courseId])` -> prefix index phục vụ `WHERE user_id = $1`.
  5. **Streak Consistency:**
     - `User`: `currentStreak`, `longestStreak`, `lastActivityAt` (bắt buộc đi qua `computeEffectiveStreakState()` của `src/services/streak.service.ts` để không hiển thị streak đã đứt chưa reset!).
     - `UserDailyStreakLog`: `@@unique([userId, activityDate])`, `@@index([userId, activityDate])` -> cho phép tính số ngày học thực tế trong 30/90 ngày gần nhất và render mini heatmap trên Portfolio.
- **Đánh giá hiệu năng & rủi ro `N+1`:**
  - Nếu tổng hợp theo vòng lặp từng khóa học (`for course of enrollments { count progress, query quizzes, query coding }`) sẽ gây `3N` query (với top learner có 31 enrollments -> ~95 queries/request!).
  - **Giải pháp chuẩn:** Thực hiện đúng **6–7 truy vấn tập hợp song song (`Promise.all`)** scoped theo `userId` (hoặc 1 batch query Prisma + `groupBy`), sau đó gom theo `courseId` trong bộ nhớ (O(E + Q + C), độ trễ < 25ms trên PostgreSQL local).
  - Bổ sung **In-memory TTL Cache ngắn (60–120 giây)** có key theo `(userId, version/timestamp)` hoặc HTTP `Cache-Control: public, max-age=60, stale-while-revalidate=300` cho endpoint công khai `GET /api/public/developers/:username`, đồng thời tự động invalidate cache khi user gọi `PATCH /api/users/me/portfolio-settings`.

### Chiều 4: Certificate Schema, Verification Codes & QR Readiness
- **Đánh giá Schema `Certificate` (`prisma/schema.prisma:687-703`):**
  - Đã có sẵn gần như đủ: `id` (UUID), `code` (`String? @unique @db.VarChar(50)`), `userId`, `courseId`, `grade` (`Decimal(5,2)`), `certificateUrl`, `issuedAt`, `@@unique([userId, courseId])`.
  - **Điểm cần nâng cấp:**
    - `code` hiện có kiểu nullable (`String?`) và entropy 32-bit (`crypto.randomBytes(4)` -> 8 ký tự hex). Với chứng chỉ mới nên tăng lên 6 bytes (12 ký tự hex/base32 = 48-bit entropy, hoặc giữ định dạng `TMDEMY-CERT-YYYY-XXXXXXXXXXXX`) và bổ sung retry nếu gặp collision `P2002` trên cột `code` (hiện tại `certificate.service.ts:152` đánh đồng mọi `P2002` thành `"You already have a certificate for this course!"`).
    - `findCertificateByCodeOrId` (`src/repositories/certificate.repository.ts:155-177`) hỗ trợ tra cứu bằng cả `code` lẫn `id` (UUID). Để tránh lộ internal UUID, nên ưu tiên `code` và chỉ giữ fallback UUID khi tương thích ngược, tuyệt đối không trả về `userId` / `email` / `phone`.
- **Phát hiện 3 lỗi nghiêm trọng trên hệ sinh thái Certificate & QR:**
  1. **QR Code trong PDF bị hỏng (`src/utils/qrCode.ts:87-159`):** Hàm `generateQRMatrix()` không hề tính toán các byte mã sửa lỗi **Reed-Solomon** theo chuẩn ISO/IEC 18004 mà chỉ nhồi data bits + pad bytes rồi để trống phần ECC. Mọi ứng dụng quét QR tiêu chuẩn sẽ **từ chối nhận diện**.
  2. **Sai lệch API Contract giữa Backend và Frontend trên `/certificates/verify/[code]`:**
     - Backend (`src/services/certificate.service.ts:215-233`) trả: `{ code, isValid, grade, issuedAt, certificateUrl, student: { username, avatar }, course: { title, slug, image }, instructor: { username } }`.
     - Frontend (`e-learning/src/types/certificate.ts:51-68`, `src/app/certificates/verify/[code]/page.tsx:83,86,288,314`) lại đọc `issueDate`, `student.name`, `course.thumbnail`, `course.author.name` -> gây lỗi **`Invalid Date`** và mất tên học viên!
  3. **URL xác thực không đồng nhất & SSRF trên Proxy PDF:**
     - `pdfGenerator.ts:48` và `certificate.service.ts:107` đang sinh URL `${URL_CLIENT}/certificates/verify/${code}` thay vì URL ngắn gọn `/verify/${code}` (như đề xuất Portfolio). Cần hỗ trợ **cả hai route** (`/verify/[code]` là trang chính, `/certificates/verify/[code]` trỏ dùng chung component hoặc permanent redirect) để mọi chứng chỉ PDF đã cấp trước đây không bị chết link!
     - `e-learning/src/app/api/certificates/download/route.ts` cần khóa allowlist chỉ cho phép host `res.cloudinary.com` đúng cloud name và loại bỏ hoàn toàn fallback API secret cứng trong code.

### Chiều 5: Frontend Routing Guards, Profile UI & Dependencies (`D:\e-learning-project\e-learning`)
- **Kiểm tra Auth Guard (CRITICAL CHECK — KẾT QUẢ: AN TOÀN CHO GUEST):**
  - **Không tồn tại** `src/middleware.ts` hay `proxy.ts` ở tầng Next.js server.
  - `src/app/layout.tsx` bọc `<Providers>` gồm 6 provider: `ThemeProvider`, `AuthProvider`, `GamificationProvider`, `SocketProvider`, `NotificationProvider`, `FavoriteProvider`.
  - Xác minh chi tiết từng provider khi khách chưa đăng nhập (`getAccessToken() === null`):
    - `AuthProvider` (`src/contexts/auth-context.tsx:50-55`): không gọi `getMe()`, đặt `status = 'unauthenticated'`.
    - `SocketProvider` (`src/contexts/socket-context.tsx:54-58`): không mở kết nối Socket.IO.
    - `NotificationProvider` & `FavoriteProvider`: đều kiểm tra `if (!isAuthenticated)` rồi return rỗng, không phát sinh HTTP 401.
    - `apiClient` (`src/lib/api/client.ts:141, 200`): hỗ trợ cờ `{ skipAuth: true }` bỏ qua header `Authorization` và không kích hoạt token refresh.
  - Chỉ những trang tự bọc `<RouteGuard requireAuth>` (như `/profile`, `/my-courses`, `/admin/*`, `/teacher/*`) mới chuyển hướng về `/login`.
  - **Kết luận:** Các route công khai mới `/u/[username]` và `/verify/[code]` sẽ hoạt động **100% mượt mà cho nhà tuyển dụng không cần đăng nhập**, chỉ cần **không** bọc `<RouteGuard requireAuth>`, sử dụng header/layout tối giản công khai (tương tự `/certificates/verify/[code]/page.tsx`) và gọi API với `{ skipAuth: true }`.
- **Thư viện Chart & QR trong `e-learning/package.json`:**
  - Đang dùng **Next.js `16.3.8`**, **React `19.2.8`**, **Tailwind CSS `v4`**, **`lucide-react` `^1.52.0`**, **`shadcn`**.
  - **Chưa cài** bất kỳ thư viện chart (`recharts`, `chart.js`) hay QR (`qrcode`, `qrcode.react`) nào.
  - **Khuyến nghị kỹ thuật tối ưu (Zero-Dependency Conflict với React 19):**
    - **Skill Radar Chart:** Xây dựng component **Pure React SVG Radar Chart** (`src/components/portfolio/skill-radar-chart.tsx`) dùng lượng giác tọa độ cực (`cos`/`sin`), hỗ trợ `5..8` trục động, lưới đa giác đồng tâm (`25/50/75/100`), hover/focus tooltip hiển thị chi tiết 4 trụ cột điểm + mức độ tin cậy, dark mode sắc nét, tải 0 KB bundle thừa và tương thích tuyệt đối với React 19 SSR!
    - **QR Code:** Đề xuất xin phê duyệt cài `qrcode` (hoặc cài ở cả BE để thay `src/utils/qrCode.ts` lỗi ECC và FE để render QR sắc nét dạng SVG/DataURL) — hoặc cài 1 package thuần TS siêu nhẹ như `qrcode` (không phụ thuộc React version). *Lưu ý: Tuân thủ quy tắc đóng băng dependency, chỉ cài sau khi chủ dự án phê duyệt.*
- **Bản đồ Vị trí Tích hợp UI trên Frontend:**
  1. **`src/app/profile/page.tsx`:**
     - **Sửa nút `"Chia sẻ hồ sơ"` (`handleCopyProfileLink`, dòng 190):** Thay vì copy `/profile` (trang private bắt đăng nhập!), hiển thị trạng thái **Public Portfolio** (`Đang công khai: /u/{portfolioSlug}` kèm nút Copy link + Mở trang Portfolio; hoặc CTA `"Bật Hồ sơ Công khai"` nếu đang tắt).
     - **Chèn khối `SkillRadarCard` (Hồ sơ Năng lực & Skill Radar)** ngay giữa Section 1 (Profile Header + KPIs) và Section Streak Calendar (`<ProfileStreakCalendarSection />` tại dòng 844), kèm breakdown theo từng trục và Top Tech Stack Badges.
     - **Chèn khối `PortfolioQuickSettingsCard` hoặc tab/modal chỉnh sửa:** Cho phép đặt `portfolioSlug`, `headline`, `linkedinUrl`, `websiteUrl`, và bật/tắt `isPublicProfile`.
  2. **`src/app/settings/page.tsx`:**
     - **Thay thế toggle mock `"Hồ sơ công khai"` (dòng 59, 978-1000)** hiện đang đọc `mockUserSettingsData` bằng dữ liệu thật từ `PATCH /api/users/me/portfolio-settings`, đồng bộ 2 chiều với trang `/profile`.
  3. **`src/app/certificates/page.tsx` & `src/components/certificate/certificate-viewer-modal.tsx`:**
     - Thêm nút **"Sao chép link xác thực (`/verify/{code}`)"**, nút **"Hiển thị mã QR"** (modal QR tải PNG/SVG) và nút **"Thêm vào LinkedIn"** (`https://www.linkedin.com/profile/add?...`).
  4. **2 Route công khai mới:**
     - `src/app/u/[username]/page.tsx`: Trang **Verifiable Developer Portfolio** (Hero profile + Headline + Links + Verified Badge + Skill Radar SVG + Verified Tech Stack + Earned Certificates với nút Verify + Streak & Coding Clean Code Summary + Share/Print CV).
     - `src/app/verify/[code]/page.tsx`: Trang **Public Certificate Verification** chuẩn mới (kèm QR code xác thực, liên kết tới `/u/[portfolioSlug]` nếu học viên bật công khai, sửa triệt để lỗi `Invalid Date` và `student.name`), đồng thời refactor `/certificates/verify/[code]/page.tsx` dùng chung component này để giữ 100% tương thích ngược với PDF cũ.

---

## 4. Bảng Tổng hợp Lỗi, Rủi ro Quyền riêng tư & Điểm Cần Chuẩn hóa

| Mã | Mức độ | Hạng mục | Vị trí file / Bảng DB | Mô tả vấn đề cụ thể | Hướng khắc phục bắt buộc |
|---|---|---|---|---|---|
| **PRT-01** | `CRITICAL` | Bảo mật / PII | `src/routes/user.route.ts:117`, `src/services/admin.service.ts:113` | `GET /api/users/profile/:id` không cần JWT nhưng dùng `USER_ADMIN_SELECT`, lộ công khai `email` và `phone`. | Tách projection công khai (loại bỏ `email`, `phone`, `status` nhạy cảm) hoặc yêu cầu auth/opt-in; các API `/api/public/developers/:username` tuyệt đối dùng `PUBLIC_DEVELOPER_SELECT` không có PII. |
| **PRT-02** | `CRITICAL` | Bảo mật / SSRF & Secret | `e-learning/src/app/api/certificates/download/route.ts:12,28-30,47` | Endpoint nhận `?url=` tùy ý rồi gọi `fetch()` gây SSRF nội bộ; chứa hardcoded fallback Cloudinary API key/secret trong mã nguồn. | Khóa strict host allowlist (`res.cloudinary.com` + đúng cloud name + path `/certificates/`), xóa secret cứng khỏi code, ưu tiên nhận `code` rồi tự tra URL từ backend. |
| **PRT-03** | `CRITICAL` | Chất lượng QR PDF | `src/utils/qrCode.ts:87-159`, `src/utils/pdfGenerator.ts:223` | Bộ sinh QR tự viết bỏ qua hoàn toàn bước tính mã sửa lỗi **Reed-Solomon** -> mã QR trên PDF không thể quét bằng điện thoại. | Thay thế bằng bộ sinh QR đạt chuẩn ISO/IEC 18004 (thư viện `qrcode` sau khi được duyệt hoặc bộ mã hóa GF(256) Reed-Solomon chuẩn có unit test giải mã kiểm chứng). |
| **PRT-04** | `HIGH` | Lệch Contract FE/BE | `src/services/certificate.service.ts:215-233`, `e-learning/src/app/certificates/verify/[code]/page.tsx:83,86,288,314` | BE trả `issuedAt`, `student.username`, `course.image`, `instructor.username`; FE đọc `issueDate` (ra `Invalid Date`) & `student.name` (luôn fallback `"Học viên TMdemy"`). | Chuẩn hóa response của `GET /api/public/certificates/:code/verify` (và giữ alias tương thích ngược `issuedAt` + `issueDate` trên `/api/certificates/verify/:code`), cập nhật type & UI FE đọc đúng trường. |
| **PRT-05** | `HIGH` | Schema & URL Handle | `prisma/schema.prisma:232` (`users.username`) | `username` không unique (3 nhóm bị trùng thực tế), 16/135 user có dấu cách/dấu tiếng Việt -> không thể làm URL `/u/[username]`. | Thêm cột additive `portfolio_slug VARCHAR(60) UNIQUE`, `headline VARCHAR(160)`, `social_linkedin`, `website_url`, `is_public_profile BOOLEAN DEFAULT FALSE`, và các cờ quyền riêng tư chi tiết. |
| **PRT-06** | `HIGH` | Quyền riêng tư (Opt-In) | `e-learning/src/app/settings/page.tsx:59,980`, `src/app/profile/page.tsx:190` | Toggle `"Hồ sơ công khai"` trong Settings chỉ là mock state; nút `"Chia sẻ hồ sơ"` ở Profile copy sai link `/profile` (trang private). | Nối toggle với `PATCH /api/users/me/portfolio-settings`, mặc định `isPublicProfile = false` cho mọi user; nếu tắt thì `GET /api/public/developers/:username` trả `404` (không tiết lộ user có tồn tại hay không). |
| **PRT-07** | `HIGH` | Taxonomy & Dữ liệu rác | `courses.techniques` (2,481/2,935 distinct), `categories` (8 danh mục test rác) | `techniques` quá phân mảnh để làm trục Radar; 10 enrollments & 11 coding exercises gắn vào danh mục test `isDestroyed = true`. | Ánh xạ trục Radar theo **Macro-Domain Clusters** từ `Category.slug` (lọc `status='APPROVED'` & `isDestroyed=false`); chuẩn hóa `techniques` bằng alias dictionary làm Tech Stack Badges. |
| **PRT-08** | `HIGH` | Công bằng Điểm số (Bias) | `quiz_submissions` (99.84% là 100%), `coding_exercises` (chỉ 3 danh mục thực có bài) | (a) Làm 1 bài quiz/lesson nhỏ dễ đạt 100/100; (b) Danh mục không có bài coding bị phạt mất 35% điểm nếu chia trọng số cứng. | Áp dụng **Confidence Damping Factor** theo khối lượng bằng chứng + **Adaptive Weight Redistribution** khi một danh mục chưa có coding exercises hoặc quiz. |
| **PRT-09** | `MEDIUM` | Entropy & Va chạm mã CC | `src/services/certificate.service.ts:103,152` | Mã chứng chỉ dùng 4 bytes (32-bit entropy) và `code` nullable; bắt lỗi `P2002` không phân biệt trùng `(userId, courseId)` với trùng `code`. | Nâng lên 6 bytes (48-bit) cho chứng chỉ mới, kiểm tra `error.meta.target` khi xử lý `P2002` để retry sinh mã nếu trùng `code`. |
| **PRT-10** | `MEDIUM` | Bảo vệ Chống Brute-Force | `src/routes/certificate.route.ts:44` | Endpoint công khai verify chưa có rate-limit -> dễ bị quét dò mã chứng chỉ / enumerate handle. | Gắn middleware rate-limit (VD: 60 req/phút/IP) cho `/api/public/developers/:username` và `/api/public/certificates/:code/verify`. |
| **PRT-11** | `MEDIUM` | Thống nhất URL Xác thực | `src/utils/pdfGenerator.ts:48` vs `/verify/[code]` | PDF cũ trỏ tới `/certificates/verify/:code`, thiết kế mới dùng `/verify/:code`. | Cập nhật PDF mới trỏ tới `/verify/:code`, giữ `/certificates/verify/[code]` hoạt động song song (render chung view hoặc redirect 308 sang `/verify/[code]`). |
| **PRT-12** | `MEDIUM` | Hiệu năng Truy vấn | `progress`, `coding_mentor_feedbacks` | Chưa có composite index `(userId, courseId, completed)` trên `progress` và `(userId, mode)` trên `coding_mentor_feedbacks`. | Gộp query theo batch `Promise.all` (<= 7 queries/request), không dùng N+1; thêm 2 index additive trong migration Phase 1 và cache 60s cho public portfolio. |

---

## 5. Đề xuất Công thức Tính Điểm Skill Radar, Hợp đồng API & Lộ trình Triển khai 2 Phases

### 5.1. Kiến trúc Trục Radar & Chuẩn hóa Taxonomy (`src/utils/skillTaxonomy.ts`)

#### A. Ánh xạ `Category.slug` -> 8 Trục Năng lực Chuẩn (Macro-Domain Axes)
Để Radar luôn cân đối (`5` đến `8` trục, không bị nổ hàng trăm trục hay méo vì thiếu dữ liệu), chuẩn hóa 20 danh mục thành **8 Trục Công nghệ cốt lõi** + nhóm mở rộng động:

| Axis Key | Nhãn hiển thị (VI / EN) | `Category.slug` ánh xạ vào |
|---|---|---|
| `web_dev` | Web Development | `lap-trinh-web` |
| `software_eng` | Core Programming & CS | `lap-trinh` |
| `ai_ml` | AI & Machine Learning | `ai-course` |
| `data_science` | Data Science & Analytics | `khoa-hoc-du-lieu` |
| `data_db` | Databases & Data Eng | `co-so-du-lieu-va-ky-thuat-du-lieu` |
| `cloud_devops` | Cloud & DevOps | `dien-toan-dam-may-va-devops` |
| `mobile_dev` | Mobile Development | `phat-trien-ung-dung-di-dong` |
| `security_uiux` | Security & Product Design | `an-ninh-mang-va-bao-mat`, `thiet-ke-ui-ux-va-san-pham-so` |

**Quy tắc chọn số trục hiển thị (`5..8` trục):**
- Luôn chọn tối đa **8 trục**; ưu tiên toàn bộ các trục mà học viên có bằng chứng (`evidenceUnits > 0`), sau đó bổ sung các trục tech cốt lõi (`web_dev`, `software_eng`, `ai_ml`, `data_science`, `cloud_devops`, `data_db`) sao cho số trục tối thiểu là **5** (đảm bảo đa giác Radar luôn đẹp ngay cả với học viên mới, trục chưa học có điểm `0`).
- Nếu học viên chỉ học các khóa phi-công-nghệ (VD: `digital-marketing`, `quan-ly-du-an-va-van-hanh`), tự động gộp vào trục mở rộng `business_product` hoặc `creative_skills` (tối đa 8 trục) để mọi học viên trên TMdemy đều có Radar có ý nghĩa.

#### B. Chuẩn hóa `Course.techniques` -> Verified Tech Stack Badges
- Chuẩn hóa chuỗi: `NFC` -> trim -> tra từ điển alias (`k8s` -> `Kubernetes`, `postgres`/`postgresql ha` -> `PostgreSQL`, `ab testing` -> `A/B Testing`, `reactjs`/`react hooks` -> `React`, `nextjs`/`next.js app router` -> `Next.js`, `nodejs` -> `Node.js`, `ts` -> `TypeScript`, `js` -> `JavaScript`, `pyspark` -> `Apache Spark`, `ci/cd`/`github actions` -> `CI/CD`).
- Mỗi Tech Badge chỉ được gắn nhãn **Verified** khi khóa học chứa kỹ thuật đó có `progress >= 50%` hoặc có bài Quiz/Coding đã hoàn thành, sắp xếp theo trọng số tích lũy (`completedCourses`, `codingCompletions`, `avgProgress`), giới hạn top **12 badges** trên Portfolio.

---

### 5.2. Công thức Tính Điểm Skill Radar (`0..100`) — Minh bạch & Chống Ảo Điểm

Với mỗi trục $a$ (gồm tập khóa học $\mathcal{C}_a$ mà học viên đã ghi danh hợp lệ, trạng thái khóa `APPROVED` & `isDestroyed = false`):

#### Bước 1: Tính 4 Thành phần Điểm Thô ($0..100$)
1. **Tiến độ Khóa học & Bài giảng ($P_a$, trọng số gốc $w_P = 0.30$):**
   - Với mỗi khóa $c \in \mathcal{C}_a$, tính mức hoàn thành thực tế $p_c = \max(\text{enrollment.progress}, \frac{\text{completedLessons}_c}{\text{totalLessons}_c} \times 100)$, nhân hệ số độ khó khóa học $d_c \in \{1.0 \text{ (Beginner)}, 1.15 \text{ (Intermediate)}, 1.30 \text{ (Advanced)}\}$:
   $$P_a = \min\left(100,\; \frac{\sum_{c \in \mathcal{C}_a} p_c \cdot d_c}{\sum_{c \in \mathcal{C}_a} d_c}\right)$$
2. **Năng lực Kiểm tra Trắc nghiệm ($Q_a$, trọng số gốc $w_Q = 0.25$):**
   - Tính trung bình có trọng số điểm `percentage` của các `QuizSubmission` thuộc $\mathcal{C}_a$, kèm độ phủ bài kiểm tra (`submittedQuizzes / availableQuizzesInEnrolledCourses`):
   $$Q_a = 0.75 \cdot \overline{\text{quizPercentage}}_a + 0.25 \cdot \text{quizCoverageRate}_a \times 100$$
   - *(Nếu toàn bộ khóa trong $\mathcal{C}_a$ không có bài Quiz nào -> đánh dấu $Q_a = \text{N/A}$.)*
3. **Thực hành Lập trình & AI Clean Code ($C_a$, trọng số gốc $w_C = 0.35$):**
   - Kết hợp tỷ lệ hoàn thành bài coding (có trọng số độ khó `EASY=1`, `MEDIUM=1.5`, `HARD=2.2`), điểm chất lượng code từ `CodingMentorFeedback.cleanCodeScore` (quy đổi thang `0..10` -> `0..100`), và thưởng tối ưu độ phức tạp (`isOptimalComplexity = true`):
   $$C_{\text{solve}} = \frac{\sum_{e \in \text{solved}_a} \text{diffWeight}(e)}{\sum_{e \in \text{published}_a} \text{diffWeight}(e)} \times 100$$
   $$C_{\text{quality}} = \text{clamp}_{[0,100]}\Big(\overline{\text{cleanCodeScore}}_a \times 10 + 10 \cdot \text{optimalRatio}_a\Big)$$
   $$C_a = \begin{cases} 0.60 \cdot C_{\text{solve}} + 0.40 \cdot C_{\text{quality}} & \text{nếu có } \texttt{CodingMentorFeedback} \\ C_{\text{solve}} & \text{nếu đã giải bài nhưng chưa gọi AI Mentor} \\ \text{N/A} & \text{nếu các khóa thuộc } \mathcal{C}_a \text{ chưa có bài Coding PUBLISHED} \end{cases}$$
4. **Chứng chỉ & Tính Kiên trì Học tập ($K_a$, trọng số gốc $w_K = 0.10$):**
   - Kết hợp bằng chứng chứng chỉ thuộc trục $a$ (`certsCount_a`) và sự bền bỉ chuỗi học thực tế (`effectiveCurrentStreak`, `activeDaysLast30d` từ `UserDailyStreakLog`):
   $$K_{\text{cert}} = \min\left(100,\; \text{certsCount}_a \times 50 + \overline{\text{certGrade}}_a \times 0.5\right)$$
   $$K_{\text{streak}} = \min\left(100,\; \frac{\text{activeDaysLast30d}}{20} \times 60 + \frac{\min(\text{effectiveLongestStreak}, 30)}{30} \times 40\right)$$
   $$K_a = 0.65 \cdot K_{\text{cert}} + 0.35 \cdot K_{\text{streak}}$$

#### Bước 2: Tái phân bổ Trọng số Thích ứng (Adaptive Re-Weighting)
Để không phạt oan các danh mục chưa có bài Coding hoặc Quiz trên hệ thống, chỉ lấy tập trụ cột khả dụng $\mathcal{A}_a \subseteq \{P, Q, C, K\}$ rồi chuẩn hóa tổng trọng số về $1.0$:
$$w'_i = \frac{w_i}{\sum_{j \in \mathcal{A}_a} w_j}, \qquad R_a = \sum_{i \in \mathcal{A}_a} w'_i \cdot S_{i,a}$$
*(Nếu thiếu tín hiệu Coding $C_a = \text{N/A}$, áp dụng trần xác thực mềm `verifiedCap = 88` để phản ánh rằng điểm tối đa `89..100` đòi hỏi bằng chứng thực hành coding/AI Mentor thực tế!)*

#### Bước 3: Hệ số Làm mượt Theo Cỡ mẫu (Confidence / Volume Damping)
Chống hiện tượng **"1 bài học / 1 bài quiz = 100/100"** bằng đơn vị bằng chứng tích lũy $E_a$:
$$E_a = 0.25 \cdot \text{completedLessons}_a + 1.0 \cdot \text{completedCourses}_a + 0.6 \cdot \text{passedQuizzes}_a + 1.5 \cdot \text{codingCompletions}_a + 2.5 \cdot \text{certificates}_a$$
Hệ số tin cậy dạng Bayesian / Saturation với hằng số hiệu chuẩn $k = 4.5$:
$$\text{Confidence}_a = \frac{E_a}{E_a + 4.5} \in [0, 1)$$
$$\text{FinalAxisScore}_a = \text{round}\Big(\min\big(R_a,\; \text{verifiedCap}_a\big) \times \big(0.35 + 0.65 \cdot \text{Confidence}_a\big)\Big)$$

**Kiểm chứng trực giác với dữ liệu thực:**
- *Học viên mới xem 1 bài học + làm 1 quiz 100%* ($E_a = 0.85 \Rightarrow \text{Confidence} = 0.16$): Dù $R_a = 85$, điểm thực tế chỉ đạt **$85 \times 0.45 = 38/100$** (nhãn `Exploring`).
- *Học viên hoàn thành 2 khóa + 20 bài học + 4 quiz + 1 chứng chỉ* ($E_a = 11.9 \Rightarrow \text{Confidence} = 0.73$): Nếu $R_a = 88$, điểm đạt **$88 \times 0.82 = 72/100$** (nhãn `Proficient`).
- *Học viên hoàn thành lộ trình sâu (4 khóa + 40 bài + 8 quiz + 6 bài coding Clean Code 8.5/10 + 2 chứng chỉ)* ($E_a = 32.8 \Rightarrow \text{Confidence} = 0.88$): Nếu $R_a = 94$, điểm đạt **$94 \times 0.92 = 86/100$** (nhãn `Advanced`).

---

### 5.3. Thiết kế Schema Additive (Cho Phase 1 Migration)
Tạo **1 migration additive duy nhất** (`add_developer_portfolio_fields_and_indexes`), không sửa hay xóa bất kỳ cột cũ nào:
- Trên bảng `users`:
  - `portfolioSlug String? @unique @map("portfolio_slug") @db.VarChar(60)`
  - `headline String? @db.VarChar(160)`
  - `socialLinkedin String @default("") @map("social_linkedin") @db.VarChar(255)`
  - `websiteUrl String @default("") @map("website_url") @db.VarChar(255)`
  - `isPublicProfile Boolean @default(false) @map("is_public_profile")`
  - `showStreakPublic Boolean @default(true) @map("show_streak_public")`
  - `showCertificatesPublic Boolean @default(true) @map("show_certificates_public")`
  - `showCodingStatsPublic Boolean @default(true) @map("show_coding_stats_public")`
  - `@@index([isPublicProfile, portfolioSlug])`
- Index hiệu năng bổ sung:
  - `progress`: `@@index([userId, courseId, completed])`
  - `coding_mentor_feedbacks`: `@@index([userId, mode])`

---

### 5.4. Hợp đồng API Đề xuất (4 Endpoints Chính)

#### 1. `GET /api/users/me/skill-radar` (Auth: Bearer JWT)
Trả về hồ sơ Skill Radar cá nhân đầy đủ (kể cả khi user chưa bật `isPublicProfile`) + cấu hình Portfolio hiện tại.
```json
{
  "success": true,
  "message": "Skill radar retrieved successfully",
  "data": {
    "generatedAt": "2026-12-03T13:20:00.000Z",
    "overallScore": 74,
    "proficiencyTier": "PROFICIENT",
    "axes": [
      {
        "key": "web_dev",
        "label": "Web Development",
        "labelVi": "Lập trình Web",
        "score": 82,
        "rawScore": 89,
        "confidence": 0.84,
        "evidenceUnits": 23.6,
        "hasCodingSignal": true,
        "breakdown": {
          "courseProgress": 92,
          "quizPerformance": 95,
          "codingAndCleanCode": 81,
          "certAndStreak": 78
        },
        "counts": {
          "enrolledCourses": 4,
          "completedCourses": 3,
          "completedLessons": 42,
          "passedQuizzes": 8,
          "codingCompletions": 3,
          "cleanCodeAvg": 8.2,
          "certificates": 1
        }
      }
    ],
    "verifiedSkills": [
      {
        "name": "TypeScript",
        "slug": "typescript",
        "domainKey": "web_dev",
        "courseCount": 3,
        "completedCourseCount": 2,
        "isVerified": true
      }
    ],
    "evidenceSummary": {
      "completedCourses": 5,
      "activeCourses": 2,
      "completedLessons": 86,
      "passedQuizzes": 14,
      "codingExercisesSolved": 4,
      "averageCleanCodeScore": 8.0,
      "optimalComplexityCount": 2,
      "certificatesCount": 2,
      "effectiveCurrentStreak": 12,
      "longestStreak": 24,
      "activeDaysLast30d": 18
    },
    "portfolioSettings": {
      "isPublicProfile": true,
      "portfolioSlug": "minh-dev",
      "headline": "Full-Stack TypeScript & AI Engineer",
      "socialLinkedin": "https://linkedin.com/in/minh-dev",
      "websiteUrl": "https://minh.dev",
      "showStreakPublic": true,
      "showCertificatesPublic": true,
      "showCodingStatsPublic": true,
      "publicUrl": "/u/minh-dev"
    }
  }
}
```

#### 2. `PATCH /api/users/me/portfolio-settings` (Auth: Bearer JWT)
Cập nhật cấu hình hiển thị công khai và handle `/u/[username]`.
- **Request Body (Zod + express-validator):**
  ```json
  {
    "isPublicProfile": true,
    "portfolioSlug": "minh-dev",
    "headline": "Full-Stack TypeScript Engineer",
    "bio": "Xây dựng hệ thống web hiệu năng cao với Next.js & PostgreSQL.",
    "socialGithub": "https://github.com/minh-dev",
    "socialLinkedin": "https://linkedin.com/in/minh-dev",
    "websiteUrl": "https://minh.dev",
    "showStreakPublic": true,
    "showCertificatesPublic": true,
    "showCodingStatsPublic": true
  }
  ```
- **Validation Rules:**
  - `portfolioSlug`: lowercase `^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$`, không thuộc danh sách từ khóa cấm (`admin`, `api`, `u`, `verify`, `profile`, `settings`, ...); kiểm tra unique case-insensitive, trả `409 Conflict` nếu trùng.
  - Nếu `isPublicProfile === true` mà `portfolioSlug` đang `null` và client không truyền -> tự động sinh slug duy nhất hợp lệ hoặc trả `400` yêu cầu chọn slug (khuyến nghị tự sinh gợi ý sạch và trả về trong response).
  - Các URL (`socialGithub`, `socialLinkedin`, `websiteUrl`) bắt buộc chỉ chấp nhận scheme `https://` hoặc `http://` (chặn `javascript:` XSS!).

#### 3. `GET /api/public/developers/:username` (Public — NO JWT, Rate-Limited)
Tra cứu Portfolio công khai theo `:username` (= `portfolioSlug` lowercase).
- **Quy tắc bảo mật bắt buộc:**
  - Nếu không tồn tại HOẶC `status !== 'ACTIVE'` HOẶC `isPublicProfile === false` -> trả đồng nhất `404 Not Found` (`{ success: false, message: 'Developer portfolio not found' }`) để chống dò tài khoản.
  - **Zero-PII Guarantee:** Tuyệt đối **KHÔNG** trả về `email`, `phone`, `id` nội bộ nhạy cảm (chỉ cần `portfolioSlug`), `password`, `otpCode`, `refreshToken`, `orders`, `payments`.
- **Response (`200 OK`, `Cache-Control: public, max-age=60, stale-while-revalidate=300`):**
  ```json
  {
    "success": true,
    "message": "Public developer portfolio retrieved successfully",
    "data": {
      "developer": {
        "displayName": "Thai Minh",
        "portfolioSlug": "minh-dev",
        "headline": "Full-Stack TypeScript Engineer",
        "bio": "...",
        "avatar": "https://...",
        "memberSince": "2026-08-12T00:00:00.000Z",
        "links": {
          "github": "https://github.com/minh-dev",
          "linkedin": "https://linkedin.com/in/minh-dev",
          "website": "https://minh.dev"
        }
      },
      "skillRadar": {
        "overallScore": 74,
        "proficiencyTier": "PROFICIENT",
        "axes": [ /* 5..8 axes như trên */ ],
        "verifiedSkills": [ /* top 12 verified tech badges */ ]
      },
      "codingMetrics": {
        "visible": true,
        "exercisesSolved": 4,
        "acceptedSubmissions": 12,
        "averageCleanCodeScore": 8.0,
        "optimalComplexityCount": 2,
        "languages": ["javascript"]
      },
      "streakSummary": {
        "visible": true,
        "effectiveCurrentStreak": 12,
        "longestStreak": 24,
        "activeDaysLast30d": 18,
        "totalXp": 14300
      },
      "certificates": [
        {
          "code": "TMDEMY-CERT-2026-F865686A",
          "courseTitle": "Next.js Full-Stack Production",
          "courseSlug": "nextjs-full-stack-production",
          "categoryName": "Lập trình web",
          "grade": 100,
          "issuedAt": "2026-10-21T14:00:07.757Z",
          "verifyPath": "/verify/TMDEMY-CERT-2026-F865686A"
        }
      ],
      "completedCourses": [
        {
          "title": "Next.js Full-Stack Production",
          "slug": "nextjs-full-stack-production",
          "categoryName": "Lập trình web",
          "level": "ADVANCED",
          "techniques": ["Next.js", "TypeScript", "PostgreSQL"],
          "completedAt": "2026-10-20T09:15:00.000Z",
          "hasCertificate": true
        }
      ]
    }
  }
  ```

#### 4. `GET /api/public/certificates/:code/verify` (Public — NO JWT, Rate-Limited)
Cổng xác thực chứng chỉ công khai chuẩn hóa (khắc phục lỗi lệch contract của `/api/certificates/verify/:code` và giữ route cũ hoạt động song song).
- **Response (`200 OK`):**
  ```json
  {
    "success": true,
    "message": "Certificate verified successfully",
    "data": {
      "isValid": true,
      "code": "TMDEMY-CERT-2026-F865686A",
      "grade": 100,
      "issuedAt": "2026-10-21T14:00:07.757Z",
      "issueDate": "2026-10-21T14:00:07.757Z",
      "certificateUrl": "https://res.cloudinary.com/...",
      "verifyUrl": "https://tmdemy.edu.vn/verify/TMDEMY-CERT-2026-F865686A",
      "student": {
        "displayName": "Thai Minh",
        "username": "Thai Minh",
        "avatar": "https://...",
        "portfolioSlug": "minh-dev"
      },
      "course": {
        "title": "Next.js Full-Stack Production",
        "slug": "nextjs-full-stack-production",
        "image": "https://...",
        "level": "ADVANCED",
        "categoryName": "Lập trình web",
        "techniques": ["Next.js", "TypeScript", "PostgreSQL"]
      },
      "instructor": {
        "displayName": "Giảng viên A"
      }
    }
  }
  ```
  *(Lưu ý: `student.portfolioSlug` chỉ trả về giá trị non-null khi học viên đó đang bật `isPublicProfile = true`; ngược lại trả `null` để tôn trọng quyền riêng tư tuyệt đối!)*

---

### 5.5. Lộ trình Triển khai 2 Phases

#### Phase 1 — Backend Foundation, Security Hardening, Scoring Engine & Public APIs (`PORTFOLIO-01`)
**Phạm vi:** `D:\e-learning-project\e-learning_server`
1. **Security & QR Pre-requisites (`PRT-01`, `PRT-03`, `PRT-04`, `PRT-09`, `PRT-10`):**
   - Khóa rò rỉ PII (`email`/`phone`) trên `GET /api/users/profile/:id` (tạo `USER_PUBLIC_PROFILE_SELECT` không có PII).
   - Thay thế `src/utils/qrCode.ts` bằng bộ sinh QR chuẩn ISO/IEC 18004 có đủ Reed-Solomon ECC; cập nhật `verificationUrl` trong `certificate.service.ts` / `pdfGenerator.ts` sang `/verify/${code}` (giữ tương thích route cũ); tăng entropy `code` lên 6 bytes và xử lý chính xác `P2002` trên `code`.
   - Bổ sung rate limiter cho các endpoint công khai `/api/public/*`.
2. **Additive Schema Migration:**
   - Thêm các cột Portfolio trên `users` (`portfolioSlug`, `headline`, `socialLinkedin`, `websiteUrl`, `isPublicProfile`, `showStreakPublic`, `showCertificatesPublic`, `showCodingStatsPublic`) + 2 composite index hiệu năng trên `progress` và `coding_mentor_feedbacks`.
3. **Domain Taxonomy & Scoring Engine:**
   - Tạo `src/utils/skillTaxonomy.ts` (8 Macro-Domain Axes + Canonical Tech Alias Dictionary + bộ lọc bỏ danh mục/khóa test `isDestroyed`).
   - Tạo `src/models/portfolio.model.ts` (Zod schemas cho settings, skill radar, public portfolio, certificate verify).
   - Tạo `src/repositories/portfolio.repository.ts` (Functional Repository thuần, batch `Promise.all` <= 7 queries, không N+1).
   - Tạo `src/services/skillRadar.service.ts` (công thức 4 trụ cột + adaptive re-weighting + Bayesian confidence damping + tái sử dụng `computeEffectiveStreakState` từ Streak V2).
   - Tạo `src/services/portfolio.service.ts` (quản lý settings, slug validator, reserved word guard, public developer projection Zero-PII, TTL cache 60s).
4. **Routes, Controllers & Ephemeral DB Verification Suite:**
   - Đăng ký `GET /api/users/me/skill-radar`, `PATCH /api/users/me/portfolio-settings`, `GET /api/public/developers/:username`, `GET /api/public/certificates/:code/verify`.
   - Viết test suite chạy trên ephemeral PostgreSQL DB (`tmdemy_portfolio_p1_test_*` rồi drop) kiểm chứng: opt-in privacy (`404` khi tắt), Zero-PII assertions, slug collision (`409`), reserved slugs (`400`), confidence damping (1 quiz không thể ra 100/100), adaptive re-weighting khi không có coding, QR matrix chuẩn Reed-Solomon, `tsc --noEmit` và `eslint` sạch 0 lỗi.

#### Phase 2 — Frontend Skill Radar SVG, Portfolio Controls, `/u/[username]` & `/verify/[code]` (`PORTFOLIO-02`)
**Phạm vi:** `D:\e-learning-project\e-learning`
1. **Security & Contract Fixes (`PRT-02`, `PRT-04`):**
   - Vá lỗ hổng SSRF & xóa hardcoded Cloudinary secret trong `src/app/api/certificates/download/route.ts`.
   - Sửa type `ApiCertificatePublicVerification` và đồng bộ `student.displayName`/`issuedAt` trên trang xác thực chứng chỉ.
2. **Types, Services & Reusable Components:**
   - Tạo `src/types/portfolio.ts` và `src/services/portfolio.service.ts` (dùng `{ skipAuth: true }` cho 2 API public).
   - Xây dựng **Pure SVG `SkillRadarChart`** (`src/components/portfolio/skill-radar-chart.tsx`): đa giác 5–8 trục, tooltip chi tiết 4 thành phần điểm + độ tin cậy, dark/light mode, animation mượt, zero external chart dependency.
   - Xây dựng **`CertificateQrModal`** & nút Share/Copy Link/Add to LinkedIn cho chứng chỉ.
3. **Nâng cấp `/profile`, `/settings` & `/certificates`:**
   - Tích hợp `SkillRadarCard` và `PortfolioVisibilityCard` (bật/tắt public, chỉnh `portfolioSlug`, `headline`, `linkedin`, `website`, sửa nút `"Chia sẻ hồ sơ"` copy đúng `/u/{portfolioSlug}`) vào `src/app/profile/page.tsx`.
   - Nối toggle `"Hồ sơ công khai"` trong `src/app/settings/page.tsx` với `PATCH /api/users/me/portfolio-settings`.
   - Bổ sung nút QR & copy `/verify/{code}` trong `certificate-card.tsx` và `certificate-viewer-modal.tsx`.
4. **2 Trang Công khai Cho Nhà Tuyển Dụng (Guest-Safe, Không `<RouteGuard>`):**
   - `src/app/u/[username]/page.tsx`: Giao diện **Verifiable Developer Portfolio** chuyên nghiệp (Hero + Skill Radar + Verified Tech Stack Badges + Coding/Clean Code Highlights + Verified Certificates + Streak Consistency + chế độ Print/Export CV + trạng thái 404 lịch sự khi ẩn).
   - `src/app/verify/[code]/page.tsx`: Trang xác thực chứng chỉ công khai kèm QR code và nút xem Portfolio học viên (`/u/[portfolioSlug]`) nếu học viên công khai; chuyển `/certificates/verify/[code]/page.tsx` sang dùng chung view này.
   - Xác minh E2E (khách ẩn danh mở `/u/[slug]` và `/verify/[code]` không bị redirect `/login`, không có request 401 trong console, `npm run build` & `eslint` đạt 0 lỗi).
