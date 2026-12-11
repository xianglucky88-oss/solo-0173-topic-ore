# Topic Ore

语料主题的折叠 Gibbs 推断。从多篇文档的词元赋值与共享词频计数反复抽样，得到主题词、文档混合和固定主题的陌生文本推断。

## 快速运行

在 Node.js 20.20.2 下验证，使用 ESM 和 Node.js 标准库。进入本仓目录即可运行。

```bash
npm run build
npm run demo
```

`npm run demo` 每行输出一条 JSON，包含工作流名和实际结果。合成输入在 `examples/workflows.js`，库入口为 `src/index.js`。

## 输入与运行结果

带标识文本、主题数、平滑先验、词频下限、种子及可选检查点。

| 工作流 | 单项命令 | 结果 |
| --- | --- | --- |
| 训练计数守恒 | `npm run demo -- conservation` | 21 个保留词元的归属恒定 |
| 检查点接续 | `npm run demo -- resume` | 检查点最终逐字段一致 |
| 主题词与文档分布 | `npm run demo -- posterior` | 主题词行和文档行均归一 |
| 陌生文本推断 | `npm run demo -- inference` | 两词参与并记录一个未登录词 |
| 隐藏文本评分 | `npm run demo -- completion` | 隐藏词概率可逐项复算 |
| 主题高概率词 | `npm run demo -- leading` | 最高概率与独立行最大值一致 |
| 主题辨识词 | `npm run demo -- distinct` | 双主题词比可单项复算 |
| 主题不确定性 | `npm run demo -- entropy` | 大于零且不超过均匀分布的上界 |

| 稀疏条件抽样 | `npm run demo -- sparse` | 检查点恢复一致，稀疏计数单元 26 / 204 |
| 语料版本迁移 | `npm run demo -- revisions` | 词表变化时保留已有词元主题分配 |
| 编辑事务回滚 | `npm run demo -- atomic` | 无效编辑不会改变随机状态及赋值 |
| 检查点版本迁移 | `npm run demo -- legacy` | 支持版本 1 恢复，生成版本 2 |
| 分站精确复算 | `npm run demo -- federatedExact` | 多端逐词元与集中稠密抽样逐字段一致 |
| 分站区间待定 | `npm run demo -- federatedInterval` | 仅确认对所有相容权重一致的抽取，其余待定 |
| 分站交接换端 | `npm run demo -- federatedHandoff` | 无原文交接后继续一致，换分站边界不变 |
| 区间判定单元 | `npm run demo -- federatedDecision` | 精确权重沿用集中边界，跨区间歧义列出待精化权重 |

## 训练引擎

```js
import { createTopicChain } from './src/index.js';

const chain = createTopicChain([
  { id: 'a', text: 'oak oak leaf' },
  { id: 'b', text: 'leaf root' },
], { topics: 16, minOccurrences: 2 }, { seed: 19 });
chain.sweepSparse(10);
chain.updateCorpus({ upsert: [{ id: 'c', text: 'root root seed seed' }] });
const saved = chain.checkpoint();
const restored = createTopicChain(chain.sourceDocuments(), { topics: 16, minOccurrences: 2 }, { checkpoint: saved });
restored.sweepSparse(10);
console.log(restored.audit(), restored.storage());
```

`chain.sweep(steps)` 保留旧版的逐主题抽样次序，`chain.sweepSparse(steps)` 将条件概率分解为全主题平滑质量、活跃文档质量和活跃词项质量，通过质量树更新受影响主题。两种方法条件分布相同，随机数映射顺序不同。续跑时按原来的方法调用即可复现。

训练计数只保存非零文档-主题和词项-主题单元。`storage()` 报告计数单元数，不能直接用来估算 JavaScript Map 的内存字节数。`model()` 仍生成兼容旧调用者的完整概率表。稀疏模式在少量活跃主题时减少全主题遍历，稠密场景可能更适合原采样入口。

`updateCorpus({ remove, upsert })` 对语料进行事务编辑。删除 ID 必须存在，新增或替换文档通过 `upsert` 指定，同一事务中 ID 不得冲突。词表按当前词频阈值重新计算，赋值按文档 ID、归一化词项和出现序号迁移。新增保留词元消耗随机数，删除或无效编辑不推进随机状态。语料更新不增加 sweep 次数。重新编码和计数重建在提交前完成，原模型快照仍可使用。版本 2 检查点另外绑定原始文本，仍可恢复版本 1 检查点。

部署形态为进程内库。项目规格见 [PROJECT_SPEC.md](PROJECT_SPEC.md)。合成演示覆盖公开接口和代表性边界，独立测试套件后续建设。

## 分站训练（原文不出端）

`src/federated` 在不调走原文的前提下，复现同一次集中稠密逐词抽样。各端只发布归一化词项的词频，合并整批词频后得到与集中入口完全相同的共享词表；随后所有端按同一全局词元顺序、同一种子的共享随机流逐位置推进，因此换分站方式不会改变任一位置使用的随机数。

```js
import { createFederatedRun, restoreFederatedRun, repartitionRun, decideCategorical } from './src/index.js';

// 精确聚合证据：多端结果与 chain.sweep 逐词元一致。
const run = createFederatedRun(documents, { topics: 16, minOccurrences: 2 }, {
  seed: 19,
  partitions: [['a', 'c'], ['b']],          // 文档 ID 在各端间的划分
  evidence: { mode: 'exact' },
});
run.sweep(10);
run.reconcile(0);                            // 与集中真值逐字段对账

// 只有保证包含真值的闭区间权重时：无法唯一判定的词元保持待定。
const loose = createFederatedRun(documents, { topics: 16, minOccurrences: 2 }, {
  seed: 19,
  evidence: { mode: 'interval', radius: 2 }, // 也可直接传权重闭区间的自定义函数
});
loose.sweep(3);
loose.pending();                             // 每个待定词元带 possible 与 evidenceTopics
loose.resolvePending();                      // 精确证据到达后按原随机位置 u 复算，不重新抽取
```

判定规则是 `(证据, u)` 的纯函数（`decideCategorical`）：精确权重走集中入口 `chooseTopic` 的边界判定；区间权重下，仅当闭区间内所有非负、总质量为正的相容权重都给出同一主题时才确认，否则保留待定，并返回哪些主题权重的更精确证据能够消除歧义。待定词元保存其原始 `u` 与该位置的精确权重快照，跨轮、换端或换分站时从原随机位置继续，不重复提交已核实赋值，也不跳过待定词元。

`handoff()` 只序列化赋值、待定记录、随机状态和配置，不含任何原文；`restoreFederatedRun` 在新端用各端本地原文恢复后续跑，`repartitionRun` 证明相同证据下确认与待定的边界与划分方式无关。

