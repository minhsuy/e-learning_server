# TMdemy — PHASE 10 / STEP 10.2: Teacher & Admin Payout HTTP APIs Report

**Status:** `COMPLETE — ALL STEP 10.2 & CROSS-PHASE REGRESSION CHECKS PASS (543 / 543)`  
**Date:** `2026-11-22`  
**Backend Repository:** `D:\e-learning-project\e-learning_server` (Express 5.1.0, Prisma 6.4.1, PostgreSQL 16.11, TypeScript 5.8.3 strict)  
**Frontend Repository:** `D:\e-learning-project\e-learning` (Strictly read-only — `0` files modified)  
**Database Migrations:** `21` deployed migrations (`0` new migrations added in STEP 10.2; local `tmdemy` verified 100% untouched BEFORE === AFTER SHA-256 `1f1bb9ca8900b50e72b7d46a9111ab1784d548065c46bcb513270860962a03de`)  
**Canonical Live API Specification:** [`api/commission/TEACHER_PAYOUT_API.md`](../../api/commission/TEACHER_PAYOUT_API.md)

---

## 1. Executive Summary

STEP 10.2 exposes, validates, tests, and documents all **11 Teacher & Admin Payout HTTP Endpoints** built directly atop the STEP 10.1 Atomic Payout Engine (`src/services/teacherPayout.service.ts`) and Functional Repository (`src/repositories/teacherPayout.repository.ts`):

- **Unidirectional 5-Layer Architecture:** `Routes` (`teacher.route.ts`, `admin.route.ts`) -> `Middlewares/Validators` (`commission.middleware.ts`) -> `Controllers` (`teacherPayout.controller.ts` using `express-async-handler`) -> `API Orchestration & Atomic Engine Services` (`teacherPayoutApi.service.ts`, `teacherPayout.service.ts`) -> `Functional Repositories` (`teacherPayout.repository.ts`, `commission.repository.ts`). Zero Prisma queries in routes, middlewares, or controllers.
- **Strict Express Route Precedence:** `/payouts/summary` is mounted **before** `/payouts` and `/payouts/:id` on both `teacherRouter` and `adminRouter`. All `:id` parameters enforce RFC-4122 UUID validation (`400 Bad Request`).
- **Persisted DB Authorization & Strict Schemas:** Every endpoint verifies persisted PostgreSQL user `role` & `status === 'ACTIVE'` (`403` for `INACTIVE` or wrong role). Every query and body schema uses **Zod `.strict()`** (rejecting caller-supplied `teacherId` or unknown parameters with `400`).
- **Whole-VND String Serialization & `Cache-Control: no-store`:** All monetary amounts, balances, and ledger deltas are serialized as canonical whole-VND decimal strings (`"200000"`, `"0"`, `"-200000"`). `Cache-Control: no-store` is set on every `/api/teacher/payouts*` and `/api/admin/payouts*` response, including error responses.
- **Verification:** `543 / 543` automated checks passed (`0` failures) across **23 suites** (`STEP 10.2` + all 22 regression suites from `STEP 03` through `STEP 10.1`) on 15 isolated ephemeral PostgreSQL 16.11 databases (all cleanly dropped on exit).

---

## 2. Mounted Endpoints Inventory (11 Endpoints)

### A. Teacher Payout Endpoints (`/api/teacher`)
| # | Method & Path | Status | Key Guarantees |
| ---: | --- | :---: | --- |
| 1 | `GET /api/teacher/payouts/summary` | `200` | Single `RepeatableRead` `READ ONLY` tx returning `availableBalance`, `reservedBalance`, `paidOutBalance`, `pendingBalance`, `minPayoutAmountVnd`, `maxPayoutAmountVnd`, `payoutCounts`, `balanceAsOf`. |
| 2 | `GET /api/teacher/payouts` | `200` | Scoped strictly to `actor.id`; `.strict()` filters (`status`, `from`, `to`, `timezone`, `page`, `limit`); deterministic sort `createdAt DESC, id DESC`. |
| 3 | `POST /api/teacher/payouts` | `201` | Strict body `{ amount, bankName, bankAccountNumber, bankAccountHolder, bankBranch?, teacherNote? }`; canonical positive whole-VND string `amount` (`/^[1-9]\d*$/`); delegates to `requestTeacherPayoutService` (`SERIALIZABLE` + advisory lock). |
| 4 | `GET /api/teacher/payouts/:id` | `200` | Mounted after `/payouts/summary`; RFC-4122 UUID validated; returns payout + linked ledger entries; `403` on cross-teacher access, `404` if missing. |
| 5 | `POST /api/teacher/payouts/:id/cancel` | `200` | Owning teacher cancels `REQUESTED` payout (`reserved -> available` via `PAYOUT_RELEASED`); `409` if `APPROVED`/`PAID`/`REJECTED`/`CANCELED`; `403` if non-owner. |

