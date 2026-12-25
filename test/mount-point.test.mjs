/**
 * 测试套件：挂载点根因回归
 *
 * P0-1：只从有效顶栏中寻找锚点按钮；候选不合格时继续查找，
 * 不因侧栏的同名按钮提前退出。
 *
 * 回归 1：侧栏和顶栏同时存在同名「聊天操作」按钮 → 始终选择顶栏。
 * 回归 2：启动后才出现顶栏、切换页面后顶栏被重建 → 组件自行挂载且仅一次。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

console.log('Testing: Mount Point Root Cause...');

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const source = readFileSync(join(rootDir, 'src', 'injected.js'), 'utf8');

// ---- 从源码提取挂载点逻辑块（标记区间），在桩 DOM 上真实执行 ----
const beginMarker = '// __MOUNT_POINT_LOGIC_BEGIN__';
const endMarker = '// __MOUNT_POINT_LOGIC_END__';
const begin = source.indexOf(beginMarker);
const end = source.indexOf(endMarker);
assert.ok(begin >= 0 && end > begin, 'mount point logic block markers must exist');
const logicBlock = source.slice(begin, end);

// ---- 最小桩 DOM ----
function makeRect({ top = 0, left = 0, width = 100, height = 40 } = {}) {
  return { top, left, width, height, right: left + width, bottom: top + height };
}

function makeEl({ tag = 'div', rect = makeRect(), attrs = {}, text = '', children = [], display = 'block' } = {}) {
  const el = {
    tagName: String(tag).toUpperCase(),
    _rect: rect,
    _display: display,
    _attrs: { ...attrs },
    textContent: text,
    parentElement: null,
    children: [],
    classList: { contains: () => false },
    getAttribute(name) { return this._attrs[name] ?? null; },
    getBoundingClientRect() { return this._rect; },
    closest(selector) {
      let node = this;
      while (node) {
        if (selector === 'header' && node.tagName === 'HEADER') return node;
        if (selector === '[data-app-shell-header-slot="end"]' && node._attrs['data-app-shell-header-slot'] === 'end') return node;
        if (selector === '[data-app-shell-header-toolbar="true"]' && node._attrs['data-app-shell-header-toolbar'] === 'true') return node;
        if (selector === '[role="toolbar"]' && node._attrs.role === 'toolbar') return node;
        node = node.parentElement;
      }
      return null;
    },
    contains(node) {
      let current = node;
      while (current) {
        if (current === this) return true;
        current = current.parentElement;
      }
      return false;
    },
    querySelectorAll() { return []; },
  };
  for (const child of children) {
    child.parentElement = el;
    el.children.push(child);
  }
  return el;
}

function makeEnv(buttons, { title = '' } = {}) {
  const fakeDocument = {
    title,
    querySelectorAll(selector) {
      if (selector === 'button') return [...buttons];
      return [];
    },
  };
  const fakeWindow = { innerWidth: 1440 };
  const fakeGetComputedStyle = el => ({ display: el._display || 'block', visibility: 'visible', opacity: '1' });
  const factory = new Function(
    'document', 'window', 'getComputedStyle',
    `const HOST_TAG = 'codex-usage-header-host';
${logicBlock}\nreturn { resolveMountPoint, validateActionAnchor };`
  );
  return factory(fakeDocument, fakeWindow, fakeGetComputedStyle);
}

// 首页/空白新聊天可同时渲染「聊天操作」和右上角 [+]；generic title 下必须优先把组件放到 [+] 左侧。
{
  const threadActionsBtn = makeEl({
    tag: 'button',
    rect: makeRect({ top: 8, left: 1320, width: 28, height: 28 }),
    attrs: { 'aria-label': '聊天操作' },
  });
  const newChatBtn = makeEl({
    tag: 'button',
    rect: makeRect({ top: 8, left: 1400, width: 28, height: 28 }),
    attrs: { 'aria-label': '新建标签页' },
  });
  const actionGroup = makeEl({
    rect: makeRect({ top: 6, left: 1310, width: 130, height: 36 }),
    children: [threadActionsBtn, newChatBtn],
  });
  const header = makeEl({ tag: 'header', rect: makeRect({ width: 1440, height: 46 }), children: [actionGroup] });

  const point = makeEnv([threadActionsBtn, newChatBtn], { title: 'ChatGPT' }).resolveMountPoint();
  assert.ok(point, '空白新聊天页必须解析到有效挂载点');
  assert.equal(point.reference, newChatBtn, '空白新聊天页应将组件锚定在 [+] 前，而非聊天操作按钮');
  assert.equal(point.container, actionGroup, '组件与 [+] 应共享实际操作区容器');
  assert.equal(point.placement, 'new-chat');
}

// 回归：新版主页的 [+] 位于固定 end slot。挂载到其内层 action row，不能成为 header 同级 flex 项。
{
  const plusButton = makeEl({
    tag: 'button',
    rect: makeRect({ top: 8, left: 1364, width: 28, height: 28 }),
    attrs: { 'aria-label': '新建标签页' },
  });
  const plusWrapper = makeEl({ rect: makeRect({ top: 8, left: 1364, width: 28, height: 28 }), children: [plusButton] });
  const actionGroup = makeEl({ rect: makeRect({ top: 0, left: 1364, width: 28, height: 44 }), display: 'flex', children: [plusWrapper] });
  const actionRow = makeEl({ rect: makeRect({ top: 0, left: 1364, width: 28, height: 44 }), display: 'inline-flex', children: [actionGroup] });
  const slotContent = makeEl({ rect: makeRect({ top: 0, left: 1364, width: 36, height: 44 }), children: [actionRow] });
  const endSlot = makeEl({ rect: makeRect({ top: 0, left: 1364, width: 36, height: 44 }), attrs: { 'data-app-shell-header-slot': 'end' }, children: [slotContent] });
  makeEl({ tag: 'header', rect: makeRect({ width: 1400, height: 44 }), children: [endSlot] });

  const point = makeEnv([plusButton], { title: 'ChatGPT' }).resolveMountPoint();
  assert.ok(point, '主页必须找到右侧 App Shell end slot');
  assert.equal(point.container, actionRow, '组件应进入 [+] 所在的内层操作行');
  assert.equal(point.reference, actionGroup, '组件应插入 [+] 操作组前');
  assert.equal(point.toolbar, endSlot);
  assert.equal(point.placement, 'new-chat-right');
}

// 构造：侧栏按钮（DOM 顺序在前，不在 <header> 内）+ 顶栏 header 内按钮
function buildSidebarTopbar() {
  const sidebarBtn = makeEl({
    tag: 'button',
    rect: makeRect({ top: 10, left: 8, width: 120, height: 32 }),
    attrs: { 'aria-label': '聊天操作' },
  });
  const sidebar = makeEl({ tag: 'div', rect: makeRect({ top: 0, left: 0, width: 200, height: 800 }), children: [sidebarBtn] });

  const topbarBtn = makeEl({
    tag: 'button',
    rect: makeRect({ top: 8, left: 700, width: 32, height: 32 }),
    attrs: { 'aria-label': '聊天操作' },
  });
  const actions = makeEl({ tag: 'div', rect: makeRect({ top: 6, left: 640, width: 200, height: 36 }), children: [topbarBtn] });
  const toolbar = makeEl({ tag: 'div', rect: makeRect({ top: 4, left: 200, width: 900, height: 40 }), children: [actions] });
  const header = makeEl({ tag: 'header', rect: makeRect({ top: 0, left: 0, width: 1440, height: 46 }), children: [toolbar] });

  return { sidebarBtn, topbarBtn, header, buttons: [sidebarBtn, topbarBtn] };
}

// ---- 回归 1：同名按钮必须选顶栏 ----
{
  const { topbarBtn, buttons } = buildSidebarTopbar();
  const { resolveMountPoint } = makeEnv(buttons);
  const point = resolveMountPoint();
  assert.ok(point, '顶栏按钮有效时必须解析出挂载点（不能因侧栏同名按钮返回 null）');
  assert.equal(point.reference, topbarBtn, '必须选择顶栏内的按钮，而非侧栏同名按钮');
  assert.equal(point.placement, 'thread');
}

// ---- 回归 1b：只有侧栏同名按钮时 → 明确返回 null（等待顶栏，而非挂载到错误位置） ----
{
  const { sidebarBtn } = buildSidebarTopbar();
  const { resolveMountPoint } = makeEnv([sidebarBtn]);
  assert.equal(resolveMountPoint(), null, '没有有效顶栏时必须返回 null（等待状态）');
}

// ---- 回归 2：顶栏后出现 → 可挂载；页面切换顶栏重建 → 重新解析到新节点 ----
{
  const first = buildSidebarTopbar();
  let env = makeEnv([first.sidebarBtn]);
  assert.equal(env.resolveMountPoint(), null, '启动时顶栏尚未出现 → 等待');

  env = makeEnv(first.buttons);
  const p1 = env.resolveMountPoint();
  assert.ok(p1 && p1.reference === first.topbarBtn, '顶栏出现后 → 解析出挂载点');

  // 模拟页面切换：旧顶栏被移除，全新节点重建
  const second = buildSidebarTopbar();
  env = makeEnv(second.buttons);
  const p2 = env.resolveMountPoint();
  assert.ok(p2, '顶栏重建后 → 重新解析出挂载点');
  assert.equal(p2.reference, second.topbarBtn, '必须锚定到重建后的新按钮节点，而非过期引用');
  assert.notEqual(p2.reference, first.topbarBtn, '不得复用已 detached 的旧节点');
}

// ---- 幂等挂载：源码必须复用已存在的 host，而不是重复创建 ----
// 回归 3：26.924 Work 在原生按钮外增加两层 div.contents，必须插入真实布局容器。
for (const withHeader of [true, false]) {
  const button = makeEl({ tag: 'button', rect: makeRect({ top: 8, left: 1300, width: 28, height: 28 }), attrs: { 'aria-label': '聊天操作' } });
  const inner = makeEl({ display: 'contents', rect: makeRect({ width: 0, height: 0 }), children: [button] });
  const outer = makeEl({ display: 'contents', rect: makeRect({ width: 0, height: 0 }), children: [inner] });
  const actions = makeEl({ rect: makeRect({ top: 8, left: 1300, width: 62, height: 28 }), children: [outer] });
  const toolbar = makeEl({ rect: makeRect({ top: 0, left: 240, width: 1200, height: 44 }), attrs: { 'data-app-shell-header-toolbar': 'true' }, children: [actions] });
  if (withHeader) makeEl({ tag: 'header', rect: makeRect({ width: 1440, height: 44 }), children: [toolbar] });
  const point = makeEnv([button]).resolveMountPoint();
  assert.ok(point, `新版 Work（有 header=${withHeader}）必须找到安全挂载点`);
  assert.equal(point.container, actions);
  assert.equal(point.reference, outer);
  assert.equal(point.toolbar, toolbar);
}
// 回归 4：狭窄的侧栏 toolbar 即便有同名按钮，也不能被误判为 Work 顶栏。
{
  const button = makeEl({ tag: 'button', attrs: { 'aria-label': '聊天操作' }, rect: makeRect({ left: 10, top: 8, width: 28, height: 28 }) });
  makeEl({ attrs: { role: 'toolbar' }, rect: makeRect({ width: 200, height: 40 }), children: [button] });
  assert.equal(makeEnv([button]).resolveMountPoint(), null);
}

// 回归 5：新版主页/新对话（聊天/工作 Tab 下），右上角新建 [+] 按钮（无聊天操作/无面板切换按钮时）必须成功解析为 new-chat 挂载点
{
  const topbarNewChatBtn = makeEl({
    tag: 'button',
    rect: makeRect({ top: 8, left: 1390, width: 32, height: 32 }),
    attrs: { 'aria-label': '新聊天' },
  });
  const rightActions = makeEl({ tag: 'div', rect: makeRect({ top: 6, left: 1380, width: 50, height: 36 }), children: [topbarNewChatBtn] });
  const centerTabs = makeEl({ tag: 'div', rect: makeRect({ top: 6, left: 640, width: 160, height: 36 }), text: '聊天 工作' });
  const leftNav = makeEl({ tag: 'div', rect: makeRect({ top: 6, left: 10, width: 120, height: 36 }) });
  const header = makeEl({ tag: 'header', rect: makeRect({ top: 0, left: 0, width: 1440, height: 46 }), children: [leftNav, centerTabs, rightActions] });

  const point = makeEnv([topbarNewChatBtn]).resolveMountPoint();
  assert.ok(point, '新聊天页面仅有右上角新建按钮时必须解析成功');
  assert.equal(point.reference, rightActions, '锚点引用必须为右侧包含该按钮的直接区域');
  assert.equal(point.container, header, '挂载容器必须为顶栏 header');
  assert.equal(point.placement, 'new-chat');
}

// 回归 6：侧栏存在同名「新聊天」按钮，顶栏右上角存在新建 [+] 按钮 → 必须忽略侧栏按钮，精准锚定顶栏右上角
{
  const sidebarNewChatBtn = makeEl({
    tag: 'button',
    rect: makeRect({ top: 50, left: 12, width: 180, height: 36 }),
    attrs: { 'aria-label': '新聊天' },
  });
  const topbarNewChatBtn = makeEl({
    tag: 'button',
    rect: makeRect({ top: 8, left: 1390, width: 32, height: 32 }),
    attrs: { 'aria-label': '新聊天' },
  });
  const rightActions = makeEl({ tag: 'div', rect: makeRect({ top: 6, left: 1380, width: 50, height: 36 }), children: [topbarNewChatBtn] });
  const header = makeEl({ tag: 'header', rect: makeRect({ top: 0, left: 0, width: 1440, height: 46 }), children: [rightActions] });

  const point = makeEnv([sidebarNewChatBtn, topbarNewChatBtn]).resolveMountPoint();
  assert.ok(point, '同时存在侧栏与顶栏新聊天按钮时必须成功找到挂载点');
  assert.equal(point.reference, rightActions, '必须精准选择顶栏右侧区域，而非侧栏按钮');
  assert.equal(point.placement, 'new-chat');
}

// 回归 7：快捷键后缀兼容（如「新聊天 (⌘N)」、「新标签页 (⌘T)」、「New chat (⌘N)」）
for (const label of ['新聊天 (⌘N)', '新标签页 (⌘T)', '新建标签页', 'New chat (⌘N)', 'New tab (⌘T)', '+']) {
  const topbarBtn = makeEl({
    tag: 'button',
    rect: makeRect({ top: 8, left: 1390, width: 32, height: 32 }),
    attrs: { 'aria-label': label },
  });
  const rightActions = makeEl({ tag: 'div', rect: makeRect({ top: 6, left: 1380, width: 50, height: 36 }), children: [topbarBtn] });
  makeEl({ tag: 'header', rect: makeRect({ top: 0, left: 0, width: 1440, height: 46 }), children: [rightActions] });

  const point = makeEnv([topbarBtn]).resolveMountPoint();
  assert.ok(point, `快捷键/变体标签 "${label}" 必须被正确识别为有效新建操作`);
  assert.equal(point.placement, 'new-chat');
}

// 回归 8：顶栏采用单一包装层 <header><div class="inner flex">...</div></header> 时下钻排版容器
{
  const topbarBtn = makeEl({
    tag: 'button',
    rect: makeRect({ top: 8, left: 1390, width: 32, height: 32 }),
    attrs: { 'aria-label': '新标签页' },
  });
  const rightActions = makeEl({ tag: 'div', rect: makeRect({ top: 6, left: 1380, width: 50, height: 36 }), children: [topbarBtn] });
  const centerTabs = makeEl({ tag: 'div', rect: makeRect({ top: 6, left: 640, width: 160, height: 36 }) });
  const leftNav = makeEl({ tag: 'div', rect: makeRect({ top: 6, left: 10, width: 120, height: 36 }) });
  const innerFlex = makeEl({ tag: 'div', rect: makeRect({ top: 0, left: 0, width: 1440, height: 46 }), children: [leftNav, centerTabs, rightActions] });
  const header = makeEl({ tag: 'header', rect: makeRect({ top: 0, left: 0, width: 1440, height: 46 }), children: [innerFlex] });

  const point = makeEnv([topbarBtn]).resolveMountPoint();
  assert.ok(point, '嵌套包装容器下必须成功解析');
  assert.equal(point.container, innerFlex, '挂载容器必须正确下钻到实际排版容器 innerFlex，而不是顶层 header');
  assert.equal(point.reference, rightActions, '必须插入在右侧新建操作之前');
  assert.equal(point.placement, 'new-chat');
}

// 回归 9：Tier 5 兜底：纯 SVG / 无文字属性按钮，仅位于顶栏右侧，兜底命中
{
  const unlabeledBtn = makeEl({
    tag: 'button',
    rect: makeRect({ top: 8, left: 1400, width: 28, height: 28 }),
    attrs: {},
  });
  const header = makeEl({ tag: 'header', rect: makeRect({ top: 0, left: 0, width: 1440, height: 46 }), children: [unlabeledBtn] });

  const point = makeEnv([unlabeledBtn]).resolveMountPoint();
  assert.ok(point, '无标签属性的顶栏右侧新建按钮必须通过 Tier 5 兜底挂载');
  assert.equal(point.placement, 'new-chat');
  assert.equal(point.reference, unlabeledBtn);
}

// 回归 10：真实 ChatGPT Work 双区块顶栏结构（左侧导航区 + 主内容排版区）
// 绝对不能误将 mainSection 整个当作 reference，把胶囊插入到左侧（紧邻返回/侧边栏切换按钮）
{
  const topbarNewChatBtn = makeEl({
    tag: 'button',
    rect: makeRect({ top: 8, left: 1390, width: 32, height: 32 }),
    attrs: { 'aria-label': '新聊天' },
  });
  const rightActions = makeEl({ tag: 'div', rect: makeRect({ top: 6, left: 1380, width: 50, height: 36 }), children: [topbarNewChatBtn] });
  const centerTabs = makeEl({ tag: 'div', rect: makeRect({ top: 6, left: 640, width: 160, height: 36 }), text: '聊天 工作' });
  const mainSection = makeEl({ tag: 'div', rect: makeRect({ top: 0, left: 200, width: 1240, height: 46 }), children: [centerTabs, rightActions] });

  const sidebarBtn = makeEl({ tag: 'button', rect: makeRect({ top: 8, left: 150, width: 32, height: 32 }), attrs: { 'aria-label': '关闭侧边栏' } });
  const leftSection = makeEl({ tag: 'div', rect: makeRect({ top: 0, left: 0, width: 200, height: 46 }), children: [sidebarBtn] });

  const header = makeEl({ tag: 'header', rect: makeRect({ top: 0, left: 0, width: 1440, height: 46 }), children: [leftSection, mainSection] });

  const point = makeEnv([sidebarBtn, topbarNewChatBtn]).resolveMountPoint();
  assert.ok(point, '双区块顶栏结构下必须成功解析挂载点');
  assert.equal(point.container, mainSection, '挂载容器必须为 mainSection，绝不能误判为最外层 header');
  assert.equal(point.reference, rightActions, '锚点必须为右上角新建按钮区域，绝不可是 mainSection 本身');
  assert.equal(point.placement, 'new-chat');
}
// 回归 11：Windows 系统控制按钮（最小化、最大化、关闭）绝不可被选为挂载锚点
{
  const closeBtn = makeEl({
    tag: 'button',
    rect: makeRect({ top: 0, left: 1400, width: 40, height: 32 }),
    attrs: { 'aria-label': 'Close', class: 'caption-button close' },
  });
  const minBtn = makeEl({
    tag: 'button',
    rect: makeRect({ top: 0, left: 1320, width: 40, height: 32 }),
    attrs: { 'aria-label': 'Minimize', class: 'caption-button' },
  });
  const normalBtn = makeEl({
    tag: 'button',
    rect: makeRect({ top: 8, left: 1250, width: 32, height: 32 }),
    attrs: { 'aria-label': '新聊天' },
  });
  const header = makeEl({
    tag: 'header',
    rect: makeRect({ top: 0, left: 0, width: 1440, height: 46 }),
    children: [normalBtn, minBtn, closeBtn],
  });

  const point = makeEnv([normalBtn, minBtn, closeBtn]).resolveMountPoint();
  assert.ok(point, '包含系统窗口按钮时必须能正确锚定正常操作按钮');
  assert.notEqual(point.reference, closeBtn, '绝不能锚定关闭按钮');
  assert.notEqual(point.reference, minBtn, '绝不能锚定最小化按钮');
}

// 回归 12：Claude / Antigravity 外部客户端顶栏自适应浮动锚点与右上角按钮避让
{
  const rightActionBtn = makeEl({
    tag: 'button',
    rect: makeRect({ top: 10, left: 1380, width: 28, height: 28 }),
    attrs: { 'aria-label': 'Toggle Sidebar' },
  });
  const bodyEl = makeEl({ tag: 'body', rect: makeRect({ width: 1440, height: 900 }), children: [rightActionBtn] });
  const fakeDoc = {
    title: 'Antigravity',
    body: bodyEl,
    querySelectorAll(sel) {
      if (sel.includes('button')) return [rightActionBtn];
      return [];
    },
  };
  const fakeWin = { innerWidth: 1440 };
  const fakeStyle = el => ({ display: el._display || 'block', visibility: 'visible', opacity: '1' });
  const { resolveMountPoint } = new Function(
    'document', 'window', 'getComputedStyle',
    `const HOST_TAG = 'codex-usage-header-host';
${logicBlock}\nreturn { resolveMountPoint };`
  )(fakeDoc, fakeWin, fakeStyle);
  const extPoint = resolveMountPoint(fakeDoc);
  assert.ok(extPoint, 'Claude / Antigravity 客户端应解析出顶栏浮动挂载点');
  assert.equal(extPoint.placement, 'floating-top-right');
  assert.equal(extPoint.container, bodyEl);
  assert.ok(extPoint.floatingRight >= 60, '应自动避让顶栏右上角原生按钮');
}

// 回归 13：Codex 骨架屏抢先挂载（app://-/ 尚未渲染出 <header> 时先挂载到 body 右上角）
{
  const bodyEl = makeEl({ tag: 'body', rect: makeRect({ width: 1440, height: 900 }) });
  const fakeDoc = {
    title: 'ChatGPT',
    body: bodyEl,
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  const fakeWin = { innerWidth: 1440 };
  const fakeStyle = el => ({ display: el._display || 'block', visibility: 'visible', opacity: '1' });
  const fakeLoc = { href: 'app://-/index.html' };
  const { resolveMountPoint } = new Function(
    'document', 'window', 'getComputedStyle', 'location',
    `const HOST_TAG = 'codex-usage-header-host';
${logicBlock}\nreturn { resolveMountPoint };`
  )(fakeDoc, fakeWin, fakeStyle, fakeLoc);
  const skeletonPoint = resolveMountPoint(fakeDoc);
  assert.ok(skeletonPoint, 'Codex 骨架屏阶段应抢先解析出右上角挂载点');
  assert.equal(skeletonPoint.placement, 'floating-top-right');
  assert.equal(skeletonPoint.container, bodyEl);
}

// 回归 14：主页包含「显示标签页」按钮与全屏覆盖层时，精准挂载到右侧 inline-flex 容器
{
  const tabButton = makeEl({
    tag: 'button',
    rect: makeRect({ top: 8, left: 1400, width: 28, height: 28 }),
    attrs: { 'aria-label': '显示标签页' },
  });
  const tabWrapper = makeEl({ rect: makeRect({ top: 8, left: 1400, width: 28, height: 28 }), children: [tabButton] });
  const actionRow = makeEl({ rect: makeRect({ top: 0, left: 1390, width: 46, height: 44 }), display: 'inline-flex', children: [tabWrapper] });
  const rightSlot = makeEl({ rect: makeRect({ top: 0, left: 1390, width: 46, height: 44 }), attrs: { 'data-app-shell-header-slot-content': 'true' }, children: [actionRow] });
  const overlayLayer = makeEl({ rect: makeRect({ top: 0, left: 0, width: 1440, height: 44 }), display: 'block' });
  const leftNav = makeEl({ rect: makeRect({ top: 0, left: 0, width: 290, height: 44 }), display: 'block' });
  makeEl({ tag: 'header', rect: makeRect({ width: 1440, height: 44 }), children: [leftNav, overlayLayer, rightSlot] });

  const point = makeEnv([tabButton], { title: 'ChatGPT' }).resolveMountPoint();
  assert.ok(point, '主页包含显示标签页按钮时必须成功解析挂载点');
  assert.equal(point.container, actionRow, '必须挂载到右侧 inline-flex 操作行');
  assert.equal(point.placement, 'new-chat-right');
}

assert.match(source, /const existing = document\.querySelector\(HOST_TAG\)/);
assert.match(source, /existing\?\.isConnected/);
assert.match(source, /point\.container\.insertBefore\(existing, point\.reference\)/);
assert.match(source, /existing\.style\.setProperty\('margin-left',\s*'auto'\)/);
assert.match(source, /host\.style\.setProperty\('margin-left',\s*'auto'\)/);
// 顶栏重建后自动重新挂载：MutationObserver + 健康检查缺一不可
assert.match(source, /new MutationObserver/);
assert.match(source, /healthTimer = setInterval/);
// 挂载成功后退避计数清零，避免后续重试间隔被污染
assert.match(source, /ensureMounted\.attempt = 0/);

console.log('✓ Mount Point Root Cause tests passed!');

// Retained pages keep their layout dimensions even while inert.
{
  const headers = [0, 1].map(() => makeEl({ tag: 'header', rect: makeRect({ width: 1440, height: 46 }) }));
  let active = 1;
  headers.forEach((el, i) => { el.checkVisibility = () => i === active; });
  const doc = { querySelectorAll: selector => selector === 'header' ? headers : [] };
  const { resolveMountPoint } = makeEnv([]);
  assert.equal(resolveMountPoint(doc).header, headers[1]);
  active = 0;
  assert.equal(resolveMountPoint(doc).header, headers[0]);
}

// Re-resolving Antigravity must not insert the capsule before itself.
{
  const host = { matches: s => s === 'codex-usage-header-host' };
  const action = { matches: () => false };
  const group = makeEl();
  group.children = [host, action];
  const doc = { querySelector: s => s.includes('agy-layout-vars') ? group : null };
  assert.equal(makeEnv([]).resolveMountPoint(doc).reference, action);
}

// New shell wraps all right-hand actions in one group.
{
  const group = makeEl({ rect: makeRect({ left: 1332, width: 100 }) });
  group.querySelector = () => makeEl({ tag: 'button' });
  const toolbar = makeEl({ rect: makeRect({ left: 240, width: 1192 }) });
  toolbar.firstElementChild = makeEl();
  toolbar.lastElementChild = group;
  toolbar.closest = s => s === '[data-app-shell-main-titlebar]' ? toolbar : null;
  const doc = { querySelectorAll: s => s.includes('header-toolbar') ? [toolbar] : [] };
  const point = makeEnv([]).resolveMountPoint(doc);
  assert.equal(point.container, toolbar);
  assert.equal(point.reference, group);
  assert.equal(point.placement, 'chat');
}

// Codex 26.1218 Root Cause A: Tailwind CSS var class [--sidebar-...] on root shell or button must NOT reject real header buttons.
{
  const shareBtn = makeEl({
    tag: 'button',
    rect: makeRect({ top: 9, left: 1334, width: 28, height: 28 }),
    attrs: { 'aria-label': '分享', class: 'Button-hF5IbA browser:[--sidebar-icon-color:red]' },
  });
  shareBtn.className = shareBtn._attrs.class;
  const capsuleGroup = makeEl({
    rect: makeRect({ top: 6, left: 1332, width: 98, height: 34 }),
    children: [shareBtn],
  });
  capsuleGroup.className = 'capsule-uG_Zor group-lJOwIE shrink-0';
  const rightGroup = makeEl({
    rect: makeRect({ top: 6, left: 1332, width: 100, height: 34 }),
    children: [capsuleGroup],
  });
  rightGroup.className = 'ms-auto flex items-center justify-end shrink-0 gap-toolbar-action';
  const header = makeEl({
    tag: 'header',
    rect: makeRect({ top: 0, left: 0, width: 1440, height: 46 }),
    children: [rightGroup],
  });
  const appShellRoot = makeEl({
    rect: makeRect({ top: 0, left: 0, width: 1440, height: 900 }),
    children: [header],
  });
  appShellRoot.className = 'h-full w-full [--sidebar-navigation-header-height:var(--height-toolbar)]';
  const { resolveMountPoint, validateActionAnchor } = makeEnv([shareBtn]);
  const pt = validateActionAnchor(shareBtn, false);
  assert.ok(pt, 'Tailwind [--sidebar-...] CSS var class must NOT reject real header buttons');
  // Root Cause C: must unwrap out of capsule-* into ms-auto/justify-end parent.
  assert.equal(pt.container, rightGroup, 'Host must be inserted in ms-auto/justify-end container');
  assert.equal(pt.reference, capsuleGroup, 'Host must be inserted BEFORE capsule-* group, not inside it');
  const resolved = resolveMountPoint();
  assert.ok(resolved);
  assert.equal(resolved.reference, capsuleGroup);
}

// Codex 26.1218 Root Cause B: fallback visibility check catches visibility:hidden ancestor even without checkVisibility,
// and Tier 6 prefers visible header containing [data-app-shell-header-toolbar="true"].
{
  const hiddenHeader = makeEl({ tag: 'header', rect: makeRect({ width: 1440, height: 46 }) });
  const hiddenParent = makeEl({ rect: makeRect({ width: 1440, height: 900 }), children: [hiddenHeader] });
  hiddenParent._vis = 'hidden';
  const realHeader = makeEl({ tag: 'header', rect: makeRect({ width: 1440, height: 46 }) });
  realHeader.querySelector = s => s.includes('data-app-shell-header-toolbar') ? makeEl() : null;
  const plainHeader = makeEl({ tag: 'header', rect: makeRect({ width: 1440, height: 46 }) });
  plainHeader.querySelector = () => null;
  const fakeDoc = {
    title: '',
    querySelectorAll: s => (s === 'header' ? [hiddenHeader, plainHeader, realHeader] : []),
  };
  const fakeWin = { innerWidth: 1440 };
  const fakeStyle = el => ({ display: el._display || 'block', visibility: el._vis || 'visible', opacity: '1' });
  const { resolveMountPoint } = new Function(
    'document', 'window', 'getComputedStyle',
    `const HOST_TAG = 'codex-usage-header-host';\n${logicBlock}\nreturn { resolveMountPoint };`,
  )(fakeDoc, fakeWin, fakeStyle);
  assert.equal(resolveMountPoint(fakeDoc).header, realHeader, 'Tier 6 must skip visibility:hidden header and prefer header with shell toolbar');
}

// Antigravity Track A fallback when .agy-layout-vars.justify-end changes.
{
  const action = makeEl({ rect: makeRect({ top: 6, left: 1320, width: 100, height: 32 }) });
  action.children = [{ matches: () => false }];
  const titlebar = makeEl({ rect: makeRect({ top: 0, left: 0, width: 1440, height: 40 }), children: [action] });
  action.closest = s => (s.includes('@container/titlebar') ? titlebar : null);
  const doc = {
    title: 'Antigravity',
    body: makeEl({ tag: 'body', rect: makeRect({ width: 1440, height: 900 }) }),
    querySelector: s => (s.includes('@container/titlebar') ? action : null),
    querySelectorAll: () => [],
  };
  const pt = makeEnv([], { title: 'Antigravity' }).resolveMountPoint(doc);
  assert.ok(pt);
  assert.equal(pt.placement, 'antigravity');
  assert.equal(pt.container, action);
}

// Regression: mountCapsule migrates host out of hidden/inert ancestor.
assert.match(source, /const hostHidden = Boolean\(existing\.closest\?\.\('\[hidden\],\[inert\],\[aria-hidden="true"\]'\)\) \|\| !isVisible\(existing\);/);
console.log('✓ Codex 26.1218 & Antigravity P0 mount-point regression tests passed!');
