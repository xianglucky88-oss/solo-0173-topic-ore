# Topic Ore 多训练补证 reconciliation 示例报告

固定时间：2026-12-10T12:00:00.000Z；数值容差：绝对 1e-12、相对 1e-12。

## 1. 已结束训练与确认总量

| 训练 | 种子 | 站点 | 结束检查点 | 主题行总量 | 词列总量合计 | 原始表收敛 |
| --- | --- | --- | --- | --- | --- | --- |
| train-alpha | 19 | station-north | cp-alpha-station | [9, 12] | 21 | 通过 |
| train-beta | 27 | station-south | cp-beta-south | [11, 10] | 21 | 通过 |
| train-gamma | 42 | station-east | cp-gamma-east | [10, 11] | 21 | 通过 |

共同词表顺序：

0:leaf、1:light、2:orbit、3:root、4:satellite、5:seed、6:soil、7:star

## 2. 基线相容计数与 Alpha light 区间

基线 Alpha 有 4 个完整相容计数表；Beta/Gamma 的锚定证据已唯一确定。

Alpha 主题 0 的 `light` 在暂记误报为 0 时，计数区间为 [0, 0]，概率区间为 [0.005319, 0.005319]。

基线 Alpha 主题 0 仍不确定的词：

| 词 | 计数最小 | 计数最大 | 概率最小 | 概率最大 |
| --- | --- | --- | --- | --- |
| leaf | 0 | 1 | 0.005319 | 0.111702 |
| root | 0 | 1 | 0.005319 | 0.111702 |
| seed | 0 | 1 | 0.005319 | 0.111702 |
| soil | 0 | 1 | 0.005319 | 0.111702 |

## 3. 核实检查点更正后的最终概率区间

更正事件 `alpha-verified-light-correction-1` 将 Alpha[topic=0, light] 从同站暂记 0 更正为检查点核实值 1；重发暂记被 `CORRECTION_PROTECTED` 拒绝。最终每个训练的计数表均唯一，逐词概率与项目原始 `chain.model().table` 在给定容差内一致。

