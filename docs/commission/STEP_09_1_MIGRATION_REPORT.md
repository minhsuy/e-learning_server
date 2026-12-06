# STEP 09.1 — Migration & Financial Safety Report

**Date:** 2026-11-20 (`Asia/Ho_Chi_Minh`)  
**Migration Created:** `prisma/migrations/20261120194500_add_commission_foundation/migration.sql`  
**Migration Count:** Upgraded from **17** baseline migrations -> **18** total migrations in `prisma/migrations/`.

---

## 1. Additive SQL Operations Summary (`20261120194500_add_commission_foundation`)

Strictly additive DDL — **zero** `ALTER TABLE` column changes on existing tables, **zero** `UPDATE`/`DELETE`/`TRUNCATE` statements on existing rows, **zero** historical backfill, and **zero** extra PostgreSQL extensions required:
1. **4 PostgreSQL Enums Created**: `commission_policy_statuses`, `commission_completion_sources`, `teacher_earning_statuses`, `teacher_ledger_entry_types`.
2. **4 PostgreSQL Tables Created**: `commission_activation_windows`, `commission_policies`, `teacher_earnings`, `teacher_ledger_entries`.
3. **15 Standard Indexes & Unique Constraints**: Primary keys, unique `version`, unique `order_id`, unique `payment_transaction_id`, composite unique `(id, teacher_id)`, unique `idempotency_key`, and 9 operational query indexes.
4. **3 Partial Unique Indexes**: `uq_commission_policies_single_active`, `uq_commission_activation_single_current`, `uq_teacher_ledger_earning_event`.
5. **10 Foreign Keys**: Including composite ownership FK `teacher_ledger_entries_earning_id_teacher_id_fkey` (`ON DELETE RESTRICT`) and `teacher_earnings_course_id_fkey` (`ON DELETE SET NULL`).
6. **20 CHECK Constraints**: Exact monetary formula, whole-VND `TRUNC`, `currency = 'VND'`, BPS sum `= 10000`, holding period `0..30`, 3-case earning lifecycle (including zero-share), and STEP 09 ledger event shapes (`reserved_delta = 0 AND paid_out_delta = 0`).
7. **6 Trigger Functions & 10 Triggers**:
   - `fn_forbid_commission_truncate` -> `BEFORE TRUNCATE` on `commission_activation_windows`, `commission_policies`, `teacher_earnings`.
   - `fn_protect_commission_activation_window` -> `BEFORE INSERT OR UPDATE OR DELETE` on `commission_activation_windows` (non-overlap `23P01` + closed-history immutability).
   - `fn_protect_commission_policy` -> `BEFORE INSERT OR UPDATE OR DELETE` on `commission_policies` (non-overlap `23P01` + active->superseded lifecycle only).
   - `fn_validate_teacher_earning_insert` -> `BEFORE INSERT` on `teacher_earnings` (cross-table `Order`, `PaymentTransaction`, `CommissionPolicy`, `course_id` verification).
   - `fn_protect_teacher_earning_snapshot` -> `BEFORE UPDATE OR DELETE` on `teacher_earnings` (22 immutable snapshot columns + `course_id -> NULL` FK compatibility + `pending -> available` only).
   - `fn_forbid_teacher_ledger_mutation` -> `BEFORE UPDATE OR DELETE` and `BEFORE TRUNCATE` on `teacher_ledger_entries` (append-only `42501`).
   - `fn_validate_teacher_ledger_against_earning` -> `BEFORE INSERT` on `teacher_ledger_entries` (ownership, currency, non-zero share, exact delta match, matured release, recognition-before-release).

---

## 2. Isolated Database Verification Evidence (No Credentials Exposed)

Every mutating test verified `SELECT current_database()` against a strict STEP 09.1 test-database regex before writing any row, and all temporary isolated databases were dropped automatically after verification.

| Verification Stage | Isolated PostgreSQL Database | Migration Path | Result |
|---|---|---|---|
| Clean Installation + Groups A–H | `tmdemy_step091_test_4987000e755a` | 0 -> 18 migrations (`prisma migrate deploy` + `prisma migrate status`) | **PASS** (18/18 applied, 48/48 checks PASS) |
| CLI Bootstrap Smoke Test | `tmdemy_step091_test_3ec7189c8206` | 0 -> 18 migrations + 2x `bootstrap_commission_policy_v1.ts` | **PASS** (`CREATED` then `ALREADY_EXISTS`, `commissionActivated: false`) |
| Upgrade Data Preservation | `tmdemy_step091_upg_3613c4e76af7` | 0 -> 17 baseline migrations -> seed + SHA-256 -> apply 18th migration -> re-hash | **PASS** (6/6 checks PASS) |
| Existing Regressions (9 suites) | `tmdemy_step072_test_ace70652f27d` | 0 -> 18 migrations + 9 payment/commerce/teacher suites | **PASS** (385/385 checks PASS) |
| Financial Analytics Regression | `tmdemy_step082_test_9e45091d5e1f` | 0 -> 18 migrations + STEP 08.2 exact financial analytics suite | **PASS** (13/13 checks PASS) |
| Acceptance & Reconciliation | `tmdemy_step085_test_0dcacfd702be` | 0 -> 18 migrations + STEP 08.5 cross-layer reconciliation suite | **PASS** (14/14 checks PASS) |

