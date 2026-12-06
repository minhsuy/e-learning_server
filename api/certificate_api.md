# TMDEMY — CERTIFICATE GENERATION & PUBLIC VERIFICATION API (`api/certificate_api.md`)

Tài liệu đặc tả API Quản lý và Xác thực Chứng chỉ Tốt nghiệp (`Certificate`) sau nâng cấp **PORTFOLIO-01** (96-bit entropy code, ISO/IEC 18004 QR ECC Level M, chuẩn hóa payload không lộ PII, và IP sliding-window rate limiting).

Base URL: `{{BASE_URL}}` (Mặc định: `http://localhost:3002`)

---

## 1. POST /api/certificates

- **Method & Endpoint:** `POST /api/certificates`
- **Authentication:** `Bearer JWT required`
- **Purpose:** Thẩm định 5 tiêu chí tốt nghiệp, tính điểm tổng kết (`grade`), sinh mã chứng chỉ `>= 96-bit` entropy (`TMDEMY-CERT-YYYY-<24-HEX-CHARS>`, 41 ký tự, tương thích `VarChar(50)`), tạo PDF A4 ngang kèm mã QR ISO/IEC 18004 (Reed-Solomon ECC Level M) trỏ tới `${URL_CLIENT}/verify/${code}`, upload lên Cloudinary và lưu vào PostgreSQL.
- **Duplicate & Collision Handling (`P2002`):**
  - Trùng `code`: tự động sinh mã mới và thử lại tối đa `3` lần.
  - Trùng `(userId, courseId)`: trả `400 Bad Request` (`"You already have a certificate for this course!"`).

### Request Body
```json
{
  "courseId": "course-uuid-v4"
}
```

### Success Response (`200 OK`)
```json
{
  "success": true,
  "message": "Certificate created successfully",
  "data": {
    "id": "cert-uuid-1",
    "_id": "cert-uuid-1",
    "code": "TMDEMY-CERT-2026-A1B2C3D4E5F60718293A4B5C",
    "userId": "user-uuid-v4",
    "courseId": "course-uuid-v4",
    "certificateUrl": "https://res.cloudinary.com/<cloud_name>/raw/upload/certificates/certificate_<userId>_<courseId>.pdf",
    "grade": 100,
    "issuedAt": "2026-10-21T14:00:07.757Z",
    "createdAt": "2026-10-21T14:00:07.757Z",
    "updatedAt": "2026-10-21T14:00:07.757Z"
  }
}
```

---

## 2. GET /api/certificates/my

- **Method & Endpoint:** `GET /api/certificates/my`
- **Authentication:** `Bearer JWT required`
- **Purpose:** Lấy danh sách chứng chỉ của học viên hiện tại kèm thông tin khóa học.

---

## 3. GET /api/certificates/course/:courseId

- **Method & Endpoint:** `GET /api/certificates/course/:courseId`
- **Authentication:** `Bearer JWT required`
- **Purpose:** Lấy chứng chỉ của học viên hiện tại theo `courseId`.

---

## 4. Public Certificate Verification (Canonical & Legacy Alias)

Cả hai endpoint sau dùng chung controller, service, validator và IP rate limiter:

1. **Canonical Endpoint:** `GET /api/public/certificates/:code/verify`
2. **Legacy Compatibility Alias:** `GET /api/certificates/verify/:code`

- **Authentication:** **None** (Public — NO JWT required)
- **Rate Limiting:** IP-based sliding window **`60` requests / `60` seconds per IP** (shared store across both routes).
  - Headers returned: `X-RateLimit-Limit: 60`, `X-RateLimit-Remaining: <n>`, and `Retry-After: <seconds>` on `429 Too Many Requests`.
- **Legacy Code Compatibility:** Hỗ trợ đầy đủ cả mã cũ `8`-hex-char (VD: `TMDEMY-CERT-2026-F865686A`), mã mới `24`-hex-char (`96-bit` entropy), và fallback UUID.

### Zero-Leak Privacy Guarantees
- Tuyệt đối **KHÔNG** trả về `id` nội bộ, `userId`, `authorId`, `email`, `phone`, `password`, tokens, hay thông tin tài chính/đơn hàng.

### Success Response (`200 OK`)
```json
{
  "success": true,
  "message": "Certificate verified successfully",
  "data": {
    "isValid": true,
    "status": "VERIFIED",
    "code": "TMDEMY-CERT-2026-A1B2C3D4E5F60718293A4B5C",
    "grade": 100,
    "issuedAt": "2026-10-21T14:00:07.757Z",
    "issueDate": "2026-10-21T14:00:07.757Z",
    "certificateUrl": "https://res.cloudinary.com/<cloud_name>/raw/upload/certificates/certificate_<userId>_<courseId>.pdf",
    "verifyUrl": "http://localhost:3000/verify/TMDEMY-CERT-2026-A1B2C3D4E5F60718293A4B5C",
    "student": {
      "displayName": "Thai Minh",
      "username": "Thai Minh",
      "avatar": "https://...",
      "portfolioSlug": null
    },
    "course": {
      "title": "ReactJS Advanced - Update 2025",
      "slug": "reactjs-advanced-update-2025",
      "image": "https://...",
      "level": "ADVANCED",
      "categoryName": "Web Development",
      "techniques": ["React", "TypeScript"]
    },
    "instructor": {
      "displayName": "Teacher Name",
      "username": "Teacher Name"
    }
  }
}
```

### Error Responses
- **`404 Not Found`:**
  ```json
  {
    "success": false,
    "message": "Certificate not found or invalid verification code"
  }
  ```
- **`429 Too Many Requests`:**
  ```json
  {
    "success": false,
    "statusCode": 429,
    "message": "Too many certificate verification requests from this IP. Please wait <seconds> seconds before retrying."
  }
  ```
