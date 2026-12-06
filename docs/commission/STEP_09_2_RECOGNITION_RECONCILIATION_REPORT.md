# STEP 09.2 — Recognition Reconciliation & Financial Acceptance Report

> **Phase:** STEP 09.2 — Commission Engine & Payment Lifecycle Integration  
> **Repository:** `D:\e-learning-project\e-learning_server`  
> **Scope:** Exact monetary conservation proof (Section 25 Financial Acceptance Dataset), ledger-vs-earning reconciliation, canonical commerce analytics isolation, and read-only operational reconciliation SQL queries.

---

## 1. Financial Acceptance Dataset Verification (Section 25)

Executed automatically in `FA1` inside [test_step09_2_commission_recognition.ts](file:///D:/e-learning-project/e-learning_server/scripts/test_step09_2_commission_recognition.ts) on an isolated 20-migration PostgreSQL 16.11 database.

### 1.1 Eligible Orders Recognized

| Case | Teacher | Policy Applied | Gross (VND) | Discount (VND) | Commission Base (VND) | Teacher Share (VND) | Platform Share (VND) | Earning Status | `EARNING_RECOGNIZED` Ledger | `pendingDelta` | `availableDelta` |
|---|---|---|---:|---:|---:|---:|---:|---|---:|---:|---:|
| **Order A** | `finTeacher1` | `7000/3000`, `7d` | `500,000` | `100,000` | `400,000` | `280,000` | `120,000` | `PENDING` | `1` | `+280,000` | `0` |
| **Order B** | `finTeacher1` | `7000/3000`, `7d` | `300,000` | `0` | `300,000` | `210,000` | `90,000` | `PENDING` | `1` | `+210,000` | `0` |
| **Order C** | `finTeacher2` | `8000/2000`, `0d` | `200,000` | `0` | `200,000` | `160,000` | `40,000` | `AVAILABLE` | `1` | `0` | `+160,000` |
| **Order D** | `finTeacher2` | `7000/3000`, `7d` | `1` | `0` | `1` | `0` | `1` | `AVAILABLE` | `0` (zero-share) | `0` | `0` |
| **TOTAL** | — | — | **`1,000,001`** | **`100,000`** | **`900,001`** | **`650,000`** | **`250,001`** | **4 earnings** | **3 ledger rows** | **`490,000`** | **`160,000`** |

### 1.2 Exact Conservation & Ledger Invariants Proven

- `SUM(grossAmount)` = **`1,000,001 VND`**
- `SUM(discountAmount)` = **`100,000 VND`**
- `SUM(commissionBase)` = **`900,001 VND`** (`1,000,001 - 100,000`)
- `SUM(teacherAmount)` = **`650,000 VND`**
- `SUM(platformAmount)` = **`250,001 VND`**
- **Discrepancy:** `SUM(commissionBase) - SUM(teacherAmount + platformAmount)` = **`0 VND`**
- **Earning rows:** `4` (`2 PENDING`, `2 AVAILABLE`)
- **Ledger rows:** `3` `EARNING_RECOGNIZED`, `0` `EARNING_RELEASED`
- **Ledger bucket totals:**
  - `Pending Balance`: **`490,000 VND`** (`280,000 + 210,000`)
  - `Available Balance`: **`160,000 VND`** (Order C with `0`-day holding)
  - `Reserved Balance`: **`0 VND`**
  - `Paid Out Balance`: **`0 VND`**
  - `SUM(pendingDelta + availableDelta)` = `650,000 VND` === `SUM(teacherAmount)` (`0 VND` drift).

### 1.3 Excluded Cases Verified Alongside Active Dataset

All excluded cases were executed against the same teachers/courses and verified to create **`0`** `TeacherEarning` and **`0`** `TeacherLedgerEntry` rows:

1. **Manual Bank Transfer Order (`MANUAL_BANK_TRANSFER`, `300,000 VND`, admin-approved `COMPLETED`)** — excluded from commission; preserved in sales analytics.
2. **Free Course Order (`0 VND`, auto-completed)** — excluded from commission.
3. **Duplicate SePay Webhook Replay for Order A** — short-circuited cleanly (`duplicate: true`); zero duplicate earning or ledger rows.
4. **Feature-Disabled SePay Order (`300,000 VND`, settled after disabling activation)** — excluded from commission; preserved in sales analytics.
5. **Underpayment / Overpayment / Mismatched Transfers (tested in Group C)** — routed to existing manual review / mismatch path with zero commission recognition.

---

## 2. Canonical Commerce Analytics Boundary Preservation

STEP 09.2 preserves the strict separation between **Commerce Sales Revenue** (`Order.total` on `COMPLETED` orders) and **Teacher Commission Earnings** (`TeacherEarning` / `TeacherLedgerEntry`):

- For `finTeacher1` in `FA1`:
  - `getTeacherOverviewService(finTeacher1).data.revenue.totalRevenue` === **`1,300,000 VND`** (`Order A 400,000 + Order B 300,000 + Manual Paid 300,000 + Feature-Disabled SePay 300,000`).
  - Commission recognition for `finTeacher1` === **`490,000 VND`** (`PENDING`, from eligible active SePay Orders A + B only).
- `getAdminDashboardSummaryService(...).data.financials.totalRevenue` reflects canonical `Order.total` across all completed orders (verified `>= 1,500,001 VND`).
- No existing Teacher Analytics, Admin Analytics, or Order API contract was altered.

---

## 3. Operational Read-Only Reconciliation SQL Queries

Operators can run the following read-only queries against PostgreSQL to audit recognition integrity at any time:

### 3.1 Monetary Conservation Audit (Must Return `0` Rows)
```sql
SELECT id, order_id, gross_amount, discount_amount, commission_base, teacher_amount, platform_amount
FROM teacher_earnings
WHERE gross_amount - discount_amount <> commission_base
   OR teacher_amount + platform_amount <> commission_base;
```

### 3.2 Positive Earnings Missing `EARNING_RECOGNIZED` Ledger Entry (Must Return `0` Rows)
```sql
SELECT te.id, te.order_id, te.teacher_amount, te.status
FROM teacher_earnings te
LEFT JOIN teacher_ledger_entries tle
  ON tle.earning_id = te.id
 AND tle.entry_type = 'earning_recognized'
WHERE te.teacher_amount > 0
  AND tle.id IS NULL;
```

### 3.3 Zero-Share Earnings With Unexpected Ledger Rows (Must Return `0` Rows)
```sql
SELECT te.id, te.order_id, tle.id AS ledger_id
FROM teacher_earnings te
JOIN teacher_ledger_entries tle ON tle.earning_id = te.id
WHERE te.teacher_amount = 0;
```

### 3.4 Per-Teacher Ledger Balance vs. Earning Snapshot Reconciliation (Must Return `0` Rows)
```sql
WITH earning_totals AS (
  SELECT
    teacher_id,
    SUM(CASE WHEN status = 'pending' THEN teacher_amount ELSE 0 END) AS expected_pending,
    SUM(CASE WHEN status = 'available' THEN teacher_amount ELSE 0 END) AS expected_available
  FROM teacher_earnings
  GROUP BY teacher_id
),
ledger_totals AS (
  SELECT
    teacher_id,
    COALESCE(SUM(pending_delta), 0) AS ledger_pending,
    COALESCE(SUM(available_delta), 0) AS ledger_available
  FROM teacher_ledger_entries
  GROUP BY teacher_id
)
SELECT
  COALESCE(e.teacher_id, l.teacher_id) AS teacher_id,
  COALESCE(e.expected_pending, 0) AS expected_pending,
  COALESCE(l.ledger_pending, 0) AS ledger_pending,
  COALESCE(e.expected_available, 0) AS expected_available,
  COALESCE(l.ledger_available, 0) AS ledger_available
FROM earning_totals e
FULL OUTER JOIN ledger_totals l ON l.teacher_id = e.teacher_id
WHERE COALESCE(e.expected_pending, 0) <> COALESCE(l.ledger_pending, 0)
   OR COALESCE(e.expected_available, 0) <> COALESCE(l.ledger_available, 0);
```

### 3.5 Active-Window Eligible Completed SePay Orders Missing `TeacherEarning` (Must Return `0` Rows)
```sql
SELECT o.id AS order_id, o.paid_at, o.total
FROM orders o
JOIN payment_transactions pt
  ON pt.order_id = o.id
 AND pt.status = 'success'
JOIN commission_activation_windows w
  ON w.enabled = TRUE
 AND o.paid_at >= w.effective_from
 AND (w.effective_until IS NULL OR o.paid_at < w.effective_until)
LEFT JOIN teacher_earnings te ON te.order_id = o.id
WHERE o.status = 'completed'
  AND o.payment_method = 'sepay_bank_transfer'
  AND o.total > 0
  AND te.id IS NULL;
```
