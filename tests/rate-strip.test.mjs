/**
 * v0.3.5 速率素条测试（final-only）：速率状态机（只认 final 真值）+ 扩展接线（事件订阅/
 * 会话作用域推送/为空隐藏/停工保留末值）+ manifest 契约。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { activate, deactivate, bindOnGenerate } from "../extension/main.js";
import { createRateBoard, fmtRate } from "../extension/core/live-rate.mjs";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

/** 组装生成事件载荷（宿主 camelCase 契约） */
function ev({ sessionId = "s1", requestId = "r1", phase = "final", tps = 120.8 } = {}) {
  return { sessionId, requestId, model: { providerId: "p", modelId: "m" }, phase, outputTokensPerSecond: tps };
}

/** 等待 activate 内 visibleSessions 初值拉取的微任务链落定 */
function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * 组装 mock 扩展上下文。
 * @param {{workbench?: boolean, modelsForm?: "fn"|"object"|"subscribe", visibleSessions?: object[]}} opts
 */
function makeCtx(opts = {}) {
  const { workbench = true, modelsForm = "fn", visibleSessions = [{ sessionId: "s1" }] } = opts;
  const calls = { slots: [], commands: [], disposed: 0 };
  const listeners = { generate: null, workbench: null };
  const ctx = {
    slots: {
      update(id, patch, scope) {
        calls.slots.push({ id, patch, scope });
      },
    },
    commands: {
      register(id, handler) {
        calls.commands.push({ id, handler });
      },
    },
    models: {},
  };
  const handle = { dispose() { calls.disposed++; } };
  if (modelsForm === "fn") {
    ctx.models.onDidGenerate = (handler) => {
      listeners.generate = handler;
      return handle;
    };
  } else if (modelsForm === "object") {
    ctx.models.onDidGenerate = { subscribe: (handler) => { listeners.generate = handler; return handle; } };
  } else if (modelsForm === "subscribe") {
    // 直挂形态缺失/抛错后落到 models.subscribe 通用入口
    ctx.models.onDidGenerate = () => { throw new Error("该形态未实现"); };
    ctx.models.subscribe = (name, handler) => {
      assert.equal(name, "onDidGenerate");
      listeners.generate = handler;
      return handle;
    };
  }
  if (workbench) {
    ctx.workbench = {
      onDidChange: (cb) => { listeners.workbench = cb; return handle; },
      visibleSessions: async () => ({ sessions: visibleSessions }),
    };
  }
  return { ctx, calls, listeners };
}

// ---------------------------------------------------------------------------
// 速率状态机（final-only）
// ---------------------------------------------------------------------------

test("fmtRate：1 位小数去尾零；非法数值返回 null", () => {
  assert.equal(fmtRate(428.6), "428.6");
  assert.equal(fmtRate(300), "300");
  assert.equal(fmtRate(120.77), "120.8");
  assert.equal(fmtRate(NaN), null);
  assert.equal(fmtRate(undefined), null);
});

test("速率状态机：final 真值立即上屏；停工后精值长期保留", () => {
  const board = createRateBoard();
  assert.equal(board.displayFor("s1"), null, "无 final 前隐藏");
  assert.equal(board.onEvent(ev({ tps: 120.77 })), true);
  assert.equal(board.displayFor("s1"), "120.8 tok/s", "真实 token 速率精值");
  assert.equal(board.onEvent(ev({ requestId: "r2", tps: 96 })), true);
  assert.equal(board.displayFor("s1"), "96 tok/s", "下一请求结束后更新为新精值");
});

test("速率状态机：streaming 估算一律忽略——任何数值（含数千级伪影）都不上屏", () => {
  const board = createRateBoard();
  // 未热场时来再多 streaming 也保持隐藏（不编造数据）
  for (const tps of [4666.67, 10000, 8500]) {
    assert.equal(board.onEvent(ev({ phase: "streaming", tps })), false);
    assert.equal(board.displayFor("s1"), null);
  }
  // final 之后来 streaming（同请求或新请求）：继续显示 final 精值，估算不掺入
  board.onEvent(ev({ phase: "final", tps: 120 }));
  assert.equal(board.onEvent(ev({ requestId: "r9", phase: "streaming", tps: 9999 })), false);
  assert.equal(board.displayFor("s1"), "120 tok/s");
});

test("速率状态机：会话隔离；同值 final 去重不触发刷新", () => {
  const board = createRateBoard();
  board.onEvent(ev({ sessionId: "s1", tps: 90 }));
  board.onEvent(ev({ sessionId: "s2", tps: 200 }));
  assert.equal(board.displayFor("s1"), "90 tok/s");
  assert.equal(board.displayFor("s2"), "200 tok/s");
  // 同值重复 final：展示值未变（去重不刷新）
  assert.equal(board.onEvent(ev({ sessionId: "s1", requestId: "r2", tps: 90 })), false);
  assert.equal(board.onEvent(ev({ sessionId: "s1", requestId: "r3", tps: 90.04 })), true, "换值立即刷新");
});

