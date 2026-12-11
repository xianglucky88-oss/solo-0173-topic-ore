import { federatedRandom } from './random.js';
import { add, rat, RAT_ZERO } from './rational.js';
import { exactWeights, weightBounds } from './weights.js';
import { decodeDrawMessage, encodeDrawMessage, pendingState, refinePending } from './handoff.js';

const INITIAL_ROUND = -1;

function countStore(topics, docs, terms) {
  return {
    byDoc: Array.from({ length: docs }, () => new Map()),
    byWord: Array.from({ length: terms }, () => new Map()),
    totals: new Array(topics).fill(0),
  };
}

function bump(counts, doc, symbol, topic, delta) {
  const docValue = (counts.byDoc[doc].get(topic) ?? 0) + delta;
  if (docValue === 0) counts.byDoc[doc].delete(topic);
  else counts.byDoc[doc].set(topic, docValue);
  const wordValue = (counts.byWord[symbol].get(topic) ?? 0) + delta;
  if (wordValue === 0) counts.byWord[symbol].delete(topic);
  else counts.byWord[symbol].set(topic, wordValue);
  counts.totals[topic] += delta;
}

// 全局词元流严格沿用集中训练的文档顺序与词内位置顺序：
// 站点按上报次序拼接，站点内文档按本地次序连续编号，
// 站点归属只决定计数存在哪里，不改变抽取次序与随机数映射。
function planTokens(siteDocuments) {
  const plan = [];
  let globalDoc = 0;
  siteDocuments.forEach((documents, site) => {
    documents.forEach((encoded, localDoc) => {
      const doc = globalDoc++;
      encoded.symbols.forEach((symbol, offset) => {
        plan.push(Object.freeze({ site, localDoc, globalDoc: doc, symbol, offset, docId: encoded.id }));
      });
    });
  });
  return Object.freeze(plan);
}