| 训练 | 主题 | 词 | 最终计数 | 最终概率 | 原表概率 | 核对 |
| --- | --- | --- | --- | --- | --- | --- |
| train-alpha | 0 | leaf | 0 | 0.005319148936 | 0.005319148936 | 一致 |
| train-alpha | 0 | light | 1 | 0.111702127660 | 0.111702127660 | 一致 |
| train-alpha | 0 | orbit | 3 | 0.324468085106 | 0.324468085106 | 一致 |
| train-alpha | 0 | root | 0 | 0.005319148936 | 0.005319148936 | 一致 |
| train-alpha | 0 | satellite | 2 | 0.218085106383 | 0.218085106383 | 一致 |
| train-alpha | 0 | seed | 0 | 0.005319148936 | 0.005319148936 | 一致 |
| train-alpha | 0 | soil | 0 | 0.005319148936 | 0.005319148936 | 一致 |
| train-alpha | 0 | star | 3 | 0.324468085106 | 0.324468085106 | 一致 |
| train-alpha | 1 | leaf | 2 | 0.165322580645 | 0.165322580645 | 一致 |
| train-alpha | 1 | light | 1 | 0.084677419355 | 0.084677419355 | 一致 |
| train-alpha | 1 | orbit | 0 | 0.004032258065 | 0.004032258065 | 一致 |
| train-alpha | 1 | root | 3 | 0.245967741935 | 0.245967741935 | 一致 |
| train-alpha | 1 | satellite | 0 | 0.004032258065 | 0.004032258065 | 一致 |
| train-alpha | 1 | seed | 3 | 0.245967741935 | 0.245967741935 | 一致 |
| train-alpha | 1 | soil | 3 | 0.245967741935 | 0.245967741935 | 一致 |
| train-alpha | 1 | star | 0 | 0.004032258065 | 0.004032258065 | 一致 |
| train-beta | 0 | leaf | 2 | 0.179824561404 | 0.179824561404 | 一致 |
| train-beta | 0 | light | 0 | 0.004385964912 | 0.004385964912 | 一致 |
| train-beta | 0 | orbit | 0 | 0.004385964912 | 0.004385964912 | 一致 |
| train-beta | 0 | root | 3 | 0.267543859649 | 0.267543859649 | 一致 |
| train-beta | 0 | satellite | 0 | 0.004385964912 | 0.004385964912 | 一致 |
| train-beta | 0 | seed | 3 | 0.267543859649 | 0.267543859649 | 一致 |
| train-beta | 0 | soil | 3 | 0.267543859649 | 0.267543859649 | 一致 |
| train-beta | 0 | star | 0 | 0.004385964912 | 0.004385964912 | 一致 |
| train-beta | 1 | leaf | 0 | 0.004807692308 | 0.004807692308 | 一致 |
| train-beta | 1 | light | 2 | 0.197115384615 | 0.197115384615 | 一致 |
| train-beta | 1 | orbit | 3 | 0.293269230769 | 0.293269230769 | 一致 |
| train-beta | 1 | root | 0 | 0.004807692308 | 0.004807692308 | 一致 |
| train-beta | 1 | satellite | 2 | 0.197115384615 | 0.197115384615 | 一致 |
| train-beta | 1 | seed | 0 | 0.004807692308 | 0.004807692308 | 一致 |
| train-beta | 1 | soil | 0 | 0.004807692308 | 0.004807692308 | 一致 |
| train-beta | 1 | star | 3 | 0.293269230769 | 0.293269230769 | 一致 |
| train-gamma | 0 | leaf | 0 | 0.004807692308 | 0.004807692308 | 一致 |
| train-gamma | 0 | light | 2 | 0.197115384615 | 0.197115384615 | 一致 |
| train-gamma | 0 | orbit | 3 | 0.293269230769 | 0.293269230769 | 一致 |
| train-gamma | 0 | root | 0 | 0.004807692308 | 0.004807692308 | 一致 |
| train-gamma | 0 | satellite | 2 | 0.197115384615 | 0.197115384615 | 一致 |
| train-gamma | 0 | seed | 0 | 0.004807692308 | 0.004807692308 | 一致 |
| train-gamma | 0 | soil | 0 | 0.004807692308 | 0.004807692308 | 一致 |
| train-gamma | 0 | star | 3 | 0.293269230769 | 0.293269230769 | 一致 |
| train-gamma | 1 | leaf | 2 | 0.179824561404 | 0.179824561404 | 一致 |
| train-gamma | 1 | light | 0 | 0.004385964912 | 0.004385964912 | 一致 |
| train-gamma | 1 | orbit | 0 | 0.004385964912 | 0.004385964912 | 一致 |
| train-gamma | 1 | root | 3 | 0.267543859649 | 0.267543859649 | 一致 |
| train-gamma | 1 | satellite | 0 | 0.004385964912 | 0.004385964912 | 一致 |
| train-gamma | 1 | seed | 3 | 0.267543859649 | 0.267543859649 | 一致 |
| train-gamma | 1 | soil | 3 | 0.267543859649 | 0.267543859649 | 一致 |
| train-gamma | 1 | star | 0 | 0.004385964912 | 0.004385964912 | 一致 |

## 4. 必然/可能主题对应（总重合量最优）

### train-alpha → train-beta

相容计数实现数：1；显式最优排列数：1；匹配枚举完整：true。

| 参照主题 | 对应训练主题 | 状态 | 进入最优集合的实现数 |
| --- | --- | --- | --- |
| 0 | 0 | impossible | 0/1 |
| 0 | 1 | necessary | 1/1 |
| 1 | 0 | necessary | 1/1 |
| 1 | 1 | impossible | 0/1 |

必然最优排列：

- `1 → 0`（最优重合量 1.834295288602）

### train-alpha → train-gamma

相容计数实现数：1；显式最优排列数：1；匹配枚举完整：true。

| 参照主题 | 对应训练主题 | 状态 | 进入最优集合的实现数 |
| --- | --- | --- | --- |
| 0 | 0 | necessary | 1/1 |
| 0 | 1 | impossible | 0/1 |
| 1 | 0 | impossible | 0/1 |
| 1 | 1 | necessary | 1/1 |

必然最优排列：

- `0 → 1`（最优重合量 1.834295288602）

基线阶段的对应结论相同：即使 Alpha 有 4 个相容表，上述排列在全部实现中均为唯一最优，因此是必然对应。

## 5. 三训练等权平均后的榜首

