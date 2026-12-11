# 多训练证据对账报告（Topic Ore Reconciliation）

`src/reconcile/` 在原有 Topic Ore 平滑公式之上，解决“审核端只有确认总量、站点只陆续上报部分主题词计数”的不确定性对账问题。它不修改原有 Gibbs 训练引擎；当证据把计数表唯一确定时，仍使用项目原有定义生成概率，并可按调用方给定容差与 `chain.model().table` 核对。

## 1. 数学契约

设有 `M ≥ 2` 个已结束训练，共享词表 `V` 个词、相同主题数 `K`。训练 `m` 的确认数据为：

- 主题词元总数：`R[m][t] = Σ_w n[m][t][w]`；
- 各词出现总数：`C[m][w] = Σ_t n[m][t][w]`；
- 同一训练满足 `Σ_t R[m][t] = Σ_w C[m][w]`。

已采信证据是若干精确单元约束 `n[m][t][w] = c`（证据登记/更正后形成的有效约束）。所有相容计数构成有限整数运输问题：

```text
n[m][t][w] ∈ Z≥0
Σ_w n[m][t][w] = R[m][t]
Σ_t n[m][t][w] = C[m][w]
n[m][t][w] = c  （对每个有效证据键）
```

每个训练沿用自己的平滑参数 `β[m]`（即原 `topicWordTable` 使用的 `beta`；`alpha` 只影响文档-主题分布，不进入主题词表）：

```text
p[m][t][w] = (n[m][t][w] + β[m]) / (R[m][t] + V·β[m])
```

由于行分母由已确认主题总数固定，`p` 对单元计数单调仿射；报告通过穷举全部相容整数表得到每个 `(m,t,w)` 的精确 `countMin/countMax` 与 `probabilityMin/probabilityMax`，并保留达到端点的计数见证。

### 主题对应

以 `referenceTrainingId` 指定的训练为参照。对参照表 `P0` 与另一训练 `Pm` 的每一份相容计数实现，定义排列 `π` 的总重合量：

```text
Overlap(π) = Σ_t Σ_w min(P0[t][w], Pm[π[t]][w])
```

引擎枚举该实现下**所有**达到最大值的一一对应，而不是只返回 Hungarian 算法找到的一个排列。

跨全部相容计数实现后：

- `necessaryPermutations`：在每一份计数实现的最优集合中都出现的排列；
- `possiblePermutations`：至少在一份计数实现中属于最优集合的排列；
- 边状态：
  - `necessary`：该 `(参照主题, 对方主题)` 边出现在每份实现的每个最优排列中；
  - `possible`：至少在一个最优排列中出现；
  - `impossible`：从未出现。

若某实现有多个并列最优排列，报告同时保留全部候选及其见证。

### 等权平均与榜首

对参照主题 `r`，从每个其他训练的当前最优排列集合中各选一个 `π_m`，则等权平均向量为：

```text
A[r][w] = (1/M) · (P0[r][w] + Σ_{m≠0} Pm[π_m[r]][w])
```

引擎遍历所有训练计数表组合以及各对的全部最优排列组合，给出每个词的可达概率区间。榜首集合按调用方容差判定并列：

- `necessary`：在所有相容计数与所有最优对应组合中均为榜首；
- `possible`：存在至少一个见证使其成为榜首；
- 对并列榜首，`averageTopics[*].tieWitnesses` 保存同时支持并列的各训练完整计数、排列、平均概率和并列词。

## 2. 纯报告 API

```js
import { reconcileTrainings } from './src/index.js';

const report = reconcileTrainings({
  vocabulary: ['leaf', 'light', 'orbit', 'root', 'satellite', 'seed', 'soil', 'star'],
  referenceTrainingId: 'train-alpha',
  topics: 2,
  trainings: [
    {
      id: 'train-alpha',
      topics: 2,
      beta: 0.05,
      confirmed: {
        topicTotals: [9, 12],
        wordTotals: [2, 2, 3, 3, 2, 3, 3, 3],
        source: { type: 'audit' },
      },
      // 可选：真实 chain.model().table；证据唯一时自动核对
      originalTable: chainAlpha.model().table,
    },
    // ...train-beta, train-gamma
  ],
  evidence: [
    {
      id: 'e-alpha-orbit',
      trainingId: 'train-alpha',
      siteId: 'station-north',
      checkpointId: 'cp-alpha-end',
      topic: 0,
      word: 'orbit', // 或 wordIndex: 2
      count: 3,
      kind: 'station-count',
    },
  ],
}, {
  tolerance: { atol: 1e-12, rtol: 1e-12 },
  maxWitnesses: 8,
  maxTieWitnesses: 20,
  generatedAt: '2026-12-10T12:00:00.000Z',
});
```