test("速率状态机：缺键/非数值/负值事件静默忽略（不编造数据）", () => {
  const board = createRateBoard();
  board.onEvent({});
  board.onEvent(ev({ tps: Number.NaN }));
  board.onEvent(ev({ tps: -3 }));
  board.onEvent({ sessionId: "s1", phase: "final", outputTokensPerSecond: "120" });
  board.onEvent({ sessionId: "", requestId: "r1", phase: "final", outputTokensPerSecond: 120 });
  assert.equal(board.displayFor("s1"), null);
});

// ---------------------------------------------------------------------------
// 扩展接线
// ---------------------------------------------------------------------------

test("activate：可见会话无数据 → 推 visible:false（为空不展示）；不注册视图/资源", async () => {
  const { ctx, calls } = makeCtx({ visibleSessions: [{ sessionId: "s1" }, { sessionId: "s2" }] });
  const handle = await activate(ctx, { log: () => {} });
  await flush();
  assert.deepEqual(calls.slots, [
    { id: "zpowerpack-mini", patch: { text: "", visible: false }, scope: { sessionId: "s1" } },
    { id: "zpowerpack-mini", patch: { text: "", visible: false }, scope: { sessionId: "s2" } },
  ]);
  assert.equal(calls.commands.length, 1, "命令注册（composer.status 目标）");
  assert.equal(calls.commands[0].id, "zpowerpack-rate-status");
  assert.equal(typeof calls.commands[0].handler, "function");
  assert.equal(ctx.views, undefined, "不得注册详情面板");
  handle.stop();
});

test("activate：final 点亮当前会话素条；streaming 零推送；final 后保留精值；同值去重", async () => {
  const { ctx, calls, listeners } = makeCtx({ visibleSessions: [{ sessionId: "s1" }, { sessionId: "s2" }] });
  await activate(ctx, { log: () => {} });
  await flush();
  calls.slots.length = 0;

  // streaming 阶段（含数千级伪影值）素条保持隐藏
  for (const tps of [10000, 8500, 428.66]) {
    listeners.generate(ev({ sessionId: "s1", phase: "streaming", tps }));
    assert.deepEqual(calls.slots, [], "streaming 估算不上屏");
  }
  // final 立即上屏（真实 token 速率精值）
  listeners.generate(ev({ sessionId: "s1", phase: "final", tps: 120.77 }));
  assert.deepEqual(calls.slots, [
    { id: "zpowerpack-mini", patch: { text: "120.8 tok/s", visible: true }, scope: { sessionId: "s1" } },
  ]);

  // 同一 final 值重复到达 → 去重零推送；s2 无数据保持隐藏（同值已推过）
  calls.slots.length = 0;
  listeners.generate(ev({ sessionId: "s1", phase: "final", tps: 120.77 }));
  assert.equal(calls.slots.length, 0);
  deactivate();
});

test("activate：新请求结束后精值替换旧值并立即上屏", async () => {
  const { ctx, calls, listeners } = makeCtx({ visibleSessions: [{ sessionId: "s1" }] });
  await activate(ctx, { log: () => {} });
  await flush();
  listeners.generate(ev({ sessionId: "s1", phase: "final", tps: 120 }));
  calls.slots.length = 0;

  listeners.generate(ev({ sessionId: "s1", requestId: "r2", phase: "final", tps: 96.5 }));
  assert.deepEqual(calls.slots, [
    { id: "zpowerpack-mini", patch: { text: "96.5 tok/s", visible: true }, scope: { sessionId: "s1" } },
  ]);
  deactivate();
});

test("activate：workbench 不可达 → 只跟随最近事件会话；无事件时零推送", async () => {
  const { ctx, calls, listeners } = makeCtx({ workbench: false });
  await activate(ctx, { log: () => {} });
  await flush();
  assert.equal(calls.slots.length, 0, "无会话目标时不得推全局值");

  listeners.generate(ev({ sessionId: "s9", phase: "final", tps: 88 }));
  assert.deepEqual(calls.slots, [
    { id: "zpowerpack-mini", patch: { text: "88 tok/s", visible: true }, scope: { sessionId: "s9" } },
  ]);
  deactivate();
});

test("activate：workbench 变更 → 新会话按自身数据补推（有值上屏、无值隐藏）", async () => {
  const { ctx, calls, listeners } = makeCtx({ visibleSessions: [{ sessionId: "s1" }] });
  await activate(ctx, { log: () => {} });
  await flush();
  listeners.generate(ev({ sessionId: "s2", phase: "final", tps: 300 }));
  calls.slots.length = 0;

  // 用户切到 s2：s2 有历史精值上屏；s1 的隐藏值激活时已推过 → 去重不重复推
  listeners.workbench({ sessions: [{ sessionId: "s1" }, { sessionId: "s2" }] });
  assert.deepEqual(calls.slots, [
    { id: "zpowerpack-mini", patch: { text: "300 tok/s", visible: true }, scope: { sessionId: "s2" } },
  ]);
  deactivate();
});

