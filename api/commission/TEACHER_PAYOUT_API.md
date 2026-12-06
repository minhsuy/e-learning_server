# TMdemy — Teacher Withdrawal & Admin Payout HTTP API Specification

> **Status:** **IMPLEMENTED & MOUNTED (STEP 10.2 — 2026-11-22)**  
> **Companion Spec:** [TEACHER_COMMISSION_EARNINGS_API.md](./TEACHER_COMMISSION_EARNINGS_API.md) (Commission Policies, Earnings, Ledger & Reconciliation)  
> **Database Foundation:** Migration `#21` (`20261121220000_add_teacher_payouts_and_ledger_extension`) + Atomic Payout Engine (`src/services/teacherPayout.service.ts`)

---

## 1. Global Financial API Contracts & Security Guarantees

1. **Canonical Whole-VND Decimal Strings:** All monetary fields (`amount`, `availableBalance`, `reservedBalance`, `paidOutBalance`, `pendingBalance`, `minPayoutAmountVnd`, `maxPayoutAmountVnd`, `totalReservedLiability`, `totalPaidOutDisbursed`, `availableUnclaimedLiability`, `pendingHoldLiability`, `pendingDelta`, `availableDelta`, `reservedDelta`, `paidOutDelta`) are serialized as **canonical whole-VND decimal strings** (`"200000"`, `"0"`, `"-200000"`). Request bodies (`POST /api/teacher/payouts`) require `amount` as a canonical positive whole-VND decimal string matching `/^[1-9]\d*$/`.
2. **Persisted DB Authorization & Strict Identity:**
   - Every `/api/teacher/payouts*` route requires verified JWT (`Authorization: Bearer <token>`) AND persisted PostgreSQL verification (`role = TEACHER`, `status = ACTIVE` -> `403 Forbidden` if `INACTIVE` or wrong role).
   - Every `/api/admin/payouts*` route requires verified JWT AND persisted PostgreSQL verification (`role = ADMIN`, `status = ACTIVE` -> `403 Forbidden` if `INACTIVE` or wrong role).
   - `teacherId` on `/api/teacher/payouts*` is derived solely from the verified JWT actor (`req.user.userId`). All query and body schemas use **Zod `.strict()`** — caller-supplied `teacherId` or any unknown field returns **`400 Bad Request`**.
3. **Cache Control & Read-Only Snapshot Consistency:**
   - **Every** `/api/teacher/payouts*` and `/api/admin/payouts*` response (including `4xx`/`5xx` errors) sets **`Cache-Control: no-store`**.
   - Multi-aggregate `GET` endpoints execute inside a single PostgreSQL **`RepeatableRead` + `SET TRANSACTION READ ONLY`** transaction so wallet balances and payout counts reflect one exact `balanceAsOf`/`asOf` instant.
4. **Concurrency & Double-Spend Defense:**
   - Teachers may have multiple concurrent open payouts strictly up to their authoritative ledger-derived `availableBalance`.
   - Every mutation runs inside PostgreSQL **`SERIALIZABLE`** isolation with per-teacher advisory locking (`pg_advisory_xact_lock(hashtextextended('teacher-wallet:' || teacherId, 0))`) and atomic ledger pairing (`PAYOUT_REQUESTED`, `PAYOUT_RELEASED`, `PAYOUT_PAID`).
5. **External Bank Transfer Evidence Mandate:**
   - Transitioning a payout to `paid` requires non-empty unique `paymentReference` (enforced via `uq_teacher_payouts_payment_reference_norm` case-insensitive trimmed unique index -> **`409 Conflict`**, `DUPLICATE_PAYMENT_REFERENCE`).
6. **Express Route Precedence:**
   - `/payouts/summary` is mounted **before** `/payouts` and `/payouts/:id` on both `teacherRouter` and `adminRouter`. All `:id` parameters are validated as RFC-4122 UUIDs (`400 Bad Request` otherwise).

---

## 2. Standard Error Contract

```json
{
  "success": false,
  "message": "Human-readable safe error message",
  "error": "Human-readable safe error message",
  "errorCode": "INSUFFICIENT_AVAILABLE_BALANCE"
}
```

| HTTP Status | Typical `errorCode` | Meaning |
| ---: | --- | --- |
| `400` | `VALIDATION_ERROR`, `PAYOUT_AMOUNT_BELOW_MINIMUM`, `PAYOUT_AMOUNT_EXCEEDS_MAXIMUM`, `INSUFFICIENT_AVAILABLE_BALANCE`, `INVALID_DATE_RANGE`, `PAYMENT_REFERENCE_REQUIRED` | Invalid input, unknown field (`.strict()`), bad UUID, amount out of bounds, or insufficient `availableBalance`. |
| `401` | — | Missing or invalid/expired JWT access token. |
| `403` | `TEACHER_PAYOUT_FORBIDDEN`, `ADMIN_PAYOUT_FORBIDDEN`, `PAYOUT_ACCESS_FORBIDDEN` | Wrong role, `INACTIVE` account, or cross-teacher payout access attempt. |
| `404` | `PAYOUT_NOT_FOUND` | Payout UUID does not exist. |
| `409` | `PAYOUT_CANNOT_BE_CANCELED`, `PAYOUT_CANNOT_BE_APPROVED`, `PAYOUT_CANNOT_BE_REJECTED`, `PAYOUT_CANNOT_BE_MARKED_PAID`, `DUPLICATE_PAYMENT_REFERENCE` | Invalid lifecycle state transition or reused external bank `paymentReference`. |

