import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  toShanghaiDate,
  toDateKey,
  shiftDateKey,
  formatTokenCount,
  classifyModel,
  parseAntigravityGenMetadataBlob,
  parseAntigravityStepTimestamp,
  statSqliteWithWal,
  getAntigravityAppVersion,
  getAntigravityUserAgent,
  isZstdSupported,
  DEFAULT_ANTIGRAVITY_VERSION,
  SOURCES_VERSION,
  TokenRollupEngine,
  ExtendedUsageCoordinator,
} from '../src/extended-usage.mjs';
import * as zlib from 'node:zlib';

console.log('Testing: extended token usage engine...');

// 1. 模型分类
assert.equal(classifyModel('gpt-5.6-sol'), 'GPT');
assert.equal(classifyModel('gpt-6-astra'), 'GPT');
assert.equal(classifyModel('gpt-6.3-astra'), 'GPT');
assert.equal(classifyModel('o1-preview'), 'GPT');
assert.equal(classifyModel('o3-mini'), 'GPT');
assert.equal(classifyModel('gemini-3.8-flash-high'), 'Gemini');
assert.equal(classifyModel('gemini-2.5-pro'), 'Gemini');
assert.equal(classifyModel('gemini-4-neon'), 'Gemini');
assert.equal(classifyModel('gemini-4-helium'), 'Gemini');
assert.equal(classifyModel('orchestrator'), 'Gemini');
assert.equal(classifyModel('glm-5.2'), 'GLM');
assert.equal(classifyModel('deepseek-v4-flash'), 'DeepSeek');
assert.equal(classifyModel('claude-sonnet-4-6'), 'Claude');
assert.equal(classifyModel('minimax-m3'), 'MiniMax');
assert.equal(classifyModel('grok-4.7-build-fast'), 'Other');
assert.equal(classifyModel('unmapped-model-x'), 'Other');

// 2. 数字格式化
assert.equal(formatTokenCount(0), '0');
assert.equal(formatTokenCount(932), '932');
assert.equal(formatTokenCount(12400), '12.4K');
assert.equal(formatTokenCount(1920000), '1.92M');
assert.equal(formatTokenCount(1280000000), '1.28B');
assert.equal(formatTokenCount(640000), '640K');

// 中文单位（万、亿）
assert.equal(formatTokenCount(0, 'zh-CN'), '0');
assert.equal(formatTokenCount(932, 'zh-CN'), '932');
assert.equal(formatTokenCount(12400, 'zh-CN'), '1.2万');
assert.equal(formatTokenCount(338600, 'zh-CN'), '33.9万');
assert.equal(formatTokenCount(1920000, 'zh-CN'), '192万');
assert.equal(formatTokenCount(37540000, 'zh-CN'), '3754万');
assert.equal(formatTokenCount(1460000000, 'zh-CN'), '14.6亿');
assert.equal(formatTokenCount(1280000000, 'zh-CN'), '12.8亿');

// 3. 时区转换
assert.equal(toShanghaiDate('2026-09-19T14:43:20.636Z'), '2026-09-19');
assert.equal(toShanghaiDate('2026-09-19T16:05:00.000Z'), '2026-09-20');
assert.equal(toDateKey('2026-09-19T23:30:00.000Z', 'America/Los_Angeles'), '2026-09-19');
assert.equal(toDateKey('2026-09-19T23:30:00.000Z', 'Asia/Shanghai'), '2026-09-20');
assert.equal(shiftDateKey('2026-03-09', -1), '2026-03-08', 'calendar ranges remain correct across DST boundaries');

// 4. TokenRollupEngine 增量与 inode 跟踪
const testDir = mkdtempSync(join(tmpdir(), 'token-test-'));
const storagePath = join(testDir, 'rollup.json');
const sessionsDir = join(testDir, 'sessions');

