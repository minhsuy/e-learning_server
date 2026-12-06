# TMdemy Teacher Commission, Earnings & Admin Financial Management API (Historical Proposal -> Promoted in STEP 09.4)
*(Refined in STEP 09.0.1 — Implemented & Mounted in STEP 09.4 on 2026-11-21)*

> **STATUS UPDATE (STEP 09.4):**  
> - **Sections 2 & 3 (14 Teacher & Admin Commission/Earnings HTTP endpoints):** **IMPLEMENTED & MOUNTED in STEP 09.4** — see the live canonical API contract at [TEACHER_COMMISSION_EARNINGS_API.md](file:///D:/e-learning-project/e-learning_server/api/commission/TEACHER_COMMISSION_EARNINGS_API.md).  
> - **Section 4 (STEP 10 Payout / Withdrawal endpoints):** **PROPOSED CONTRACT — NOT IMPLEMENTED / NOT MOUNTED.**  
> - Existing `/api/teacher/statistics/*` and `/api/admin/statistics/*` contracts remain untouched and continue to represent **Commercial Course Sales** (not commission/earnings).

---

## 1. API Design Standards & Financial Safety Rules (Finding 14)

1. **Monetary Serialization Policy (Whole-VND Decimal Strings)**:
   - All authoritative monetary fields in Commission & Earnings APIs (`grossAmount`, `discountAmount`, `commissionBase`, `teacherAmount`, `platformAmount`, `pendingBalance`, `availableBalance`, `reservedBalance`, `paidOutBalance`, `lifetimeRecognized`, `pendingDelta`, `availableDelta`, `totalAbsoluteDiscrepancyVnd`, `netSignedDiscrepancyVnd`, etc.) are serialized as **exact whole-VND decimal strings** (e.g., `"280000"`, `"0"`, `"-280000"`).
   - **Rationale**: Eliminates IEEE-754 precision risk on lifetime/platform aggregates without exposing raw `BigInt` (unsupported by `JSON.stringify`). Existing stable commerce APIs (`/api/orders`, `/api/admin/statistics/financial`) retain their numeric fields unchanged.
   - **Non-Monetary Fields**: Basis points (`7000`, `3000`), `holdingPeriodDays` (`0..30`), counts, and pagination remain safe JSON integers.
   - **Frontend Parsing Guidance**: Parse decimal strings with `BigInt(value)` for arithmetic/comparisons and format via `new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(BigInt(value))` (or safe string grouping for chart labels).
2. **Express Route Registration Precedence (CRITICAL)**:
   - On `teacherRouter`, **static routes MUST be mounted BEFORE parameterized `/:id`**:
     1. `GET /earnings/overview`
     2. `GET /earnings/statistics`
     3. `GET /earnings/transactions`
     4. `GET /earnings`
     5. `GET /earnings/:id` *(with RFC-4122 UUID validator)*
   - On `adminRouter`, **static routes MUST be mounted BEFORE parameterized `/:id`**:
     1. `GET /commissions/policies` & `POST /commissions/policies`
     2. `GET /commissions/activation` & `POST /commissions/activation`
     3. `GET /earnings/statistics`
     4. `GET /earnings/reconciliation`
     5. `GET /earnings`
     6. `GET /earnings/:id` *(with RFC-4122 UUID validator)*
     7. `GET /teachers/:teacherId/earnings` *(with RFC-4122 UUID validator)*
3. **Strict Teacher Identity & Ownership**:
   - All `/api/teacher/earnings/*` routes derive `teacherId` exclusively from verified JWT + persisted `ACTIVE` `TEACHER` DB check.
   - Query schemas use Zod `.strict()` and **reject** unsupported `teacherId` query parameters with `400 Bad Request`.
   - Visibility filters strictly by **`TeacherEarning.teacherId`** (immutable historical seller), NEVER by current `Course.authorId`.
4. **Consistent Read Snapshots & Read-Only Caching**:
   - All multi-aggregate financial `GET` endpoints execute inside a single PostgreSQL `READ ONLY` **`RepeatableRead`** transaction so `periodSummary`, `currentBalances`, and `counts` reflect one consistent database instant (`balanceAsOf`) during concurrent settlement or release sweeps.
   - Every response sets `Cache-Control: no-store` and performs **zero financial writes** (never triggers lazy holding-period release).

---

## 2. Proposed Teacher Earnings Endpoints (STEP 09.4 — NOT IMPLEMENTED)

### 2.1 `GET /api/teacher/earnings/overview`
- **Purpose**: Authoritative ledger-derived personal balance summary (consolidates earnings overview + wallet buckets).
- **Auth**: Persisted `ACTIVE` `TEACHER` | **Cache-Control**: `no-store` | **Snapshot**: Single `RepeatableRead` read tx
- **Query Params**: None (`.strict()` — unknown params including `teacherId` return `400`).
- **Proposed Response (`200 OK`)**:
  ```json
  {
    "success": true,
    "message": "Fetched teacher earnings overview successfully",
    "data": {
      "currency": "VND",
      "balanceAsOf": "2026-11-20T12:00:00.000Z",
      "activePolicy": {
        "version": 1,
        "name": "Standard 70/30 Policy",
        "teacherRateBps": 7000,
        "platformRateBps": 3000,
        "holdingPeriodDays": 7
      },
      "currentBalances": {
        "lifetimeRecognized": "2800000",
        "pendingBalance": "700000",
        "availableBalance": "2100000",
        "reservedBalance": "0",
        "paidOutBalance": "0"
      },
      "counts": {
        "totalEarnings": 10,
        "pendingEarnings": 2,
        "availableEarnings": 8
      }
    }
  }
  ```

### 2.2 `GET /api/teacher/earnings`
- **Purpose**: Paginated list of individual commission earnings owned by the authenticated teacher (`TeacherEarning.teacherId = actor.id`).
- **Auth**: Persisted `ACTIVE` `TEACHER` | **Cache-Control**: `no-store`
- **Query Params** (`.strict()`, rejects `teacherId`):
  - `page` (int >= 1, default `1`), `limit` (int `1..100`, default `10`)
  - `status` (`pending | available`, optional)
  - `courseId` (UUID, optional — matches `originalCourseId`)
  - `from`, `to` (`YYYY-MM-DD` or ISO-8601, bounded <= 5 years, half-open `[start, end)` in `timezone`, default `Asia/Ho_Chi_Minh`)
  - `timezone` (`Asia/Ho_Chi_Minh | UTC`, default `Asia/Ho_Chi_Minh`)
  - `sortBy` (`recognizedAt | availableAt | teacherAmount`, default `recognizedAt`), `order` (`asc | desc`, default `desc`; deterministic tie-breaker `id DESC`)
- **Proposed Response (`200 OK`)**:
  ```json
  {
    "success": true,
    "message": "Fetched teacher earnings list successfully",
    "data": {
      "earnings": [
        {
          "id": "earning-uuid-1",
          "orderId": "order-uuid-1",
          "orderCode": "DH-0123456",
          "courseId": "course-uuid-1",
          "originalCourseId": "course-uuid-1",
          "courseTitle": "TypeScript Masterclass",
          "paymentMethod": "sepay_bank_transfer",
          "completionSource": "sepay_webhook",
          "currency": "VND",
          "grossAmount": "500000",
          "discountAmount": "100000",
          "commissionBase": "400000",
          "teacherRateBps": 7000,
          "platformRateBps": 3000,
          "holdingPeriodDays": 7,
          "teacherAmount": "280000",
          "platformAmount": "120000",
          "status": "pending",
          "recognizedAt": "2026-11-20T05:00:00.000Z",
          "availableAt": "2026-11-27T05:00:00.000Z",
          "releasedAt": null
        }
      ],
      "pagination": { "page": 1, "limit": 10, "total": 10, "totalPages": 1 }
    }
  }
  ```

### 2.3 `GET /api/teacher/earnings/:id` *(Mounted AFTER static `/overview`, `/statistics`, `/transactions`)*
- **Purpose**: Read-only detail for one `TeacherEarning` and its append-only ledger rows (sanitized; never exposes buyer bank credentials, `rawPayload`, or `referenceCode`).
- **Auth**: Persisted `ACTIVE` `TEACHER` (`earning.teacherId === actor.id`, else `403`) | **Path Param**: `id` (UUID) | **Cache-Control**: `no-store`
- **Proposed Response (`200 OK`)**: `{ earning, policy: { id, version, name, teacherRateBps, platformRateBps, holdingPeriodDays }, ledgerEntries: [...] }`.

### 2.4 `GET /api/teacher/earnings/statistics`
- **Purpose**: Period-filtered earnings timeline (zero-filled in `timezone`) and per-course earnings breakdown, strictly separated from lifetime `currentBalances`.
- **Auth**: Persisted `ACTIVE` `TEACHER` | **Cache-Control**: `no-store` | **Snapshot**: Single `RepeatableRead` read tx
- **Query Params** (`.strict()`): `period` (`7days | 30days | 12months | custom`, default `30days`), `startDate`, `endDate`, `timezone` (`Asia/Ho_Chi_Minh | UTC`, default `Asia/Ho_Chi_Minh`), `courseId` (UUID).
- **Proposed Response (`200 OK`)**:
  ```json
  {
    "success": true,
    "message": "Fetched teacher earnings statistics successfully",
    "data": {
      "currency": "VND",
      "balanceAsOf": "2026-11-20T12:00:00.000Z",
      "reporting": {
        "dateBasis": "recognizedAt",
        "timezone": "Asia/Ho_Chi_Minh",
        "startDate": "2026-10-21T17:00:00.000Z",
        "endDate": "2026-11-20T17:00:00.000Z",
        "granularity": "day"
      },
      "periodSummary": {
        "totalCommissionBase": "2000000",
        "totalTeacherEarnings": "1400000",
        "totalPlatformShare": "600000",
        "earningCount": 5
      },
      "currentBalances": {
        "pendingBalance": "700000",
        "availableBalance": "2100000",
        "reservedBalance": "0",
        "paidOutBalance": "0"
      },
      "timeline": [
        { "date": "2026-11-20", "teacherEarnings": "280000", "platformShare": "120000", "earningCount": 1 }
      ],
      "byCourse": [
        { "courseId": "course-uuid-1", "courseTitle": "TypeScript Masterclass", "teacherEarnings": "1400000", "earningCount": 5 }
      ]
    }
  }
  ```

### 2.5 `GET /api/teacher/earnings/transactions`
- **Purpose**: Paginated append-only ledger history (`TeacherLedgerEntry`) for the authenticated teacher.
- **Auth**: Persisted `ACTIVE` `TEACHER` | **Cache-Control**: `no-store`
- **Query Params** (`.strict()`): `page`, `limit` (`1..100`), `entryType` (`earning_recognized | earning_released`), `from`, `to`, `timezone`.
- **Proposed Response (`200 OK`)**: `{ transactions: [{ id, entryType, earningId, currency, pendingDelta, availableDelta, reservedDelta, paidOutDelta, reason, createdAt }], pagination }`.

---

## 3. Proposed Admin Commission & Earnings Endpoints (STEP 09.4 — NOT IMPLEMENTED)

> **Strict Rule**: No raw balance-editing endpoint is permitted. Payout routes are **explicitly NOT part of STEP 09**.

### 3.1 `GET /api/admin/commissions/policies`
- **Purpose**: List all immutable versioned policies (newest first) + current `activePolicy`.
- **Auth**: Persisted `ACTIVE` `ADMIN` | **Cache-Control**: `no-store`

### 3.2 `POST /api/admin/commissions/policies` *(Create-and-Activate Only — Finding 14.5)*
- **Purpose**: Atomically create and activate a new global `CommissionPolicy` version (supersedes the current `ACTIVE` policy inside a `Serializable` tx holding exclusive `commission-policy:global` advisory lock). Never recalculates historical earnings.
- **Auth**: Persisted `ACTIVE` `ADMIN` | **Cache-Control**: `no-store`
- **Request Body (`.strict()`)**:
  ```json
  {
    "name": "Standard 70/30 v2",
    "teacherRateBps": 7000,
    "platformRateBps": 3000,
    "holdingPeriodDays": 7,
    "expectedCurrentVersion": 1,
    "notes": "Confirmed MVP policy"
  }
  ```
  - **Validation**: Integer BPS `0..10000`, `teacherRateBps + platformRateBps === 10000`, integer `holdingPeriodDays` **`0..30`** (rejects `-1`, `31`, floats), optional `expectedCurrentVersion` (returns `409 Conflict` on stale concurrent edit).
- **Proposed Response (`201 Created`)**: `{ policy, supersededPolicyId, activatedAt }`.

### 3.3 `GET /api/admin/commissions/activation` & `POST /api/admin/commissions/activation`
- **Purpose**: Read current & historical `CommissionActivationWindow` log, or toggle commission feature activation (`enabled: true | false` with mandatory `reason`).
- **Preflight Rule**: Setting `enabled: true` REQUIRES an existing valid `ACTIVE` `CommissionPolicy` inside the same `Serializable` tx (returns `409 Conflict` if none exists).
- **Auth**: Persisted `ACTIVE` `ADMIN` | **Cache-Control**: `no-store`

### 3.4 `GET /api/admin/earnings` & `GET /api/admin/earnings/:id`
- **Purpose**: Platform-wide paginated commission earnings table and single-earning detail (including SePay `paymentTransactionId`, policy snapshot, and ledger rows). Static routes `/statistics` and `/reconciliation` mounted BEFORE `/:id`.
- **Auth**: Persisted `ACTIVE` `ADMIN` | **Cache-Control**: `no-store`

### 3.5 `GET /api/admin/earnings/statistics`
- **Purpose**: Platform commission overview separating period totals, current unpaid liabilities, and settled disbursements (never grouping `paidOutBalance` into unpaid liabilities, and never labeling Platform Share as accounting profit).
- **Auth**: Persisted `ACTIVE` `ADMIN` | **Cache-Control**: `no-store` | **Snapshot**: Single `RepeatableRead` read tx
- **Proposed Response (`200 OK`)**:
  ```json
  {
    "success": true,
    "message": "Fetched platform commission statistics successfully",
    "data": {
      "currency": "VND",
      "balanceAsOf": "2026-11-20T12:00:00.000Z",
      "reporting": { "dateBasis": "recognizedAt", "timezone": "Asia/Ho_Chi_Minh", "startDate": null, "endDate": null, "granularity": "month" },
      "periodSummary": {
        "totalCommissionBase": "10000000",
        "totalTeacherEarnings": "7000000",
        "totalPlatformShare": "3000000",
        "earningCount": 25
      },
      "outstandingLiabilities": {
        "pendingBalance": "1400000",
        "availableBalance": "5600000",
        "reservedBalance": "0",
        "totalOutstanding": "7000000"
      },
      "settledDisbursements": {
        "paidOutBalance": "0"
      },
      "timeline": []
    }
  }
  ```

### 3.6 `GET /api/admin/teachers/:teacherId/earnings`
- **Purpose**: Inspect a specific teacher's authoritative ledger balances (including `INACTIVE` teachers) and paginated earnings history.
- **Auth**: Persisted `ACTIVE` `ADMIN` | **Path Param**: `teacherId` (UUID) | **Cache-Control**: `no-store`

### 3.7 `GET /api/admin/earnings/reconciliation` *(Strictly Read-Only — Finding 14.6)*
- **Purpose**: Read-only commission & ledger reconciliation check (`automaticRepair: false`) with explicit scan completeness and non-cancelling absolute vs signed discrepancy totals.
- **Auth**: Persisted `ACTIVE` `ADMIN` | **Cache-Control**: `no-store` | **Query Params**: `from`, `to` (<= 31 days), `limit` (`1..200`).
- **Proposed Response (`200 OK`)**:
  ```json
  {
    "success": true,
    "message": "Commission reconciliation completed",
    "data": {
      "generatedAt": "2026-11-20T12:00:00.000Z",
      "automaticRepair": false,
      "window": { "from": "2026-11-01T00:00:00.000Z", "to": "2026-11-20T12:00:00.000Z" },
      "scan": {
        "complete": true,
        "limit": 200,
        "scanned": 42,
        "excluded": 0,
        "checkedOrders": 42,
        "checkedEarnings": 25,
        "checkedTeachers": 4
      },
      "summary": {
        "discrepancyCount": 0,
        "totalAbsoluteDiscrepancyVnd": "0",
        "netSignedDiscrepancyVnd": "0",
        "insufficientEvidenceCount": 0,
        "intentionallyExcludedCount": 0
      },
      "findings": []
    }
  }
  ```

---

## 4. STEP 10 Payout API Boundary (Live Specification Available)

Payout endpoints (`GET/POST /api/teacher/payouts*`, `GET/POST /api/admin/payouts*`) are implemented and mounted in **STEP 10.2**. Refer to the authoritative live contract at **[`api/commission/TEACHER_PAYOUT_API.md`](./TEACHER_PAYOUT_API.md)**. All payouts enforce `SERIALIZABLE` wallet locking, append-only ledger conservation (`PAYOUT_REQUESTED`, `PAYOUT_RELEASED`, `PAYOUT_PAID`), and mandatory unique external bank `paymentReference` evidence on `PAID` settlement.
