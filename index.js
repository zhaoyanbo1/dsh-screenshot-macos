/**
 * dsh-screenshot-macos —— Host 半边。
 *
 * 只依赖 `node:` 内建模块（没有任何 `@deepseek-ai/*` import），因此不存在
 * 「第三方插件解析不到 DSH 包」的失败面。
 *
 * 职责：
 *  1. 编译并缓存 native/dsh-snip.swift（ScreenCaptureKit 框选器）到
 *     ~/Library/Caches/dsh-screenshot-macos/dsh-snip。
 *  2. 提供同源 HTTP 路由（见 ROUTE_PREFIX 注释）：截屏、取回 PNG、状态、诊断日志。
 *     不用 Remote 通道：dsh-api-remotes 的能力集是构建期固定的，第三方插件
 *     无法在运行期新增 remote 命名空间；同源 HTTP 是已在本机验证过的做法。
 *  3. 记录 Client 半边上报的诊断信息（diag.log），便于排查「按钮点了没反应」。
 *
 * webServer 刻意不写进 inject：headless profile 没有 webServer，写进 inject
 * 会让整个插件永远等不到服务而不 apply。改用 ctx.inject([...], cb) 局部等待。
 *
 * @module dsh-screenshot-macos
 */

import { spawn } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Cordis 插件名。 */
export const name = 'dsh-screenshot-macos';

/** 没有硬依赖：路由在 webServer 出现时局部注册。 */
export const inject = [];

/** 路由前缀（Client 半边用相对路径请求，与页面同源）。 */
export const ROUTE_PREFIX = '/dsh-screenshot-macos';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_PATH = path.join(HERE, 'native', 'dsh-snip.swift');
const CACHE_ROOT = path.join(os.homedir(), 'Library', 'Caches', 'dsh-screenshot-macos');
const BINARY_PATH = path.join(CACHE_ROOT, 'dsh-snip');
const CAPTURE_DIR = path.join(CACHE_ROOT, 'captures');
const DIAG_LOG = path.join(CACHE_ROOT, 'diag.log');
const MAX_CAPTURES = 20;
const CAPTURE_TIMEOUT_MS = 300_000;
const BUILD_TIMEOUT_MS = 180_000;
/**
 * `debugRect` 让调用方跳过框选、直接截指定区域。它只用于开发调试：
 * 默认关闭，必须在启动 DSH 时设置 DSH_SCREENSHOT_DEBUG=1 才会生效，
 * 避免页面里任意脚本通过同源 POST 静默截屏。
 */
const DEBUG_RECT_ENABLED = process.env.DSH_SCREENSHOT_DEBUG === '1';
const SWIFT_FRAMEWORKS = ['AppKit', 'ScreenCaptureKit', 'CoreGraphics', 'ImageIO', 'UniformTypeIdentifiers', 'CoreText'];

/** 编译只跑一次（并发请求共享同一个 Promise）。 */
let buildPromise = null;

/**
 * 把字符串截成尾部若干字符，用于压缩 swiftc 的错误输出。
 * @param {string} text 原始文本。
 * @param {number} max 最大长度。
 * @returns {string} 截断后的文本。
 */
function tail(text, max) {
  const value = typeof text === 'string' ? text : '';
  return value.length <= max ? value : value.slice(value.length - max);
}

/**
 * 带超时地跑一个子进程并收集输出。
 * @param {string} command 可执行文件。
 * @param {readonly string[]} args 参数。
 * @param {number} timeoutMs 超时。
 * @returns {Promise<{ code: number | null, signal: string | null, stdout: string, stderr: string, timedOut: boolean }>} 结果。
 */
