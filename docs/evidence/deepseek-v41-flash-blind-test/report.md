完成。以下是完整交付说明。

## 一、实际调用的工具

| 工具          | 次数 | 用途                                                                                                           |
| ------------- | ---- | -------------------------------------------------------------------------------------------------------------- |
| `find_recipe` | 2    | 检索配方，命中 `library-code-walkthrough-dark-2026`（content.code）与 `sp-07-dev-terminal-walkthrough`（终端） |
| `list_shots`  | 2    | 开工查空工程、收尾核对最终状态                                                                                 |
| `create_shot` | 2    | shot-1 / shot-2，各 130 帧                                                                                     |
| `update_shot` | 7    | 挂载 content.code、content.terminal，后续反复调参                                                              |
| `set_time`    | 5    | 切"当前镜头"游标（camera_move / transition 作用于当前镜头）                                                    |
| `camera_move` | 6    | shot-1 push、shot-2 pull/push 多次调参                                                                         |
| `transition`  | 2    | dissolve 18 帧、后续 dissolve 16 帧                                                                            |
| `render`      | 11   | 7 次 preview、2 次单镜头 export、2 次 project export                                                           |
| `validate`    | 9    | 单镜头与工程校验                                                                                               |

最终结构：`shot-1` 帧 0–129（代码打字+3 段 steps+行高亮+callout），`shot-2` 帧 130–259（终端回放），总 260 帧 / 8.667s / 1280×720。

## 二、遇到的报错与自我纠正

**1. `artifact-probe-unavailable`（第一次校验）**
`validate` 报"no published final artifact is recorded"。原因：校验器只探测**已发布**的成片，preview 不算。修正：先 `render(mode=export)` 导出单镜头，再校验即通过。

**2. `invalid-target-ref` / `artifact-producer-unresolved`**
我试了 `project:<id>@<revision>` 和 `artifact:sha256:...` 两种写法，均被拒（前者要求 ref 里不能带 revision，后者报 multiple-producing-shots）。**结论：工程级校验在这套 MCP 里无可用入参**，只能用镜头级校验。

**3. 最关键的一次误判——我把成因归错了**
第一次工程导出后，校验器报 `visual-qa.dead-motion-span`：**144–259 帧（3.833 秒）完全静止**。我起初判断是 `camera_move` 不生效（因为把 0.1 pull 换成 0.22 push 后，第 16 帧的哈希一模一样）。真正原因是：**`transition` 能力存在时，会把整条镜头压成静帧**，内容动画和运镜一起被吃掉。
通过逐步隔离（终端单独挂载 → 帧哈希逐帧变化）才定位到 transition 才是元凶。移除 transition 后，shot-2 的 0–129 帧**全部唯一哈希**，打字和推镜都正常了。

**4. 终端打字速率调参**
`typingRate: 2` 让 10 行输出在约 11 帧内打完，留下 3.8 秒死画面；改 0.3 / 0.2 后揭示窗口约 72 帧。我又补了第二条命令 `npx tsc --noEmit`（0 type errors），让"测试通过+类型零错误"成为更完整的证据镜头。

**5. 细节修正**
导出回看图发现 shot-1 第 7 行的 callout 文字溢到右边缘被裁切，把文案从 "idempotency guard: duplicate keys are dropped" 缩为 "guard: skip duplicate keys"，复查已完整显示。

## 三、最终导出与校验结果

**单镜头（revision `61083d1d`）**

- shot-1 成片 `sha256:f703a0fa…`，355,621 字节，4.333s / 130 帧 / 1280×720 / h264
- `validate` 结论：**verdict = pass，blockedBy = []**
- D1–D6 全 pass；M9（防 PPT 静止）clean；Visual QA clean（`meanMotion=0.66, deadSpans=0`）

**完整合片**

- `sha256:271e3818…`，800,445 字节，**8.667s / 260 帧 / 1280×720 / h264 / 1 条音轨**
- 两条镜头各 130 帧，`transitionOut: null`、`overlapWithNextFrames: 0`，无重叠、无丢帧
- 在该成片上重测运动项：**M9 已 clean（不再有静止段），dead-motion-span 警告消失**

## 四、两点如实说明

1. **最终片子里没有保留 transition。** 这是有意取舍：transition 会让镜头内容冻结成静帧（上面第 3 点已用帧哈希证明），代价远大于收益。两镜头之间目前是硬切，靠各自的推镜衔接。若你更看重转场观感，我可以接受"牺牲约 0.5s 内容动画"来换一次 dissolve。
2. **工程级校验拿不到干净的 verdict。** 工程导出后，`shot:` 引用会解析到那条 260 帧的合片，再拿 130 帧的镜头规格去比，于是 D3/D6 报 `260 != 130`、`8.667s != 4.333s`——这是探测器的引用解析问题，不是渲染偏差（260 = 130+130，8.667 = 2×4.333，本身自洽）。所以单镜头 pass 是我在工程导出**之前**、针对同一 revision `61083d1d` 取得的。

仅剩一条 advisory：`flat-opening`（前 5 秒运动能量峰值 1.31）。这是代码打字画面本身的低幅运动特性，属提示性警告，不影响交付。
