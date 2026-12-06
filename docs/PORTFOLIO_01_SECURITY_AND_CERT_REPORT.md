# PORTFOLIO-01 — Security Hardening & Certificate Foundation Implementation Report

> **Scope:** Cross-Repository Security & Certificate Foundation (`PRT-01`, `PRT-02`, `PRT-03`, `PRT-04`, `PRT-09`, `PRT-10`, `PRT-11`)  
> **Repositories:**
> - Backend: `D:\e-learning-project\e-learning_server`
> - Frontend: `D:\e-learning-project\e-learning`
> **Database Schema Changes:** None (`0` migrations added; existing `Certificate.code` `VarChar(50)` accommodates 41-char 96-bit codes)  
> **Local `tmdemy` Safety:** 100% Untouched (`BEFORE === AFTER`: `users=135`, `certs=3`, `0` leftover temp DBs)

---

## 1. Executive Summary of Security & Architecture Fixes

| Issue ID | Severity | Vulnerability / Gap Fixed | Resolution Implemented |
|---|---|---|---|
| **PRT-01** | High | Unauthenticated `GET /api/users/profile/:id` delegated to Admin `getUserDetailService`, leaking `email`, `phone`, `status`; `GET /api/users/teachers` exposed `phone` and allowed email search probing. | Added strict `USER_PUBLIC_PROFILE_SELECT` projection and dedicated `getPublicUserProfileService` / `getPublicUserProfileController` for `/api/users/profile/:id` (preserving Admin `getUserDetailController` on `/api/admin/users/:id`). Removed `phone` from `TEACHER_PUBLIC_SELECT` & `getListTeachersService` and removed `email` from public teacher search filters. |
| **PRT-02** | Critical | `src/app/api/certificates/download/route.ts` contained hardcoded `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET` fallbacks and fetched arbitrary user-supplied URLs (SSRF). | Removed all hardcoded credentials/cloud fallbacks; reads strictly from `process.env`. Enforced strict URL allowlist (`https:` only, exact host `res.cloudinary.com`, no credentials/ports/traversal, configured cloud name + `/certificates/*.pdf`), disabled upstream redirects (`redirect: 'error'`), and added optional `?code=<certCode>` backend resolution. |
| **PRT-03** | High | `src/utils/qrCode.ts` omitted Reed-Solomon ECC codewords and emitted non-scannable QR matrices with hardcoded format bits. | Replaced with a pure-TypeScript ISO/IEC 18004 Model 2 QR encoder supporting Versions 1–10, Error Correction Level M, full GF(256) Reed-Solomon ECC (`0x11D`), Alphanumeric & UTF-8 Byte modes, BCH(15,5) format info, BCH(18,6) version info (V7–V10), 8-mask penalty optimization (N1–N4), and pure-Node `zlib` PNG output (`generateQRCodePNGDataURL`) with 4-module quiet zone integrated into `pdfGenerator.ts`. |
| **PRT-09** | Medium | New certificate codes used only 32-bit entropy (`4` random bytes = `8` hex chars); `P2002` collisions always returned duplicate-course error. | Upgraded new certificate codes to 96-bit entropy (`12` random bytes = `24` uppercase hex chars: `TMDEMY-CERT-YYYY-<24-HEX>`, `41` chars <= `VarChar(50)`). Preserved 100% legacy 8-hex-char compatibility. Updated `createCertificateService` / `issueCertificateService` to inspect `P2002` `error.meta?.target` and retry up to `3` times on `code` collision while still rejecting `(userId, courseId)` duplicates (`400`). Updated newly generated PDF verification URLs to `${URL_CLIENT}/verify/${code}`. |
| **PRT-04 / PRT-10 / PRT-11** | High | Backend/frontend contract mismatch caused `Invalid Date` and missing student names; no public verification rate limiting; missing canonical `/verify/[code]` route. | Exposed canonical `GET /api/public/certificates/:code/verify` alongside legacy alias `GET /api/certificates/verify/:code` with shared IP sliding-window rate limiter (`60` req / `60s` per IP -> `429` + `Retry-After`) and normalized PII-free payload (`issuedAt`, `issueDate`, `status`, `verifyUrl`, `student.displayName`, `course.*`, `instructor.*`). Built shared `<CertificateVerificationView />`, public `/verify/[code]` route, refactored `/certificates/verify/[code]` without redirects, and updated share/copy-link actions to `/verify/${code}`. |

---

## 2. Modified & Created Files