---

## 3. Teacher Payout Endpoints (`/api/teacher`)

### 3.1 `GET /api/teacher/payouts/summary`
- **Auth:** Active `TEACHER` | **Query:** None (`.strict()`) | **Header:** `Cache-Control: no-store`
- **200 OK Response:**
  ```json
  {
    "success": true,
    "message": "Fetched teacher payout summary successfully",
    "data": {
      "currency": "VND",
      "balanceAsOf": "2026-11-22T12:00:00.000Z",
      "availableBalance": "150000",
      "reservedBalance": "200000",
      "paidOutBalance": "180000",
      "pendingBalance": "350000",
      "minPayoutAmountVnd": "100000",
      "maxPayoutAmountVnd": "9999999999",
      "payoutCounts": {
        "requested": 1,
        "approved": 0,
        "paid": 1,
        "rejected": 0,
        "canceled": 1,
        "total": 3
      }
    }
  }
  ```

### 3.2 `GET /api/teacher/payouts`
- **Auth:** Active `TEACHER` (`teacherId === actor.id`) | **Header:** `Cache-Control: no-store`
- **Query (`.strict()`):**
  - `page`: integer `1..100000` (default `1`)
  - `limit`: integer `1..100` (default `10`)
  - `status`: optional `requested | approved | paid | rejected | canceled`
  - `from`, `to`: optional `YYYY-MM-DD` or strict ISO-8601 (max 5 years = 1826 days, `from < to`)
  - `timezone`: `Asia/Ho_Chi_Minh | UTC` (default `Asia/Ho_Chi_Minh`)
- **Sorting:** Deterministic `createdAt DESC, id DESC`.
- **200 OK Response:** `{ payouts: TeacherPayoutItem[], pagination: { page, limit, total, totalPages } }`.

### 3.3 `POST /api/teacher/payouts`
- **Auth:** Active `TEACHER` | **Query:** None (`.strict()`) | **Header:** `Cache-Control: no-store`
- **Body (`.strict()`):**
  ```json
  {
    "amount": "200000",
    "bankName": "Vietcombank",
    "bankAccountNumber": "0123456789",
    "bankAccountHolder": "NGUYEN VAN A",
    "bankBranch": "Hanoi",
    "teacherNote": "Monthly withdrawal"
  }
  ```
  - `amount`: canonical positive whole-VND decimal string (`>= minPayoutAmountVnd`, `<= maxPayoutAmountVnd`, `<= availableBalance`).
  - `bankName` (`1..120`), `bankAccountNumber` (`1..50`), `bankAccountHolder` (`1..120`), `bankBranch?` (`<= 120`), `teacherNote?` (`<= 500`).
- **201 Created Response:**
  ```json
  {
    "success": true,
    "message": "Created teacher payout request successfully",
    "data": {
      "payout": {
        "id": "uuid",
        "code": "PO-20261122-AB12CD",
        "teacherId": "uuid",
        "currency": "VND",
        "amount": "200000",
        "bankName": "Vietcombank",
        "bankAccountNumber": "0123456789",
        "bankAccountHolder": "NGUYEN VAN A",
        "bankBranch": "Hanoi",
        "status": "requested",
        "paymentReference": null,
        "paymentProofUrl": null,
        "paidAt": null,
        "paidByAdminId": null,
        "teacherNote": "Monthly withdrawal",
        "adminNote": null,
        "rejectionReason": null,
        "reviewedAt": null,
        "reviewedByAdminId": null,
        "canceledAt": null,
        "createdAt": "2026-11-22T12:00:00.000Z",
        "updatedAt": "2026-11-22T12:00:00.000Z"
      }
    }
  }
  ```

### 3.4 `GET /api/teacher/payouts/:id`
- **Auth:** Active `TEACHER` (`payout.teacherId === actor.id`, else `403 Forbidden`; `404` if missing; `400` if invalid UUID).
- **200 OK Response:**
  ```json
  {
    "success": true,
    "message": "Fetched teacher payout detail successfully",
    "data": {
      "payout": { "...": "..." },
      "ledgerEntries": [
        {
          "id": "uuid",
          "entryType": "payout_requested",
          "payoutId": "uuid",
          "teacherId": "uuid",
          "currency": "VND",
          "pendingDelta": "0",
          "availableDelta": "-200000",
          "reservedDelta": "200000",
          "paidOutDelta": "0",
          "reason": "Payout requested (PO-20261122-AB12CD)",
          "createdAt": "2026-11-22T12:00:00.000Z"
        }
      ]
    }
  }
  ```

