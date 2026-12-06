# Examples

示例结构全部是**合成的、无实验数据**的通用结构，用来演示与自测。

| 文件 | 用途 |
|---|---|
| `SrTiO3.cif` | 5 原子立方钙钛矿 SrTiO₃（a=3.905 Å），用于快速看结构 |
| `SrTiO3_4x4x1.cif` | 4×4×1 超胞（80 原子，16 个 Sr 位点），用于 6.25% 替位示例 |
| `Si_diamond.cif` | 8 原子金刚石 Si，用于 CIF 解析与 2×1×1 超胞测试 |

试跑：

```bash
node test/harness.mjs examples/SrTiO3_4x4x1.cif
```

或在 DSH 对话里：

```text
@examples/SrTiO3_4x4x1.cif Eu 替 Sr，6.25%，几何优化 + 能带 + DOS
```

> 这些结构只用于演示工具流程，不代表任何真实材料的热力学/电子结构结论。
> 换成你自己的 CIF/XSD 时，用绝对路径或相对当前工作目录的路径即可。
