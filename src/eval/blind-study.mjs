/**
 * 观微（Guanwei）M1 Ground Truth — 小样本随机分组交叉盲测协议：随机分组与计分（YOU-6 / AC-003.2）。
 *
 * 设计（详见 docs/m1-blind-study-protocol.md）：
 * - 交叉设计：每位参与者完成全部任务 × 两个对照臂（A = 原始日志检索；B = 工作台诊断证据跳转），
 *   臂顺序按参与者均衡随机（AB / BA 各约一半），任务顺序随机；
 * - 计分：分臂成功率、中位/P90 耗时与点击数、首点正确率；配对差值（A − B）中位数、符号检验双侧精确 p 值、
 *   种子化 bootstrap 95% 置信区间；
 * - 诚实声明：本模块只做协议与统计计算；真人 ≥8 人盲测尚未执行，禁止伪造参与者数据。
 */

export class BlindStudyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BlindStudyError';
    this.code = code;
  }
}

export const ARMS = Object.freeze(['A', 'B']);
export const ARM_LABELS = Object.freeze({ A: '原始日志检索', B: '工作台诊断证据跳转' });
export const BLIND_STUDY_DISCLAIMER = '真人随机分组交叉盲测（建议 ≥8 人 × 3 题）尚未执行，待招募真实参与者后使用本脚本计分；禁止伪造数据。';

