# STEP 09.0 — Teacher Commission & Earnings Phased Implementation Roadmap
*(Refined in STEP 09.0.1 — 2026-11-20)*

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Status:** **PROPOSED ROADMAP — IMPLEMENTATION NOT STARTED (AWAITING OWNER APPROVAL)**

---

## 1. Sequence Overview & Blocking Approval Gate

Before beginning **STEP 09.1**, the project owner MUST explicitly approve the consolidated decision register in [STEP_09_0_1_FINAL_POLICY_DECISIONS.md](./STEP_09_0_1_FINAL_POLICY_DECISIONS.md).

```mermaid
flowchart LR
    S901["STEP 09.0 / 09.0.1\nArchitecture Refined\n(CURRENT)"] --> Gate{"Owner Approval\nGate"}
    Gate --> S91["STEP 09.1\nDB Schema, Triggers\n& Math Foundation"]
    S91 --> S92["STEP 09.2\nSePay Settlement\nCommission Engine"]
    S92 --> S93["STEP 09.3\nRelease Worker,\nLedger & Reconciliation"]
    S93 --> S94["STEP 09.4\nTeacher & Admin\nBackend APIs"]
    S94 --> S95["STEP 09.5\nTeacher & Admin\nFrontend UI"]
    S95 --> S96["STEP 09.6\nCommission Final\nAcceptance"]
    S96 --> S10["STEP 10 (Future)\nTeacher Withdrawal\n& Manual Payouts"]
```

---

## 2. Detailed Phased Plan (STEP 09.1 – STEP 09.6 & STEP 10)

### STEP 09.1 — Commission Schema, Constraints, Triggers & Exact Math Foundation
- **Scope**:
  - Add strictly scoped MVP enums (`ECommissionPolicyStatus`, `ECommissionCompletionSource`, `ETeacherEarningStatus` [`PENDING`, `AVAILABLE`], `ETeacherLedgerEntryType` [`EARNING_RECOGNIZED`, `EARNING_RELEASED`]) and 4 tables (`CommissionActivationWindow`, `CommissionPolicy`, `TeacherEarning`, `TeacherLedgerEntry`) + Prisma relation backfields on existing models.
  - Create additive migration including: partial unique indexes (`uq_commission_policies_single_active`, `uq_commission_activation_single_current`, `uq_teacher_ledger_earning_event`), composite ownership FK `(earning_id, teacher_id)`, exact formula & `0..30` day holding `CHECK` constraints, and DB immutability/validation triggers.
  - Implement Zod models (`src/models/commission.model.ts`), pure exact monetary utilities (`src/utils/commissionMath.ts`), shared historical eligibility evaluator, and Functional Repositories (append/read-only on ledger!).
  - **Zero changes to payment settlement or mounted HTTP routes.**
- **Dependencies**: Approved STEP 09.0.1 decision register.
- **Complexity**: Medium | **Financial Risk**: Low (additive schema only; zero historical backfill).
- **Acceptance Criteria**: Isolated migration passes; all Group A & Group B DB constraint/trigger/immutability/ownership tests (Scenarios 1–24) pass; zero regression in 412 existing backend checks.

### STEP 09.2 — Commission Engine & SePay Settlement Integration
- **Scope**:
  - Implement `src/services/commission.service.ts` (`recognizeOrderCommissionTx`), `lockPaymentKeyShared` (`pg_advisory_xact_lock_shared`), typed `CommissionConfigurationError` & `CommissionIntegrityError`.
  - Reorder `processAuthenticatedPaymentData` (`src/services/payment.service.ts`) so `PaymentTransaction (SUCCESS)` is persisted *before* `recognizeOrderCommissionTx`, all inside the same `Serializable` transaction.
  - Leave `PUT /api/orders/:id` (manual approval) untouched — manual orders are excluded from commission in the SePay-only MVP (closing Threat T3).
- **Dependencies**: STEP 09.1 complete.
- **Complexity**: High | **Financial Risk**: **CRITICAL** (touches SePay settlement tx).
- **Acceptance Criteria**: All Group C tests (Scenarios 25–41) pass on isolated DB, including zero-share `1 VND` handling, State A/B/C failure & inbox recovery, concurrent policy swap race, duplicate webhooks, and full STEP 03–08.5 payment regressions.

