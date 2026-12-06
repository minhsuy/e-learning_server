# STEP 09.0 — Security, Privacy & Financial Abuse Prevention Design
*(Refined in STEP 09.0.1 — 2026-11-20)*

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Status:** **PROPOSED DESIGN ONLY — NO PRODUCTION CODE MODIFIED**

---

## 1. Role-Based Authorization Matrix (Persisted DB Check Required)

Every financial endpoint MUST authenticate via `verifyAccessToken` AND re-verify persisted `User.status === 'ACTIVE'` and persisted `User.role` in PostgreSQL via `findPaymentBuyer(actorId, tx)`. JWT role claims alone are NEVER trusted.

| Proposed Endpoint | Unauth | `USER` | `TEACHER` (Active, Self) | `TEACHER` (Active, Foreign) | `TEACHER` (Inactive) | `ADMIN` (Active) | `ADMIN` (Inactive) | Forged JWT Role |
|---|---|---|---|---|---|---|---|---|
| `GET /api/teacher/earnings/overview` | `401` | `403` | `200` (own only) | `400` if `teacherId` param passed | `403` | `403` | `403` | `403` |
| `GET /api/teacher/earnings` | `401` | `403` | `200` (own only) | `400` if `teacherId` param passed | `403` | `403` | `403` | `403` |
| `GET /api/teacher/earnings/:id` | `401` | `403` | `200` (`earning.teacherId === actor.id`) | `403` | `403` | `403` | `403` | `403` |
| `GET /api/teacher/earnings/statistics` | `401` | `403` | `200` (own only) | `400` if `teacherId` param passed | `403` | `403` | `403` | `403` |
| `GET /api/teacher/earnings/transactions` | `401` | `403` | `200` (own only) | `400` if `teacherId` param passed | `403` | `403` | `403` | `403` |
| `GET /api/admin/commissions/policies` | `401` | `403` | `403` | `403` | `403` | `200` | `403` | `403` |
| `POST /api/admin/commissions/policies` | `401` | `403` | `403` | `403` | `403` | `201` | `403` | `403` |
| `GET /api/admin/commissions/activation` | `401` | `403` | `403` | `403` | `403` | `200` | `403` | `403` |
| `POST /api/admin/commissions/activation` | `401` | `403` | `403` | `403` | `403` | `201` | `403` | `403` |
| `GET /api/admin/earnings` / `:id` / `statistics` / `teachers/:teacherId/earnings` / `reconciliation` | `401` | `403` | `403` | `403` | `403` | `200` | `403` | `403` |
| *(STEP 10 — Deferred)* `POST /api/teacher/payouts` | `401` | `403` | `201` (self, rate-limited) | N/A | `403` | `403` | `403` | `403` |
| *(STEP 10 — Deferred)* `POST /api/admin/payouts/:id/*` | `401` | `403` | `403` | `403` | `403` | `200` | `403` | `403` |

---

## 2. Historical Ownership Isolation & Strict Parameter Validation (Finding 14.2)

1. **Reject Unsupported `teacherId` Params**: All `/api/teacher/earnings/*` query validators MUST use strict Zod schemas (`.strict()`) that **reject** unexpected `teacherId` query parameters with `400 Bad Request` rather than silently ignoring ambiguous inputs.
2. **Historical Ownership (`TeacherEarning.teacherId`, NEVER `Course.authorId`)**:
   - All Teacher earnings queries filter by `TeacherEarning.teacherId === actor.id` and `TeacherLedgerEntry.teacherId === actor.id`.
   - Transferring a course to a new author MUST NEVER expose the original seller's historical earnings to the new author or remove them from the original seller.
3. **Database-Enforced Ownership Integrity (Finding 05)**:
   - Composite FK `FOREIGN KEY (earning_id, teacher_id) REFERENCES teacher_earnings(id, teacher_id)` enforces at PostgreSQL level that no ledger entry can ever credit Teacher B from Teacher A's earning.
4. **Inactive Teacher Liabilities Preserved**:
   - Deactivating a teacher (`UserStatus.INACTIVE`) blocks self-service endpoints (`403`) while preserving all `TeacherEarning` and `TeacherLedgerEntry` rows for Admin inspection & reconciliation.
5. **No Raw Balance-Editing Endpoint**: Direct wallet mutation endpoints are prohibited; all balance state derives exclusively from append-only ledger rows.