try {
  const engine = new TokenRollupEngine({ baseDir: testDir, storagePath, sessionsDir });
  const fileRecord = { inode: 101, offset: 0, lastTotal: undefined, currentModel: 'gpt-5.6-sol' };
  const todayDate = toShanghaiDate(Date.now());

  // 第 1 轮：GPT-5.6-sol 携带初始 Token 数
  engine.processLine(JSON.stringify({
    type: 'turn_context',
    payload: { model: 'gpt-5.6-sol' },
  }), fileRecord, todayDate);

  engine.processLine(JSON.stringify({
    type: 'event_msg',
    timestamp: new Date().toISOString(),
    payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 1000 } } },
  }), fileRecord, todayDate);

  // 建立基线，此时不计入增量
  assert.equal(fileRecord.lastTotal, 1000);
  assert.equal(engine.data.days[todayDate], undefined);

  // 第 2 轮：同一模型，Token 数增加
  engine.processLine(JSON.stringify({
    type: 'event_msg',
    timestamp: new Date().toISOString(),
    payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 1600 } } },
  }), fileRecord, todayDate);

  assert.equal(fileRecord.lastTotal, 1600);
  assert.equal(engine.data.days[todayDate]['gpt-5.6-sol'], 600);

  // 重复的 token_count 事件（delta === 0），必须忽略
  engine.processLine(JSON.stringify({
    type: 'event_msg',
    timestamp: new Date().toISOString(),
    payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 1600 } } },
  }), fileRecord, todayDate);
  assert.equal(engine.data.days[todayDate]['gpt-5.6-sol'], 600);

  // 同一会话内切换模型：GPT -> Gemini -> GPT
  engine.processLine(JSON.stringify({
    type: 'turn_context',
    payload: { model: 'gemini-3.8-flash-high' },
  }), fileRecord, todayDate);

  engine.processLine(JSON.stringify({
    type: 'event_msg',
    timestamp: new Date().toISOString(),
    payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 2200 } } },
  }), fileRecord, todayDate);
  assert.equal(engine.data.days[todayDate]['gemini-3.8-flash-high'], 600);

  // 切回 GPT
  engine.processLine(JSON.stringify({
    type: 'turn_context',
    payload: { model: 'gpt-5.6-sol' },
  }), fileRecord, todayDate);

  engine.processLine(JSON.stringify({
    type: 'event_msg',
    timestamp: new Date().toISOString(),
    payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 3000 } } },
  }), fileRecord, todayDate);
  assert.equal(engine.data.days[todayDate]['gpt-5.6-sol'], 1400);

  // total_tokens 下降（delta < 0），必须重置基线，不能累加负数
  engine.processLine(JSON.stringify({
    type: 'event_msg',
    timestamp: new Date().toISOString(),
    payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 500 } } },
  }), fileRecord, todayDate);
  assert.equal(fileRecord.lastTotal, 500);
  assert.equal(engine.data.days[todayDate]['gpt-5.6-sol'], 1400); // unchanged

  // 不完整行和损坏行
  engine.processLine('', fileRecord, todayDate);
  engine.processLine('{ corrupt json', fileRecord, todayDate);
  assert.equal(fileRecord.lastTotal, 500);

  // 汇总计算
  const rollup = engine.calculateRollup();
  const todayRange = rollup.today;
  const gptItem = todayRange.items.find(i => i.key === 'gpt');
  const geminiItem = todayRange.items.find(i => i.key === 'gemini');

  assert.equal(todayRange.total, 2000); // 1400 gpt + 600 gemini
  assert.equal(gptItem.tokens, 1400);
  assert.equal(gptItem.percent, '70.0%');
  assert.equal(geminiItem.tokens, 600);
  assert.equal(geminiItem.percent, '30.0%');
  // 总数必须严格等于各项之和
  const sumTokens = todayRange.items.reduce((s, i) => s + i.tokens, 0);
  assert.equal(sumTokens, todayRange.total);

  // 测试零 Token：不能产生 NaN%
  const emptyEngine = new TokenRollupEngine({ baseDir: testDir });
  const emptyRollup = emptyEngine.calculateRollup();
  assert.equal(emptyRollup.today.total, 0);
  assert.equal(emptyRollup.today.totalFormatted, '0');
  assert.equal(emptyRollup.today.items[0].percent, '—');
  assert.equal(emptyRollup.today.items[1].percent, '—');

  // 测试保存和重新加载
  engine.dirty = true;
  engine.save(true);
  if (process.platform !== 'win32') {
    assert.equal(statSync(storagePath).mode & 0o777, 0o600);
  }

  const reloaded = new TokenRollupEngine({ baseDir: testDir, storagePath });
  reloaded.load();
  assert.equal(reloaded.data.days[todayDate]['gpt-5.6-sol'], 1400);
  assert.equal(reloaded.data.days[todayDate]['gemini-3.8-flash-high'], 600);

  const missingModelRecord = { inode: 202, offset: 0, lastTotal: 1000, currentModel: 'unknown' };
  engine.processLine(JSON.stringify({
    type: 'event_msg',
    timestamp: new Date().toISOString(),
    payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 1300 } } },
  }), missingModelRecord, todayDate);
  assert.equal(engine.data.days[todayDate].unknown, 300);
  assert.equal(classifyModel('unknown'), 'Other', 'missing model metadata must not be attributed to GPT');

  const manyFamilies = new TokenRollupEngine({ baseDir: testDir });
  manyFamilies.data.days[todayDate] = {
    'gpt-6-astra': 120,
    'gemini-3.8-flash-high': 90,
    'deepseek-v4-flash': 80,
    'glm-5.2': 70,
    'claude-sonnet-4-6': 60,
    'minimax-m3': 50,
  };
  const manyFamiliesRange = manyFamilies.calculateRollup().today;
  assert.equal(manyFamiliesRange.total, 470);
  assert.deepEqual(manyFamiliesRange.items.map(item => item.key), ['gpt', 'gemini', 'deepseek', 'glm', 'claude', 'minimax']);
  assert.deepEqual(manyFamiliesRange.summaryItems.map(item => item.key), ['gpt', 'gemini', 'deepseek', 'overflow']);
  assert.equal(manyFamiliesRange.summaryItems[3].modelCount, 3);
  assert.equal(manyFamiliesRange.summaryItems[3].tokens, 180);
  assert.equal(manyFamiliesRange.summaryItems.reduce((sum, item) => sum + item.tokens, 0), manyFamiliesRange.total);

  // 只剩一个其余分类时也要折叠成可展开的「其他模型合计」
  const singleOther = new TokenRollupEngine({ baseDir: testDir });
  singleOther.data.days[todayDate] = {
    'gpt-6-astra': 120,
    'gemini-3.8-flash-high': 90,
    'deepseek-v4-flash': 80,
    'claude-sonnet-4-6': 60,
  };
  const singleOtherRange = singleOther.calculateRollup().today;
  assert.deepEqual(singleOtherRange.summaryItems.map(item => item.key), ['gpt', 'gemini', 'deepseek', 'overflow']);
  assert.equal(singleOtherRange.summaryItems[3].modelCount, 1);
  assert.equal(singleOtherRange.summaryItems[3].tokens, 60);
  assert.equal(manyFamiliesRange.items.find(item => item.key === 'deepseek').models[0].id, 'deepseek-v4-flash');

    // 测试老旧日期目录（例如跨天长会话）里的活跃文件增量收集
  const oldDayDir = join(sessionsDir, "2026/01/01");
  mkdirSync(oldDayDir, { recursive: true });
  const oldSessionFile = join(oldDayDir, "rollout-test-old.jsonl");
  writeFileSync(oldSessionFile, "{\"type\":\"session_meta\"}\n");
  engine.data.files[oldSessionFile] = { inode: 999, offset: 0 };
  const recentFiles = engine.collectSessionFiles(true);
  assert.ok(recentFiles.includes(oldSessionFile), "跨天老会话文件必须被 recentOnly 收集增量扫描");

  // 测试 pruneOldDays 自动清理已不存在的文件路径，但对物理仍存在的文件坚决保留轻量游标以防重
  const nonExistentFile = join(sessionsDir, "non-existent-session.jsonl");
  const expiredFile = join(testDir, "expired-session.jsonl");
  writeFileSync(expiredFile, "{\"type\":\"session_meta\"}\n");
  engine.data.files[nonExistentFile] = { inode: 1001, offset: 0, mtime: Date.now() };
  engine.data.files[expiredFile] = { inode: 1002, offset: 25, mtime: Date.now() - (35 * 86400000) };
  engine.pruneOldDays();
  assert.equal(engine.data.files[nonExistentFile], undefined, "不存在的文件必须被 pruneOldDays 清理");
  assert.ok(engine.data.files[expiredFile] !== undefined, "存在的文件即便超过 32 天也必须保留游标以防重");
  assert.equal(engine.data.files[expiredFile].offset, 25, "历史游标 offset 必须完好保留");

  // 跨 32 天回放防重复累加测试（核心 P0 验证：同一份旧日志两次处理后累计不能从 100 变成 200）
  const replayEngine = new TokenRollupEngine({ baseDir: testDir, sessionsDir });
  replayEngine.enabled = true;
  const replayFile = join(testDir, 'replay-session.jsonl');
  const oldTimestamp = new Date(Date.now() - 35 * 86400000).toISOString();
  const replayContent = [
    JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-5.6-sol' } }),
    JSON.stringify({ type: 'event_msg', timestamp: oldTimestamp, payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 100 } } } }),
    JSON.stringify({ type: 'event_msg', timestamp: oldTimestamp, payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 200 } } } }),
  ].join('\n') + '\n';
  writeFileSync(replayFile, replayContent);
  await replayEngine.scanFileIncremental(replayFile);
  const replayDayKey = toShanghaiDate(Date.now() - 35 * 86400000);
  assert.equal(replayEngine.data.days[replayDayKey]?.['gpt-5.6-sol'], 100, '首次扫描应累计 100 tokens');

  // 执行 pruneOldDays 淘汰超过 32 天的每日明细，转移到 historicalTotals
  replayEngine.pruneOldDays();
  assert.equal(replayEngine.data.days[replayDayKey], undefined, '超过 32 天的每日明细应被淘汰');
  assert.equal(replayEngine.data.historicalTotals['gpt-5.6-sol'], 100, '淘汰的 100 tokens 应转移至 historicalTotals');
  assert.ok(replayEngine.data.files[replayFile] !== undefined, '物理文件游标必须保留');

  // 第二次扫描同一份旧文件（模拟重启或增量再扫），总 Token 绝不能重复累加变成 200
  await replayEngine.scanFileIncremental(replayFile);
  assert.equal(replayEngine.data.historicalTotals['gpt-5.6-sol'], 100, '历史累计数依然保持 100，不得重复累加至 200');
  const rollupAfterReplay = replayEngine.calculateRollup();
  assert.equal(rollupAfterReplay.allTime.total, 100, '全量累计必须严格为 100');

  // 断点续传测试：启动时若 backfillComplete 为 false，即便已有部分 days 也必须恢复 backfill
  const partialStorage = join(testDir, 'partial-rollup.json');
  writeFileSync(partialStorage, JSON.stringify({
    schemaVersion: 1,
    timezone: 'Asia/Shanghai',
    files: {},
    days: { '2026-09-01': { 'gpt-5.6-sol': 500 } },
    backfillComplete: false,
  }));
  const partialEngine = new TokenRollupEngine({ baseDir: testDir, sessionsDir, storagePath: partialStorage });
  let backfillTriggered = false;
  partialEngine.runBackfillWorker = async () => { backfillTriggered = true; };
  partialEngine.init();
  assert.equal(partialEngine.status, 'building', '回填未完成时状态必须为 building');
  assert.equal(backfillTriggered, true, '已有部分 days 但 backfillComplete 为 false 时必须恢复回填');

  // 固定大小分块解析跨块多行数据，且不提交末尾未完成行的偏移
  const chunkFile = join(testDir, 'chunked-rollout.jsonl');
  const chunkLines = [
    ...Array.from({ length: 60 }, (_, i) => JSON.stringify({ type: 'noise', index: i, data: 'x'.repeat(90) })),
    JSON.stringify({ type: 'turn_context', payload: { model: 'gemini-3.8-flash-high' } }),
    JSON.stringify({ type: 'event_msg', timestamp: new Date().toISOString(), payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 10 } } } }),
    JSON.stringify({ type: 'event_msg', timestamp: new Date().toISOString(), payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 35 } } } }),
  ];
  const incompleteLine = JSON.stringify({ type: 'event_msg', timestamp: new Date().toISOString(), payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 60 } } } });
  writeFileSync(chunkFile, chunkLines.join('\n') + '\n' + incompleteLine.slice(0, 24));
  const chunkedEngine = new TokenRollupEngine({ baseDir: testDir, sessionsDir, readChunkBytes: 4096 });
  chunkedEngine.enabled = true;
  await chunkedEngine.scanFileIncremental(chunkFile);
  const chunkDate = toShanghaiDate(Date.now());
  assert.equal(chunkedEngine.data.days[chunkDate]['gemini-3.8-flash-high'], 25);
  const committedOffset = chunkedEngine.data.files[chunkFile].offset;
  assert.ok(committedOffset < statSync(chunkFile).size, 'partial JSONL line must remain uncommitted');
  writeFileSync(chunkFile, incompleteLine.slice(24) + '\n', { flag: 'a' });
  await chunkedEngine.scanFileIncremental(chunkFile);
  assert.equal(chunkedEngine.data.days[chunkDate]['gemini-3.8-flash-high'], 50);
  assert.equal(chunkedEngine.data.files[chunkFile].offset, statSync(chunkFile).size);

  // 测试 Claude Desktop / Claude Code JSONL 会话扫描及同 message.id 多内容块去重
  const claudeDir = join(testDir, 'claude-projects', 'demo-proj');
  mkdirSync(claudeDir, { recursive: true });
  const claudeSessionFile = join(claudeDir, 'session-1.jsonl');
  const nowIso = new Date().toISOString();
  writeFileSync(claudeSessionFile, [
    JSON.stringify({ type: 'assistant', timestamp: nowIso, message: { id: 'msg_01', model: 'claude-sonnet-4-6', usage: { input_tokens: 1000, cache_creation_input_tokens: 200, cache_read_input_tokens: 300, output_tokens: 50 } } }),
    JSON.stringify({ type: 'assistant', timestamp: nowIso, message: { id: 'msg_01', model: 'claude-sonnet-4-6', usage: { input_tokens: 1000, cache_creation_input_tokens: 200, cache_read_input_tokens: 300, output_tokens: 50 } } }),
    JSON.stringify({ type: 'assistant', timestamp: nowIso, message: { id: 'msg_02', model: 'gemini-4-argon-s', usage: { input_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 100 } } }),
  ].join('\n') + '\n');
  const multiEngine = new TokenRollupEngine({
    baseDir: testDir,
    sessionsDir,
    claudeProjectsDir: join(testDir, 'claude-projects'),
  });
  multiEngine.enabled = true;
  const collectedMulti = multiEngine.collectSessionFiles(false);
  assert.ok(collectedMulti.includes(claudeSessionFile), 'Claude 项目会话文件必须被纳入收集');
  await multiEngine.scanFileIncremental(claudeSessionFile);
  assert.equal(multiEngine.data.days[chunkDate]['claude-sonnet-4-6'], 1550, '相同 message.id 的多行内容块只统计一次');
  assert.equal(multiEngine.data.days[chunkDate]['gemini-4-argon-s'], 600);

  // 测试 Antigravity gen_metadata 与 step.metadata Protobuf 解析器
  // f5 = true cached input tokens; f6 = constant enum (24=Gemini, 26=Claude) must NOT be added.
  const encodeGenBlob = ({ inTok = 100, outTok = 40, cacheTok = 10, f6Enum = 24, botId = 'bot-1234', model = 'gemini-4-argon-high', displayModel = '' }) => {
    const parts = [
      Buffer.from([0x08, 0x01]), // f1: model_enum
      Buffer.from([0x10, inTok]), // f2: input_tokens
      Buffer.from([0x18, outTok]), // f3: output_tokens
      Buffer.from([0x28, cacheTok]), // f5: cached_tokens
      Buffer.from([0x30, f6Enum]), // f6: enum (NOT cached tokens!)
    ];
    if (botId) parts.push(Buffer.from([0x3a, botId.length, ...Buffer.from(botId)]));
    const usageSub = Buffer.concat(parts);
    const entryParts = [Buffer.from([0x22, usageSub.length]), usageSub];
    if (model) entryParts.push(Buffer.from([0x9a, 0x01, model.length]), Buffer.from(model));
    if (displayModel) entryParts.push(Buffer.from([0xaa, 0x01, displayModel.length]), Buffer.from(displayModel));
    const entrySub = Buffer.concat(entryParts);
    return Buffer.concat([Buffer.from([0x0a, entrySub.length]), entrySub]);
  };
  const parsedEntries = parseAntigravityGenMetadataBlob(encodeGenBlob({}));
  assert.equal(parsedEntries.length, 1);
  assert.equal(parsedEntries[0].botId, 'bot-1234');
  assert.equal(parsedEntries[0].model, 'gemini-4-argon-high');
  assert.equal(parsedEntries[0].tokens, 150, 'must sum f2+f3+f5 and exclude f6 enum');

  // Antigravity 2.43.1: 23-char base64url ID (no bot- prefix) + empty f7 + f21 displayName fallback
  const neonEntries = parseAntigravityGenMetadataBlob(encodeGenBlob({
    inTok: 80, outTok: 20, cacheTok: 15, f6Enum: 24, botId: 'Xdcta-GPDfzSqfkPieDW0Qc', model: 'gemini-4-neon',
  }));
  assert.equal(neonEntries.length, 1);
  assert.equal(neonEntries[0].model, 'gemini-4-neon');
  assert.equal(neonEntries[0].tokens, 115);
  const emptyIdEntries = parseAntigravityGenMetadataBlob(encodeGenBlob({
    inTok: 50, outTok: 10, cacheTok: 5, f6Enum: 26, botId: '', model: '', displayModel: 'Gemini 4 Helium',
  }));
  assert.equal(emptyIdEntries.length, 1);
  assert.equal(emptyIdEntries[0].model, 'Gemini 4 Helium', 'must fallback to f1.21 when f1.19 is empty');
  assert.equal(emptyIdEntries[0].tokens, 65);

  const sampleStepMeta = Buffer.from([0x0a, 0x06, 0x08, 0x80, 0x80, 0xc0, 0xd6, 0x06]);
  const parsedTs = parseAntigravityStepTimestamp(sampleStepMeta);
  assert.ok(Number.isFinite(parsedTs) && parsedTs > 1e12, '必须正确解码 step.metadata 的 Timestamp 秒数');

  // 测试 Antigravity SQLite WAL 跟踪与 gen_metadata.size === 0 (length(g.data) > 20)
  const { DatabaseSync } = await import('node:sqlite').catch(() => ({ DatabaseSync: null }));
  if (DatabaseSync) {
    const agDir = join(testDir, 'agy-convs');
    mkdirSync(agDir, { recursive: true });
    const dbPath = join(agDir, 'test-session.db');
    const db = new DatabaseSync(dbPath);
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, size INTEGER, data BLOB); CREATE TABLE steps (idx INTEGER PRIMARY KEY, metadata BLOB);');
    const blob1 = encodeGenBlob({ inTok: 60, outTok: 20, cacheTok: 10, botId: 'Xdcta-GPDfzSqfkPieDW0Qc', model: 'gemini-4-helium' });
    db.prepare('INSERT INTO gen_metadata (idx, size, data) VALUES (?, ?, ?)').run(1, 0, blob1);
    db.prepare('INSERT INTO steps (idx, metadata) VALUES (?, ?)').run(1, sampleStepMeta);
    const walStats1 = statSqliteWithWal(dbPath);
    assert.ok(walStats1.effectiveMtime > 0);
    const agEngine = new TokenRollupEngine({ baseDir: testDir, sessionsDir: join(testDir, 'empty-s'), antigravityDir: agDir });
    agEngine.enabled = true;
    await agEngine.scanAntigravityDbIncremental(dbPath);
    const stepDate = toShanghaiDate(parsedTs);
    assert.equal(agEngine.data.days[stepDate]?.['gemini-4-helium'], 90, 'must read gen_metadata rows where size === 0 and length(data) > 20');
    // Append second row while WAL is still open (db mtime may not change, only -wal changes)
    const blob2 = encodeGenBlob({ inTok: 40, outTok: 10, cacheTok: 5, botId: 'Ydcta-GPDfzSqfkPieDW0Qd', model: 'gemini-4-helium' });
    db.prepare('INSERT INTO gen_metadata (idx, size, data) VALUES (?, ?, ?)').run(2, 0, blob2);
    db.prepare('INSERT INTO steps (idx, metadata) VALUES (?, ?)').run(2, sampleStepMeta);
    const walStats2 = statSqliteWithWal(dbPath);
    assert.ok(walStats2.walSize > 0, 'active WAL file must be detected by statSqliteWithWal');
    await agEngine.scanAntigravityDbIncremental(dbPath);
    assert.equal(agEngine.data.days[stepDate]?.['gemini-4-helium'], 145, 'must detect new rows in active WAL');
    db.close();
  }

  // 测试 Codex token_usage_record 兜底（严格仅在无 token_count 时生效，绝不双计）
  const turOnlyFile = join(testDir, 'tur-only.jsonl');
  writeFileSync(turOnlyFile, [
    JSON.stringify({ type: 'token_usage_record', timestamp: nowIso, payload: { response_id: 'r1', model: 'gpt-6.3-astra', usage: { total_tokens: 120 } } }),
    JSON.stringify({ type: 'token_usage_record', timestamp: nowIso, payload: { response_id: 'r1', model: 'gpt-6.3-astra', usage: { total_tokens: 120 } } }),
    JSON.stringify({ type: 'token_usage_record', timestamp: nowIso, payload: { response_id: 'r2', model: 'gpt-6.3-astra', usage: { input_tokens: 50, output_tokens: 30 } } }),
  ].join('\n') + '\n');
  const turEngine = new TokenRollupEngine({ baseDir: testDir, sessionsDir: join(testDir, 'empty-s2') });
  turEngine.enabled = true;
  await turEngine.scanFileIncremental(turOnlyFile);
  assert.equal(turEngine.data.days[chunkDate]?.['gpt-6.3-astra'], 200, 'token_usage_record fallback must sum unique response_ids');

  const bothFile = join(testDir, 'both-events.jsonl');
  writeFileSync(bothFile, [
    JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.3-astra' } }),
    JSON.stringify({ type: 'token_usage_record', timestamp: nowIso, payload: { response_id: 'r1', model: 'gpt-6.3-astra', usage: { total_tokens: 999 } } }),
    JSON.stringify({ type: 'event_msg', timestamp: nowIso, payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 100 } } } }),
    JSON.stringify({ type: 'event_msg', timestamp: nowIso, payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 160 } } } }),
  ].join('\n') + '\n');
  await turEngine.scanFileIncremental(bothFile);
  assert.equal(turEngine.data.days[chunkDate]?.['gpt-6.3-astra'], 260, 'must NOT double-count token_usage_record when token_count exists');

  // If token_count arrives later in a follow-up append, previously applied TUR fallback is rolled back.
  writeFileSync(turOnlyFile, [
    JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.3-astra' } }),
    JSON.stringify({ type: 'event_msg', timestamp: nowIso, payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 500 } } } }),
    JSON.stringify({ type: 'event_msg', timestamp: nowIso, payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 550 } } } }),
  ].join('\n') + '\n', { flag: 'a' });
  await turEngine.scanFileIncremental(turOnlyFile);
  assert.equal(turEngine.data.days[chunkDate]?.['gpt-6.3-astra'], 110, 'late token_count must roll back prior TUR fallback (60 + 50)');

  // Pre-upgrade .jsonl cursor ({ inode, offset, lastTotal } without hasTokenCount) must infer hasTokenCount=true
  // so appended token_usage_record lines are never double-counted on top of lastTotal.
  const upgradedJsonlFile = join(testDir, 'upgraded-live.jsonl');
  const initialHeader = JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.3-astra' } }) + '\n';
  writeFileSync(upgradedJsonlFile, initialHeader);
  const upSt = statSync(upgradedJsonlFile);
  turEngine.data.files[upgradedJsonlFile] = {
    inode: upSt.ino || `${upSt.birthtimeMs || upSt.ctimeMs || 0}`,
    offset: upSt.size,
    lastTotal: 1000,
    currentModel: 'gpt-6.3-astra',
    mtime: upSt.mtimeMs,
  };
  writeFileSync(upgradedJsonlFile, JSON.stringify({
    type: 'token_usage_record',
    timestamp: nowIso,
    payload: { response_id: 'legacy-tur-1', model: 'gpt-6.3-astra', usage: { total_tokens: 999 } },
  }) + '\n', { flag: 'a' });
  await turEngine.scanFileIncremental(upgradedJsonlFile);
  assert.equal(turEngine.data.files[upgradedJsonlFile].hasTokenCount, true, 'upgraded cursor with lastTotal must set hasTokenCount=true');
  assert.equal(turEngine.data.days[chunkDate]?.['gpt-6.3-astra'], 110, 'upgraded cursor must ignore appended token_usage_record');

  // 测试 .jsonl.zst 解压读取、历史升级防双计、与 .jsonl -> .jsonl.zst 游标迁移
  if (isZstdSupported()) {
    const zstSessionsDir = join(testDir, 'zst-sessions');
    mkdirSync(zstSessionsDir, { recursive: true });
    const legacyZst = join(zstSessionsDir, 'rollout-legacy.jsonl.zst');
    const newZst = join(zstSessionsDir, 'rollout-new.jsonl.zst');
    const mkZstLines = (delta) => zlib.zstdCompressSync(Buffer.from([
      JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.3-astra' } }),
      JSON.stringify({ type: 'event_msg', timestamp: nowIso, payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 100 } } } }),
      JSON.stringify({ type: 'event_msg', timestamp: nowIso, payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 100 + delta } } } }),
    ].join('\n') + '\n'));
    writeFileSync(legacyZst, mkZstLines(500));
    writeFileSync(newZst, mkZstLines(250));
    const cutoffIso = new Date(Date.now() - 60000).toISOString();
    const { utimesSync } = await import('node:fs');
    const pastSec = (Date.now() - 120000) / 1000;
    const futureSec = (Date.now() + 60000) / 1000;
    utimesSync(legacyZst, pastSec, pastSec);
    utimesSync(newZst, futureSec, futureSec);

    const zstStorage = join(testDir, 'zst-rollup.json');
    writeFileSync(zstStorage, JSON.stringify({
      schemaVersion: 1,
      sourcesVersion: SOURCES_VERSION,
      timezone: 'Asia/Shanghai',
      files: {},
      days: { [chunkDate]: { 'gpt-6.3-astra': 500 } },
      zstTrackingStartedAt: cutoffIso,
      backfillComplete: true,
    }));
    const zstEngine = new TokenRollupEngine({ baseDir: testDir, sessionsDir: zstSessionsDir, storagePath: zstStorage });
    zstEngine.enabled = true;
    zstEngine.load();
    await zstEngine.scanFileIncremental(legacyZst);
    assert.equal(zstEngine.data.days[chunkDate]['gpt-6.3-astra'], 500, 'legacy .jsonl.zst before cutoff must NOT be double-counted');
    assert.equal(zstEngine.data.files[legacyZst].seededFromLegacyRollup, true);
    await zstEngine.scanFileIncremental(newZst);
    assert.equal(zstEngine.data.days[chunkDate]['gpt-6.3-astra'], 750, 'new .jsonl.zst after cutoff must be scanned');

    // Legacy rollup without zstTrackingStartedAt gets cutoff stamped on load
    const legacyNoFlagStorage = join(testDir, 'legacy-no-flag.json');
    writeFileSync(legacyNoFlagStorage, JSON.stringify({
      schemaVersion: 1,
      sourcesVersion: SOURCES_VERSION,
      timezone: 'Asia/Shanghai',
      files: {},
      days: { [chunkDate]: { 'gpt-6.3-astra': 500 } },
      backfillComplete: true,
    }));
    const upgradedEngine = new TokenRollupEngine({ baseDir: testDir, sessionsDir: zstSessionsDir, storagePath: legacyNoFlagStorage });
    upgradedEngine.load();
    assert.ok(typeof upgradedEngine.data.zstTrackingStartedAt === 'string', 'upgrade of non-empty legacy rollup must stamp zstTrackingStartedAt');

    // pruneOldDays keeps .jsonl cursor if .jsonl.zst exists, and scanZstdRolloutFile migrates cursor without re-counting
    const migratedZst = join(zstSessionsDir, 'rollout-migrated.jsonl.zst');
    const migratedJsonl = migratedZst.slice(0, -4);
    writeFileSync(migratedZst, mkZstLines(300));
    upgradedEngine.enabled = true;
    upgradedEngine.data.files[migratedJsonl] = { inode: 777, offset: 50, lastTotal: 400, currentModel: 'gpt-6.3-astra', hasTokenCount: true };
    upgradedEngine.pruneOldDays();
    assert.ok(upgradedEngine.data.files[migratedJsonl], 'pruneOldDays must retain .jsonl cursor while .jsonl.zst sibling exists');
    await upgradedEngine.scanFileIncremental(migratedZst);
    assert.equal(upgradedEngine.data.files[migratedJsonl], undefined, 'cursor migrated from .jsonl to .jsonl.zst');
    assert.equal(upgradedEngine.data.files[migratedZst].lastTotal, 400);
    assert.equal(upgradedEngine.data.days[chunkDate]['gpt-6.3-astra'], 500, 'migrated .jsonl -> .jsonl.zst must NOT be double-counted');
  }

  // 测试动态 Antigravity User-Agent 版本读取与兜底
  const mockPlist = join(testDir, 'Info.plist');
  writeFileSync(mockPlist, '<plist><dict><key>CFBundleShortVersionString</key><string>2.99.4</string></dict></plist>');
  assert.equal(getAntigravityAppVersion(mockPlist), '2.99.4');
  assert.match(getAntigravityUserAgent(mockPlist), /^antigravity\/hub\/2\.99\.4 /);
  assert.equal(getAntigravityAppVersion(join(testDir, 'missing.plist')), DEFAULT_ANTIGRAVITY_VERSION);

  // 测试 timezone 变更重置时保留 sourcesVersion（使用临时目录，绝不触碰真实用户 rollup）
  const coord = new ExtendedUsageCoordinator({
    settings: { timezone: 'Asia/Shanghai', enableTokenUsage: false },
    tokens: { baseDir: testDir, storagePath: join(testDir, 'coord-rollup.json'), sessionsDir: join(testDir, 'empty-s3') },
  });
  coord.updateSettings({ timezone: 'UTC', enableTokenUsage: false });
  assert.equal(coord.tokenEngine.data.sourcesVersion, SOURCES_VERSION);

  // 测试冷热分层扫描与异步原子保存 (saveAsync)
  const coldFile = join(testDir, 'cold-session.jsonl');
  const hotFile = join(testDir, 'hot-session.jsonl');
  writeFileSync(coldFile, '');
  writeFileSync(hotFile, '');
  const tierStorage = join(testDir, 'tier-rollup.json');
  const tierEngine = new TokenRollupEngine({ baseDir: testDir, sessionsDir, storagePath: tierStorage });
  tierEngine.enabled = true;
  tierEngine.data.files[coldFile] = { inode: 101, offset: 0, mtime: Date.now() - 5 * 86400 * 1000 };
  tierEngine.data.files[hotFile] = { inode: 102, offset: 0, mtime: Date.now() - 60 * 1000 };
  const tick1Files = tierEngine.collectSessionFiles(true);
  assert.ok(tick1Files.includes(hotFile), '近期活跃文件必须在常规增量扫描中保留');
  assert.ok(!tick1Files.includes(coldFile), '超过 48h 未改动的冷文件在非全扫轮次应跳过 stat');
  let sweptFiles = [];
  for (let i = 0; i < 9; i += 1) {
    sweptFiles = tierEngine.collectSessionFiles(true);
  }
  assert.ok(sweptFiles.includes(coldFile), '第 10 轮周期兜底扫描必须包含冷文件');
  tierEngine.dirty = true;
  await tierEngine.saveAsync(true);
  assert.equal(tierEngine.dirty, false, 'saveAsync 成功后应清除 dirty 状态');
  assert.ok(existsSync(tierStorage), 'saveAsync 必须创建数据文件');
  assert.equal(existsSync(`${tierStorage}.tmp.${process.pid}`), false, '保存后临时文件应被重命名');
  const reloadedTierEngine = new TokenRollupEngine({ baseDir: testDir, sessionsDir, storagePath: tierStorage });
  reloadedTierEngine.load();
  assert.deepEqual(reloadedTierEngine.data.files, tierEngine.data.files, '异步保存的数据应能完整加载');
  if (process.platform !== 'win32') {
    assert.equal(statSync(tierStorage).mode & 0o777, 0o600, 'saveAsync 必须保持 0600 权限');
  }

  console.log("✓ Token rollup engine tests passed!");
} finally {
  rmSync(testDir, { recursive: true, force: true });
}