export function createFederatedChain({ sites, vocabulary, options, seed = 1 }) {
  if (!Array.isArray(sites) || sites.length === 0) throw new RangeError('At least one training site is required');
  if (!vocabulary?.tokens || !vocabulary?.index) throw new RangeError('Federated vocabulary is required');
  const topics = options?.topics;
  if (!Number.isInteger(topics) || topics < 2 || topics > 64) throw new RangeError('Invalid topic count');
  const config = { topics, alpha: options.alpha ?? 0.2, beta: options.beta ?? 0.05 };
  const width = vocabulary.tokens.length;
  const encodedSites = sites.map((site) => site.encoded);
  const tokens = planTokens(encodedSites);
  const documentCount = new Set(tokens.map((token) => token.globalDoc)).size;
  const counts = countStore(topics, documentCount, width);
  const random = federatedRandom(seed);
  const state = {
    config,
    width,
    tokens,
    sites: encodedSites,
    counts,
    assignments: new Map(),
    pending: new Map(),
    delivered: new Set(),
    cursor: 0,
    phase: 'initializing',
    round: INITIAL_ROUND,
    completedRounds: 0,
    randomState: random.state(),
  };

  const rememberRandom = () => {
    state.randomState = random.state();
  };

  const activeRound = () => (state.phase === 'initializing' ? INITIAL_ROUND : state.round);

  // 训练驱动器（仿真中由协调器扮演）据此构造交接消息；真实部署里各站点
  // 交换的是分量计数区间，weightBounds 把分量区间传播为整权重区间。
  function componentsFor(tokenSeq) {
    const token = tokens[tokenSeq];
    const doc = state.counts.byDoc[token.globalDoc];
    const word = state.counts.byWord[token.symbol];
    return Array.from({ length: topics }, (_, topic) => ({
      doc: { low: rat(doc.get(topic) ?? 0), high: rat(doc.get(topic) ?? 0) },
      word: { low: rat(word.get(topic) ?? 0), high: rat(word.get(topic) ?? 0) },
      total: { low: rat(state.counts.totals[topic]), high: rat(state.counts.totals[topic]) },
    }));
  }

  // 初始化与集中 initializeAssignments 对齐：等概率 floor(u * K)，
  // 交接消息的权重槽位全部相等，区间解析同样唯一收敛到该主题。
  function initialMessage(tokenSeq, draw) {
    const intervals = Array.from({ length: topics }, () => ({ low: rat(1n), high: rat(1n) }));
    const cumulative = [];
    let running = RAT_ZERO;
    for (const interval of intervals) {
      running = add(running, interval.low);
      cumulative.push({ low: running, high: running });
    }
    return {
      token: tokenSeq,
      round: INITIAL_ROUND,
      draw,
      totalMass: running,
      cumulative,
      intervals,
      approximation: Array.from({ length: topics }, () => rat(1n)),
      position: tokens[tokenSeq],
    };
  }

  function exactMessage(tokenSeq, draw) {
    if (state.phase === 'initializing') return initialMessage(tokenSeq, draw);
    const token = tokens[tokenSeq];
    const weights = exactWeights(state.counts, token.globalDoc, token.symbol, width, config);
    const intervals = weights.map((weight) => ({ low: weight, high: weight }));
    const cumulative = [];
    let running = RAT_ZERO;
    for (const weight of weights) {
      running = add(running, weight);
      cumulative.push({ low: running, high: running });
    }
    return {
      token: tokenSeq,
      round: activeRound(),
      draw,
      totalMass: running,
      cumulative,
      intervals,
      approximation: [...weights],
      position: token,
    };
  }

  function applyAssignment(tokenSeq, topic) {
    const token = tokens[tokenSeq];
    bump(state.counts, token.globalDoc, token.symbol, topic, 1);
    state.assignments.set(tokenSeq, topic);
  }

  // 与集中 resampleOccurrence 同一时序：重抽样前先把旧赋值移出计数。
  // 初始化阶段没有旧赋值；sweep 中即使词元进入待定，旧赋值也保持下线，
  // 直到补充信息确认新归属后再计入，保证后续词元看到的计数与不中断进程一致。
  function retirePrevious(tokenSeq) {
    if (state.phase !== 'sweep') return;
    const previous = state.assignments.get(tokenSeq);
    if (previous === undefined) throw new RangeError('Sweep token is missing its previous assignment');
    const token = tokens[tokenSeq];
    bump(state.counts, token.globalDoc, token.symbol, previous, -1);
  }

  function ingest(messageInput) {
    const message = messageInput.intervals?.[0]?.low?.numerator === undefined
      ? decodeDrawMessage(messageInput)
      : messageInput;
    if (message.token !== state.cursor) throw new RangeError('Handoff message is out of draw order');
    if (message.round !== activeRound()) throw new RangeError('Handoff message belongs to another round');
    // 幂等以消息内容为键：同一份补充信息反复送达只计入一次；
    // 同一词元的更精确信息（区间更窄、内容不同）是新消息，正常接续处理。
    const contentKey = encodeDrawMessage(message);
    const fingerprint = JSON.stringify(contentKey);
    if (state.delivered.has(fingerprint)) return state.pending.get(message.token) ?? null;
    const existing = state.pending.get(message.token);
    const resolved = existing ? refinePending(existing, message) : pendingState(message);
    state.delivered.add(fingerprint);
    if (resolved.status === 'confirmed') {
      applyAssignment(message.token, resolved.topic);
      state.pending.delete(message.token);
      state.cursor = message.token + 1;
    } else {
      state.pending.set(message.token, resolved);
    }
    rememberRandom();
    return resolved;
  }

  // 推进全局抽取流。policy(exactMessage, context) 返回要送达的消息：
  // 精确消息立刻确认；粗区间可能让词元进入待定，该轮在原地保持未完成。
  function advance(policy) {
    const events = [];
    let guard = 0;
    if (state.phase === 'initializing') {
      // 初始化与集中 initializeAssignments 严格对齐：floor(u * K) 等概率抽取，
      // 仍经由同一套交接消息与幂等状态机，使初始化阶段同样支持待定与接续。
      while (state.cursor < tokens.length) {
        if (guard++ > 1_000_000) throw new RangeError('Advance stalled on a pending token');
        if (state.pending.has(state.cursor)) {
          events.push({ token: state.cursor, status: 'pending', topic: null, candidates: [...state.pending.get(state.cursor).candidates] });
          break;
        }
        const tokenSeq = state.cursor;
        const draw = random.take();
        rememberRandom();
        const message = policy(initialMessage(tokenSeq, draw), { components: null, bounds: null });
        const result = ingest(message);
        events.push({ token: tokenSeq, status: result.status, topic: result.topic ?? null, candidates: [...result.candidates] });
        if (result.status === 'pending') break;
      }
      if (state.cursor === tokens.length && state.pending.size === 0) {
        state.phase = 'sweep';
        state.round = 0;
        state.cursor = 0;
        state.delivered.clear();
      }
      return freezeReport(events);
    }
    while (state.cursor < tokens.length) {
      if (guard++ > 1_000_000) throw new RangeError('Advance stalled on a pending token');
      if (state.pending.has(state.cursor)) {
        const pending = state.pending.get(state.cursor);
        events.push({ token: state.cursor, status: 'pending', topic: null, candidates: [...pending.candidates] });
        break;
      }
      const tokenSeq = state.cursor;
      retirePrevious(tokenSeq);
      const draw = random.take();
      rememberRandom();
      const message = policy(exactMessage(tokenSeq, draw), {
        components: componentsFor(tokenSeq),
        bounds: (components) => weightBounds(components, width, config),
      });
      const result = ingest(message);
      events.push({ token: tokenSeq, status: result.status, topic: result.topic ?? null, candidates: [...result.candidates] });
      if (result.status === 'pending') break;
    }
    if (state.cursor === tokens.length && state.pending.size === 0) {
      state.completedRounds++;
      state.round = state.completedRounds;
      state.cursor = 0;
      state.delivered.clear();
    }
    return freezeReport(events);
  }

  function freezeReport(events) {
    return Object.freeze({
      phase: state.phase,
      round: state.round,
      completedRounds: state.completedRounds,
      cursor: state.cursor,
      pending: [...state.pending.values()].map((entry) => ({
        token: entry.token,
        round: entry.round,
        status: entry.status,
        candidates: [...entry.candidates],
        approximation: [...entry.approximation],
        intervals: entry.intervals,
        draw: entry.draw,
      })),
      events: Object.freeze(events),
    });
  }

  // sweep 中途待定时旧赋值已下线，计数与赋值暂时不一致，
  // 因此快照同时携带计数账本和赋值表，接手端无需猜测待定词元的临时状态。
  function handoff() {
    return {
      version: 1,
      phase: state.phase,
      round: state.round,
      completedRounds: state.completedRounds,
      cursor: state.cursor,
      randomState: state.randomState,
      counts: {
        totals: [...state.counts.totals],
        byDoc: state.counts.byDoc.map((row) => [...row]),
        byWord: state.counts.byWord.map((row) => [...row]),
      },
      assignments: [...state.assignments.entries()].sort((a, b) => a[0] - b[0]),
      pending: [...state.pending.values()].map((entry) => encodeDrawMessage({
        token: entry.token,
        round: entry.round,
        draw: entry.draw,
        totalMass: entry.totalMass,
        cumulative: entry.cumulative,
        intervals: entry.intervals,
        approximation: entry.approximation,
      })),
      delivered: [...state.delivered],
    };
  }

  function restoreHandoff(saved) {
    if (saved?.version !== 1) throw new RangeError('Unknown handoff snapshot version');
    if (saved.phase !== state.phase || saved.round !== state.round) {
      throw new RangeError('Handoff snapshot does not match this chain position');
    }
    if (!saved.counts || !Array.isArray(saved.counts.totals) || !Array.isArray(saved.counts.byDoc) || !Array.isArray(saved.counts.byWord)) {
      throw new RangeError('Handoff snapshot is missing the count ledger');
    }
    state.completedRounds = saved.completedRounds;
    state.cursor = saved.cursor;
    state.randomState = saved.randomState;
    state.assignments = new Map(saved.assignments);
    state.delivered = new Set(saved.delivered);
    state.counts.totals = [...saved.counts.totals];
    state.counts.byDoc = saved.counts.byDoc.map((row) => new Map(row));
    state.counts.byWord = saved.counts.byWord.map((row) => new Map(row));
    state.pending = new Map();
    // 从同一消息重新推导待定状态：同一份权重信息在任何站点结论一致。
    for (const encoded of saved.pending) {
      const resolved = pendingState(decodeDrawMessage(encoded));
      state.pending.set(resolved.token, resolved);
    }
    return status();
  }

  function tokenStatus(tokenSeq) {
    const pending = state.pending.get(tokenSeq);
    if (pending) return Object.freeze({ token: tokenSeq, status: 'pending', candidates: [...pending.candidates], round: pending.round });
    if (state.assignments.has(tokenSeq)) return Object.freeze({ token: tokenSeq, status: 'confirmed', topic: state.assignments.get(tokenSeq) });
    return Object.freeze({ token: tokenSeq, status: 'unreached' });
  }

  function status() {
    return Object.freeze({
      phase: state.phase,
      round: state.round,
      completedRounds: state.completedRounds,
      cursor: state.cursor,
      totalTokens: tokens.length,
      pendingTokens: [...state.pending.keys()],
      confirmed: state.assignments.size,
    });
  }

  return Object.freeze({
    advance,
    ingest,
    handoff,
    restoreHandoff,
    status,
    tokenStatus,
    exactMessage: (tokenSeq) => exactMessage(tokenSeq, random.take()),
    get internals() {
      return state;
    },
    vocabulary,
  });
}
