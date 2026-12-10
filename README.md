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

部署形态为进程内库。项目规格见 [PROJECT_SPEC.md](PROJECT_SPEC.md)。合成演示覆盖公开接口和代表性边界，独立测试套件后续建设。