function spawnCollect(command, args, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ code: null, signal: null, stdout: '', stderr: String(error?.message ?? error), timedOut: false });
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, timedOut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // 子进程可能已经退出。
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // 同上。
        }
      }, 1500).unref?.();
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => {
      stdout += chunk;
      // 框选器的 stdout 只有事件 JSON 行，正常不会到这里；这里只是兜底。
      if (stdout.length > 1_000_000) stdout = stdout.slice(-200_000);
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk;
      if (stderr.length > 200_000) stderr = stderr.slice(-50_000);
    });
    child.on('error', (error) => {
      stderr += String(error?.message ?? error);
      finish(null, null);
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}

/**
 * 从 stdout 里取出最后一行合法 JSON。
 * @param {string} stdout 子进程输出。
 * @returns {Record<string, unknown> | null} 解析结果。
 */
function lastJsonLine(stdout) {
  const lines = String(stdout ?? '').split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (line.startsWith('{') === false) continue;
    try {
      const value = JSON.parse(line);
      if (value !== null && typeof value === 'object') return value;
    } catch {
      // 不是完整 JSON 行，继续往前找。
    }
  }
  return null;
}

/**
 * 收集 stdout 里所有 `{"event":...}` 事件行。
 * @param {string} stdout 子进程输出。
 * @returns {Record<string, unknown>[]} 事件列表。
 */
function jsonEvents(stdout) {
  const events = [];
  for (const line of String(stdout ?? '').split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('{') === false) continue;
    try {
      const value = JSON.parse(trimmed);
      if (value !== null && typeof value === 'object' && typeof value.event === 'string') events.push(value);
    } catch {
      // 忽略。
    }
  }
  return events;
}

/**
 * 确保 native 框选器已编译，并在源码变更后重新编译。
 * @returns {Promise<{ ok: boolean, path?: string, built?: boolean, reason?: string, message?: string }>} 结果。
 */
async function ensureHelper() {
  if (process.platform !== 'darwin') {
    return { ok: false, reason: 'unsupported-platform', message: '截图功能目前只支持 macOS。' };
  }
  if (existsSync(SOURCE_PATH) === false) {
    return { ok: false, reason: 'helper-unavailable', message: `缺少框选器源码：${SOURCE_PATH}` };
  }
  // 源码更新过（改了 native/dsh-snip.swift）就丢掉缓存的编译结果，下次调用重新编译。
  const sourceMtime = statSync(SOURCE_PATH).mtimeMs;
  const binMtime = existsSync(BINARY_PATH) ? statSync(BINARY_PATH).mtimeMs : 0;
  if (buildPromise !== null && binMtime < sourceMtime) {
    buildPromise = null;
  }
  if (buildPromise === null) {
    buildPromise = buildHelper().catch((error) => {
      buildPromise = null;
      return { ok: false, reason: 'helper-unavailable', message: String(error?.message ?? error) };
    });
  }
  const result = await buildPromise;
  if (result.ok !== true) buildPromise = null;
  return result;
}

/**
 * 真正执行一次 swiftc 编译。
 * @returns {Promise<{ ok: boolean, path?: string, built?: boolean, reason?: string, message?: string }>} 结果。
 */
async function buildHelper() {
  mkdirSync(CACHE_ROOT, { recursive: true });
  const sourceMtime = statSync(SOURCE_PATH).mtimeMs;
  const binExists = existsSync(BINARY_PATH);
  const binMtime = binExists ? statSync(BINARY_PATH).mtimeMs : 0;
  if (binExists && binMtime >= sourceMtime) return { ok: true, path: BINARY_PATH, built: false };

  const temporary = `${BINARY_PATH}.${process.pid}.tmp`;
  const args = ['swiftc', '-O', '-parse-as-library', '-o', temporary, SOURCE_PATH];
  for (const framework of SWIFT_FRAMEWORKS) args.push('-framework', framework);
  const result = await spawnCollect('/usr/bin/xcrun', args, BUILD_TIMEOUT_MS);
  if (result.code !== 0 || existsSync(temporary) === false) {
    const detail = tail(result.stderr || result.stdout, 1200).trim();
    const hint = /xcrun: error|unable to find utility "swiftc"|command line tools/i.test(detail)
      ? '需要 Xcode 或命令行工具：在终端执行 xcode-select --install 后重试。'
      : '编译框选器失败。';
    return {
      ok: false,
      reason: 'helper-unavailable',
      message: `${hint}${detail === '' ? '' : `\n${detail}`}`,
    };
  }
  renameSync(temporary, BINARY_PATH);
  return { ok: true, path: BINARY_PATH, built: true };
}

