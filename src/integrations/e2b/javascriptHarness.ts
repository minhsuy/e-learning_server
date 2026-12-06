import crypto from 'crypto'
import { ExecutionContract } from '~/models/codingExercise.model'
import { EXECUTION_LIMITS } from '~/models/codeExecution.model'

/**
 * TMDEMY — JAVASCRIPT EXECUTION HARNESS BUILDER (E2B EDITION — MNT-02 HARDENED)
 *
 * Constructs an isolated, tamper-proof JavaScript runner wrapper for E2B Sandbox execution.
 *
 * Security & Anti-Impersonation Protections:
 * 1. Lexical & VM Context Isolation (`node:vm`): Untrusted student `sourceCode` runs inside
 *    an isolated `vm.createContext` realm with `codeGeneration: { strings: false, wasm: false }`
 *    and ZERO access to `process`, `require`, `global`, `__TM_NONCE`, `__TM_START_MARKER`,
 *    `__TM_END_MARKER`, `__origStdoutWrite`, or `__testInputs`.
 * 2. Parse-Time vs. Runtime Separation (`isCompilePhase`): Student source is compiled via
 *    `new vm.Script(...)` BEFORE test inputs are parsed or invoked, so runtime `new SyntaxError(...)`
 *    cannot spoof `COMPILATION_ERROR` or exfiltrate hidden test inputs (MNT-01).
 * 3. Cryptographic Delimiters: Start and End markers contain a unique per-execution UUID nonce.
 * 4. Stdout/Console Interception: Sandboxed `console.*` writes to a bounded 16KB buffer.
 * 5. Zero Secrets in Sandbox: Hidden `expectedOutput` and reference solutions are NEVER embedded here.
 * 6. Cross-Realm Safe Input Injection: Inputs are parsed inside the student VM realm so
 *    `Array.isArray` and `instanceof Array` behave natively.
 */

export interface HarnessBuildResult {
  harnessSource: string
  nonce: string
  startMarker: string
  endMarker: string
}

export interface HarnessOutputPayload {
  success: boolean
  hasReturned: boolean
  returnValue: unknown
  isSpecialType?: string
  error?: {
    name: string
    message: string
    stack?: string
    isCompilePhase?: boolean
  } | null
  userStdout: string
}