### 2.1 Backend (`D:\e-learning-project\e-learning_server`)
- [user.repository.ts](file:///D:/e-learning-project/e-learning_server/src/repositories/user.repository.ts) — Added `USER_PUBLIC_PROFILE_SELECT`; stripped `phone` from `TEACHER_PUBLIC_SELECT` and `email` from public teacher search.
- [user.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/user.service.ts) — Added `getPublicUserProfileService`; stripped `phone` from `getListTeachersService`.
- [user.controller.ts](file:///D:/e-learning-project/e-learning_server/src/controller/user.controller.ts) — Added `getPublicUserProfileController` while keeping Admin `getUserDetailController`.
- [user.route.ts](file:///D:/e-learning-project/e-learning_server/src/routes/user.route.ts) — Routed `GET /api/users/profile/:id` to `getPublicUserProfileController`.
- [qrCode.ts](file:///D:/e-learning-project/e-learning_server/src/utils/qrCode.ts) — Standards-compliant ISO/IEC 18004 QR encoder (V1–V10, Level M, GF(256) Reed-Solomon ECC, PNG Data URL with quiet zone).
- [pdfGenerator.ts](file:///D:/e-learning-project/e-learning_server/src/utils/pdfGenerator.ts) — Embedded `generateQRCodePNGDataURL` PNG into PDF certificates and defaulted verification URLs to `/verify/${certificateCode}`.
- [certificate.repository.ts](file:///D:/e-learning-project/e-learning_server/src/repositories/certificate.repository.ts) — Expanded `CERTIFICATE_VERIFY_SELECT` with safe `course.level`, `course.techniques`, and `course.category.name`.
- [certificate.service.ts](file:///D:/e-learning-project/e-learning_server/src/services/certificate.service.ts) — 96-bit `generateCertificateCode()`, target-aware `P2002` retry loop, canonical `/verify/${code}` PDF URL, normalized PII-free `verifyCertificateService`, and `issueCertificateService` export.
- [publicRateLimit.middleware.ts](file:///D:/e-learning-project/e-learning_server/src/middlewares/publicRateLimit.middleware.ts) — IP-based sliding-window rate limiter (`60` req / `60s` per IP).
- [public.route.ts](file:///D:/e-learning-project/e-learning_server/src/routes/public.route.ts) — Mounted `GET /api/public/certificates/:code/verify`.
- [certificate.route.ts](file:///D:/e-learning-project/e-learning_server/src/routes/certificate.route.ts) — Applied `publicCertificateVerifyRateLimiter` to legacy alias `GET /api/certificates/verify/:code`.
- [index.route.ts](file:///D:/e-learning-project/e-learning_server/src/routes/index.route.ts) — Registered `/api/public` router.
- [certificate_api.md](file:///D:/e-learning-project/e-learning_server/api/certificate_api.md) & [CERTIFICATE_API.md](file:///D:/e-learning-project/e-learning_server/docs/api/CERTIFICATE_API.md) — Updated API specifications with canonical contract, 96-bit code format, and 429 rate-limit documentation.
- [test_portfolio_p1_security.ts](file:///D:/e-learning-project/e-learning_server/scripts/test_portfolio_p1_security.ts) — Self-orchestrating isolated ephemeral DB (`tmdemy_portfolio_p1_test_*`) security & QR ECC verification suite.

### 2.2 Frontend (`D:\e-learning-project\e-learning`)
- [certificate-download-security.ts](file:///D:/e-learning-project/e-learning/src/lib/certificate-download-security.ts) — Strict SSRF allowlist validator, code param validator, and env-only Cloudinary signing helper.
- [route.ts](file:///D:/e-learning-project/e-learning/src/app/api/certificates/download/route.ts) — Hardened PDF proxy route removing hardcoded secrets, enforcing allowlist + `redirect: 'error'`, and supporting `?code=<certCode>` backend lookup.
- [certificate.ts](file:///D:/e-learning-project/e-learning/src/types/certificate.ts) — Aligned `ApiCertificate` and `ApiCertificatePublicVerification` types (`VERIFIED | INVALID | REVOKED`, `issuedAt`, `student.displayName`, `instructor.displayName`, `techniques`, `portfolioSlug`).
- [certificate-verification.ts](file:///D:/e-learning-project/e-learning/src/lib/certificate-verification.ts) — Payload normalization helper, `Invalid Date`-proof date formatter, and canonical `/verify/` path helper.
- [certificate.service.ts](file:///D:/e-learning-project/e-learning/src/services/certificate.service.ts) — Updated `verifyCertificate(code)` to call `/api/public/certificates/:code/verify` with `{ skipAuth: true }` and normalize responses.
- [certificate-url.ts](file:///D:/e-learning-project/e-learning/src/lib/certificate-url.ts) — Added code-only `getCodeCertificatePdfUrl()` helper so public views avoid passing external storage URLs.
- [certificate-verification-view.tsx](file:///D:/e-learning-project/e-learning/src/components/certificate/certificate-verification-view.tsx) — Shared verification view rendering `VERIFIED` (`Chứng chỉ Hợp lệ — Verified by TMdemy`), `INVALID` (`Không tìm thấy / Không hợp lệ`), and `REVOKED` (`Đã thu hồi`) states, student display name, safe date, grade, issuing institution `TMdemy`, skills/techniques tags, conditional `/u/${portfolioSlug}` link, and copy-link button.
- [page.tsx (`/verify/[code]`)](file:///D:/e-learning-project/e-learning/src/app/verify/%5Bcode%5D/page.tsx) — New canonical public verification route (no auth guard).
- [page.tsx (`/certificates/verify/[code]`)](file:///D:/e-learning-project/e-learning/src/app/certificates/verify/%5Bcode%5D/page.tsx) — Refactored to render `<CertificateVerificationView />` directly without redirects.
- [certificate-card.tsx](file:///D:/e-learning-project/e-learning/src/components/certificate/certificate-card.tsx) & [certificate-viewer-modal.tsx](file:///D:/e-learning-project/e-learning/src/components/certificate/certificate-viewer-modal.tsx) — Updated verification links and added copy-link actions sharing `/verify/${code}`.
- [certificate-verification.test.mjs](file:///D:/e-learning-project/e-learning/tests/certificate-verification.test.mjs) — Automated unit tests covering SSRF rejection, zero hardcoded secrets, `?code=` lookup, contract normalization, and `<CertificateVerificationView />` rendering.

---

## 3. Verification Evidence & Gate Results

### 3.1 Backend Verification (`D:\e-learning-project\e-learning_server`)
| Check | Command | Result |
|---|---|---|
| TypeScript Check | `npx --no-install tsc --noEmit` | **PASS** (`exit 0`, `0` errors) |
| ESLint (13 modified/created files) | `npx --no-install eslint <13 files>` | **PASS** (`exit 0`, `0` errors) |
| Isolated Security & QR Suite | `npx --no-install tsx scripts/test_portfolio_p1_security.ts` | **PASS (`5 / 5` PASS, `0` fail)** on ephemeral DB `tmdemy_portfolio_p1_test_34d9ce46a7fb` (dropped cleanly on exit) |
| Local `tmdemy` Safety Proof | Read-only count snapshot before & after run | **PASS (`BEFORE === AFTER`)** — `users: 135`, `certs: 3`, `leftover: []` |

**Verified Backend Assertions (`5 / 5 PASS`):**
1. `PRT-01`: `GET /api/users/profile/:id` and `GET /api/users/teachers` return zero `email`, `phone`, `status`, `isVerified`, `password`, or `refreshToken`; teacher email probing via `?search=<email>` returns `0` matches; Admin `GET /api/admin/users/:id` retains full access with valid Admin JWT.
2. `PRT-03`: `generateQRCodePNGDataURL()` produces valid 8-bit RGB PNG binaries with verified 4-module light quiet zones across Versions 1–10 (Alphanumeric, Byte, V7+ BCH(18,6) version info, V10 16-bit byte count); independent PNG + ISO/IEC 18004 decoder verified finder/timing/dark modules, dual BCH(15,5) format copies (`Level M`), zero GF(256) Reed-Solomon syndromes on every block, exact round-trip text recovery, and clean `generateCertificatePDF` execution.
3. `PRT-09`: `generateCertificateCode()` yields `100/100` unique 41-char 96-bit (`24`-hex) codes; real issuance persists 96-bit code; duplicate `(userId, courseId)` returns `400`; simulated `P2002` on `code` triggers automatic retry and succeeds; legacy `TMDEMY-CERT-2026-F865686A` verifies `200 OK` untouched.
4. `PRT-04 / PRT-11`: Both `/api/public/certificates/:code/verify` and `/api/certificates/verify/:code` return identical normalized, PII-free payloads for both new and legacy codes, and `404` for unknown codes.
5. `PRT-10`: Sliding-window IP rate limiter allows `60` requests within `60s` with decrementing `X-RateLimit-Remaining`, and rejects request `#61` with `429 Too Many Requests` + `Retry-After`.

### 3.2 Frontend Verification (`D:\e-learning-project\e-learning`)
| Check | Command | Result |
|---|---|---|
| TypeScript Check | `npx --no-install tsc --noEmit` | **PASS** (`exit 0`, `0` errors) |
| ESLint | `npm run lint` | **PASS** (`exit 0`, `0` errors) |
| Unit & SSR Test Suite | `npm test` | **PASS (`242 / 242` PASS, `0` fail, `67` test groups)** — includes `tests/certificate-verification.test.mjs` |
| Production Build | `npm run build` | **PASS** (Next.js `16.3.8` Turbopack compiled in `5.0s`, TypeScript verified in `7.6s`, `46/46` routes including `/verify/[code]`, `/certificates/verify/[code]`, and `/api/certificates/download`) |
