(function () {
  const STORAGE_KEY = 'codex-workspace-bridge:display-preferences';
  const DEFAULT_AUTO_REFRESH_MS = 30000;
  const AUTO_REFRESH_OPTIONS = [
    { value: 0, label: '关闭' },
    { value: 15000, label: '每 15 秒' },
    { value: 30000, label: '每 30 秒' },
    { value: 60000, label: '每 60 秒' },
  ];
  const AUTO_REFRESH_VALUES = new Set(AUTO_REFRESH_OPTIONS.map((option) => option.value));

  const CSS = `
.cwb-root {
  --cwb-bg: #ffffff;
  --cwb-bg-subtle: #f6f8fa;
  --cwb-bg-hover: #eef2f6;
  --cwb-border: #d8dee4;
  --cwb-border-strong: #c5ccd3;
  --cwb-text: #1f2328;
  --cwb-muted: #656d76;
  --cwb-accent: #0969da;
  --cwb-accent-soft: rgba(9, 105, 218, 0.1);
  --cwb-success: #1a7f37;
  --cwb-success-soft: rgba(26, 127, 55, 0.12);
  --cwb-warn: #9a6700;
  --cwb-warn-soft: rgba(154, 103, 0, 0.13);
  --cwb-danger: #cf222e;
  --cwb-danger-soft: rgba(207, 34, 46, 0.1);
  color: var(--cwb-text);
  background: var(--cwb-bg);
  border: 1px solid var(--cwb-border);
  border-radius: 12px;
  padding: 16px;
  box-sizing: border-box;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif;
  font-size: 13px;
  line-height: 1.5;
}
.cwb-root *, .cwb-root *::before, .cwb-root *::after { box-sizing: border-box; }
.cwb-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.cwb-title { margin: 0; font-size: 15px; font-weight: 650; letter-spacing: -0.01em; }
.cwb-subtitle { margin: 2px 0 0; color: var(--cwb-muted); font-size: 12px; }
.cwb-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.cwb-button, .cwb-select {
  font: inherit;
  color: var(--cwb-text);
  background: var(--cwb-bg);
  border: 1px solid var(--cwb-border-strong);
  border-radius: 8px;
  padding: 5px 10px;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}
.cwb-button:hover:not(:disabled), .cwb-select:hover:not(:disabled) { background: var(--cwb-bg-hover); }
.cwb-button:disabled { opacity: 0.55; cursor: default; }
.cwb-button:focus-visible, .cwb-select:focus-visible, .cwb-checkbox:focus-visible { outline: 2px solid var(--cwb-accent); outline-offset: 2px; }
.cwb-select { padding-right: 24px; }
.cwb-meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px; margin-top: 14px; }
.cwb-card { background: var(--cwb-bg-subtle); border: 1px solid var(--cwb-border); border-radius: 10px; padding: 10px 12px; }
.cwb-card-label { color: var(--cwb-muted); font-size: 11px; font-weight: 600; letter-spacing: 0.02em; }
.cwb-card-value { margin-top: 4px; display: flex; align-items: center; gap: 6px; font-weight: 600; }
.cwb-card-note { margin-top: 3px; color: var(--cwb-muted); font-size: 11px; }
.cwb-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--cwb-muted); flex: 0 0 auto; }
.cwb-dot-running { background: var(--cwb-success); box-shadow: 0 0 0 3px var(--cwb-success-soft); }
.cwb-dot-starting { background: var(--cwb-warn); }
.cwb-dot-stopped { background: var(--cwb-muted); }
.cwb-dot-error { background: var(--cwb-danger); }
.cwb-section-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin: 16px 0 8px; flex-wrap: wrap; }
.cwb-section-title { font-size: 12px; font-weight: 650; color: var(--cwb-muted); letter-spacing: 0.02em; }
.cwb-filter-toggle { font-size: 12px; }
.cwb-filter-panel { margin-bottom: 10px; padding: 10px 12px; border: 1px solid var(--cwb-border); border-radius: 10px; background: var(--cwb-bg-subtle); }
.cwb-filter-note { margin: 0 0 8px; color: var(--cwb-muted); font-size: 11px; }
.cwb-filter-list { display: flex; flex-direction: column; gap: 4px; }
.cwb-filter-item { display: flex; align-items: center; gap: 8px; cursor: pointer; }
.cwb-checkbox { accent-color: var(--cwb-accent); }
.cwb-list { display: flex; flex-direction: column; gap: 8px; }
.cwb-item { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 10px 12px; border: 1px solid var(--cwb-border); border-radius: 10px; background: var(--cwb-bg); }
.cwb-item-title { font-weight: 600; min-width: 0; overflow-wrap: anywhere; }
.cwb-chips { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.cwb-chip { display: inline-flex; align-items: center; border-radius: 999px; padding: 1px 8px; font-size: 11px; font-weight: 600; white-space: nowrap; }
.cwb-chip-neutral { color: var(--cwb-muted); background: var(--cwb-bg-subtle); border: 1px solid var(--cwb-border); }
.cwb-chip-accent { color: var(--cwb-accent); background: var(--cwb-accent-soft); }
.cwb-chip-success { color: var(--cwb-success); background: var(--cwb-success-soft); }
.cwb-chip-warn { color: var(--cwb-warn); background: var(--cwb-warn-soft); }
.cwb-chip-danger { color: var(--cwb-danger); background: var(--cwb-danger-soft); }
.cwb-state { display: flex; flex-direction: column; align-items: center; gap: 6px; text-align: center; padding: 26px 12px; color: var(--cwb-muted); border: 1px dashed var(--cwb-border-strong); border-radius: 10px; background: var(--cwb-bg-subtle); }
.cwb-state-title { color: var(--cwb-text); font-weight: 600; }
.cwb-state-detail { max-width: 420px; font-size: 12px; }
.cwb-error { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-top: 10px; padding: 9px 12px; border: 1px solid var(--cwb-danger); border-radius: 10px; color: var(--cwb-danger); background: var(--cwb-danger-soft); }
.cwb-footer { margin-top: 12px; color: var(--cwb-muted); font-size: 11px; display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.cwb-spinner { width: 16px; height: 16px; border: 2px solid var(--cwb-border-strong); border-top-color: var(--cwb-accent); border-radius: 50%; animation: cwb-spin 800ms linear infinite; }
@keyframes cwb-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .cwb-spinner { animation: none; } }
@media (prefers-color-scheme: dark) {
  .cwb-root {
    --cwb-bg: #161b22;
    --cwb-bg-subtle: #1f242c;
    --cwb-bg-hover: #292f37;
    --cwb-border: #30363d;
    --cwb-border-strong: #3d444d;
    --cwb-text: #e6edf3;
    --cwb-muted: #8b949e;
    --cwb-accent: #58a6ff;
    --cwb-accent-soft: rgba(88, 166, 255, 0.15);
    --cwb-success: #3fb950;
    --cwb-success-soft: rgba(63, 185, 80, 0.15);
    --cwb-warn: #d29922;
    --cwb-warn-soft: rgba(210, 153, 34, 0.16);
    --cwb-danger: #f85149;
    --cwb-danger-soft: rgba(248, 81, 73, 0.15);
  }
}
[data-theme="dark"] .cwb-root, [data-color-scheme="dark"] .cwb-root, .dark .cwb-root {
  --cwb-bg: #161b22;
  --cwb-bg-subtle: #1f242c;
  --cwb-bg-hover: #292f37;
  --cwb-border: #30363d;
  --cwb-border-strong: #3d444d;
  --cwb-text: #e6edf3;
  --cwb-muted: #8b949e;
  --cwb-accent: #58a6ff;
  --cwb-accent-soft: rgba(88, 166, 255, 0.15);
  --cwb-success: #3fb950;
  --cwb-success-soft: rgba(63, 185, 80, 0.15);
  --cwb-warn: #d29922;
  --cwb-warn-soft: rgba(210, 153, 34, 0.16);
  --cwb-danger: #f85149;
  --cwb-danger-soft: rgba(248, 81, 73, 0.15);
}
`;

  function getStorage() {
    try {
      if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
    } catch {
      // Storage can be blocked by browser privacy settings.
    }
    return null;
  }

  function loadPreferences() {
    const fallback = { autoRefreshMs: DEFAULT_AUTO_REFRESH_MS, hiddenKeys: [] };
    const storage = getStorage();
    if (!storage) return fallback;
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return fallback;
      const autoRefreshMs = AUTO_REFRESH_VALUES.has(parsed.autoRefreshMs)
        ? parsed.autoRefreshMs
        : DEFAULT_AUTO_REFRESH_MS;
      const hiddenKeys = Array.isArray(parsed.hiddenKeys)
        ? parsed.hiddenKeys.filter((key) => typeof key === 'string' && key.length > 0).slice(0, 500)
        : [];
      return { autoRefreshMs, hiddenKeys };
    } catch {
      return fallback;
    }
  }

  function savePreferences(preferences) {
    const storage = getStorage();
    if (!storage) return;
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    } catch {
      // Display preferences are best-effort only.
    }
  }

  function formatTimestamp(value) {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    try {
      return new Intl.DateTimeFormat('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(date);
    } catch {
      return date.toLocaleString();
    }
  }

  function priorityChip(priority) {
    if (typeof priority !== 'string' || priority.length === 0) {
      return { text: '优先级未知', tone: 'neutral' };
    }
    const labels = { high: '高优先级', medium: '中优先级', low: '低优先级' };
    const tones = { high: 'danger', medium: 'accent', low: 'success' };
    return {
      text: labels[priority] || `优先级：${priority}`,
      tone: tones[priority] || 'neutral',
    };
  }

  function serviceLabel(service) {
    const state = service && typeof service.state === 'string' ? service.state : 'unknown';
    if (state === 'running') return { text: '工作区服务运行中', dot: 'running' };
    if (state === 'starting') return { text: '工作区服务启动中', dot: 'starting' };
    if (state === 'error') return { text: '工作区服务异常', dot: 'error' };
    if (state === 'stopped') return { text: '工作区服务已停止', dot: 'stopped' };
    return { text: '工作区服务状态未知', dot: 'stopped' };
  }

  window.__ModuleLoader__.load({
    id: 'codex-workspace-bridge',
    factory: (require) => {
      const React = require('react');
      const h = React.createElement;

      function createComponent(ctx) {
        return function CodexWorkspaceBridgePanel() {
          const [state, setState] = React.useState({
            loading: true,
            refreshing: false,
            value: null,
            error: null,
          });
          const [preferences, setPreferences] = React.useState(loadPreferences);
          const [filtersOpen, setFiltersOpen] = React.useState(false);
          const [release, setRelease] = React.useState(null);
          const [install, setInstall] = React.useState('');
          const installing = React.useRef(false);
          React.useEffect(() => {
            let disposed = false;
            async function check() {
              try {
                const reply = await ctx.connection.rpc.call('/codex-workspace-bridge', 'release', {});
                if (!disposed) setRelease(reply.ok ? reply.value : {});
              } catch {
                if (!disposed) setRelease({});
              }
            }
            check();
            const timer = setInterval(check, 15 * 60_000);
            return () => { disposed = true; clearInterval(timer); };
          }, [ctx]);

          async function upgrade() {
            if (installing.current || !/^[a-f0-9]{40}$/.test(release?.commit) ||
                !/^\d+\.\d+\.\d+$/.test(release.latest)) return;
            installing.current = true;
            setInstall('正在更新…');
            try {
              const reply = await ctx.remote.pluginManager.updateBundle(
                'codex-workspace-bridge', release.latest,
                {spec: 'github:wyf-1116/codex-workspace-bridge#' + release.commit},
              );
              const change = reply.ok && reply.value;
              const outcome = change?.result?.application;
              if (change?.step === 'install' && ['applied','restart-required'].includes(outcome)) {
                setInstall(outcome === 'applied' ? '已更新，请重新打开详情页' : '更新已安装，重启 Harness 生效');
                return;
              }
              if (change?.restore) {
                setInstall(['applied','restart-required'].includes(change.restore.application)
                  ? '更新失败，已恢复旧版' : '恢复失败，请在插件管理器检查安装状态');
              } else {
                setInstall('更新未完成，请检查网络及安装来源是否固定到 Git 提交');
              }
            } catch {
              setInstall('连接中断，请重新打开详情页核对版本');
            }
            installing.current = false;
          }

          const requestIdRef = React.useRef(0);
          const abortRef = React.useRef(null);

          const load = React.useCallback(async () => {
            if (abortRef.current) {
              try {
                abortRef.current.abort();
              } catch {
                // Ignore abort errors from already-settled requests.
              }
            }
            const controller = typeof AbortController === 'function' ? new AbortController() : null;
            abortRef.current = controller;
            const requestId = requestIdRef.current + 1;
            requestIdRef.current = requestId;

            setState((previous) => ({
              loading: previous.value == null,
              refreshing: previous.value != null,
              value: previous.value,
              error: null,
            }));

            try {
              const response = await ctx.connection.rpc.call(
                '/codex-workspace-bridge',
                'status',
                {},
                controller ? controller.signal : undefined,
              );
              if (controller && controller.signal.aborted) return;
              if (requestId !== requestIdRef.current) return;
              let value = response;
              if (
                response &&
                typeof response === 'object' &&
                Object.prototype.hasOwnProperty.call(response, 'ok')
              ) {
                if (!response.ok) {
                  const message =
                    response.error && typeof response.error.message === 'string'
                      ? response.error.message
                      : '状态查询被拒绝';
                  throw new Error(message);
                }
                value = response.value;
              }
              if (!value || typeof value !== 'object') {
                throw new Error('状态响应格式无效');
              }
              setState({
                loading: false,
                refreshing: false,
                value,
                error: null,
              });
            } catch (error) {
              if (controller && controller.signal.aborted) return;
              if (requestId !== requestIdRef.current) return;
              setState((previous) => ({
                loading: false,
                refreshing: false,
                value: previous.value,
                error: error && error.message ? String(error.message) : '状态读取失败',
              }));
            }
          }, [ctx]);

          React.useEffect(() => {
            load();
            return () => {
              if (abortRef.current) {
                try {
                  abortRef.current.abort();
                } catch {
                  // Ignore abort errors during unmount.
                }
              }
            };
          }, [load]);

          React.useEffect(() => {
            savePreferences(preferences);
          }, [preferences]);

          React.useEffect(() => {
            if (!preferences.autoRefreshMs) return undefined;
            const timer = setInterval(() => {
              if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
              load();
            }, preferences.autoRefreshMs);
            return () => clearInterval(timer);
          }, [preferences.autoRefreshMs, load]);

          function updateAutoRefresh(event) {
            const next = Number(event.target.value);
            if (!AUTO_REFRESH_VALUES.has(next)) return;
            setPreferences((previous) => ({ ...previous, autoRefreshMs: next }));
          }

          function toggleWorkspace(key) {
            setPreferences((previous) => {
              const hidden = new Set(previous.hiddenKeys);
              if (hidden.has(key)) hidden.delete(key);
              else hidden.add(key);
              return { ...previous, hiddenKeys: [...hidden] };
            });
          }

          function showAllWorkspaces() {
            setPreferences((previous) => ({ ...previous, hiddenKeys: [] }));
          }

          const value = state.value;
          const workspaces = value && Array.isArray(value.workspaces) ? value.workspaces : [];
          const hiddenSet = new Set(preferences.hiddenKeys);
          const visibleWorkspaces = workspaces.filter((workspace) => !hiddenSet.has(workspace.key));
          const hiddenCount = workspaces.length - visibleWorkspaces.length;
          const service = serviceLabel(value && value.service);
          const lastRequest = formatTimestamp(value && value.lastRequestAt);
          const checkedAt = formatTimestamp(value && value.checkedAt);

          const header = h(
            'div',
            { className: 'cwb-header' },
            h(
              'div',
              null,
              h('h3', { className: 'cwb-title' }, 'Codex Workspace Bridge'),
              h('p', { className: 'cwb-subtitle' }, '工作区状态与最近 MCP 请求'),
            ),
            h(
              'div',
              { className: 'cwb-actions' },
              h(
                'label',
                { className: 'cwb-subtitle', htmlFor: 'cwb-auto-refresh' },
                '自动刷新',
              ),
              h(
                'select',
                {
                  id: 'cwb-auto-refresh',
                  className: 'cwb-select',
                  value: String(preferences.autoRefreshMs),
                  onChange: updateAutoRefresh,
                  'aria-label': '自动刷新间隔',
                },
                ...AUTO_REFRESH_OPTIONS.map((option) =>
                  h('option', { key: option.value, value: String(option.value) }, option.label),
                ),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'cwb-button',
                  onClick: () => load(),
                  disabled: state.loading || state.refreshing,
                },
                state.refreshing ? '刷新中…' : '刷新',
              ),
            ),
          );

          const updates = value && value.updates;
          const outcome = {ok: '正常', held: '已回滚', busy: '任务忙，稍后重试', failed: '检查失败，请查看更新状态'};
          const metaCards = h(
            'div',
            { className: 'cwb-meta' },
            h('div', { className: 'cwb-card' },
              h('div', { className: 'cwb-card-label' }, 'Harness 插件 · GitHub 稳定版'),
              h('div', { className: 'cwb-card-value' },
                release?.current ? 'v' + release.current : '',
                release?.commit && !installing.current
                  ? h('button', { type: 'button', className: 'cwb-button', onClick: upgrade },
                    '更新至 v' + release.latest) : null),
              h('div', { className: 'cwb-card-note', role: 'status' },
                install || (!release ? '正在检查…' : !release.latest ? '暂时无法检查更新' :
                  release.commit ? '发现新版，点击后由 Harness 安装' : '已是最新版本')),
            ),
            updates?.native && h('div', { className: 'cwb-card' },
              h('div', { className: 'cwb-card-label' }, 'Codex 原生插件 · Stable'),
              h('div', { className: 'cwb-card-value' }, updates.version ? 'v' + updates.version : '未找到插件缓存'),
              h('div', { className: 'cwb-card-note' }, '由 Codex 启动时检查市场更新')),
            updates && !updates.native && h('div', { className: 'cwb-card' },
              h('div', { className: 'cwb-card-label' }, 'Codex 自动更新 · ' + updates.channel),
              h('div', { className: 'cwb-card-value' },
                (updates.enabled ? '已开启' : '已关闭') + ' · v' + (updates.version || '—')),
              h('div', { className: 'cwb-card-note' }, '最新 ' + (updates.latest || '待检查') +
                ' · ' + (outcome[updates.result] || '等待检查')),
              h('div', { className: 'cwb-card-note' }, formatTimestamp(updates.checked) || '尚未检查'),
            ),
            h(
              'div',
              { className: 'cwb-card' },
              h('div', { className: 'cwb-card-label' }, '工作区服务'),
              h(
                'div',
                { className: 'cwb-card-value' },
                h('span', { className: `cwb-dot cwb-dot-${service.dot}`, 'aria-hidden': 'true' }),
                h('span', null, service.text),
              ),
              h(
                'div',
                { className: 'cwb-card-note' },
                value ? '基于插件内当前 socket 服务运行状态' : '等待读取运行状态',
              ),
            ),
            h(
              'div',
              { className: 'cwb-card' },
              h('div', { className: 'cwb-card-label' }, '最近 MCP 请求'),
              h(
                'div',
                { className: 'cwb-card-value' },
                h('span', null, lastRequest ? `最近请求：${lastRequest}` : '无请求'),
              ),
              h(
                'div',
                { className: 'cwb-card-note' },
                '仅在 MCP 通过 socket 成功调用后更新，不代表 Codex 始终在线',
              ),
            ),
          );

          let errorBanner = null;
          if (state.error) {
            errorBanner = h(
              'div',
              { className: 'cwb-error', role: 'alert' },
              h('span', null, `读取失败：${state.error}`),
              h(
                'button',
                {
                  type: 'button',
                  className: 'cwb-button',
                  onClick: () => load(),
                  disabled: state.loading || state.refreshing,
                },
                '重试',
              ),
            );
          }

          let content = null;
          if (state.loading && !value) {
            content = h(
              'div',
              { className: 'cwb-state', role: 'status' },
              h('span', { className: 'cwb-spinner', 'aria-hidden': 'true' }),
              h('span', { className: 'cwb-state-title' }, '正在读取工作区状态…'),
            );
          } else if (!value) {
            content = h(
              'div',
              { className: 'cwb-state' },
              h('span', { className: 'cwb-state-title' }, '暂时无法显示工作区状态'),
              h('span', { className: 'cwb-state-detail' }, '请检查插件服务授权与连接后重试。'),
            );
          } else {
            const filterPanel =
              filtersOpen && workspaces.length > 0
                ? h(
                    'div',
                    { className: 'cwb-filter-panel' },
                    h(
                      'p',
                      { className: 'cwb-filter-note' },
                      '过滤仅影响当前显示并保存在本机，不会更改授权、优先级或登记状态。',
                    ),
                    h(
                      'div',
                      { className: 'cwb-filter-list' },
                      ...workspaces.map((workspace) =>
                        h(
                          'label',
                          { key: workspace.key, className: 'cwb-filter-item' },
                          h('input', {
                            type: 'checkbox',
                            className: 'cwb-checkbox',
                            checked: !hiddenSet.has(workspace.key),
                            onChange: () => toggleWorkspace(workspace.key),
                          }),
                          h('span', null, workspace.title),
                        ),
                      ),
                    ),
                  )
                : null;

            let listContent;
            if (visibleWorkspaces.length === 0) {
              if (workspaces.length > 0 && hiddenCount > 0) {
                listContent = h(
                  'div',
                  { className: 'cwb-state' },
                  h('span', { className: 'cwb-state-title' }, '已隐藏所有项目'),
                  h(
                    'span',
                    { className: 'cwb-state-detail' },
                    `当前按显示偏好隐藏了 ${hiddenCount} 个项目，未更改任何授权。`,
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'cwb-button',
                      onClick: showAllWorkspaces,
                    },
                    '显示全部项目',
                  ),
                );
              } else {
                listContent = h(
                  'div',
                  { className: 'cwb-state' },
                  h('span', { className: 'cwb-state-title' }, '尚未登记工作区'),
                  h(
                    'span',
                    { className: 'cwb-state-detail' },
                    '通过 MCP 成功登记工作区后，这里会显示其优先级与状态。',
                  ),
                );
              }
            } else {
              listContent = h(
                'div',
                { className: 'cwb-list' },
                ...visibleWorkspaces.map((workspace) => {
                  const priority = priorityChip(workspace.priority);
                  const chips = [
                    h(
                      'span',
                      {
                        key: 'priority',
                        className: `cwb-chip cwb-chip-${priority.tone}`,
                        title: typeof workspace.priority === 'string' ? workspace.priority : undefined,
                      },
                      priority.text,
                    ),
                  ];
                  if (workspace.archived) {
                    chips.push(
                      h(
                        'span',
                        { key: 'archived', className: 'cwb-chip cwb-chip-warn' },
                        '已归档',
                      ),
                    );
                  }
                  if (workspace.unregistered) {
                    chips.push(
                      h(
                        'span',
                        { key: 'unregistered', className: 'cwb-chip cwb-chip-danger' },
                        '未登记',
                      ),
                    );
                  } else if (!workspace.archived) {
                    chips.push(
                      h(
                        'span',
                        { key: 'registered', className: 'cwb-chip cwb-chip-success' },
                        '已登记',
                      ),
                    );
                  }
                  return h(
                    'div',
                    { key: workspace.key, className: 'cwb-item' },
                    h('div', { className: 'cwb-item-title' }, workspace.title),
                    h('div', { className: 'cwb-chips' }, ...chips),
                  );
                }),
              );
            }

            content = h(
              'div',
              null,
              h(
                'div',
                { className: 'cwb-section-head' },
                h(
                  'span',
                  { className: 'cwb-section-title' },
                  `工作区（${visibleWorkspaces.length}/${workspaces.length}）`,
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'cwb-button cwb-filter-toggle',
                    onClick: () => setFiltersOpen((open) => !open),
                    'aria-expanded': filtersOpen,
                    disabled: workspaces.length === 0,
                  },
                  hiddenCount > 0 ? `过滤项目（已隐藏 ${hiddenCount}）` : '过滤项目',
                ),
              ),
              filterPanel,
              listContent,
            );
          }

          const footer = value
            ? h(
                'div',
                { className: 'cwb-footer' },
                h('span', null, checkedAt ? `状态更新时间：${checkedAt}` : '状态已更新'),
                h('span', null, '路径与凭据不会返回到前端'),
              )
            : null;

          return h(
            'div',
            { className: 'cwb-root' },
            h('style', { key: 'cwb-style' }, CSS),
            header,
            metaCards,
            errorBanner,
            content,
            footer,
          );
        };
      }

      return {
        name: 'codex-workspace-bridge',
        inject: ['connection', 'slots', 'remote', 'remote.pluginManager'],
        apply(ctx) {
          const Component = createComponent(ctx);
          ctx.slots.inject('plugins.bundle.config', () =>
            ctx.slots.register(
              { name: 'plugins.bundle.config', key: 'codex-workspace-bridge' },
              Component,
            ),
          );
        },
      };
    },
  });
})();