---

## 3. Sensitive Data Redaction, Caching & Database Role Hardening

- **`Cache-Control: no-store`**: Mandatory header on every Teacher Earnings, Admin Commission, and Reconciliation response.
- **Data Redaction**: Teacher earnings endpoints MUST NEVER return buyer bank account details, SePay `rawPayload`, `accountNumber`, `subAccount`, Admin-only `referenceCode`, webhook API keys, or JWT secrets.
- **Database Role Separation (Finding 03)**:
  - Complement PostgreSQL immutability triggers (`trg_teacher_ledger_entries_no_update_delete`, `trg_teacher_ledger_entries_no_truncate`, `trg_teacher_earnings_protect_snapshot`, `trg_commission_policies_protect`) with a dedicated non-superuser runtime DB role in production (`SELECT, INSERT` only on `teacher_ledger_entries`; no `UPDATE/DELETE/TRUNCATE`).
  - *Honest limitation*: A PostgreSQL superuser or table owner can override triggers or grants; operational DBA access controls remain required outside the application.

---

## 4. Threat Model & Mitigations (Updated for Finding 06 — SePay-Only MVP)

| # | Threat Scenario | Attack Vector | Mitigation |
|---|---|---|---|
| **T1** | **Self-Purchase Commission Farming** | Teacher purchases their own course to mint earnings. | Blocked in checkout (`sepayOrder.service.ts:31`) AND enforced as defense-in-depth inside `recognizeOrderCommissionTx` (`order.userId === order.course.authorId` throws `CommissionIntegrityError`). |
| **T2** | **Duplicate Webhook Balance Inflation** | Provider or attacker replays SePay webhook sequentially or concurrently. | `sepay-transaction:<id>` lock + `PaymentTransaction` status check + `UNIQUE(teacher_earnings.order_id)` + `UNIQUE(teacher_earnings.payment_transaction_id)` + `UNIQUE(earning_id, entry_type)`. |
| **T3** | **Manual Order Commission Abuse (CRITICAL — Finding 06)** | Owning Teacher approves a fake unpaid manual order via `PUT /api/orders/:id` to self-mint withdrawable commission without real payment. | **CLOSED IN MVP**: SePay-only commission eligibility (`payment_method_snapshot = 'sepay_bank_transfer'`, `completion_source = 'sepay_webhook'`, required `SUCCESS` `PaymentTransaction` FK). Neither Teacher-approved nor Admin-approved manual orders generate earnings in MVP. Future Admin-verified manual commission requires persisted `ACTIVE` `ADMIN` + verified duplicate-protected external payment evidence (never a bare boolean). |
| **T4** | **Cross-Teacher Ledger Misattribution** | Application bug attempts to credit Teacher B using Teacher A's earning. | Composite PostgreSQL FK `(earning_id, teacher_id) -> teacher_earnings(id, teacher_id)` rejects the insert at DB level. |
| **T5** | **Silent Obligation Erasure via Feature Toggle** | Admin/operator disables commission silently via `.env` without trace. | Durable `commission_activation_windows` table logs every enable/disable transition with `changedById`, mandatory `reason`, and exact `[effectiveFrom, effectiveUntil)` interval. |
| **T6** | **Forged JWT / Suspended Admin Policy Tampering** | Suspended Admin or regular `USER` sends forged `role: 'admin'` JWT to set `teacherRateBps = 10000`. | Persisted `ACTIVE` `ADMIN` DB verification blocks with `403` before any DB write; `CHECK` constraints enforce integer bounds. |
| **T7** | **Zero-Share Crash / DoS on Valid 1-VND Payment** | Legitimate `1 VND` SePay order yields `teacherAmount = 0`, hitting non-noop ledger constraint. | Zero-share earning finalizes `AVAILABLE` immediately with **0** ledger rows; settlement succeeds cleanly without rollback loop. |
| **T8** | **Future STEP 10 Double-Withdrawal & Bank Substitution** | Concurrent withdrawal requests or unauthorized bank destination swap. | *(STEP 10)* Per-teacher advisory lock + `Serializable` + `Idempotency-Key` + rate limit; AES-256-GCM encrypted bank payload + masked display + step-up OTP verification + destination snapshot on payout row + unique external bank transfer `paymentReference` (clicking an Admin button alone is never bank proof). |
