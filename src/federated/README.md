# 联邦折叠 Gibbs 训练（src/federated）

在不移动原始文档和完整逐词元序列的前提下，让多个工作端训练同一个 LDA 模型，
并在训练交接只携带近似权重和包含真值的区间时，仍能复现集中逐词采样的结果。

## 设计目标与对应实现

| 需求 | 实现 |
| --- | --- |
| 各端保留原文和完整词元序列，只交换统计摘要 | `vocabulary.js` 的 `localFrequencyReport` / `encodeLocally`，站点只发送词项频次，原文不出站点 |
| 与整批集中训练相同的词表和编号 | `federateVocabulary` 复用 `src/text` 的归一化与排序规则，按全局合并频次过滤，编号与 `compileCorpus` 逐字段一致 |
| 相同文档顺序、配置、种子下逐词元一致 | `chain.js` 全局词元流按站点顺序、站点内文档顺序连续编号；`random.js` 与 `src/sampler/random.js` 同一 xorshift32 转移，随机数取精确分数 |
| 词元主题归属、文档主题分布、全局主题词概率一致 | 全程 `rational.js` 精确分数运算，`reference.js` 集中精确链与 `src/sampler` 浮点链三方对齐；后验见 `posterior.js` |
| 只拿到近似值和包含真值的区间时给出确认/待定 | `interval.js` 的 `resolveDraw` + 累积区间安全集 |
| 换端接手状态一致 | `handoff.js` 消息为纯数据、JSON 可序列化，判定是纯函数；`chain.handoff/restoreHandoff` 迁移计数、赋值与待定消息 |
| 补充信息反复送达只计一次 | `chain.ingest` 以消息内容指纹幂等，内容相同不重复计入，内容更精确才接续 |
| 待定确认后接回原抽取进程 | 待定时旧赋值先下线、游标停在该词元，确认后从原位置继续；测试证明与不中断采样逐词元一致 |

## 精确算术与确定性随机

`rational.js` 用 BigInt 分子/分母表示分数，先验（如 0.2、0.05）经 `fromNumber`
精确转换。条件权重与 `src/sampler/conditional.js` 同式：

```
w_k = (n_dk + alpha) * (n_wk + beta) / (N_k + V * beta)
```

`random.js` 复用集中实现的 xorshift32 状态机，`take()` 返回 `state / 2^32` 的精确分数，
因此各站点不依赖浮点求和次序即可重放同一随机流。逆 CDF 与
`src/sampler/categorical.js` 相同：`remaining = mass * u` 后逐项扣减，`remaining < 0` 选中。

## 交接消息与确认/待定判定

一条消息描述一次抽取，包含：

- `draw`：均匀随机数 `u`；
- `totalMass`：可由各站点精确聚合的总质量锚点 `W`（确定分数）；
- `cumulative`：直接围绕真实累积和 `S_k` 的闭区间，保证包含真值；
- `approximation`：各主题近似权重；
- `intervals`：逐主题权重区间，供分量展示与校验。

判定规则（`resolveDraw`，纯函数）：

1. 点区间（精确信息）：逆 CDF 唯一确定主题，直接确认；
2. 安全集只有一个主题：区间已足以唯一确定，确认该主题；
3. 安全集有多个主题：信息不足，词元待定，候选集即安全集。

安全集 `feasibleFromCumulative` 对主题 `k` 检查逆 CDF 条件
`S_{k-1} < u·W <= S_k` 是否与累积区间相容：

- `L_{k-1} < target`（`k=0` 自动成立）；
- `H_k >= target`。

由于真实累积值落在区间内，真实主题恒通过两条检查，故候选集严格包含真值：
唯一确认时不会认错，待定时真值一定在候选列表中。该性质由
`test/federated-handoff.test.js` 的五万组随机模糊测试守护。

## 待定状态机与计数时序

- sweep 重抽前先把旧赋值移出计数（与 `resampleOccurrence` 同时序）；
- 词元待定时旧赋值保持下线、游标停在该词元，该轮标记未完成；
- 补充信息的累积区间与当前区间取交（`intersect`）后重新判定；
- 确认后新赋值计入，游标前进，后续词元看到的计数与不中断进程完全相同；
- 快照同时携带计数账本（含中途下线的临时状态）、赋值表和待定消息，
  接手端无需猜测即可重建。

## 模块清单

- `rational.js` 精确分数与十进制解析
- `random.js` 确定性随机流
- `vocabulary.js` 站点频次摘要、联邦词表、本地编码
- `weights.js` 精确条件权重与分量区间传播
- `interval.js` 逆 CDF、累积区间、安全集与确认/待定判定
- `handoff.js` 消息编解码、纯函数判定、区间交集
- `chain.js` 联邦采样链、计数账本、待定状态机、交接快照
- `coordinator.js` 仿真站点间消息投递、收紧接续与跨站点一致性校验
- `policy.js` 精确/区间/边界歧义等消息策略
- `reference.js` 集中精确参考链，用于逐字段对照
- `posterior.js` 精确文档主题分布与主题词概率

## 运行

```bash
npm run test            # node:test 套件（25 个用例）
npm run demo:federated  # 词表、等价、待定交接、接续四个工作流
npm run build           # 校验入口与依赖图
```