export function buildJavaScriptHarness(
  sourceCode: string,
  executionContract: ExecutionContract,
  testInputs: unknown[]
): HarnessBuildResult {
  // Generate a cryptographically strong 128-bit execution nonce
  const nonce = crypto.randomUUID()
  const startMarker = `__TM_GRADING_RESULT_START__${nonce}__`
  const endMarker = `__TM_GRADING_RESULT_END__${nonce}__`

  const functionName = executionContract.functionName

  // Double stringify ensures testInputs array is safely quoted as a JS string literal
  const safeSerializedInputs = JSON.stringify(JSON.stringify(testInputs))
  // Safely encode untrusted student source as a JS string literal (never raw-interpolated into host scope)
  const safeSerializedSourceCode = JSON.stringify(sourceCode)
  const safeFunctionNameLiteral = JSON.stringify(functionName)

  const harnessSource = `// ============================================================================
// TMDEMY ISOLATION SETUP (VM-ISOLATED TAMPER-PROOF HARNESS — MNT-02)
// ============================================================================
(function () {
  const __vm = require('node:vm');
  const __TM_START_MARKER = ${JSON.stringify(startMarker)};
  const __TM_END_MARKER = ${JSON.stringify(endMarker)};

  // Preserve genuine stdout write function inside private closure
  const __origStdoutWrite = process.stdout.write.bind(process.stdout);

  // Student logs buffer (bounded to prevent memory overflow)
  let __userStdout = "";
  const __MAX_LOG_SIZE = ${EXECUTION_LIMITS.MAX_STDOUT_CAPTURE_BYTES};

  function __appendUserLog(str) {
    if (__userStdout.length < __MAX_LOG_SIZE) {
      const remaining = __MAX_LOG_SIZE - __userStdout.length;
      __userStdout += String(str).slice(0, remaining);
      if (__userStdout.length >= __MAX_LOG_SIZE) {
        __userStdout += "\\n[...stdout truncated: 16KB limit reached...]";
      }
    }
  }

  function __formatConsoleArg(a) {
    if (typeof a === 'object' && a !== null) {
      try {
        return JSON.stringify(a);
      } catch {
        return String(a);
      }
    }
    return String(a);
  }

  const __sandboxConsole = Object.freeze({
    log: function (...args) {
      __appendUserLog(args.map(__formatConsoleArg).join(' ') + '\\n');
    },
    info: function (...args) {
      __appendUserLog(args.map(__formatConsoleArg).join(' ') + '\\n');
    },
    warn: function (...args) {
      __appendUserLog(args.map(__formatConsoleArg).join(' ') + '\\n');
    },
    error: function (...args) {
      __appendUserLog(args.map(__formatConsoleArg).join(' ') + '\\n');
    }
  });

  // Create strictly isolated VM context (no process, require, global, or __TM_* variables)
  const __sandbox = Object.create(null);
  __sandbox.console = __sandboxConsole;
  const __context = __vm.createContext(__sandbox, {
    codeGeneration: {
      strings: false,
      wasm: false
    }
  });

  let __hasReturned = false;
  let __rawReturnValue;
  let __executionError = null;
  let __targetFn;

  // Phase 1: Parse & compile student source BEFORE touching any test inputs
  const __studentSource = ${safeSerializedSourceCode};
  const __fnName = ${safeFunctionNameLiteral};
  const __wrappedStudentScript =
    __studentSource +
    '\\n;(typeof ' + __fnName + ' === "function" ? ' + __fnName + ' : undefined);';

  let __compiledScript = null;
  try {
    __compiledScript = new __vm.Script(__wrappedStudentScript, {
      filename: 'student_solution.js'
    });
  } catch (__syntaxErr) {
    __executionError = {
      name: (__syntaxErr && __syntaxErr.name) ? String(__syntaxErr.name) : 'SyntaxError',
      message: (__syntaxErr && __syntaxErr.message) ? String(__syntaxErr.message) : String(__syntaxErr),
      isCompilePhase: true
    };
  }

  // Phase 2: Evaluate top-level definitions inside isolated VM context
  if (!__executionError && __compiledScript) {
    try {
      __targetFn = __compiledScript.runInContext(__context);
    } catch (__initErr) {
      __executionError = {
        name: (__initErr && __initErr.name) ? String(__initErr.name) : 'RuntimeError',
        message: (__initErr && __initErr.message) ? String(__initErr.message) : String(__initErr),
        stack: (__initErr && __initErr.stack) ? String(__initErr.stack) : undefined,
        isCompilePhase: false
      };
    }
  }

  // Phase 3: Invoke target function with test inputs parsed inside the VM realm
  if (!__executionError) {
    if (typeof __targetFn !== 'function') {
      __executionError = {
        name: 'ReferenceError',
        message: 'Target function "' + __fnName + '" is not defined or is not a function.',
        isCompilePhase: false
      };
    } else {
      try {
        const __realmInputs = __vm.runInContext('JSON.parse(' + JSON.stringify(${safeSerializedInputs}) + ')', __context);
        __rawReturnValue = __targetFn.apply(undefined, __realmInputs);
        __hasReturned = true;
      } catch (__err) {
        __executionError = {
          name: (__err && __err.name) ? String(__err.name) : 'RuntimeError',
          message: (__err && __err.message) ? String(__err.message) : String(__err),
          stack: (__err && __err.stack) ? String(__err.stack) : undefined,
          isCompilePhase: false
        };
      }
    }
  }

  // Safe serialization of return value
  let __serializedValue = null;
  let __specialType = undefined;

  if (__hasReturned) {
    if (__rawReturnValue === undefined) {
      __specialType = 'undefined';
      __serializedValue = { __specialType: 'undefined' };
    } else if (typeof __rawReturnValue === 'number') {
      if (Number.isNaN(__rawReturnValue)) {
        __specialType = 'nan';
        __serializedValue = { __specialType: 'nan' };
      } else if (__rawReturnValue === Infinity) {
        __specialType = 'infinity';
        __serializedValue = { __specialType: 'infinity' };
      } else if (__rawReturnValue === -Infinity) {
        __specialType = '-infinity';
        __serializedValue = { __specialType: '-infinity' };
      } else {
        __serializedValue = __rawReturnValue;
      }
    } else if (typeof __rawReturnValue === 'bigint') {
      __specialType = 'bigint';
      __serializedValue = { __specialType: 'bigint', value: __rawReturnValue.toString() };
    } else {
      try {
        JSON.stringify(__rawReturnValue);
        __serializedValue = __rawReturnValue;
      } catch (__circErr) {
        __executionError = {
          name: 'TypeError',
          message: 'Return value cannot be serialized to JSON (possible circular structure): ' + __circErr.message,
          isCompilePhase: false
        };
        __hasReturned = false;
      }
    }
  }

  const __payload = {
    success: !__executionError,
    hasReturned: __hasReturned,
    returnValue: __serializedValue,
    isSpecialType: __specialType,
    error: __executionError,
    userStdout: __userStdout
  };

  const __jsonPayload = JSON.stringify(__payload);
  __origStdoutWrite('\\n' + __TM_START_MARKER + '\\n' + __jsonPayload + '\\n' + __TM_END_MARKER + '\\n');
})();
`

  return {
    harnessSource,
    nonce,
    startMarker,
    endMarker
  }
}

/**
 * Extracts and parses the structured grading result payload from stdout.
 * Strictly verifies the exact start and end markers matching the execution nonce.
 */
export function parseHarnessOutput(stdout: string | null | undefined, nonce: string): HarnessOutputPayload | null {
  if (!stdout) return null

  const startMarker = `__TM_GRADING_RESULT_START__${nonce}__`
  const endMarker = `__TM_GRADING_RESULT_END__${nonce}__`

  const startIndex = stdout.indexOf(startMarker)
  if (startIndex === -1) return null

  const jsonStart = startIndex + startMarker.length
  const endIndex = stdout.indexOf(endMarker, jsonStart)
  if (endIndex === -1) return null

  const rawJson = stdout.slice(jsonStart, endIndex).trim()
  if (!rawJson) return null

  try {
    const parsed = JSON.parse(rawJson) as HarnessOutputPayload
    return parsed
  } catch {
    return null
  }
}