### B. Admin Payout Management Endpoints (`/api/admin`)
| # | Method & Path | Status | Key Guarantees |
| ---: | --- | :---: | --- |
| 6 | `GET /api/admin/payouts/summary` | `200` | Single `RepeatableRead` `READ ONLY` tx returning `totalReservedLiability`, `totalPaidOutDisbursed`, `availableUnclaimedLiability`, `pendingHoldLiability`, `countsByStatus`, `asOf`. |
| 7 | `GET /api/admin/payouts` | `200` | Platform-wide paginated table filterable by `status`, `teacherId` (UUID), `code`, `from`, `to`, `timezone`, `page`, `limit`; includes sanitized `teacher` summary (`id`, `username`, `email`, `status`). |
| 8 | `GET /api/admin/payouts/:id` | `200` | Mounted after `/payouts/summary`; returns full payout detail, sanitized `teacher`, `reviewedByAdmin`, `paidByAdmin`, and linked ledger entries. |
| 9 | `POST /api/admin/payouts/:id/approve` | `200` | Optional review step (`REQUESTED -> APPROVED`, `{ adminNote? }`); `409` on invalid state transition. |
| 10 | `POST /api/admin/payouts/:id/reject` | `200` | `REQUESTED | APPROVED -> REJECTED` (`{ rejectionReason, adminNote? }`), releases `reserved -> available`; `400` if blank `rejectionReason`; `409` on terminal state. |
| 11 | `POST /api/admin/payouts/:id/mark-paid` | `200` | `REQUESTED | APPROVED -> PAID` (`{ paymentReference, paymentProofUrl?, adminNote? }`), moves `reserved -> paidOut`; `400` if blank `paymentReference`; `409` (`DUPLICATE_PAYMENT_REFERENCE`) on reused reference or terminal state. |

---

## 3. Code & Documentation Changes Inventory

| File | Change Summary |
| --- | --- |
| `src/models/commission.model.ts` | Added `.strict()` HTTP Zod schemas & types for all 11 payout endpoints (`emptyStrictBodySchema`, `teacherPayoutsListQuerySchema`, `createTeacherPayoutBodySchema`, `adminPayoutsListQuerySchema`, `adminApprovePayoutBodySchema`, `adminRejectPayoutBodySchema`, `adminMarkPayoutPaidBodySchema`). |
| `src/repositories/teacherPayout.repository.ts` | Added read-only paginated list (`queryTeacherPayoutsPaginated`) and detail (`findTeacherPayoutDetailById`) primitives with sanitized `teacher`, `reviewedByAdmin`, and `paidByAdmin` projections. |
| `src/services/teacherPayoutApi.service.ts` | New HTTP API orchestration service wrapping `RepeatableRead READ ONLY` snapshots and STEP 10.1 Atomic Payout Engine services with canonical whole-VND string serialization. |
| `src/middlewares/commission.middleware.ts` | Added 11 strict Zod validators enforcing `Cache-Control: no-store` and safe `req.body ?? {}` normalization for empty POST bodies. |
| `src/controller/teacherPayout.controller.ts` | New pure `express-async-handler` controller module for all 11 Teacher & Admin payout routes. |
| `src/routes/teacher.route.ts` | Mounted the 5 `/api/teacher/payouts*` routes in strict precedence order (`/payouts/summary` before `/payouts` and `/payouts/:id`). |
| `src/routes/admin.route.ts` | Mounted the 6 `/api/admin/payouts*` routes in strict precedence order (`/payouts/summary` before `/payouts` and `/payouts/:id`). |
| `api/commission/TEACHER_PAYOUT_API.md` | Authoritative live HTTP API contract for all 11 Teacher & Admin Payout endpoints (ready for Frontend STEP 10.3 integration). |
| `api/commission/PROPOSED_TEACHER_COMMISSION_EARNINGS_API.md` | Updated Section 4 boundary note pointing to the live `TEACHER_PAYOUT_API.md`. |
| `scripts/test_step10_2_payout_apis.ts` | Live Express HTTP integration suite verifying auth/RBAC, Zod `.strict()`, route precedence, full Teacher/Admin payout lifecycles, duplicate `paymentReference` `409`, and cross-module Earnings & Reconciliation consistency. |
| `scripts/run_step10_2_isolated_suite.ts` | Isolated DB orchestrator executing STEP 10.2 + all 22 prior suites across 15 ephemeral DBs with BEFORE === AFTER local `tmdemy` SHA-256 verification. |
| `scripts/test_step09_4_earnings_apis.ts` & `scripts/test_step09_6_final_acceptance.ts` | Updated obsolete pre-STEP-10 `404` assertions on `/api/teacher/payouts` & `/api/admin/payouts` to verify `200` + `Cache-Control: no-store`. |

---

## 4. Verification Evidence

