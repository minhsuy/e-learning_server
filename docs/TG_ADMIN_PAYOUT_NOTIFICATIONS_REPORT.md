# TMdemy — Admin Telegram Linking & Real-Time Payout Request Notifications Report

**Status:** `COMPLETE — ALL ADMIN TELEGRAM & REGRESSION CHECKS PASS (598 / 598)`  
**Date:** `2026-11-22`  
**Backend Repository:** `D:\e-learning-project\e-learning_server` (Express 5.1.0, Prisma 6.4.1, PostgreSQL 16.11, grammY, TypeScript 5.8.3 strict)  
**Frontend Repository:** `D:\e-learning-project\e-learning` (Strictly read-only — `0` files modified)  
**Database Migrations:** `21` deployed migrations (`0` new migrations created; local `tmdemy` verified 100% untouched BEFORE === AFTER SHA-256 `9a539b55c096d118dcdede4a12bc341aa4ee081f7b165e36d7e88141cbb21b31`)  
**Updated API Specifications:** [`api/tg02_account_linking_api.md`](../api/tg02_account_linking_api.md) & [`docs/api/TG02_ACCOUNT_LINKING_API.md`](./api/TG02_ACCOUNT_LINKING_API.md)

---

## 1. Executive Summary

Extended TMdemy's existing Telegram linking infrastructure (`telegram_accounts`, `telegram_link_tokens`, grammY bot) to support **Admin Telegram Account Linking** and **Real-Time Payout Request Notifications**:

1. **Admin Telegram Linking (Backend REST + Bot):**
   - Persisted `ACTIVE` `ADMIN` users can now generate 15-minute single-use cryptographic linking tokens (`POST /api/admin/telegram/link-token`), query linking status (`GET /api/admin/telegram/status`), bind via `/start link_<token>` or `/link <token>`, inspect status via `/account`, `/status`, `/help`, and unlink via `DELETE /api/admin/telegram/unlink` or `/unlink` / `/unlink confirm`.
   - `TEACHER` linking flows, commands, and analytics isolation remain **100% backward-compatible**.
   - Linked `ADMIN` accounts are strictly blocked from teacher-only analytics commands (`/revenue`, `/orders`, `/students`, `/courses`, `/report`, `/schedule`) and Gemini teacher natural-language analytics, receiving polite guidance about Admin real-time payout alerts.
2. **Real-Time Post-Commit Payout Alert Dispatcher (`src/services/telegramPayoutNotification.service.ts`):**
   - Automatically triggered strictly **after** `requestTeacherPayoutService` commits its `SERIALIZABLE` payout + `PAYOUT_REQUESTED` ledger transaction (`void notifyAdminsNewPayoutRequest(...)`, non-blocking).
   - Queries all linked `ACTIVE` `ADMIN` accounts via `findAllActiveLinkedAdminTelegramAccounts()`, masks bank account numbers (`****XXXX`) and teacher email, escapes Telegram Markdown prose vs inline code spans cleanly, and dispatches via `Promise.allSettled` so one recipient failure never blocks other admins.
   - **Strict Fail-Open Guarantee:** Any Telegram API/network failure is trapped and logged with redacted structured JSON diagnostics without ever throwing back to callers or rolling back committed payouts.

---

## 2. Files Changed & Created