/**
 * 删除过旧的截图，避免缓存目录无限增长。
 * @returns {void}
 */
function pruneCaptures() {
  try {
    const files = readdirSync(CAPTURE_DIR)
      .filter((entry) => entry.endsWith('.png'))
      .map((entry) => {
        const full = path.join(CAPTURE_DIR, entry);
        return { full, mtime: statSync(full).mtimeMs };
      })
      .sort((left, right) => right.mtime - left.mtime);
    for (const file of files.slice(MAX_CAPTURES)) {
      try {
        unlinkSync(file.full);
      } catch {
        // 文件可能已被删掉。
      }
    }
  } catch {
    // 目录不存在时忽略。
  }
}

/**
 * 写一行诊断日志（Client 半边把它当作排查通道）。
 * @param {unknown} payload 任意 JSON。
 * @returns {void}
 */
function appendDiag(payload) {
  try {
    mkdirSync(CACHE_ROOT, { recursive: true });
    appendFileSync(DIAG_LOG, `${new Date().toISOString()} ${JSON.stringify(payload)}\n`, 'utf8');
  } catch {
    // 日志失败不影响主流程。
  }
}

/**
 * 读 JSON 请求体。
 * @param {import('node:http').IncomingMessage} req 请求。
 * @returns {Promise<Record<string, unknown>>} 解析后的对象。
 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        reject(new Error('请求体过大'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (raw.length === 0) {
        resolve({});
        return;
      }
      try {
        const value = JSON.parse(raw);
        resolve(value !== null && typeof value === 'object' ? value : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

/**
 * 发送 JSON。
 * @param {import('node:http').ServerResponse} res 响应。
 * @param {number} status 状态码。
 * @param {unknown} payload 负载。
 * @returns {void}
 */
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * 调试用：把请求体里的 debugRect 归一化成整数矩形（自动化测试时免去手动框选）。
 * @param {unknown} value
 * @returns {{ x: number, y: number, width: number, height: number } | null}
 */
function parseDebugRect(value) {
  if (value === null || typeof value !== 'object') return null;
  const pick = (key) => {
    const raw = /** @type {Record<string, unknown>} */ (value)[key];
    const number = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(number) ? Math.round(number) : null;
  };
  const x = pick('x');
  const y = pick('y');
  const width = pick('width');
  const height = pick('height');
  if (x === null || y === null || width === null || height === null) return null;
  if (width < 8 || height < 8) return null;
  return { x, y, width, height };
}

/**
 * 跑一次框选截屏。
 * @param {unknown} mode 请求模式（'hide' | 'keep'）。
 * @returns {Promise<{ status: number, body: Record<string, unknown> }>} 结果。
 */