### STEP 09.3 — Release Worker, Authoritative Balances, Reconciliation & Benchmarks
- **Scope**:
  - Implement fault-isolated, starvation-proof `commissionRelease.service.ts` + `commissionReleaseWorker.service.ts` (60s poll, batch 50, `(available_at, id)` ordering, failure cooldown, startup sweep, graceful shutdown).
  - Implement consistent snapshot (`RepeatableRead`) balance & summary queries over `TeacherLedgerEntry`.
  - Implement read-only `commissionReconciliation.service.ts` reusing shared historical eligibility + `complete`/`scanned`/`excluded` metadata + `totalAbsoluteDiscrepancyVnd` / `netSignedDiscrepancyVnd`.
  - Execute isolated 10k-row performance benchmark (`EXPLAIN ANALYZE`, p50/p95 latency) to establish real measured performance baselines.
- **Dependencies**: STEP 09.2 complete.
- **Complexity**: Medium–High | **Financial Risk**: High (concurrency & balance conservation).
- **Acceptance Criteria**: All Group D tests (Scenarios 42–46) pass on isolated DB; benchmark numbers recorded honestly.

### STEP 09.4 — Teacher & Admin Earnings Backend APIs
- **Scope**:
  - Mount Teacher routes (`/api/teacher/earnings/overview`, `/statistics`, `/transactions`, `/`, `/:id` — static routes strictly BEFORE `/:id`!) and Admin routes (`/api/admin/commissions/policies`, `/api/admin/commissions/activation`, `/api/admin/earnings/statistics`, `/api/admin/earnings/reconciliation`, `/api/admin/earnings`, `/api/admin/earnings/:id`, `/api/admin/teachers/:teacherId/earnings`).
  - Enforce persisted `ACTIVE` role checks, `.strict()` query validation (rejecting `teacherId` param on Teacher routes), `Cache-Control: no-store`, decimal-string whole-VND monetary serialization, consistent read snapshots, and zero raw balance-editing endpoints.
  - Finalize API docs and synchronize copies to Frontend `../e-learning/api/` **only after STEP 09.4 implementation is complete**.
- **Dependencies**: STEP 09.3 complete.
- **Complexity**: Medium | **Financial Risk**: Medium.
- **Acceptance Criteria**: Group E HTTP/RBAC/precedence/snapshot tests (Scenarios 47–52) pass 100%; SHA-256 read immutability verified.

### STEP 09.5 — Teacher & Admin Earnings Frontend Integration
- **Scope**:
  - Add *"Thu nhập của tôi"* (`/teacher/earnings`) to `teacher-sidebar.tsx` and *"Hoa hồng & Thu nhập"* (`/admin/commissions`) to `admin-sidebar.tsx` while preserving `/teacher/analytics`, `/admin/analytics`, and `/admin/payments`.
  - Parse decimal-string VND amounts safely (`BigInt` / formatted VND helper); visually distinguish `periodSummary` vs `currentBalances`, unpaid liabilities vs settled disbursements, and Platform Share vs accounting net profit.
- **Dependencies**: STEP 09.4 complete.
- **Complexity**: Medium | **Financial Risk**: Low.

### STEP 09.6 — Commission & Earnings Final Acceptance
- **Scope**: End-to-end isolated verification (Checkout -> Local Simulated SePay Webhook -> `PENDING` -> Release -> `AVAILABLE` -> Teacher/Admin APIs -> Reconciliation `0 VND` discrepancy -> Browser E2E + full regressions). Clearly note local simulated webhook scope vs unverified live bank transfers.

### STEP 10 — Future Teacher Withdrawal & Manual Payout System (Separate Phase)
- Requires separate schema migration (`TeacherPayout`, `payoutId` FK, `WITHDRAWAL_RESERVED`/`WITHDRAWAL_RELEASED`/`PAYOUT_COMPLETED` enum values), AES-256-GCM bank encryption + step-up OTP destination verification, per-teacher advisory locking, and an **Admin-confirmed manual bank transfer workflow requiring verifiable external transfer reference** (clicking an Admin button alone is never bank proof; SePay current integration is incoming-only).
