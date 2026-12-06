# STEP 09.0 — Teacher Commission & Earnings Architecture Implementation Report
*(Superseded / Refined by STEP 09.0.1 — See [STEP_09_0_1_ARCHITECTURE_REFINEMENT_REPORT.md](./STEP_09_0_1_ARCHITECTURE_REFINEMENT_REPORT.md) and [STEP_09_0_1_FINAL_POLICY_DECISIONS.md](./STEP_09_0_1_FINAL_POLICY_DECISIONS.md))*

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Architecture Design Status:** **REFINED IN STEP 09.0.1 — READY FOR OWNER APPROVAL**  
**Business-Policy Approval Status:** **PENDING OWNER APPROVAL**  
**Implementation Status:** **NOT STARTED (Zero Schema, Code, or Financial Data Changes)**

---

## Refinement Notice (STEP 09.0.1)

Following a comprehensive 15-finding financial safety & database architecture review in **STEP 09.0.1**, all STEP 09.0 architecture documents and the proposed API contract were refined and synchronized. Key upgrades applied across all documents:
1. Holding period standardized strictly to integer **`0–30` days** (default `7` days) across all specs, SQL `CHECK`s, and APIs (Finding 01).
2. Zero-share positive orders (`teacherAmount = 0`, e.g., `1 VND` at `7000 bps`) finalize directly as `AVAILABLE` (`releasedAt = recognizedAt`) with **zero ledger rows**, resolving the non-noop ledger conflict cleanly (Finding 02).
3. Added PostgreSQL immutability triggers (`UPDATE`/`DELETE`/`TRUNCATE` blocked on `teacher_ledger_entries`, snapshot protection on `teacher_earnings`, lifecycle protection on `commission_policies`) and a field-level mutation matrix (Finding 03).
4. Strengthened DB `CHECK` constraints to enforce `gross - discount = base`, exact `FLOOR(base * bps / 10000)`, whole-integer VND, `currency = 'VND'`, and lifecycle consistency (Finding 04).
5. Added composite ownership FK `(earning_id, teacher_id)` and per-earning event uniqueness `UNIQUE(earning_id, entry_type)` + cross-table insert validation trigger; deferred STEP 10/refund enum values and `payoutId` out of STEP 09.1 (Finding 05).
6. Tightened MVP eligibility to **SePay-only verified settlement** (closing Threat T3 manual order self-approval abuse) (Finding 06).
7. Separated durable global `CommissionActivationWindow` (`commissionActivationAt`) from individual `CommissionPolicy` intervals (`effectiveFrom`/`effectiveUntil`) (Findings 07 & 09).
8. Defined shared/exclusive advisory locking (`pg_advisory_xact_lock_shared` vs `pg_advisory_xact_lock`) on `commission-policy:global` for concurrent policy activation vs settlement (Finding 08).
9. Reordered intra-transaction writes so `PaymentTransaction (SUCCESS)` persists *before* `recognizeOrderCommissionTx`, attaching immutable `paymentTransactionId` FK + snapshots to `TeacherEarning` (Finding 10).
10. Aligned read-only reconciliation to reuse shared historical eligibility, scan completeness metadata, and separate absolute vs signed discrepancy totals (Findings 11 & 14.6).
11. Clarified STEP 09 enforceable balance identity (`lifetimeRecognized = pending + available`, `reserved = 0`, `paidOut = 0`) vs future partial-reversal boundaries (Finding 12).
12. Strengthened release worker fault isolation, `(available_at, id)` tie-breaker, and starvation prevention (Finding 13).
13. Hardened proposed API contracts: static-before-param Express route order, `.strict()` rejecting `teacherId` param, whole-VND decimal-string serialization, separated `periodSummary`/`currentBalances`/`outstandingLiabilities`/`settledDisbursements`, and `RepeatableRead` read snapshots (Finding 14).
14. Removed all unverified performance/latency/zero-deadlock claims and added a 10k-row isolated benchmark plan (Finding 15).

---

## Authoritative Document Set (Synchronized in STEP 09.0.1)

1. [STEP_09_0_SOURCE_AUDIT.md](./STEP_09_0_SOURCE_AUDIT.md)
2. [STEP_09_0_BUSINESS_RULES.md](./STEP_09_0_BUSINESS_RULES.md)
3. [STEP_09_0_DATABASE_DESIGN.md](./STEP_09_0_DATABASE_DESIGN.md)
4. [STEP_09_0_COMMISSION_ENGINE_DESIGN.md](./STEP_09_0_COMMISSION_ENGINE_DESIGN.md)
5. [STEP_09_0_LEDGER_WALLET_DESIGN.md](./STEP_09_0_LEDGER_WALLET_DESIGN.md)
6. [STEP_09_0_SECURITY_DESIGN.md](./STEP_09_0_SECURITY_DESIGN.md)
7. [STEP_09_0_TEST_STRATEGY.md](./STEP_09_0_TEST_STRATEGY.md)
8. [STEP_09_0_IMPLEMENTATION_ROADMAP.md](./STEP_09_0_IMPLEMENTATION_ROADMAP.md)
9. [PROPOSED_TEACHER_COMMISSION_EARNINGS_API.md](../../api/commission/PROPOSED_TEACHER_COMMISSION_EARNINGS_API.md) *(PROPOSED CONTRACT — NOT IMPLEMENTED)*
10. [STEP_09_0_1_ARCHITECTURE_REFINEMENT_REPORT.md](./STEP_09_0_1_ARCHITECTURE_REFINEMENT_REPORT.md) *(Detailed 15-Finding Refinement Report)*
11. [STEP_09_0_1_FINAL_POLICY_DECISIONS.md](./STEP_09_0_1_FINAL_POLICY_DECISIONS.md) *(Consolidated Decision Register Pending Owner Approval)*