async function runCapture(mode, debugRect) {
  const requestedMode = mode === 'hide' ? 'hide' : 'keep';
  const forced = parseDebugRect(debugRect);
  const prepared = await ensureHelper();
  if (prepared.ok !== true) {
    appendDiag({ stage: 'helper', ok: false, reason: prepared.reason, message: tail(prepared.message ?? '', 300) });
    return {
      status: 503,
      body: { ok: false, reason: prepared.reason ?? 'helper-unavailable', message: prepared.message ?? '' },
    };
  }

  mkdirSync(CAPTURE_DIR, { recursive: true });
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const outPath = path.join(CAPTURE_DIR, `shot-${id}.png`);
  const startedAt = Date.now();
  const args = ['capture', '--mode', requestedMode, '--out', outPath, '--pid', String(process.pid), '--timeout-ms', String(forced === null ? CAPTURE_TIMEOUT_MS : 4000)];
  if (forced !== null) {
    args.push('--rect', `${forced.x},${forced.y},${forced.width},${forced.height}`);
  }
  const result = await spawnCollect(BINARY_PATH, args, CAPTURE_TIMEOUT_MS + 20_000);
  const elapsedMs = Date.now() - startedAt;
  appendDiag({ stage: 'spawn', args, code: result.code, stdout: tail(String(result.stdout ?? ''), 400), stderr: tail(String(result.stderr ?? ''), 200) });
  const events = jsonEvents(result.stdout);
  const payload = lastJsonLine(result.stdout);
  const hidden = events.some((event) => event.event === 'host-hidden' && event.hidden === true);

  if (result.timedOut) {
    appendDiag({ stage: 'capture', ok: false, reason: 'timeout', mode: requestedMode, elapsedMs });
    return { status: 504, body: { ok: false, reason: 'timeout', message: '框选超时，已取消。' } };
  }

  if (payload === null) {
    const detail = tail(result.stderr || result.stdout, 800).trim();
    appendDiag({ stage: 'capture', ok: false, reason: 'no-result', mode: requestedMode, elapsedMs, exit: result.code, detail: tail(detail, 300) });
    return {
      status: 500,
      body: {
        ok: false,
        reason: 'no-result',
        message: detail === '' ? `框选器没有返回结果（退出码 ${String(result.code)}）。` : detail,
      },
    };
  }

  if (payload.ok !== true) {
    const reason = typeof payload.reason === 'string' ? payload.reason : 'failed';
    if (reason !== 'cancel') {
      appendDiag({ stage: 'capture', ok: false, reason, mode: requestedMode, elapsedMs, message: tail(String(payload.message ?? ''), 300) });
    }
    return {
      status: reason === 'cancel' ? 200 : reason === 'permission' ? 403 : 500,
      body: {
        ok: false,
        reason,
        message: typeof payload.message === 'string' ? payload.message : '',
        mode: requestedMode,
        elapsedMs,
      },
    };
  }

  if (existsSync(outPath) === false) {
    appendDiag({ stage: 'capture', ok: false, reason: 'empty', mode: requestedMode, elapsedMs });
    return { status: 500, body: { ok: false, reason: 'empty', message: '框选器没有写出图片文件。' } };
  }

  const bytes = readFileSync(outPath).byteLength;
  pruneCaptures();
  appendDiag({ stage: 'capture', ok: true, mode: requestedMode, hidden, bytes, elapsedMs });
  return {
    status: 200,
    body: {
      ok: true,
      id,
      mode: requestedMode,
      hidden,
      elapsedMs,
      url: `${ROUTE_PREFIX}/captures/${id}.png`,
      path: outPath,
      width: payload.width ?? 0,
      height: payload.height ?? 0,
      bytes,
    },
  };
}

/**
 * 组装 HTTP 处理器。
 * @param {{ logger: { info: (message: string) => void, warn: (message: string) => void } }} options 运行时依赖。
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>} 处理器。
 */