test("activate：素条推送失败不记去重键——同值重试必须发生", async () => {
  const { ctx, calls, listeners } = makeCtx({ visibleSessions: [{ sessionId: "s1" }] });
  let fail = true;
  ctx.slots.update = (id, patch, scope) => {
    if (fail) throw new Error("patch 校验失败");
    calls.slots.push({ id, patch, scope });
  };
  await activate(ctx, { log: () => {} });
  await flush();
  assert.equal(calls.slots.length, 0, "初值推送被宿主拒收");

  fail = false;
  // 同一隐藏值重试（workbench 变更触发立即刷新）：失败时若写了去重键，这里就不会推
  listeners.workbench({ sessions: [{ sessionId: "s1" }] });
  assert.deepEqual(calls.slots, [
    { id: "zpowerpack-mini", patch: { text: "", visible: false }, scope: { sessionId: "s1" } },
  ]);
  deactivate();
});

test("bindOnGenerate：函数直挂优先；抛错降级 models.subscribe；全败返回 null", () => {
  const direct = makeCtx({ modelsForm: "fn" });
  const form = bindOnGenerate(direct.ctx, () => {}, () => {});
  assert.equal(form, "ctx.models.onDidGenerate()");

  const fallback = makeCtx({ modelsForm: "subscribe" });
  assert.equal(bindOnGenerate(fallback.ctx, () => {}, () => {}), 'ctx.models.subscribe("onDidGenerate", cb)');

  const none = { ctx: {} };
  assert.equal(bindOnGenerate(none.ctx, () => {}, () => {}), null);
});

test("stop/deactivate：退订生成订阅与 workbench 订阅各一次，重复 deactivate 幂等", async () => {
  const { ctx, calls } = makeCtx();
  const handle = await activate(ctx, { log: () => {} });
  await flush();
  handle.stop();
  handle.stop();
  assert.equal(calls.disposed, 2, "生成订阅 + workbench 订阅各退订一次");
  deactivate();
  assert.equal(calls.disposed, 2, "重复 deactivate 不重复退订");
});

// ---------------------------------------------------------------------------
// manifest 终局契约
// ---------------------------------------------------------------------------

test("manifest：0.3.5、无视图入口、composer.status 单条且命令目标已声明", () => {
  const plugin = JSON.parse(readFileSync(join(ROOT, ".zcode-plugin", "plugin.json"), "utf8"));
  assert.equal(plugin.version, "0.3.5");
  assert.equal(plugin.extension.engines.zcode, "^1.4.0");
  assert.ok(!plugin.extension.main.startsWith("/") && !plugin.extension.main.includes(".."), "main 必须是插件根内相对路径");
  assert.equal(plugin.extension.contributes.views, undefined, "详情面板已砍除");
  const commands = plugin.extension.contributes.commands;
  assert.equal(commands.length, 1);
  assert.match(commands[0].id, /^[a-z0-9._-]{1,64}$/, "命令 id 必须符合宿主 schema");
  assert.equal(commands[0].id, "zpowerpack-rate-status");

  const items = plugin.slots?.["composer.status"];
  assert.equal(items.length, 1, "composer.status 每插件仅一条");
  const item = items[0];
  assert.match(item.id, /^[a-z0-9._-]{1,64}$/, "插槽条目 id 必须符合宿主 schema");
  assert.equal(item.id, "zpowerpack-mini");
  assert.match(item.icon, /^[a-z0-9-]{1,48}$/, "图标必须在宿主命名词表内");
  assert.equal(item.icon, "gauge");
  assert.ok(Number.isInteger(item.order) && item.order >= -1000 && item.order <= 1000, "order 必须是 -1000..1000 整数");
  assert.ok(typeof item.title === "string" && item.title.length >= 1 && item.title.length <= 80, "title 长度 1..80");
  assert.equal(Object.keys(item.target).length, 1, "target 只能有一个键（宿主 schema refine）");
  assert.deepEqual(item.target, { command: commands[0].id }, "插槽目标指向已声明命令（宿主 schema 硬约束）");
  assert.equal(item.target.view, undefined, "不得指向视图");
});

test("manifest：描述只承诺真实速率（不再宣传额度/趋势/实时估算）；marketplace 版本同步", () => {
  const plugin = JSON.parse(readFileSync(join(ROOT, ".zcode-plugin", "plugin.json"), "utf8"));
  for (const banned of ["额度", "趋势", "看板", "套餐", "实时"]) {
    assert.ok(!plugin.description.includes(banned), `描述不得再含「${banned}」`);
  }
  const market = JSON.parse(readFileSync(join(ROOT, "marketplace.json"), "utf8"));
  const entry = market.plugins.find((p) => p.name === "zpowerpack");
  assert.equal(entry.version, plugin.version, "marketplace 版本必须与 plugin.json 同步（部署缓存按版本刷新）");
  assert.equal(entry.description, plugin.description);
});