| File | Change Summary |
| --- | --- |
| `src/repositories/telegramAccount.repository.ts` | Added `ACTIVE_LINKED_ADMIN_TELEGRAM_SELECT`, `ActiveLinkedAdminTelegramAccount`, and `findAllActiveLinkedAdminTelegramAccounts(tx?)` joining `telegram_accounts` with `users` where `role = 'ADMIN'` and `status = 'ACTIVE'`. |
| `src/services/telegramTeacher.service.ts` | Added `generateAdminLinkTokenService`, `getAdminTelegramStatusService`, `unlinkAdminTelegramService` (with persisted `ACTIVE` `ADMIN` check -> `403`), `getLinkedProfileByTelegramIdService`; extended `consumeLinkTokenAndBindService` for both `ACTIVE` `TEACHER` and `ACTIVE` `ADMIN` while preserving 100% `TEACHER` backward compatibility. |
| `src/services/telegramPayoutNotification.service.ts` | New fail-open real-time payout alert dispatcher (`notifyAdminsNewPayoutRequest`, `formatNewPayoutRequestTelegramMessage`, `maskBankAccountNumber`, `formatWholeVndForTelegram`, `escapeTelegramMarkdown`, `setTelegramPayoutNotificationSenderForTest`). |
| `src/services/teacherPayout.service.ts` | Extended `verifyPersistedActiveTeacherTx` to return `{ id, username, email }` (0 extra DB queries) and hooked non-blocking post-commit `void notifyAdminsNewPayoutRequest(...)` strictly after `runPayoutSerializableTransaction` commits. |
| `src/controller/telegramTeacher.controller.ts` | Added `generateAdminLinkTokenController`, `getAdminTelegramStatusController`, `unlinkAdminTelegramController` with `Cache-Control: no-store`. |
| `src/routes/admin.route.ts` | Mounted `POST /api/admin/telegram/link-token` (`verifyAccessToken`, `isAdmin`, `linkTokenRateLimiter`), `GET /api/admin/telegram/status`, and `DELETE /api/admin/telegram/unlink` with `setCommissionNoStoreHeader`. |
| `src/telegram/handlers/commands.handler.ts` | Role-aware `/start`, `/link`, `/account`, `/unlink`, `/help`, and `/status` displaying `Quản trị viên (ADMIN)` vs `Giảng viên (TEACHER)` and Admin payout alert capabilities. |
| `src/telegram/middleware/teacherAuth.middleware.ts` | Preserved strict `TEACHER`-only gate on `/revenue`, `/orders`, `/students`, `/courses`, `/report`, `/schedule`; added polite Admin-specific reply when a linked `ADMIN` invokes teacher analytics commands. |
| `src/telegram/handlers/message.handler.ts` | Added polite Admin-specific reply when a linked `ADMIN` sends free-text teacher analytics queries. |
| `scripts/test_admin_telegram_payout_alerts.ts` | Self-isolating automated integration suite covering Admin REST RBAC, Admin linking lifecycle, Bot role isolation, real-time multi-admin payout alerts, masked bank account & Markdown escaping, fail-open resilience, and Admin unlinking. |
| `api/tg02_account_linking_api.md` & `docs/api/TG02_ACCOUNT_LINKING_API.md` | Documented `/api/admin/telegram/link-token`, `/api/admin/telegram/status`, `/api/admin/telegram/unlink`, and real-time payout alert message format. |

---

## 3. Verification & Regression Evidence

### 3.1 Static Quality Gates
- `npx prisma validate`: **PASS (`exit=0`)**
- `npx tsc --noEmit`: **PASS (`exit=0`, `0` errors)**
- `npx eslint` (all 9 modified/created `src/` files): **PASS (`exit=0`, `0` errors, `0` warnings)**

### 3.2 Automated Test & Cross-Phase Regression Results (26 Suites, Isolated Ephemeral DBs)
| Suite | Passed | Failed | Notes |
| --- | ---: | ---: | --- |
| `scripts/test_admin_telegram_payout_alerts.ts` | **6** | **0** | Admin REST RBAC (`401`/`403`/`404`/`409`), `/start link_<token>`, `/account`, `/help`, `/status`, `/revenue` & AI role isolation, multi-admin E2E payout alert with masked `****6789` & Markdown escaping, per-admin & total fail-open resilience, `/unlink`. |
| `scripts/test_tg01_telegram_suite.ts` | **24** | **0** | Telegram bot foundation + live `getMe` verification (`@tmdemy_bot`). |
| `scripts/test_tg02a_linking_suite.ts` | **25** | **0** | 100% Teacher linking backward compatibility on isolated DB. |
| `scripts/run_step10_2_isolated_suite.ts` (23 suites: `STEP 03` -> `STEP 10.2`) | **543** | **0** | All Payment, Commerce, Analytics, Commission, Payout Engine & Payout HTTP API regressions + BEFORE === AFTER local `tmdemy` SHA-256 verification (`9a539b55c096d118dcdede4a12bc341aa4ee081f7b165e36d7e88141cbb21b31`). |
| **TOTAL (26 Suites)** | **598** | **0** | **`100% PASS`** |

### 3.3 Database Safety Proof
- Local `tmdemy` SHA-256 BEFORE === AFTER: `9a539b55c096d118dcdede4a12bc341aa4ee081f7b165e36d7e88141cbb21b31` (`21` migrations, zero rows added/modified/deleted). All ephemeral test databases were cleanly dropped on exit.