function createHandler({ logger }) {
  return async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const pathname = url.pathname;
      const method = (req.method ?? 'GET').toUpperCase();

      if (method === 'GET' && (pathname === `${ROUTE_PREFIX}/status` || pathname === `${ROUTE_PREFIX}/`)) {
        const binExists = existsSync(BINARY_PATH);
        const helper = {
          path: BINARY_PATH,
          source: SOURCE_PATH,
          exists: binExists,
          built: binExists ? statSync(BINARY_PATH).mtimeMs : null,
          sourceChanged: binExists ? statSync(SOURCE_PATH).mtimeMs > statSync(BINARY_PATH).mtimeMs : true,
        };
        sendJson(res, 200, {
          ok: true,
          plugin: 'dsh-screenshot-macos',
          platform: process.platform,
          arch: process.arch,
          electron: typeof process.versions.electron === 'string',
          buildTag: '0.1.1',
          pid: process.pid,
          helper,
          cacheRoot: CACHE_ROOT,
          diagLog: DIAG_LOG,
        });
        return;
      }

      const captureMatch = /^\/dsh-screenshot-macos\/captures\/([A-Za-z0-9-]+)\.png$/.exec(pathname);
      if (method === 'GET' && captureMatch !== null) {
        const file = path.join(CAPTURE_DIR, `shot-${captureMatch[1]}.png`);
        if (existsSync(file) === false) {
          sendJson(res, 404, { ok: false, reason: 'not-found' });
          return;
        }
        const bytes = readFileSync(file);
        res.writeHead(200, {
          'content-type': 'image/png',
          'cache-control': 'no-store',
          'content-length': bytes.byteLength,
        });
        res.end(bytes);
        return;
      }

      if (method === 'POST' && pathname === `${ROUTE_PREFIX}/capture`) {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (error) {
          sendJson(res, 400, { ok: false, reason: 'bad-request', message: String(error?.message ?? error) });
          return;
        }
        let debugRect;
        if (body.debugRect !== undefined) {
          if (DEBUG_RECT_ENABLED) {
            debugRect = body.debugRect;
          } else {
            logger.warn('dsh-screenshot-macos: debugRect 已忽略（需要 DSH_SCREENSHOT_DEBUG=1）');
          }
        }
        const result = await runCapture(body.mode, debugRect);
        sendJson(res, result.status, result.body);
        return;
      }

      if (method === 'POST' && pathname === `${ROUTE_PREFIX}/diag`) {
        let body;
        try {
          body = await readJsonBody(req);
        } catch {
          body = { raw: 'unparsed' };
        }
        appendDiag({ stage: 'client', ...body });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === 'GET' && pathname === `${ROUTE_PREFIX}/diag`) {
        const lines = Number(url.searchParams.get('lines') ?? 200);
        let text = '';
        try {
          const all = readFileSync(DIAG_LOG, 'utf8').split('\n').filter((line) => line !== '');
          text = all.slice(Number.isFinite(lines) ? -Math.max(1, Math.min(2000, lines)) : -200).join('\n');
        } catch {
          text = '';
        }
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        res.end(text);
        return;
      }

      if (method === 'POST' && pathname === `${ROUTE_PREFIX}/warmup`) {
        const prepared = await ensureHelper();
        sendJson(res, prepared.ok === true ? 200 : 503, {
          ok: prepared.ok === true,
          path: prepared.path ?? BINARY_PATH,
          built: prepared.built === true,
          reason: prepared.reason,
          message: prepared.message,
        });
        return;
      }

      sendJson(res, 404, { ok: false, reason: 'not-found', path: pathname });
    } catch (error) {
      logger.warn(`dsh-screenshot-macos: 路由处理失败：${String(error?.stack ?? error)}`);
      try {
        sendJson(res, 500, { ok: false, reason: 'internal', message: String(error?.message ?? error) });
      } catch {
        // 响应可能已经发出。
      }
    }
  };
}

/**
 * 插件入口。
 * @param {any} ctx Cordis 插件上下文。
 */
export function apply(ctx) {
  const logger = {
    info: (message) => {
      if (typeof ctx.logger?.info === 'function') ctx.logger.info(message);
    },
    warn: (message) => {
      if (typeof ctx.logger?.warn === 'function') ctx.logger.warn(message);
    },
  };

  if (process.platform !== 'darwin') {
    logger.warn('dsh-screenshot-macos: 当前平台不是 macOS，截图功能不可用。');
    return;
  }

  // 预热：启动后就把框选器编译好，别让第一次点击等 swiftc。
  ensureHelper()
    .then((prepared) => {
      if (prepared.ok === true) {
        logger.info(`dsh-screenshot-macos: 框选器就绪${prepared.built === true ? '（本次编译）' : ''}：${prepared.path ?? BINARY_PATH}`);
      } else {
        logger.warn(`dsh-screenshot-macos: 框选器不可用：${prepared.message ?? prepared.reason ?? 'unknown'}`);
      }
    })
    .catch(() => {
      // ensureHelper 自己不会抛；这里只是兜底。
    });

  ctx.inject(['webServer'], (scope) => {
    scope.effect(
      () =>
        scope.webServer.register({
          kind: 'prefix',
          path: ROUTE_PREFIX,
          handler: createHandler({ logger }),
        }),
      'dsh-screenshot-macos: 截屏路由注册',
    );
  });
}

/** 仅供离线自检：暴露内部函数（不参与运行时）。 */
export const __internals = { lastJsonLine, jsonEvents, tail };
