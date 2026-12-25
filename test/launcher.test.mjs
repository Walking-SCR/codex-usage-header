import assert from 'node:assert/strict';
import { getStatus, selectRendererTargets, selectUsageTargets, getDesktopAppProcessInfo, isDesktopAppRunning, classifyMountProbe, statusExitCode, parsePsElapsedSeconds, findUninstrumentedCodexProcessesAsync } from '../src/launcher.mjs';

console.log('Testing: launcher target selection and offline status...');

const targets = [
  { type: 'service_worker', title: 'worker', url: 'app://worker', webSocketDebuggerUrl: 'ws://worker' },
  { type: 'page', title: 'Codex', url: 'app://codex/index.html', webSocketDebuggerUrl: 'ws://codex' },
  { type: 'page', title: 'Other', url: 'https://example.com', webSocketDebuggerUrl: 'ws://other' },
];

assert.deepEqual(selectRendererTargets(targets).map(target => target.title), ['Codex']);
assert.deepEqual(selectRendererTargets([targets[2]]).map(target => target.title), ['Other']);
assert.deepEqual(selectUsageTargets([
  ...targets,
  { type: 'page', title: 'Main', url: 'app://-/index.html', webSocketDebuggerUrl: 'ws://main' },
  { type: 'page', title: 'Detached', url: 'app://-/index.html?initialRoute=%2Fsettings', webSocketDebuggerUrl: 'ws://detached' },
  { type: 'page', title: 'Work', url: 'app://-/index.html?initialRoute=%2Fwork%2Ftask-1', webSocketDebuggerUrl: 'ws://work' },
  { type: 'webview', title: 'Work HTML', url: 'app://-/work/index.html', webSocketDebuggerUrl: 'ws://work-html' },
  { type: 'page', title: 'Avatar overlay', url: 'app://-/index.html?initialRoute=%2Favatar-overlay', webSocketDebuggerUrl: 'ws://overlay' },
  { type: 'page', title: 'Detached window', url: 'app://-/detached-window.html', webSocketDebuggerUrl: 'ws://detached-window' },
  { type: 'webview', title: 'Checkout', url: 'https://chatgpt.com/?source=codex-embedded-checkout', webSocketDebuggerUrl: 'ws://checkout' },
  { type: 'page', title: 'Claude', url: 'https://claude.ai/new', webSocketDebuggerUrl: 'ws://claude-main' },
  { type: 'page', title: 'Claude Settings', url: 'https://claude.ai/settings', webSocketDebuggerUrl: 'ws://claude-settings' },
  { type: 'page', title: 'Antigravity IDE', url: 'vscode-file://vscode-app/Applications/Antigravity.app/workbench.html', webSocketDebuggerUrl: 'ws://ag-ide' },
  { type: 'page', title: 'Antigravity Browser Stream', url: 'agy-browser-stream://session/1', webSocketDebuggerUrl: 'ws://ag-stream' },
  { type: 'page', title: 'Antigravity MCP App', url: 'agy-mcp-app://widget/main', webSocketDebuggerUrl: 'ws://ag-mcp' },
  { type: 'page', title: 'Capture', url: 'https://antigravity.local/capture', webSocketDebuggerUrl: 'ws://ag-capture' },
  { type: 'page', title: 'Permission Guide', url: 'https://antigravity.local/permissionGuide', webSocketDebuggerUrl: 'ws://ag-perm' },
]).map(target => target.title), ['Main', 'Work', 'Work HTML', 'Claude', 'Antigravity IDE']);

const unusedPort = 65534;
const status = await getStatus(unusedPort);
assert.equal(status.cdpAvailable, false);
assert.equal(status.port, unusedPort);
assert.equal(status.mountedCount, 0);

const procInfo = getDesktopAppProcessInfo(9229);
assert.equal(typeof procInfo.running, 'boolean');
assert.equal(typeof procInfo.hasCdpFlag, 'boolean');
assert.equal(isDesktopAppRunning(), procInfo.running);

// P0-2：挂载四态分类——绝不把「未挂载」包装成成功
assert.equal(classifyMountProbe(null), 'not-installed');
assert.equal(classifyMountProbe({ installed: false }), 'not-installed');
assert.equal(classifyMountProbe({ installed: true, mounted: true, mountable: 'thread' }), 'mounted');
assert.equal(classifyMountProbe({ installed: true, mounted: false, mountable: null }), 'waiting');
assert.equal(classifyMountProbe({ installed: true, mounted: false, mountable: 'chat' }), 'failed');
// waiting 绝不能被当成 mounted
assert.notEqual(classifyMountProbe({ installed: true, mounted: false, mountable: null }), 'mounted');
assert.equal(statusExitCode({ installedCount: 1, mountedCount: 0, waitingCount: 0, failedCount: 1 }), 2,
  '已注入但挂载失败必须以失败状态退出');
assert.equal(statusExitCode({ installedCount: 1, mountedCount: 0, waitingCount: 1, failedCount: 0 }), 0);
assert.equal(statusExitCode({ installedCount: 2, mountedCount: 1, waitingCount: 0, failedCount: 1 }), 0,
  '主窗口已挂载时，即便辅助目标未挂载也不应报错退出');

// 测试 ps 运行时间解析与无 CDP 进程检测接口
assert.equal(parsePsElapsedSeconds('00:05'), 5);
assert.equal(parsePsElapsedSeconds('01:02:03'), 3723);
assert.equal(parsePsElapsedSeconds('2-00:01:00'), 172860);
assert.equal(parsePsElapsedSeconds(''), Infinity);
assert.ok(Array.isArray(await findUninstrumentedCodexProcessesAsync(65534)));

console.log('✓ Launcher target selection and offline status tests passed!');