export function hashSeed(seed) {
  let h = 2166136261 >>> 0;
  const text = String(seed);
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32 确定性伪随机数生成器（0,1)。 */
export function createRng(seed) {
  let state = hashSeed(seed);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffleCopy(items, rng) {
  const list = [...items];
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

function assertUniqueNonEmptyStrings(values, field) {
  if (!Array.isArray(values) || values.length === 0) throw new BlindStudyError('INVALID_INPUT', `${field} 必须为非空数组`);
  const seen = new Set();
  for (const value of values) {
    if (typeof value !== 'string' || !value.trim()) throw new BlindStudyError('INVALID_INPUT', `${field} 元素必须为非空字符串`);
    if (seen.has(value)) throw new BlindStudyError('INVALID_INPUT', `${field} 存在重复值: ${value}`);
    seen.add(value);
  }
}

/**
 * 生成均衡随机的交叉分组与试验顺序。
 */
export function assignCrossover(participantIds, taskIds, { seed = 'guanwei-blind-v1' } = {}) {
  assertUniqueNonEmptyStrings(participantIds, 'participantIds');
  assertUniqueNonEmptyStrings(taskIds, 'taskIds');
  const rng = createRng(seed);
  const n = participantIds.length;
  const half = Math.ceil(n / 2);
  const armOrders = shuffleCopy(
    Array.from({ length: n }, (_, index) => (index < half ? ['A', 'B'] : ['B', 'A'])),
    rng
  );
  const assignments = participantIds.map((participantId, index) => {
    const armOrder = armOrders[index];
    const taskOrder = shuffleCopy(taskIds, rng);
    let position = 0;
    const trials = [];
    for (const arm of armOrder) {
      for (const taskId of taskOrder) {
        position += 1;
        trials.push({ participant_id: participantId, task_id: taskId, arm, position });
      }
    }
    return { participant_id: participantId, arm_order: armOrder, task_order: taskOrder, trials };
  });
  const abCount = assignments.filter((a) => a.arm_order[0] === 'A').length;
  return {
    seed,
    design: 'crossover',
    participants: n,
    tasks: taskIds.length,
    arm_order_balance: { AB: abCount, BA: n - abCount },
    assignments
  };
}

function round4(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  return Math.round((value + Number.EPSILON) * 10000) / 10000;
}

function medianOf(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function percentileOf(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

function combination(n, k) {
  if (k < 0 || k > n) return 0;
  const kk = Math.min(k, n - k);
  let result = 1;
  for (let i = 1; i <= kk; i += 1) {
    result = (result * (n - kk + i)) / i;
  }
  return result;
}

/** 符号检验双侧精确 p 值（忽略零差值）。 */
export function signTestTwoSided(positive, negative) {
  const n = positive + negative;
  if (n === 0) return 1;
  const k = Math.min(positive, negative);
  let tail = 0;
  for (let i = 0; i <= k; i += 1) tail += combination(n, i);
  return Math.min(1, (2 * tail) / 2 ** n);
}

function validateRecords(records) {
  if (!Array.isArray(records) || records.length === 0) throw new BlindStudyError('INVALID_INPUT', 'records 必须为非空数组');
  const seen = new Set();
  for (const [index, record] of records.entries()) {
    if (!record || typeof record !== 'object') throw new BlindStudyError('INVALID_INPUT', `records[${index}] 不是对象`);
    for (const field of ['participant_id', 'task_id']) {
      if (typeof record[field] !== 'string' || !record[field].trim()) throw new BlindStudyError('INVALID_INPUT', `records[${index}] 缺少 ${field}`);
    }
    if (!ARMS.includes(record.arm)) throw new BlindStudyError('INVALID_INPUT', `records[${index}] arm 仅支持 A/B`);
    if (typeof record.success !== 'boolean') throw new BlindStudyError('INVALID_INPUT', `records[${index}] success 必须为布尔值`);
    if (typeof record.time_seconds !== 'number' || !Number.isFinite(record.time_seconds) || record.time_seconds < 0) {
      throw new BlindStudyError('INVALID_INPUT', `records[${index}] time_seconds 必须为非负数字`);
    }
    if (typeof record.clicks !== 'number' || !Number.isFinite(record.clicks) || record.clicks < 0) {
      throw new BlindStudyError('INVALID_INPUT', `records[${index}] clicks 必须为非负数字`);
    }
    if (record.first_click_correct !== undefined && record.first_click_correct !== null && typeof record.first_click_correct !== 'boolean') {
      throw new BlindStudyError('INVALID_INPUT', `records[${index}] first_click_correct 必须为布尔值`);
    }
    const key = `${record.participant_id}|${record.task_id}|${record.arm}`;
    if (seen.has(key)) throw new BlindStudyError('INVALID_INPUT', `重复记录: ${key}`);
    seen.add(key);
  }
}

function summarizeRecords(records) {
  const n = records.length;
  if (!n) return { n: 0, success_rate: null, median_time_seconds: null, p90_time_seconds: null, median_clicks: null, p90_clicks: null, first_click_accuracy: null };
  const successes = records.filter((r) => r.success).length;
  const times = records.map((r) => r.time_seconds);
  const clicks = records.map((r) => r.clicks);
  const firstClicks = records.filter((r) => typeof r.first_click_correct === 'boolean');
  return {
    n,
    success_rate: round4(successes / n),
    median_time_seconds: round4(medianOf(times)),
    p90_time_seconds: round4(percentileOf(times, 0.9)),
    median_clicks: round4(medianOf(clicks)),
    p90_clicks: round4(percentileOf(clicks, 0.9)),
    first_click_accuracy: firstClicks.length ? round4(firstClicks.filter((r) => r.first_click_correct).length / firstClicks.length) : null
  };
}

/**
 * 计分：分臂 + 分任务 + 配对交叉差值（A − B）、符号检验与 bootstrap 中位数差值 95% CI。
 */
export function scoreBlindStudy(records, { seed = 'guanwei-blind-v1', bootstrapIterations = 1000 } = {}) {
  validateRecords(records);
  const participants = Array.from(new Set(records.map((r) => r.participant_id))).sort();
  const tasks = Array.from(new Set(records.map((r) => r.task_id))).sort();
  const arms = {};
  for (const arm of ARMS) arms[arm] = { label: ARM_LABELS[arm], ...summarizeRecords(records.filter((r) => r.arm === arm)) };
  const byTask = {};
  for (const taskId of tasks) {
    byTask[taskId] = {};
    for (const arm of ARMS) byTask[taskId][arm] = summarizeRecords(records.filter((r) => r.task_id === taskId && r.arm === arm));
  }

  const pairMap = new Map();
  for (const record of records) {
    const key = `${record.participant_id}|${record.task_id}`;
    if (!pairMap.has(key)) pairMap.set(key, { participant_id: record.participant_id, task_id: record.task_id });
    pairMap.get(key)[record.arm] = record;
  }
  const pairs = [];
  for (const pair of pairMap.values()) {
    if (!pair.A || !pair.B) continue;
    const diffTime = pair.A.time_seconds - pair.B.time_seconds;
    const diffClicks = pair.A.clicks - pair.B.clicks;
    pairs.push({
      participant_id: pair.participant_id,
      task_id: pair.task_id,
      a_success: pair.A.success,
      b_success: pair.B.success,
      diff_time_seconds: round4(diffTime),
      diff_clicks: round4(diffClicks),
      faster_arm: diffTime > 0 ? 'B' : diffTime < 0 ? 'A' : 'tie'
    });
  }
  const diffs = pairs.map((p) => p.a_success === p.b_success ? null : p).filter(Boolean);
  const timeDiffs = pairs.map((p) => p.a_success && p.b_success ? p.diff_time_seconds : null).filter((v) => v !== null);
  // diff = A − B：diff < 0 表示 A 更快；diff > 0 表示 B 更快
  const aFaster = timeDiffs.filter((d) => d < 0).length;
  const bFaster = timeDiffs.filter((d) => d > 0).length;
  const ties = timeDiffs.filter((d) => d === 0).length;
  let medianDiffCi = null;
  if (timeDiffs.length) {
    const rng = createRng(`${seed}|bootstrap`);
    const bootMedians = [];
    for (let i = 0; i < bootstrapIterations; i += 1) {
      const sample = Array.from({ length: timeDiffs.length }, () => timeDiffs[Math.floor(rng() * timeDiffs.length)]);
      bootMedians.push(medianOf(sample));
    }
    bootMedians.sort((a, b) => a - b);
    medianDiffCi = {
      lower: round4(bootMedians[Math.floor(0.025 * (bootstrapIterations - 1))]),
      upper: round4(bootMedians[Math.floor(0.975 * (bootstrapIterations - 1))])
    };
  }
  return {
    disclaimer: BLIND_STUDY_DISCLAIMER,
    participants: participants.length,
    tasks: tasks.length,
    record_count: records.length,
    arms,
    by_task: byTask,
    paired: {
      pairs: pairs.length,
      success_discordant_pairs: diffs.length,
      median_diff_time_seconds_a_minus_b: timeDiffs.length ? round4(medianOf(timeDiffs)) : null,
      median_diff_time_ci95: medianDiffCi,
      a_faster: aFaster,
      b_faster: bFaster,
      ties,
      sign_test_two_sided_p: signTestTwoSided(aFaster, bFaster),
      details: pairs
    }
  };
}
