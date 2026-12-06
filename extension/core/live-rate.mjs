/**
 * 当前会话 token 速率状态机（v0.3.5 final-only 口径，纯内存、无 IO、无定时器）。
 *
 * 数据源取舍（2026-12-06 用户拍板）：只消费宿主官方 models.onDidGenerate 的 final 事件——
 * final 值 = 真实 usage token ×1000 ÷（生成时长 − 首内容耗时），是每请求结束后的真实速率
 * 精值；streaming 估算值（chunk 字符数÷3÷自首块毫秒，累计平均语义）全部忽略，不再展示。
 * 背景：流式估算在宿主重试清零累计窗口等场景会产生数千级短分母伪影，且累计平均天然缓变、
 * 观感失真——任何客户端门控都无法在「实时」与「不失真」之间两全，故整体放弃流式估算。
 */

/** 速率文案精度：1 位小数并去掉尾随 0（428.6、300），与宿主数字字体观感一致 */
export function fmtRate(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  const v = Math.round(n * 10) / 10;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

/**
 * 创建速率状态机（每个扩展激活一份；宿主单线程事件循环，无并发风险）。
 * @returns {{
 *   onEvent(ev: object): boolean,
 *   displayFor(sessionId: string): string|null
 * }} onEvent=官方生成事件入口（只认 final；返回 true 表示该会话展示值变化，调用方据此刷新素条）；
 *    displayFor=按会话取素条文案（无历史 final → null，素条隐藏）
 */
export function createRateBoard() {
  /** 会话状态：sessionId → 最近一次 final 的真实速率（每请求结束更新一次，停工后长期保留） */
  const sessions = new Map();

  return {
    /**
     * 官方生成事件入口：streaming 估算一律忽略；final 精值直录，不做平滑与补帧。
     * @param {object} ev 宿主事件载荷（键名契约：sessionId/phase/outputTokensPerSecond；
     *        outputTokensPerSecond 单位 tok/s，来自宿主按真实 usage token 的完成统计）
     * @returns {boolean} true=该会话展示值已变化（调用方需要刷新素条）；
     *          false=streaming 事件/脏数据/同值重复（展示值不变）
     */
    onEvent(ev) {
      // 只认 final：流式估算不再消费（含脏数据防线——缺键/非有限非负值直接忽略，不编造数据）
      if (ev?.phase !== "final") return false;
      const sessionId = ev?.sessionId;
      const tps = ev?.outputTokensPerSecond;
      if (typeof sessionId !== "string" || sessionId.length === 0) return false;
      if (typeof tps !== "number" || !Number.isFinite(tps) || tps < 0) return false;

      const changed = sessions.get(sessionId) !== tps;
      sessions.set(sessionId, tps);
      return changed;
    },

    /**
     * 按会话取素条展示文案（本插件唯一展示契约）。
     * @param {string} sessionId 会话 id（宿主 slots.update 会话作用域键）
     * @returns {string|null} 「120.8 tok/s」（最近一次请求结束后的真实 token 速率精值）；
     *          null=该会话尚无任何 final（素条须隐藏，为空不展示）
     */
    displayFor(sessionId) {
      const tps = sessions.get(sessionId);
      return typeof tps === "number" ? `${fmtRate(tps)} tok/s` : null;
    },
  };
}