主要输出位置：

- `report.trainings[].probabilityRanges[topic].words[]`：逐词计数/概率范围；
- `report.trainings[].flatProbabilityRanges[]`：便于按训练、主题、词查询的扁平表；
- `report.comparisons[]`：每对训练的全部必要/可能排列、边状态、重合量范围和见证；
- `report.averageTopics[]`：参照主题的平均概率范围、`leaderStatuses`、`possibleLeaders`、`necessaryLeaders` 和 `tieWitnesses`；
- `report.completeness`：相容表数量、全局组合数、穷举是否完整；
- `report.trainings[].convergence`：唯一表与原表的容差核对结果。

唯一计数表收敛核对也可单独调用：

```js
import { checkUniqueConvergence } from './src/index.js';
checkUniqueConvergence(report, 'train-alpha', chainAlpha.model().table, { atol: 1e-10, rtol: 1e-10 });
```

## 3. 证据登记、更正优先级与拒绝原因

`EvidenceReconciliationSession` 按到达顺序登记证据，但最终有效约束按权威等级和同站更正规则消解：

```js
const session = new EvidenceReconciliationSession({
  vocabulary,
  referenceTrainingId: 'train-alpha',
  trainings,
  checkpoints: [
    { id: 'cp-alpha-station', trainingId: 'train-alpha', siteId: 'station-north', status: 'ended' },
    { id: 'cp-alpha-verified', trainingId: 'train-alpha', siteId: 'station-north', status: 'verified-end' },
  ],
  evidence: initialEvidence,
}, { tolerance: { atol: 1e-12, rtol: 1e-12 }, vault });

session.ingest(supplementEvents, { batchId: 'supplement-1' });
const report = session.getReport();
```

证据必须包含 `trainingId`、`siteId`、`checkpointId`、`topic`、可解析的 `word/wordIndex` 和非负整数 `count`。检查点必须已结束且属于同一训练；证据站点必须与检查点站点一致。

权威等级：

- `provisional`：站点暂记（`kind: 'provisional-count'` 或未核实检查点的普通上报）；
- `verified`：核实结束检查点的更正/计数（`status: 'verified-end'`、`kind: 'verified-count'`、`kind: 'correction'`，或 `evidenceGrade: 'verified'`）。

规则：

1. 同训练、同键、同站的核实更正可以替换暂记值；替换前会对整个候选证据集做总量和联合可行性校验。
2. 已存在核实更正后，新的暂记重发一律返回 `CORRECTION_PROTECTED`，即使数值相同也不能覆盖权威来源。
3. 同等级不同值、或不同站的冲突，返回 `EVIDENCE_CONFLICT`，不替换既有约束。
4. 错引训练/检查点、检查点训练或站点不匹配、计数超过确认行/列总量、固定和超过总量、联合不可行，均产生结构化拒绝：

```json
{
  "code": "CHECKPOINT_TRAINING_MISMATCH",
  "evidenceId": "cross-training-checkpoint-reference",
  "reason": "检查点属于另一个训练；错引检查点不能作为本训练证据……",
  "sources": [
    { "type": "evidence", "evidenceId": "...", "trainingId": "train-alpha", "checkpointId": "cp-beta-south" },
    { "type": "checkpoint", "checkpointId": "cp-beta-south", "trainingId": "train-beta", "siteId": "station-south" }
  ]
}
```

无效事件不会改变 `session.lastReport` 指向的上一次有效报告；每个批次收据包含 `accepted/rejected/corrected/corroborated` 和 `reportStatus`。

### 本地留存