### 参照主题 0

| 词 | 平均概率可达下限 | 平均概率可达上限 | 榜首状态 |
| --- | --- | --- | --- |
| leaf | 0.004978177851 | 0.004978177851 | impossible |
| light | 0.168644298963 | 0.168644298963 | impossible |
| orbit | 0.303668848882 | 0.303668848882 | necessary |
| root | 0.004978177851 | 0.004978177851 | impossible |
| satellite | 0.204105291871 | 0.204105291871 | impossible |
| seed | 0.004978177851 | 0.004978177851 | impossible |
| soil | 0.004978177851 | 0.004978177851 | impossible |
| star | 0.303668848882 | 0.303668848882 | necessary |

必然榜首：`orbit`、`star`
可能榜首：`orbit`、`star`
并列见证数：1
- 并列词 orbit、star；对应 train-beta:[1,0]；train-gamma:[0,1]；平均概率 orbit=0.303668848882，star=0.303668848882。

### 参照主题 1

| 词 | 平均概率可达下限 | 平均概率可达上限 | 榜首状态 |
| --- | --- | --- | --- |
| leaf | 0.174990567817 | 0.174990567817 | impossible |
| light | 0.031149783060 | 0.031149783060 | impossible |
| orbit | 0.004268062630 | 0.004268062630 | impossible |
| root | 0.260351820411 | 0.260351820411 | necessary |
| satellite | 0.004268062630 | 0.004268062630 | impossible |
| seed | 0.260351820411 | 0.260351820411 | necessary |
| soil | 0.260351820411 | 0.260351820411 | necessary |
| star | 0.004268062630 | 0.004268062630 | impossible |

必然榜首：`root`、`seed`、`soil`
可能榜首：`root`、`seed`、`soil`
并列见证数：1
- 并列词 root、seed、soil；对应 train-beta:[1,0]；train-gamma:[0,1]；平均概率 root=0.260351820411，seed=0.260351820411，soil=0.260351820411。

## 6. 证据登记、拒绝原因与来源

主会话登记证据事件 18 条，拒绝 5 条；全部原文、逐词元赋值和完整站点计数表保存在 `/workspace/.local-reconcile`。

| 证据 | 代码 | 原因 | 主要来源 |
| --- | --- | --- | --- |
| alpha-light-resend-old-provisional | CORRECTION_PROTECTED | 同站核实结束检查点已更正该计数；之后重发的暂记计数不能覆盖更正。 | verified-correction:cp-alpha-verified；resend:alpha-light-resend-old-provisional:cp-alpha-station |
| alpha-orbit-conflicting-reports | EVIDENCE_CONFLICT | 新计数与同一键上已采信的其他证据冲突；未采信新值，保留既有有效证据与报告。 | accepted-evidence:cp-alpha-station；incoming-evidence:alpha-orbit-conflicting-reports:cp-alpha-station |
| wrong-training-reference | UNKNOWN_TRAINING | 证据引用了未登记或错误的训练；不能计入任何已确认训练。 | evidence:wrong-training-reference；registered-training-ids |
| cross-training-checkpoint-reference | CHECKPOINT_TRAINING_MISMATCH | 检查点属于另一个训练；错引检查点不能作为本训练证据，也不会覆盖上一次有效报告。 | evidence:cross-training-checkpoint-reference:cp-beta-south；checkpoint:cp-beta-south；training |
| alpha-count-exceeds-topic-total | COUNT_EXCEEDS_TOPIC_TOTAL | 该计数与已确认总数或其他已采信证据不能同时成立。具体原因：Fixed count at topic 0, word 0 (10) exceeds confirmed topic total 9 | evidence:alpha-count-exceeds-topic-total:cp-alpha-station；confirmed-totals；accepted-evidence |

## 7. 分批交接等价与补证查询

三种分批方式（实际两段、单批、逐条）的规范报告指纹完全相同：是。

按 `train-alpha / topic 0 / light` 查询本次补证：计数区间由 [0, 0] 变为 [1, 1]；概率下限 0.005319 → 0.111702，上限 0.005319 → 0.111702。

详细 JSON：`report-baseline.json`、`report-final.json`、`diff-baseline-to-final.json`、`evidence-rejections.json`、`batch-handover-comparison.json`、`query-alpha-topic0-light.json`。