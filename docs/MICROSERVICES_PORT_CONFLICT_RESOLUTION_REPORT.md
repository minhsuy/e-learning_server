# TMdemy — Microservices Port Conflict Resolution Report

> **Date:** 2026-11-09  
> **Status:** RESOLVED & VERIFIED  
> **Objective:** Fix the port conflict between TMdemy's two Python FastAPI microservices while keeping changes minimal and backward-compatible.

---

## 1. Executive Summary

| Microservice | Previous Port | Target Port | Status | Health Verification |
| :--- | :--- | :--- | :--- | :--- |
| **`recommendation-service`** | 8000 | **8000** | Kept on 8000 | `{"status":"ok","service":"TMdemy Recommendation Service","version":"1.0.0"}` |
| **`ai-service`** | 8000 (conflicted) | **8001** | Changed to 8001 | `{"status":"ok","service":"tmdemy-ai-service","version":"0.5.0","queue_size":0}` |

Both services were previously competing for port `8000`. `recommendation-service` has been preserved on port `8000`, and `ai-service` has been relocated to port `8001`. Configuration loaders, environment variables, startup scripts, and `e-learning_server` clients have been synchronized.

---

## 2. Changed Files & Modifications

### 2.1 `ai-service` (Port 8001)

1. **`ai-service/package.json`**
   - Updated `dev` script from `--port 8000` to `--port 8001`.
   - Added production/standard `start` script on port `8001`.
   ```json
   {
       "private": true,
       "scripts": {
           "dev": "python -m uvicorn app.main:app --host 127.0.0.1 --port 8001 --reload",
           "start": "python -m uvicorn app.main:app --host 127.0.0.1 --port 8001"
       }
   }
   ```

2. **`ai-service/app/core/config.py`**
   - Added `HOST` (default `127.0.0.1`) and `PORT` (default `8001`) to `Settings`.
   ```python
   HOST: str = os.getenv("HOST", "127.0.0.1")
   PORT: int = int(os.getenv("PORT", "8001"))
   ```

3. **`ai-service/app/main.py`**
   - Added an entry-point block executing Uvicorn with `settings.HOST` and `settings.PORT`:
   ```python
   if __name__ == "__main__":
       import uvicorn
       uvicorn.run("app.main:app", host=settings.HOST, port=settings.PORT, reload=False)
   ```

4. **`ai-service/.env.example`**
   - Documented `HOST=127.0.0.1` and `PORT=8001`.

5. **`ai-service/.env`**
   - Added `HOST=127.0.0.1` and `PORT=8001` (preserved all existing secrets without exposure).

6. **`ai-service/scripts/test_live_api.py`**
   - Changed fallback from `http://127.0.0.1:8000` to `os.getenv("AI_SERVICE_URL", "http://127.0.0.1:8001")`.

---

### 2.2 `e-learning_server` (Backend Client)

1. **`e-learning_server/src/config/ai.config.ts`**
   - Updated default URL fallback in `getAiServiceConfig()`:
   ```typescript
   const rawUrl = process.env.AI_SERVICE_URL?.trim() || 'http://127.0.0.1:8001'
   ```

2. **`e-learning_server/.env.example`**
   - Updated `AI_SERVICE_URL="http://127.0.0.1:8001"` (kept `RECOMMENDATION_SERVICE_URL="http://127.0.0.1:8000"`).

3. **`e-learning_server/.env`**
   - Added `AI_SERVICE_URL=http://127.0.0.1:8001`.
   - Synchronized `AI_SERVICE_API_KEY` across services.
   - Preserved `RECOMMENDATION_SERVICE_URL=http://127.0.0.1:8000`.

4. **`e-learning_server/scripts/test_step7e_real_e2e_lifecycle.ts`**
   - Updated fallback `FASTAPI_URL` to default to `http://127.0.0.1:8001`.

5. **`e-learning_server/scripts/test_real_ai_e2e.ts`**
   - Updated direct FastAPI calls and health check probes to respect `process.env.AI_SERVICE_URL || 'http://127.0.0.1:8001'`.

6. **`e-learning_server/scripts/verify_microservices_ports.ts`** *(New Verification Script)*
   - Verifies simultaneous connectivity from Node.js to both microservices without port conflicts.

---

## 3. Verification & Live Test Results

### 3.1 Simultaneous Microservice Status
Both services run concurrently without collision:
```powershell
Port8000_Recommendation : TMdemy Recommendation Service (ok)
Port8001_AiService      : tmdemy-ai-service (ok)
```

### 3.2 Node.js Dual Connectivity Test (`verify_microservices_ports.ts`)
```text
====================================================
   TMdemy Dual Microservices Port Verification
====================================================

[1/4] Inspecting Node.js Service Configurations...
- AI Service Config URL: http://127.0.0.1:8001
- Recommendation Service Config URL: http://127.0.0.1:8000
  -> Configuration check: PASSED

[2/4] Testing Recommendation Service (Port 8000)...
- Health Status: ok (service: "TMdemy Recommendation Service", version: "1.0.0")
- Readiness: READY
  -> Recommendation Service on :8000: PASSED

[3/4] Testing AI Service (Port 8001)...
- Health Status: ok (service: "tmdemy-ai-service", queue_size: 0)
  -> AI Service on :8001: PASSED

[4/4] Testing Simultaneous Concurrent Requests...
- Concurrent Rec Probe: ok
- Concurrent AI Probe: ok
  -> Concurrent requests: PASSED

====================================================
ALL CHECKS PASSED: Microservices co-exist without port conflict!
====================================================
```

### 3.3 Recommendation Service Test Suite (`test_rec09_recommendation_suite.ts`)
- Target: `recommendation-service` on port `8000`.
- Result: **21/21 PASSED (0 FAILED)**.

### 3.4 Integration Test Suite (`test_step7f_real_e2e_integration.ts`)
- Target: Full integration suite.
- Result: **14/14 PASSED (100% SUCCESS)**.

---

## 4. Security & Compliance Checklist

- [x] **No hardcoded credentials:** Zero API keys, tokens, or secrets were exposed, printed, or hardcoded.
- [x] **Preserved environment variable names:** `AI_SERVICE_URL`, `AI_SERVICE_API_KEY`, `RECOMMENDATION_SERVICE_URL`, `RECOMMENDATION_API_KEY` remain unchanged.
- [x] **Zero route changes:** All API routes (`/api/v1/jobs`, `/api/v1/recommendations/hybrid/*`, `/health`, `/ready`) and business logic remain untouched.
- [x] **Backward compatibility:** All config parsers retain safe defaults when environment variables are omitted.