`LocalEvidenceVault(rootDirectory)` 将以下内容写入本地目录：

- `raw/<training>/<site>/<checkpoint>/<evidenceId>.json`：各站原文/事件载荷；
- `assignments/.../*.json`：逐词元赋值（通过事件 `assignments` 或显式 `saveAssignments`）；
- `station-tables/.../complete-count-table.json`：完整站点计数表（通过 `event.stationTable` 或 `saveStationTable`）；
- `checkpoints/...json`：结束检查点；
- `evidence-log.jsonl`：接受、更正、拒绝和批次收据日志。

这些文件不经过网络或外部服务。

## 4. 分批交接等价与补证查询

同一组有序补证拆成不同批次、但最终有效证据集相同时，规范报告应相同：

```js
import { compareBatchHandovers } from './src/index.js';

const comparison = compareBatchHandovers(baseInput, [
  { id: 'two-chunks', batches: [{ id: 'a', events: chunkA }, { id: 'b', events: chunkB }] },
  { id: 'one-batch', batches: [{ id: 'all', events: allEvents }] },
  { id: 'one-by-one', batches: allEvents.map((event, i) => ({ id: `b${i}`, events: [event] })) },
], { generatedAt: 'fixed', tolerance });

console.log(comparison.equivalent, comparison.reportFingerprints);
```

会话每次补证返回 `diff`；也可对两份已发布报告计算差异：

```js
import { diffReports, queryReconciliationChange } from './src/index.js';

const diff = diffReports(beforeReport, afterReport);
const change = queryReconciliationChange(diff, {
  trainingId: 'train-alpha',
  topic: 0,
  word: 'light',
}, report.vocabulary);
```

`change.probabilityChanges` 精确到训练/主题/词；`correspondenceChanges` 和 `leaderChanges` 返回该参照主题层级的对应与榜首变化；`wordLeaderChange` 单独给出所查词的榜首状态迁移。

CLI：

```bash
npm run reconcile -- run --input bundle.json --output report-envelope.json --vault .local-reconcile
npm run reconcile -- compare --input handovers.json --output comparison.json
npm run reconcile -- diff --before report-baseline.json --after report-final.json --output diff.json
npm run reconcile -- query-diff --diff diff.json --report report-final.json \
  --training train-alpha --topic 0 --word light
```

可直接运行的最小分批输入见 `examples/reconcile-bundle.example.json`：

```bash
node src/reconcile/cli.js run --input examples/reconcile-bundle.example.json --output /tmp/report.json
```

## 5. 可复现示例

```bash
npm run reconcile:scenario
```

该脚本使用项目自带四份文档、`K=2`、`minOccurrences=2` 和种子 19/27/42 训练 40 轮，从真实检查点重建计数与确认总量，然后模拟三个站点的部分上报、一次核实检查点更正、被保护的暂记重发和五类错误证据。

产物位于：

- `reports/reconcile/report-baseline.json`
- `reports/reconcile/report-final.json`
- `reports/reconcile/diff-baseline-to-final.json`
- `reports/reconcile/evidence-rejections.json`
- `reports/reconcile/batch-handover-comparison.json`
- `reports/reconcile/query-alpha-topic0-light.json`
- `reports/reconcile/SUMMARY.md`
- `.local-reconcile/`：本地原文、赋值、完整站点表和日志。

自动化测试：

```bash
npm test
```

覆盖区间穷举、唯一表收敛、全部最优排列、平均范围与并列见证、更正优先级、拒绝来源、分批等价、补证查询，以及真实 Topic Ore 训练表的容差核对。

## 6. 规模与完整性说明

默认对审计尺度的 `K/V` 穷举全部整数运输表和 `K!` 排列；这是“所有相容计数”的精确实现。可通过 `maxTablesPerTraining`、`exhaustivePermutationLimit`、`maxOptimalPermutations` 控制资源，报告中的 `completeness.exhaustiveCountEnumeration` 与 `comparisons[].matchingComplete` 会如实标记是否发生截断。对于大型主题数，调用方应提供更强的约束证据或自定义优化后端；当前零依赖实现优先保证本任务要求的可审计见证和精确区间。
