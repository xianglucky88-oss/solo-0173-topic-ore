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

## 多训练证据对账

`src/reconcile/` 处理多个已结束训练共享词表和主题数时的不确定计数报告：以确认的主题行总量、词列总量和已采信站点计数为约束，穷举相容非负整数表，按各训练原有 `beta` 平滑计算逐词概率范围；以指定训练为参照，枚举每份计数实现下全部总重合量最优的主题一一对应，报告必然/可能对应、等权平均概率可达范围、可能/必然榜首和并列见证。证据会话登记训练、站点、结束检查点，执行核实检查点对同站暂记的更正优先级，并为错引、冲突保留原因与来源；支持不同分批交接等价比较和按训练/主题/词查询补证变化。

```bash
npm run reconcile:scenario   # 用项目自带语料生成三份真实训练的完整对账样例
npm test                    # 运行 reconciliation 测试
node src/reconcile/cli.js run --input bundle.json --output report.json --vault .local-reconcile
```

完整数据契约、API、拒绝码和输出字段见 [RECONCILIATION.md](RECONCILIATION.md)。样例报告在 `reports/reconcile/SUMMARY.md`，本地站点原文、逐词元赋值和完整计数表在 `.local-reconcile/`。

部署形态为进程内库。项目规格见 [PROJECT_SPEC.md](PROJECT_SPEC.md)。合成演示覆盖公开接口和代表性边界；`npm test` 运行新增的对账测试，完整项目测试套件仍在持续建设。