### 4.1 Static Quality & Database Safety Gates
- `npx prisma validate`: **PASS (`exit=0`)**
- `npx tsc --noEmit`: **PASS (`exit=0`, `0` errors)**
- `npx eslint` (all 7 modified/created `src/` files): **PASS (`exit=0`, `0` errors, `0` warnings)**
- Local `tmdemy` BEFORE === AFTER SHA-256: **`1f1bb9ca8900b50e72b7d46a9111ab1784d548065c46bcb513270860962a03de`** (`21` migrations, `1` policy, `3` activation windows, `1` earning, `1` ledger entry, `0` payouts, `45` orders, `10` payment transactions — **100% untouched**).

### 4.2 Automated Suites & Full Cross-Phase Regression Matrix (23 Suites, 15 Isolated DBs)
Raw logs persisted under `docs/commission/logs/STEP_10_2_*.log`:

| Suite | Passed | Failed | Raw Log |
| --- | ---: | ---: | --- |
| **STEP 10.2 Teacher & Admin Payout HTTP APIs** (Auth/RBAC, `.strict()`, precedence, full lifecycle, duplicate `paymentReference` 409, cross-module Earnings/Reconciliation CONSISTENT) | **5** | **0** | `logs/STEP_10_2_payout_apis.log` |
| STEP 10.1 Migration `#20 -> #21` Upgrade Preservation | 1 | 0 | `logs/STEP_10_2_reg_test_step10_1_upg20_verify_21.log` |
| STEP 10.1 Atomic Payout Engine | 7 | 0 | `logs/STEP_10_2_reg_test_step10_1_payout_engine.log` |
| STEP 10.1 Payout Corruption Reconciliation | 1 | 0 | `logs/STEP_10_2_reg_test_step10_1_payout_corruption.log` |
| STEP 09.6 Final E2E Acceptance | 5 | 0 | `logs/STEP_10_2_reg_test_step09_6_final_acceptance.log` |
| STEP 09.4 Teacher & Admin Earnings APIs | 7 | 0 | `logs/STEP_10_2_reg_test_step09_4_earnings_apis.log` |
| STEP 09.3 Ledger, Wallet & Release Worker | 15 | 0 | `logs/STEP_10_2_reg_test_step09_3_ledger_wallet_release.log` |
| STEP 09.3 Corruption Reconciliation | 2 | 0 | `logs/STEP_10_2_reg_test_step09_3_corruption.log` |
| STEP 09.2 Commission Recognition & Settlement | 17 | 0 | `logs/STEP_10_2_reg_test_step09_2_commission_recognition.log` |
| STEP 09.1 Commission Foundation | 48 | 0 | `logs/STEP_10_2_reg_test_step09_1_commission_foundation.log` |
| STEP 09.1 Upgrade Preservation (`#17 -> #21`) | 6 | 0 | `logs/STEP_10_2_reg_test_step09_1_upgrade_preservation.log` |
| STEP 09.1.1 Monetary Hardening | 17 | 0 | `logs/STEP_10_2_reg_test_step09_1_1_monetary_hardening.log` |
| STEP 08.5 Acceptance & Reconciliation | 14 | 0 | `logs/STEP_10_2_reg_test_step08_5_acceptance_reconciliation.log` |
| STEP 08.2 Financial Analytics | 13 | 0 | `logs/STEP_10_2_reg_test_step08_2_financial_analytics.log` |
| STEP 08.1 Admin HTTP | 66 | 0 | `logs/STEP_10_2_reg_test_step08_1_admin_http.log` |
| STEP 08.1 Commerce | 19 | 0 | `logs/STEP_10_2_reg_test_step08_1_commerce.log` |
| STEP 07.3 Acceptance | 8 | 0 | `logs/STEP_10_2_reg_test_step07_3_acceptance.log` |
| STEP 07.2 Payment Instructions | 12 | 0 | `logs/STEP_10_2_reg_test_step07_2_payment_instructions.log` |
| Order Eligibility | 29 | 0 | `logs/STEP_10_2_reg_test_order_eligibility.log` |
| STEP 05 Payment Reliability | 52 | 0 | `logs/STEP_10_2_reg_test_step05_payment_reliability.log` |
| STEP 04 SePay Webhook | 53 | 0 | `logs/STEP_10_2_reg_test_step04_sepay_webhook.log` |
| STEP 03 SePay Payment Core | 44 | 0 | `logs/STEP_10_2_reg_test_step03_sepay_payment_core.log` |
| Teacher Statistics Suite | 102 | 0 | `logs/STEP_10_2_reg_test_teacher_statistics_suite.log` |
| **TOTAL (23 Suites)** | **543** | **0** | **`100% PASS`** |

---

## 5. Next Step Readiness (STEP 10.3)
All 11 Teacher & Admin Payout HTTP endpoints are live, verified end-to-end, and documented in [`api/commission/TEACHER_PAYOUT_API.md`](../../api/commission/TEACHER_PAYOUT_API.md), ready for **STEP 10.3 (Frontend Teacher Withdrawal & Admin Payout Management UI Integration)**.
