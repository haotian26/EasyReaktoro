# EasyReaktoro

EasyReaktoro is an unofficial macOS interface for Reaktoro. Manage thermodynamic databases, model equilibrium and reaction paths, build predominance diagrams, and compare calculations with measurements.

EasyReaktoro 是 Reaktoro 的非官方 macOS 图形界面，可管理热力学数据库，计算单点平衡、多轮水岩反应和优势图，并在同一张图上比较模拟结果与实测值。

[English](#quick-start) · [简体中文](#快速上手) · [v0.25.2 Release](https://github.com/haotian26/EasyReaktoro/releases/tag/v0.25.2) · [更新日志](CHANGELOG.md)

| Download / 下载 | Use / 用途 |
| --- | --- |
| [EasyReaktoro-v0.25.2.dmg](https://github.com/haotian26/EasyReaktoro/releases/download/v0.25.2/EasyReaktoro-v0.25.2.dmg) | Desktop app for Apple Silicon Macs running macOS 13 or later · macOS 桌面应用 |
| [easyreaktoro 0.7.4](https://github.com/haotian26/EasyReaktoro/releases/download/v0.25.2/easyreaktoro-0.7.4-py3-none-any.whl) | Python API and CLI for simulations and analysis · 独立模拟与分析接口 |
| [easyreaktoro-rtdb 0.7.4](https://github.com/haotian26/EasyReaktoro/releases/download/v0.25.2/easyreaktoro_rtdb-0.7.4-py3-none-any.whl) | Load RTDB files into Reaktoro in Python or Jupyter · 独立数据库读取器 |

Choose the one you need. All three use an external Python environment with Reaktoro for calculations. Each package is distributed without databases.

按需下载其中一项即可。计算需要自行安装含 Reaktoro 的 Python 环境。安装包均不附带数据库。

## Quick start

1. Open the DMG and drag **EasyReaktoro.app** to **Applications**. The app is ad hoc signed and has not been notarized by Apple. macOS may ask you to confirm its source.
2. Open the app. In **Settings → Reaktoro environment**, check the detected interpreter or select the Python executable or environment folder. The reference environment is Python 3.12 with Reaktoro 2.13.0. Switch languages in **Settings → General → Interface language**.
3. Choose **New simulation**. Check the database shown at the top. You can use a system database from Reaktoro or open an existing `.rtdb` file.

### Run a calculation

| Step | What to set |
| --- | --- |
| **System species** | Choose all species allowed at equilibrium, including possible products. |
| **Initial materials** | Define the starting compositions and any later additions in mol, g or kg. |
| **Calculation process** | Enter temperature (°C), pressure (bar) and composition. For a single point, check the displayed model and choose **Run**. Select the model name to change its parameters. |

**Add step** extends a path. **Add round** repeats a path with its own inputs and transfer rules. Horizontal arrows show transfers from the previous step. Vertical arrows show transfers from the same position in the previous round. Check both in the preview before running.

For a **Predominance diagram**, select two axes and the fixed conditions. Each node starts from fresh inputs. Aqueous predominance compares the amount of a chosen element in each aqueous species. Mineral assemblages report coexisting minerals above the specified threshold. Failed nodes remain unclassified. Check boundary locations with a finer grid.

### Explore and share results

- **Elements** shows phase and species contributions at a selected point. Export a point breakdown or element totals for the whole run.
- **Add measurements** accepts pasted data or a table. Match by temperature and pressure, or by round and step if conditions repeat. Choose **Compare → Show on chart**.
- **Compare runs** adds other runs to a reaction path chart. Each run uses its own samples. If a new X quantity is missing, add the run again on that axis. Switching back restores the earlier coordinates. Choose **Inputs and differences** to inspect a point-by-point comparison.
- **Export CSV** in the chart toolbar exports curves enabled in the legend for the displayed conditions. It keeps X values, sample coordinates, gaps and samples outside the zoom. **Include hidden** adds hidden curves and their overlays for one export.
- **Save workspace** creates an offline HTML file. It includes the loaded results and all overlays, even hidden measurements and comparison coordinates for other axes. Use **Figure settings** to clear overlays before sharing if needed. A complete run folder also contains a database snapshot.

### Work with databases

Use **Compare** to inspect two to six species at a common temperature and pressure. Check reaction stoichiometry and standard states before comparing log K. Use **Dependencies** to trace related species and local runs. **Sources → Manage references** lets you update a citation for selected species.

Open the RTDB you want to update and choose **Compare and merge databases** from the database menu. Review dependencies and conflicts before applying the selection. Save to write the changes. To distribute a subset, use **Export → Share a database copy (RTDB)**. Review the included dependencies, references and permissions.

The [Python API and CLI guide](docs/PYTHON_API.md) includes a two-point brine example using an official database. The same guide covers standalone installation, measurements and reproducible calculations.

## 快速上手

1. 打开 DMG，将 **EasyReaktoro.app** 拖到“应用程序”。应用采用 ad-hoc 签名，未经 Apple 公证，macOS 可能要求确认来源。
2. 在“设置 → Reaktoro 环境”检查连接。可选择 Python 可执行文件或环境文件夹。参考环境为 Python 3.12 和 Reaktoro 2.13.0。通过“设置 → 常规 → 界面语言”切换中英文。
3. 点“新建模拟”，核对右上角的数据库。可用外部 Reaktoro 提供的系统数据库，也可打开自己的 `.rtdb`。新模拟优先使用已打开的数据库，其次使用默认数据库。

### 设置模拟

| 步骤 | 需要填写的内容 |
| --- | --- |
| **系统 species** | 选择允许参与平衡的全部 species，包括可能生成的产物。水相体系需选择一个水溶剂。 |
| **初始物质** | 定义初始和补充投料，每份 composition 中的数量可用 mol、g 或 kg。 |
| **计算流程** | 填写温度（°C）、压力（bar）和 Composition。单点模拟核对模型后即可运行。点模型名称可修改参数。 |

点“添加一步”延长反应路径，点“增加一轮”设置后续轮次。预览图中，横向箭头表示从前一步取料，纵向箭头表示从上一轮同一位置取料。设置温压变化时还需单独指定物料来源及比例。

- 步骤和轮次从 0 开始计数。`i = 3` 共计算 4 步，`N = 2` 共计算 3 轮。满足结束条件的当前步仍会计算。
- `T-50` 表示比前一步降低 50 °C。`Psat(T)` 按本步温度计算纯水参考饱和蒸气压，适用于 0.01 ≤ T < 373.946 °C。它不计算盐水泡点，也不会自动添加气相。
- 选择“优势图”后，在“优势图设置”指定双轴和固定条件。每个网格点独立求平衡。水相优势区依据指定元素在各水相 species 中的摩尔数划分，矿物组合显示超过阈值的共存矿物。失败点不参与分区。边界精度受网格间距限制。
- 图形设置与 Python 参数代码同步。改动执行代码后，计算使用自定义程序。运行他人提供的设置前请检查代码。详见[模拟使用说明](docs/SIMULATION.md)。

### 查看、比较与保存结果

- 在“元素”中选择指标和元素名。点击采样点查看各相及 species 的贡献，可导出当前点明细或整次运行的元素总量。矿物宜查看物质的量或净变化量，molality 仅适用于水相溶质。
- 在反应路径主图点“添加实测数据”，粘贴或导入测量值，点“对照 → 叠加到主图”。温压重复时按轮次和位置匹配。
- 选好横纵轴后点“比较模拟”，勾选其他结果并点“添加到图中”。各组保留自己的采样点，步数和温压可以不同。以 pH 等性质作横轴时，默认显示同一采样点的 X/Y 散点。若其他模拟还没有该横轴数据，在当前横轴重新添加即可。切回原横轴时保留已读取的坐标。
- 要核对输入或计算差值，点“输入差异与逐点比较”，也可从结果历史依次勾选 2 至 6 组进行比较。解释差值前先核对各点的实际温压。
- 主图“导出 CSV”默认导出当前条件下图例中可见的曲线和关联数据，保留横轴、采样位置、缺失值及缩放范围外的点。勾选“含隐藏曲线”只对本次导出生效。
- “保存工作区”将已载入的结果和图表设置存入离线 HTML。文件也包含隐藏的实测点和其他横轴的比较数据。分享前可在“图设置”清除叠加数据。完整运行目录中的 `input.json` 含数据库快照，分享时请留意数据范围。

### 管理数据库

系统数据库只读。可从中选择 species 创建可编辑的 RTDB。打开已有 RTDB 后，切换 species 会保留当前详情页签，编辑保存会保留搜索和筛选。收藏、分组、已保存筛选留在当前 Mac 上。

- **选取数据**。勾选 2 至 6 条记录点“对比”，查看模型、来源、适用范围和相同温压下的性质。比较 log K 前先核对形成反应、计量关系及参考态。“依赖关系”可追踪上下游记录和使用该记录的本机模拟。
- **维护资料**。在“来源与参考文献 → 管理参考文献”中选择需要一起更正的引文。使用“批量编辑”追加文献、修改来源或增减标签。单条记录可从保留的历史版本恢复。
- **合并数据库**。先打开准备更新的 RTDB，选择“操作 → 比较与合并数据库”。逐条核对计算定义冲突。替换整条记录时也会替换其文献及备注。预览依赖和影响范围，应用后保存到当前库。来源文件保持原样。
- **保存与分享**。编辑 species 或完成拟合后，还需保存数据库才会写入磁盘。若文件在外部已被修改，可选择“另存为”。使用“操作 → 导出 → 分享数据库副本（RTDB）”可导出整库或指定 species 及必要依赖，默认排除拟合数据。请核对来源及授权范围。
- **脚本**。参阅[独立 RTDB 读取器](docs/RTDB_PYTHON.md)与 [Python API 和命令行示例](docs/PYTHON_API.md)。桌面应用与脚本共用求解、物料传递和结果格式。

### 历史与快捷键

模拟历史保存设置与代码，结果历史记录已打开的计算和 HTML 工作区。移除结果历史条目会保留原文件。载入 `.ersim.json` 会建立独立历史副本，继续编辑不会修改原设置文件。复算时需提供对应数据库。

| 操作 | 快捷键 |
| --- | --- |
| 保存当前数据库、模拟或结果工作区 | ⌘S |
| 另存模拟设置 | ⇧⌘S |
| 在数据库页搜索 | ⌘F |
| 按采样顺序移动、切换轮次 | ← →、↑ ↓ |

## 开发与测试

构建需要 Node.js 20+、npm、Rust 稳定工具链及 Xcode Command Line Tools。完整测试需要含 Reaktoro 和 NumPy 的 Python 环境。打包 Python 组件还需要 pip、setuptools 和 wheel。

```bash
git clone --branch v0.25.2 https://github.com/haotian26/EasyReaktoro.git
cd EasyReaktoro
npm ci
npm test
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
python -B -m unittest discover -s tests -v
bash scripts/build-macos.sh
python scripts/build-python.py
bash scripts/package-macos.sh
```

运行 Python 测试时会自动检查盐水活度、方解石反应、两轮物料传递及固定 pH 的碳酸盐优势图。可用 `python -B -m unittest discover -s tests -p test_scientific_regression.py -v` 单独运行这 10 个平衡点。基准使用 Reaktoro 2.13.0 和 SUPCRT 的 supcrtbl，核对软件数值一致性与守恒。未安装 Reaktoro 时这组测试会标为跳过。

默认应用位于 `src-tauri/target/release/bundle/macos/EasyReaktoro.app`。打包脚本将版本一致的应用和 Applications 链接放入 DMG。两个 Python 包与 DMG 均输出到 `release/`。未安装 Reaktoro 时，可运行 `python3 -B -m unittest discover -s tests -p test_quality.py -v` 检查离线功能。

RTDB 采用 SQLite，保存时以同目录临时文件原子替换。旧格式迁移先在内存中进行。Rust 通过本地 NDJSON 子进程与选定的 Python 通信。仓库保留带 macOS 保存面板补丁的 `rfd 0.16.0` 源码，详见[第三方说明](THIRD_PARTY_NOTICES.md)。

## 已知限制

- 反应路径支持指定 pH 与气体逸度，Eh / pe 目标仅用于优势图。尚不支持动力学、流速与弥散、固溶体、中断续算、自动边界细化、activity 比值轴或水稳定界线。
- 数据库标准态与活度模型分别选择。扩展 Debye–Hückel 模型需要离子尺寸及来源。使用者需核对模型适用范围、参数来源和形成反应。数值回归和守恒检查不能验证任意化学体系的预测。
- Reaktoro 2.13.0 未公开部分 PHREEQC 基础 species 的原生参数，会限制 `phreeqc.dat` 的原生 YAML 导出。温压插值导出在网格中点检查误差，不能保证整个连续温压范围的精度。请勿外推。
- 新建模型支持 Modified Ryzhenko–Bryzgalin、Extended Maier–Kelley 和 Akinfiev–Diamond。已有的其他记录可按其模型定义编辑。文件夹导入只读取可识别的转换记录或 YAML，不执行数据库中的 Python。原始 HCh/Unitherm 文件须先转换。
- 含 Python 标准态回调时，Reaktoro 2.13.0 的 `EquilibriumSolver(system)` 路径可能在进程退出时出现缓存析构错误。示例使用显式 `EquilibriumSpecs`。
- 未保存的数据库编辑没有崩溃恢复功能。请避免多个程序同时写同一数据库。结果逐点保存，中断后可查看已写入的完整点。

[测试报告](docs/TEST_REPORT.md) · [贡献指南](CONTRIBUTING.md) · [隐私说明](PRIVACY.md) · [安全说明](SECURITY.md) · [MIT 许可证](LICENSE)