### 2.1 Existing Financial Data Preservation Proof (`tmdemy_step091_upg_3613c4e76af7`)
- **Seeded 17-Migration Baseline**: 4 Users (Admin, Teacher, 2 Students), 2 Courses (Paid + Free with `sold` counts), 1 Coupon (`used = 1`), 4 Orders (Completed SePay with coupon, Completed Manual, Completed Free, Pending SePay), 3 Active Enrollments, 1 `SUCCESS` `PaymentTransaction`, 1 `PROCESSED` `PaymentWebhookEvent`.
- **Pre-Upgrade vs Post-Upgrade Deterministic Hashes**:
  - Business Tables Canonical SHA-256: `11566d4d4046fdeee0fff172ede292c8d514bb8022b0ac576e82edb24a677219` -> **BIT-FOR-BIT IDENTICAL** after deploying `20261120194500_add_commission_foundation`.
  - Admin & Teacher Analytics Outputs SHA-256: `8be5ccb544bf100f14bc564482610b81257da5d06cf7cccc963ddf42505fe59b` -> **BIT-FOR-BIT IDENTICAL** after deploying `20261120194500_add_commission_foundation`.
- **Zero Side Effects Confirmed**: `commission_activation_windows = 0`, `commission_policies = 0`, `teacher_earnings = 0`, `teacher_ledger_entries = 0`. Commission remains disabled; zero historical orders were backfilled.

---

## 3. Shared Development Database (`tmdemy`) Status

- **Status**: **UNTOUCHED / NOT DEPLOYED** (per STEP 09.1 Section 6 safety rule: do not apply the new migration to `tmdemy` without explicit owner authorization).
- **Verified via `npx.cmd --no-install prisma migrate status`**:
  - `18 migrations found in prisma/migrations`
  - `Following migration have not yet been applied: 20261120194500_add_commission_foundation`
- **Prisma Client Generation Note (Windows Local Dev Environment)**: Running `npx.cmd --no-install prisma generate` regenerated `index.js`, `index.d.ts`, `edge.js`, `wasm.js`, and `package.json`, then encountered a Windows `EPERM` when renaming the identical `query_engine-windows.dll.node` binary held open by the user's pre-existing local `nodemon` / `prisma studio` processes. `node_modules/.prisma/client/schema.prisma` was synchronized to match `prisma/schema.prisma` so runtime Prisma Client queries against all 4 new models execute cleanly without terminating the user's running dev server. Before production deployment, run `npx prisma generate` with application processes stopped.

---

## 4. Safe Future Deployment, Bootstrap & Rollback Instructions

### 4.1 Safe Future Deployment Preconditions (Requires Owner Approval)
1. Take a full PostgreSQL backup (`pg_dump`) of target database before applying migration.
2. Stop running Node.js processes, run `npx prisma generate`, then execute `npx prisma migrate deploy` (applies `20261120194500_add_commission_foundation` additively; zero existing rows modified).
3. Verify with `npx prisma migrate status` (`18 migrations found — Database schema is up to date`).
4. **Optional Initial Policy v1 Bootstrap (Commission Remains Disabled)**:
   ```bash
   npx tsx scripts/bootstrap_commission_policy_v1.ts \
     --admin-email <persisted-active-admin-email> \
     --confirm-db <exact-target-db-name>
   ```
   Preconditions: Target DB has 18 migrations applied, specified email belongs to a persisted `ACTIVE` `ADMIN` user, no conflicting v1 policy exists. This command does **NOT** activate commission (`CommissionActivationWindow` remains empty).

### 4.2 Rollback & Forward-Fix Strategy
- **Before any production commission rows exist (zero rows in all 4 tables)**: Do NOT run `prisma migrate reset`. If rollback is required before go-live, take a backup and apply an explicit reviewed down-migration dropping the 4 empty tables and 4 enums.
- **After any production commission rows exist**: **NEVER** `DROP TABLE` or `TRUNCATE` financial history. To pause commission safely without data loss, insert a new `commission_activation_windows` row with `enabled = false` and an auditable `reason` (once STEP 09.2+ is live), and apply forward-only corrective migrations.
