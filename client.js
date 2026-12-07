/**
 * dsh-screenshot-macos —— Client 半边（浏览器）。
 *
 * 本文件是**预编译产物格式**：DSH 不做运行时打包，客户端插件必须以
 * `window.__ModuleLoader__.load({ id, factory })` 的惰性 CJS 形式随包发布。
 * 只 require seed 模块（react / react-dom），不引入任何第三方包；JSX 用
 * `React.createElement` 代替，样式只用 `--dsw-*` 主题 token 并自带兜底值。
 *
 * 注册两处：
 *  1. `conversation.input.left`：输入框工具行左侧的截图按钮（点击即按默认模式
 *     截图；右侧小箭头 / 右键打开两种模式的菜单）。
 *  2. 快捷键 ⌃⌥⌘1（隐藏窗口）、⌃⌥⌘2（保留窗口）。
 *
 * 截图落地：Host 半边 `POST /dsh-screenshot-macos/capture` 拉起 native 框选器，返回
 * `{ ok, url, path }`；这里把 PNG 变成 File，经 conversation.createDrafts +
 * inputActions.addAttachments 变成真正的草稿附件（走官方上传与缩略图管线，
 * 与拖拽/粘贴图片完全同一条路）。
 *
 * @module dsh-screenshot-macos/client
 */