### 3.5 `POST /api/teacher/payouts/:id/cancel`
- **Auth:** Active `TEACHER` (owning teacher only) | **Body:** Empty `{}` (`.strict()`) | **Header:** `Cache-Control: no-store`
- **Behavior:** Transitions `requested -> canceled` and atomically appends `PAYOUT_RELEASED` (`reserved -> available`). Returns **`409 Conflict`** if status is `approved`, `paid`, `rejected`, or `canceled`.
- **200 OK Response:** `{ payout }`.

---

## 4. Admin Payout Management Endpoints (`/api/admin`)

### 4.1 `GET /api/admin/payouts/summary`
- **Auth:** Active `ADMIN` | **Query:** None (`.strict()`) | **Header:** `Cache-Control: no-store`
- **200 OK Response:**
  ```json
  {
    "success": true,
    "message": "Fetched platform payout summary successfully",
    "data": {
      "currency": "VND",
      "asOf": "2026-11-22T12:00:00.000Z",
      "totalReservedLiability": "120000",
      "totalPaidOutDisbursed": "180000",
      "availableUnclaimedLiability": "50000",
      "pendingHoldLiability": "350000",
      "countsByStatus": {
        "requested": 1,
        "approved": 0,
        "paid": 1,
        "rejected": 1,
        "canceled": 1,
        "total": 4
      }
    }
  }
  ```

### 4.2 `GET /api/admin/payouts`
- **Auth:** Active `ADMIN` | **Header:** `Cache-Control: no-store`
- **Query (`.strict()`):** `page` (`1..100000`, default `1`), `limit` (`1..100`, default `10`), `status` (`requested | approved | paid | rejected | canceled`), `teacherId` (RFC-4122 UUID), `code` (`1..32`, case-insensitive match), `from`, `to`, `timezone` (`Asia/Ho_Chi_Minh | UTC`).
- **Sorting:** Deterministic `createdAt DESC, id DESC`.
- **200 OK Response:** `{ payouts: AdminPayoutItem[], pagination }` where each item includes sanitized `teacher: { id, username, email, status }`.

### 4.3 `GET /api/admin/payouts/:id`
- **Auth:** Active `ADMIN` (`400` on invalid UUID, `404` if missing) | **Header:** `Cache-Control: no-store`
- **200 OK Response:**
  ```json
  {
    "success": true,
    "message": "Fetched admin payout detail successfully",
    "data": {
      "payout": { "...": "..." },
      "teacher": { "id": "uuid", "username": "TeacherA", "email": "teacher@example.com", "status": "ACTIVE" },
      "reviewedByAdmin": { "id": "uuid", "username": "Admin", "email": "admin@example.com" },
      "paidByAdmin": { "id": "uuid", "username": "Admin", "email": "admin@example.com" },
      "ledgerEntries": []
    }
  }
  ```

### 4.4 `POST /api/admin/payouts/:id/approve`
- **Auth:** Active `ADMIN` | **Body (`.strict()`):** `{ adminNote?: string | null }` (optional, max 500 chars)
- **Behavior:** Optional pre-transfer review step transitioning `requested -> approved` (funds remain reserved; teacher can no longer self-cancel). Returns **`409 Conflict`** if status is not `requested`.
- **200 OK Response:** `{ payout }`.

### 4.5 `POST /api/admin/payouts/:id/reject`
- **Auth:** Active `ADMIN` | **Body (`.strict()`):** `{ rejectionReason: string, adminNote?: string | null }` (`rejectionReason` non-empty, max 500 chars)
- **Behavior:** Transitions `requested | approved -> rejected` and atomically appends `PAYOUT_RELEASED` (`reserved -> available`). Returns **`409 Conflict`** if status is terminal (`paid`, `rejected`, `canceled`).
- **200 OK Response:** `{ payout }`.

### 4.6 `POST /api/admin/payouts/:id/mark-paid`
- **Auth:** Active `ADMIN` | **Body (`.strict()`):**
  ```json
  {
    "paymentReference": "FT26326000888999",
    "paymentProofUrl": "https://cdn.tmdemy.vn/payouts/ft26326000888999.png",
    "adminNote": "Transferred via corporate banking"
  }
  ```
  - `paymentReference`: required non-empty string (`1..128`), globally unique (case-insensitive trimmed). Duplicate returns **`409 Conflict`** (`DUPLICATE_PAYMENT_REFERENCE`).
  - `paymentProofUrl`: optional valid `http(s)` URL (`<= 2048`).
- **Behavior:** Transitions `requested | approved -> paid` and atomically appends `PAYOUT_PAID` (`reserved -> paidOut`). Returns **`409 Conflict`** on terminal state or duplicate `paymentReference`.
- **200 OK Response:** `{ payout }`.