window.__ModuleLoader__.load({
  id: 'dsh-screenshot-macos',
  factory(require) {
    const React = require('react');
    const ReactDOM = require('react-dom');
    const h = React.createElement;
    const { useCallback, useEffect, useMemo, useRef, useState } = React;
    const createPortal = ReactDOM.createPortal;

    /* ---------------------------------------------------------------- *
     * 常量
     * ---------------------------------------------------------------- */

    /** 本地化命名空间。 */
    const NS = 'dsh-screenshot-macos';

    /** Host 路由前缀（与页面同源，桌面端由 dsh-app:// 协议转发）。 */
    const ROUTE = '/dsh-screenshot-macos';
    const CLIENT_VERSION = '0.1.1';

    /** 记住上次选用的模式。 */
    const MODE_KEY = 'dsh-screenshot-macos:mode';

    /** 默认模式：隐藏窗口（与微信/钉钉截屏的默认体感一致）。 */
    const DEFAULT_MODE = 'hide';

    /** 主题兜底色，避免 token 缺席时样式塌掉。 */
    const FALLBACK_LABEL_SECONDARY = '#6b7280';
    const FALLBACK_LABEL_PRIMARY = '#111827';
    const FALLBACK_SURFACE = '#ffffff';
    const FALLBACK_BORDER = 'rgba(127,127,127,0.22)';
    const FALLBACK_HOVER = 'rgba(127,127,127,0.14)';
    const FALLBACK_BRAND = '#3b82f6';

    /* ---------------------------------------------------------------- *
     * 文案
     * ---------------------------------------------------------------- */

    const zh = {
      'button.title': '截图',
      'button.menu': '选择截图模式',
      'menu.title': '截图',
      'mode.hide.title': '隐藏窗口后截图',
      'mode.hide.desc': '框选屏幕区域，截到的画面里不包含 DSH 窗口',
      'mode.keep.title': '保留窗口截图',
      'mode.keep.desc': 'DSH 窗口留在屏幕上，可以直接把它一起截进去',
      'menu.default': '默认',
      'menu.hint': '拖动框选区域 · Esc 取消 · 右键按钮可切换模式',
      'busy': '正在框选…',
      'error.permission': '需要「屏幕录制」权限：系统设置 → 隐私与安全性 → 屏幕录制，勾选「DeepSeek Harness」后重启应用。',
      'error.build': '截图组件不可用：需要 Xcode 或命令行工具（xcode-select --install）。',
      'error.platform': '截图功能只支持 macOS。',
      'error.timeout': '框选超时，已取消。',
      'error.noSession': '当前会话不可用，截图没有插入。',
      'error.frozen': '输入框正在发送消息，请稍后再试。',
      'error.generic': '截图失败：{0}',
      'error.insert': '截图已生成，但插入输入框失败：{0}',
      'inserted': '已插入截图',
    };

    const en = {
      'button.title': 'Screenshot',
      'button.menu': 'Choose capture mode',
      'menu.title': 'Screenshot',
      'mode.hide.title': 'Capture without this window',
      'mode.hide.desc': 'Pick a screen region; the DSH window is left out of the image',
      'mode.keep.title': 'Capture with window visible',
      'mode.keep.desc': 'The DSH window stays on screen, so you can include it',
      'menu.default': 'Default',
      'menu.hint': 'Drag to select · Esc cancels · Right-click the button to switch',
      'busy': 'Selecting…',
      'error.permission': 'Screen Recording permission is required: System Settings → Privacy & Security → Screen Recording, enable DeepSeek Harness, then restart.',
      'error.build': 'The capture helper is unavailable: Xcode or Command Line Tools are required (xcode-select --install).',
      'error.platform': 'Screenshots are only supported on macOS.',
      'error.timeout': 'Selection timed out and was cancelled.',
      'error.noSession': 'This session is unavailable, so the screenshot was not inserted.',
      'error.frozen': 'The composer is busy sending a message. Try again in a moment.',
      'error.generic': 'Screenshot failed: {0}',
      'error.insert': 'The screenshot was captured but could not be inserted: {0}',
      'inserted': 'Screenshot inserted',
    };

    /* ---------------------------------------------------------------- *
     * 样式
     * ---------------------------------------------------------------- */

    const CSS = `
.dsh-shot-group{display:inline-flex;align-items:center;gap:0;height:28px;margin:0 1px;flex:0 0 auto}
.dsh-shot-btn,.dsh-shot-caret{appearance:none;-webkit-appearance:none;display:inline-flex;align-items:center;justify-content:center;padding:0;margin:0;border:0;background:transparent;color:var(--dsw-alias-label-secondary,${FALLBACK_LABEL_SECONDARY});cursor:pointer;border-radius:8px;transition:background-color 120ms ease,color 120ms ease,transform 120ms ease}
.dsh-shot-btn{width:28px;height:28px}
.dsh-shot-caret{width:13px;height:28px;border-radius:6px;opacity:.75}
.dsh-shot-btn:hover:not(:disabled),.dsh-shot-caret:hover{background:var(--dsw-alias-bg-layer-2,${FALLBACK_HOVER});color:var(--dsw-alias-label-primary,${FALLBACK_LABEL_PRIMARY});opacity:1}
.dsh-shot-btn:active:not(:disabled),.dsh-shot-caret:active{transform:scale(.94)}
.dsh-shot-btn:disabled{cursor:progress}
.dsh-shot-btn:focus-visible,.dsh-shot-caret:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,${FALLBACK_BRAND});outline-offset:1px}
.dsh-shot-spin{width:14px;height:14px;border:1.5px solid currentColor;border-top-color:transparent;border-radius:50%;animation:dsh-shot-spin .8s linear infinite}
@keyframes dsh-shot-spin{from{transform:rotate(0)}to{transform:rotate(360deg)}}
.dsh-shot-menu{position:fixed;z-index:2147483000;padding:6px;border-radius:12px;border:1px solid var(--dsw-alias-border-l1,${FALLBACK_BORDER});background:var(--dsw-alias-bg-overlay,${FALLBACK_SURFACE});box-shadow:0 18px 44px rgba(0,0,0,.20),0 2px 8px rgba(0,0,0,.08);color:var(--dsw-alias-label-primary,${FALLBACK_LABEL_PRIMARY});font-family:inherit;box-sizing:border-box;overflow:auto}
.dsh-shot-menu-title{padding:6px 10px 4px;font-size:11px;font-weight:600;letter-spacing:.02em;color:var(--dsw-alias-label-secondary,${FALLBACK_LABEL_SECONDARY})}
.dsh-shot-item{display:flex;align-items:flex-start;gap:10px;width:100%;padding:8px 10px;border:0;border-radius:8px;background:transparent;text-align:left;cursor:pointer;color:inherit;font:inherit}
.dsh-shot-item:hover{background:var(--dsw-alias-bg-layer-2,${FALLBACK_HOVER})}
.dsh-shot-item-icon{display:flex;align-items:center;justify-content:center;width:22px;height:22px;flex:0 0 22px;margin-top:1px;color:var(--dsw-alias-label-secondary,${FALLBACK_LABEL_SECONDARY})}
.dsh-shot-item-body{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.dsh-shot-item-title{display:flex;align-items:center;gap:6px;font-size:13px;line-height:18px;font-weight:500}
.dsh-shot-item-desc{font-size:11.5px;line-height:16px;color:var(--dsw-alias-label-secondary,${FALLBACK_LABEL_SECONDARY})}
.dsh-shot-badge{font-size:10px;line-height:14px;padding:0 5px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,${FALLBACK_HOVER});color:var(--dsw-alias-label-secondary,${FALLBACK_LABEL_SECONDARY})}
.dsh-shot-kbd{font-size:10.5px;line-height:14px;padding:1px 5px;border-radius:5px;border:1px solid var(--dsw-alias-border-l1,${FALLBACK_BORDER});color:var(--dsw-alias-label-secondary,${FALLBACK_LABEL_SECONDARY});font-variant-numeric:tabular-nums;white-space:nowrap}
.dsh-shot-check{display:flex;align-items:center;color:var(--dsw-alias-brand-primary,${FALLBACK_BRAND})}
.dsh-shot-hint{padding:6px 10px 4px;margin-top:4px;border-top:1px solid var(--dsw-alias-border-l1,${FALLBACK_BORDER});font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary,${FALLBACK_LABEL_SECONDARY})}
.dsh-shot-toast{position:fixed;z-index:2147483001;left:50%;bottom:28px;transform:translateX(-50%);box-sizing:border-box;max-width:min(560px,calc(100vw - 32px));padding:10px 13px;border-radius:10px;background:rgba(24,24,27,.95);color:#fff;font-size:12.5px;line-height:18px;box-shadow:0 14px 36px rgba(0,0,0,.30);white-space:pre-wrap;word-break:break-word}
.dsh-shot-toast[data-tone="error"]{border:1px solid var(--dsw-alias-state-error-primary,#f04438)}
`;

    /* ---------------------------------------------------------------- *
     * 图标
     * ---------------------------------------------------------------- */

    const ICON_PROPS = {
      width: 16,
      height: 16,
      viewBox: '0 0 16 16',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.4,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
      focusable: 'false',
    };

    const SCREENSHOT_ICON = h(
      'svg',
      ICON_PROPS,
      h('path', { d: 'M2.2 5.4V3.4a1.2 1.2 0 0 1 1.2-1.2h2' }),
      h('path', { d: 'M10.6 2.2h2a1.2 1.2 0 0 1 1.2 1.2v2' }),
      h('path', { d: 'M13.8 10.6v2a1.2 1.2 0 0 1-1.2 1.2h-2' }),
      h('path', { d: 'M5.4 13.8h-2a1.2 1.2 0 0 1-1.2-1.2v-2' }),
      h('circle', { cx: 8, cy: 8, r: 2.1 }),
    );

    const CHEVRON_ICON = h(
      'svg',
      {
        width: 9,
        height: 9,
        viewBox: '0 0 10 10',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      },
      h('path', { d: 'M2.5 4.2 5 6.7l2.5-2.5' }),
    );

    const HIDE_ICON = h(
      'svg',
      { ...ICON_PROPS, width: 15, height: 15 },
      h('path', { d: 'M1.8 8S4.1 3.9 8 3.9 14.2 8 14.2 8 11.9 12.1 8 12.1 1.8 8 1.8 8Z' }),
      h('path', { d: 'm2.6 13.4 10.8-10.8' }),
      h('circle', { cx: 8, cy: 8, r: 1.5 }),
    );

    const KEEP_ICON = h(
      'svg',
      { ...ICON_PROPS, width: 15, height: 15 },
      h('rect', { x: 1.9, y: 3.1, width: 12.2, height: 9.8, rx: 1.6 }),
      h('path', { d: 'M1.9 6.1h12.2' }),
      h('circle', { cx: 4.1, cy: 4.6, r: .45, fill: 'currentColor', stroke: 'none' }),
    );

    const CHECK_ICON = h(
      'svg',
      {
        width: 12,
        height: 12,
        viewBox: '0 0 12 12',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      },
      h('path', { d: 'M2.2 6.4 4.7 8.9 9.8 3.3' }),
    );

    /* ---------------------------------------------------------------- *
     * 运行时状态（apply 时注入）
     * ---------------------------------------------------------------- */

    /** apply 时捕获的 cordis 上下文，用于惰性取 conversation / sessions / locale。 */
    let pluginContext = null;

    /** 最近一次渲染得到的操作入口，供全局快捷键复用。 */
    const launcher = { run: null };

    /**
     * 取当前 cordis 服务（可能缺席，调用方必须判空）。
     * @param {string} key 服务名。
     * @returns {any} 服务实例或 undefined。
     */
    function service(key) {
      const ctx = pluginContext;
      if (ctx === null || typeof ctx.get !== 'function') return undefined;
      try {
        return ctx.get(key);
      } catch {
        return undefined;
      }
    }

    /**
     * 读取上次使用的模式。
     * @returns {'hide' | 'keep'} 模式。
     */
    function readMode() {
      try {
        const stored = window.localStorage.getItem(MODE_KEY);
        return stored === 'keep' ? 'keep' : DEFAULT_MODE;
      } catch {
        return DEFAULT_MODE;
      }
    }

    /**
     * 记住模式。
     * @param {'hide' | 'keep'} mode 模式。
     * @returns {void}
     */
    function writeMode(mode) {
      try {
        window.localStorage.setItem(MODE_KEY, mode);
      } catch {
        // 隐私模式下 localStorage 可能不可写。
      }
    }

    /**
     * 上报一条诊断信息（Host 侧写入 diag.log）。
     * @param {Record<string, unknown>} payload 诊断负载。
     * @returns {void}
     */
    function reportDiag(payload) {
      try {
        void fetch(`${ROUTE}/diag`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          keepalive: true,
        }).catch(() => {});
      } catch {
        // 诊断永远不该影响主流程。
      }
    }

    /**
     * 取回截图的二进制。
     * @param {Record<string, unknown>} payload Host 返回的结果。
     * @returns {Promise<Blob>} PNG Blob。
     */
    async function fetchShot(payload) {
      if (typeof payload.url === 'string' && payload.url !== '') {
        const response = await fetch(payload.url, { cache: 'no-store' });
        if (response.ok !== true) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        if (blob.size === 0) throw new Error('empty image');
        return blob;
      }
      throw new Error('no image url');
    }

    /**
     * 把截图插入草稿：优先走官方草稿附件管线，退化成 @路径 文本。
     * @param {Record<string, unknown>} payload Host 返回的结果。
     * @param {string} sessionId 当前会话。
     * @param {any} inputActions 输入框动作集。
     * @returns {Promise<'drafts' | 'mention'>} 采用的插入方式。
     */
    async function insertShot(payload, sessionId, inputActions) {
      const blob = await fetchShot(payload);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const file = new File([blob], `screenshot-${stamp}.png`, { type: 'image/png' });

      const conversation = service('conversation');
      const sessions = service('sessions');
      const binding = typeof sessionId === 'string' && sessionId !== '' && sessions !== undefined && typeof sessions?.binding === 'function'
        ? sessions.binding(sessionId)
        : undefined;
      if (binding === undefined) {
        // 拿不到会话不再直接判死：跳过草稿管线，退化成 @ 路径文本（见函数末尾）。
        reportDiag({ stage: 'insert', note: 'no-session', path: typeof payload.path === 'string' ? payload.path : null });
      }

      if (binding !== undefined && conversation !== undefined && typeof conversation?.createDrafts === 'function') {
        const drafts = conversation.createDrafts(sessionId, [file], true);
        const ids = Array.isArray(drafts) ? drafts.map((draft) => draft?.id).filter((id) => typeof id === 'string') : [];
        const attached =
          ids.length > 0 &&
          inputActions !== undefined &&
          typeof inputActions.addAttachments === 'function' &&
          inputActions.addAttachments(ids) === true;
        if (attached) {
          reportDiag({ stage: 'insert', via: 'drafts', ok: true, count: ids.length, width: payload.width, height: payload.height });
          return 'drafts';
        }
        try {
          if (typeof conversation.releaseDraftAttachments === 'function' && Array.isArray(drafts)) {
            conversation.releaseDraftAttachments(drafts);
          }
        } catch {
          // 回收失败不阻塞退路。
        }
      }

      if (inputActions !== undefined && typeof inputActions.insertText === 'function' && typeof payload.path === 'string') {
        // insertText(text, span) 必须带 TokenSpan：只传文本时输入框会读 span.draftRev 抛 TypeError。
        const span = typeof inputActions.captureInsertion === 'function' ? inputActions.captureInsertion() : undefined;
        if (span !== undefined && span !== null) {
          const inserted = inputActions.insertText(`@${payload.path} `, span);
          if (inserted === true) {
            reportDiag({ stage: 'insert', via: 'mention', ok: true, path: payload.path });
            return 'mention';
          }
        }
      }
      // 两条路都断了：把落盘路径带回文案，至少让用户能手动引用。
      throw new Error(typeof payload.path === 'string' ? `insert-unavailable: ${payload.path}` : 'insert-unavailable');
    }

    /* ---------------------------------------------------------------- *
     * 组件
     * ---------------------------------------------------------------- */

    /**
     * 输入框工具行里的截图按钮 + 模式菜单。
     * @param {Record<string, any>} props slot 注入的属性。
     * @returns {any} React 节点。
     */
    function ScreenshotButton(props) {
      const inputActions = props?.inputActions;
      // sessionId 由 register 的 inject(sessionId) 平铺进来；槽位自身的 render props 里没有它。
      const sessionId = props?.sessionId;
      const t = props?.t ?? ((key) => key);

      const useInput = typeof props?.useInput === 'function' ? props.useInput : null;
      const phase = useInput === null ? 'plain' : useInput((state) => state?.phase ?? 'plain');

      const [busy, setBusy] = useState(false);
      const [menuOpen, setMenuOpen] = useState(false);
      const [notice, setNotice] = useState(null);
      const [mode, setMode] = useState(readMode);
      const busyRef = useRef(false);
      const buttonRef = useRef(null);
      const menuRef = useRef(null);
      const [anchor, setAnchor] = useState(null);

      /**
       * 统一失败文案。
       * @param {Record<string, any> | null} payload Host 返回的失败负载。
       * @param {any} error 本地异常。
       * @returns {string} 展示文本。
       */
      const describe = useCallback(
        (payload, error) => {
          const reason = typeof payload?.reason === 'string' ? payload.reason : null;
          if (reason === 'permission') return t('error.permission');
          if (reason === 'helper-unavailable') {
            const detail = typeof payload?.message === 'string' ? payload.message : '';
            return detail === '' ? t('error.build') : `${t('error.build')}\n${detail}`;
          }
          if (reason === 'unsupported-platform') return t('error.platform');
          if (reason === 'timeout') return t('error.timeout');
          if (reason === 'no-session') return t('error.noSession');
          if (reason === 'insert-unavailable' || reason === 'busy') return t('error.frozen');
          if (reason === 'insert') return t('error.insert', String(error?.cause ?? error?.message ?? reason));
          if (typeof payload?.message === 'string' && payload.message !== '') return t('error.generic', payload.message);
          return t('error.generic', String(error?.message ?? error ?? reason ?? 'unknown'));
        },
        [t],
      );

      /**
       * 跑一次截图并插入。
       * @param {'hide' | 'keep'} nextMode 目标模式。
       * @returns {Promise<void>} 完成。
       */
      const run = useCallback(
        async (nextMode, options) => {
          if (busyRef.current) return;
          busyRef.current = true;
          setBusy(true);
          setMenuOpen(false);
          setNotice(null);
          writeMode(nextMode);
          setMode(nextMode);
          reportDiag({ stage: 'click', mode: nextMode, phase });
          try {
            const response = await fetch(`${ROUTE}/capture`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(options?.debugRect === undefined
                ? { mode: nextMode }
                : { mode: nextMode, debugRect: options.debugRect }),
            });
            let payload = null;
            try {
              payload = await response.json();
            } catch {
              payload = null;
            }
            if (payload?.ok !== true) {
              if (payload?.reason === 'cancel') return;
              setNotice({ tone: 'error', text: describe(payload, null) });
              reportDiag({ stage: 'capture', ok: false, reason: payload?.reason ?? 'bad-response', status: response.status });
              return;
            }
            try {
              const via = await insertShot(payload, sessionId, inputActions);
              if (via === 'mention') setNotice({ tone: 'info', text: t('inserted') });
            } catch (insertError) {
              setNotice({ tone: 'error', text: describe({ reason: 'insert' }, insertError) });
              reportDiag({ stage: 'insert', ok: false, error: String(insertError?.message ?? insertError) });
            }
          } catch (error) {
            setNotice({ tone: 'error', text: describe(null, error) });
            reportDiag({ stage: 'capture', ok: false, error: String(error?.message ?? error) });
          } finally {
            busyRef.current = false;
            setBusy(false);
          }
        },
        [describe, inputActions, phase, sessionId, t],
      );

      // 让全局快捷键能复用当前会话的入口。
      useEffect(() => {
        launcher.run = run;
        return () => {
          if (launcher.run === run) launcher.run = null;
        };
      }, [run]);

      // 菜单打开时定位到按钮上方。
      const openMenu = useCallback(() => {
        const rect = buttonRef.current?.getBoundingClientRect?.();
        if (rect !== undefined && rect !== null) {
          const width = Math.min(320, Math.max(264, window.innerWidth - 24));
          const left = Math.min(Math.max(8, rect.left - 6), Math.max(8, window.innerWidth - width - 8));
          const bottom = Math.max(8, window.innerHeight - rect.top + 8);
          setAnchor({ left, bottom, width });
        } else {
          setAnchor({ left: 16, bottom: 96, width: 288 });
        }
        setMenuOpen((current) => !current);
      }, []);

      // 点外部 / Esc 关闭菜单。
      useEffect(() => {
        if (menuOpen !== true) return undefined;
        const onPointerDown = (event) => {
          const target = event.target;
          if (menuRef.current !== null && menuRef.current.contains(target)) return;
          if (buttonRef.current !== null && buttonRef.current.contains(target)) return;
          setMenuOpen(false);
        };
        const onKeyDown = (event) => {
          if (event.key === 'Escape') setMenuOpen(false);
        };
        document.addEventListener('pointerdown', onPointerDown, true);
        document.addEventListener('keydown', onKeyDown, true);
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true);
          document.removeEventListener('keydown', onKeyDown, true);
        };
      }, [menuOpen]);

      // 提示条自动消失。
      useEffect(() => {
        if (notice === null) return undefined;
        const timer = window.setTimeout(() => setNotice(null), notice.tone === 'error' ? 9000 : 3200);
        return () => window.clearTimeout(timer);
      }, [notice]);

      const keepFocus = useCallback((event) => {
        // 与官方工具行按钮一致：不把焦点从编辑器抢走，回车仍然发给输入框。
        event.preventDefault();
      }, []);

      const choose = useCallback(
        (nextMode) => (event) => {
          event.preventDefault();
          event.stopPropagation();
          void run(nextMode);
        },
        [run],
      );

      const modes = [
        { key: 'hide', icon: HIDE_ICON, title: t('mode.hide.title'), desc: t('mode.hide.desc'), kbd: '⌃⌥⌘1' },
        { key: 'keep', icon: KEEP_ICON, title: t('mode.keep.title'), desc: t('mode.keep.desc'), kbd: '⌃⌥⌘2' },
      ];

      const menu =
        menuOpen !== true
          ? null
          : createPortal(
              h(
                'div',
                {
                  ref: menuRef,
                  className: 'dsh-shot-menu',
                  role: 'menu',
                  style: anchor === null ? { left: 16, bottom: 96 } : { left: anchor.left, bottom: anchor.bottom, width: anchor.width },
                  onContextMenu: (event) => event.preventDefault(),
                },
                h('div', { className: 'dsh-shot-menu-title' }, t('menu.title')),
                modes.map((entry) =>
                  h(
                    'button',
                    {
                      key: entry.key,
                      type: 'button',
                      role: 'menuitem',
                      className: 'dsh-shot-item',
                      onMouseDown: keepFocus,
                      onClick: choose(entry.key),
                    },
                    h('span', { className: 'dsh-shot-item-icon' }, entry.icon),
                    h(
                      'span',
                      { className: 'dsh-shot-item-body' },
                      h(
                        'span',
                        { className: 'dsh-shot-item-title' },
                        entry.title,
                        mode === entry.key ? h('span', { className: 'dsh-shot-badge' }, t('menu.default')) : null,
                        mode === entry.key ? h('span', { className: 'dsh-shot-check' }, CHECK_ICON) : null,
                      ),
                      h('span', { className: 'dsh-shot-item-desc' }, entry.desc),
                    ),
                    h('span', { className: 'dsh-shot-kbd' }, entry.kbd),
                  ),
                ),
                h('div', { className: 'dsh-shot-hint' }, t('menu.hint')),
              ),
              document.body,
            );

      const toast =
        notice === null
          ? null
          : createPortal(
              h('div', { className: 'dsh-shot-toast', 'data-tone': notice.tone, role: 'status' }, notice.text),
              document.body,
            );

      return h(
        'div',
        { className: 'dsh-shot-group' },
        h(
          'button',
          {
            ref: buttonRef,
            type: 'button',
            className: 'dsh-shot-btn',
            title: busy ? t('busy') : `${t('button.title')} · ${mode === 'keep' ? t('mode.keep.title') : t('mode.hide.title')}`,
            'aria-label': busy ? t('busy') : t('button.title'),
            'aria-busy': busy ? 'true' : 'false',
            disabled: busy,
            onMouseDown: keepFocus,
            onClick: () => {
              void run(mode);
            },
            onContextMenu: (event) => {
              event.preventDefault();
              openMenu();
            },
          },
          busy ? h('span', { className: 'dsh-shot-spin' }) : SCREENSHOT_ICON,
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-shot-caret',
            title: t('button.menu'),
            'aria-label': t('button.menu'),
            'aria-haspopup': 'menu',
            'aria-expanded': menuOpen ? 'true' : 'false',
            onMouseDown: keepFocus,
            onClick: openMenu,
            onContextMenu: (event) => {
              event.preventDefault();
              openMenu();
            },
          },
          CHEVRON_ICON,
        ),
        menu,
        toast,
      );
    }

    /* ---------------------------------------------------------------- *
     * 插件体
     * ---------------------------------------------------------------- */

    const inject = ['slots'];

    /**
     * 插件入口。
     * @param {any} ctx 受限 cordis 上下文。
     * @returns {void}
     */
    function apply(ctx) {
      reportDiag({ stage: 'client-load', version: CLIENT_VERSION });

      pluginContext = ctx;

      const locale = typeof ctx.get === 'function' ? ctx.get('locale') : undefined;
      if (locale !== undefined && typeof locale?.register === 'function') {
        ctx.effect(() => locale.register(NS, { zh, en }), 'dsh-screenshot-macos: dictionaries');
      }

      ctx.effect(() => {
        const style = document.createElement('style');
        style.setAttribute('data-plugin', NS);
        style.textContent = CSS;
        document.head.appendChild(style);
        return () => {
          style.remove();
        };
      }, 'dsh-screenshot-macos: styles');

      // 翻译函数：优先走 locale 服务；缺席时退化成内置中英文。
      const translate = locale !== undefined && typeof locale?.bind === 'function'
        ? (() => {
            try {
              return locale.bind(NS);
            } catch {
              return null;
            }
          })()
        : null;
      const fallbackDict = /^zh\b/i.test(String(navigator.language ?? '')) ? zh : en;
      const t = (key, ...args) => {
        let value;
        if (translate !== null) {
          try {
            value = translate(key, ...args);
          } catch {
            value = undefined;
          }
        }
        if (typeof value !== 'string' || value === key) {
          const raw = fallbackDict[key] ?? en[key] ?? key;
          value = typeof raw === 'function' ? raw(...args) : raw;
        }
        return typeof value === 'string' ? value.replace(/\{(\d+)\}/g, (match, index) => String(args[Number(index)] ?? match)) : key;
      };

      ctx.slots.inject('conversation.input.left', () =>
        ctx.slots.register(
          {
            name: 'conversation.input.left',
            id: 'dsh-screenshot-macos',
            order: 20,
            locale: NS,
            label: () => t('button.title'),
            // scope:'session' 的住客只能靠 inject 拿到 sessionId：InputBar 渲染该槽位时
            // 传的是空对象（skeleton/InputBar.tsx:534），props.sessionId 恒为 undefined。
            inject: (sessionId) => ({ sessionId: typeof sessionId === 'string' ? sessionId : undefined }),
          },
          (props) => ScreenshotButton({ ...props, t }),
        ),
      );

      // ⌃⌥⌘1 / ⌃⌥⌘2：与 native 框选器同一套动作，只是入口在键盘上。
      ctx.effect(() => {
        const onKeyDown = (event) => {
          if (event.ctrlKey !== true || event.altKey !== true || event.metaKey !== true || event.shiftKey === true) return;
          const isHide = event.code === 'Digit1' || event.code === 'Numpad1';
          const isKeep = event.code === 'Digit2' || event.code === 'Numpad2';
          if (isHide !== true && isKeep !== true) return;
          const run = launcher.run;
          if (typeof run !== 'function') return;
          event.preventDefault();
          event.stopPropagation();
          void run(isHide === true ? 'hide' : 'keep');
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => {
          window.removeEventListener('keydown', onKeyDown, true);
        };
      }, 'dsh-screenshot-macos: shortcuts');

      // 调试入口：控制台里 __dshScreenshot.run('hide'|'keep') 可复跑一次。
      try {
        Object.defineProperty(window, '__dshScreenshot', {
          configurable: true,
          value: {
            version: '0.1.1',
            run: (mode) => launcher.run?.(mode === 'keep' ? 'keep' : 'hide'),
            mode: () => readMode(),
            report: reportDiag,
          },
        });
      } catch {
        // 定义失败不影响功能。
      }
    }

    return { inject, apply, __internals: { NS, ROUTE, MODE_KEY, DEFAULT_MODE } };
  },
});
