<!--
  Licensed to the Apache Software Foundation (ASF) under one
  or more contributor license agreements.  See the NOTICE file
  distributed with this work for additional information
  regarding copyright ownership.  The ASF licenses this file
  to you under the Apache License, Version 2.0 (the
  License); you may not use this file except in compliance
  with the License.  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing,
  software distributed under the License is distributed on an
  "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
  KIND, either express or implied.  See the License for the
  specific language governing permissions and limitations
  under the License.
-->

# Apache TsFile Viewer for VS Code

[English](README.md)

扩展将 `.tsfile` 注册为 VS Code 的只读自定义编辑器。扩展内置常驻 C++ 读取程序、TsFile 2.5.1 运行库、命令行程序和 ECharts。使用时无需另外安装 Python、JDK、Node.js 或 TsFile。扩展不会上传数据，也不启动 HTTP 服务。

## 安装

在 VS Code 1.110 或更新的桌面版中打开 **扩展**，搜索 `@id:apache-tsfile.tsfile-viewer`，然后点击 **安装**。也可以直接前往 [VS Code 扩展市场](https://marketplace.visualstudio.com/items?itemName=apache-tsfile.tsfile-viewer) 安装 Apache TsFile Viewer。

插件跟随 VS Code 的显示语言。中文环境使用简体中文，其他语言环境默认使用英文。要切换语言，请在命令面板运行 **配置显示语言**（Configure Display Language），按提示重启 VS Code。

离线安装时，请选择与扩展宿主操作系统和架构匹配的 VSIX，在命令面板运行 **扩展: 从 VSIX 安装…** 并选择文件。支持 Windows、macOS 和 Linux 的 x64 与 ARM64 架构。Linux 需要 glibc 2.34 或更高版本、libcurl.so.4 和 libuuid.so.1。

## 打开和浏览文件

1. 在受信任的本地工作区打开 `.tsfile`，也可运行 **TsFile: 打开文件…**。如果文件已关联其他编辑器，请在文件页签选择 **重新打开编辑器的方式… → TsFile 查看器**。
2. 在 **数据预览** 中，树模型可多选设备。表模型一次选择一张表，左侧的 **字段** 统计 FIELD 列数，**设备** 统计表索引中不同的 TAG 组合数。同一字段在多个设备上可对应多条时间序列。侧栏自动列出每张表最多 5,000 个设备，所有表的设备列表共用 4 MiB 的空间。超过限制时可点击 **列出所有设备** 读取文件统计。
3. 切换到 **Schema**、**统计** 或 **物理结构** 时，侧栏收起，页面显示整个文件的元数据。按 Ctrl+F（macOS 上按 Cmd+F）可搜索当前页，底栏显示匹配数和总数。切回 **数据预览** 时会恢复侧栏的开合状态和筛选条件。
4. **视图…** 可将当前表或设备、列、条件、排序、时间单位及图表配置保存在本地工作区。保存的是查询条件，不包含原始行。再次打开相同文件后从菜单恢复。

**Schema** 显示列定义，表模型可切换到 **设备测点** 查看由完整 TAG 元组标识的设备及其测点。**统计** 显示各测点的统计值。**物理结构** 可按 ChunkGroup、Chunk 或 Page 查看文件布局。

## 查询和图表

- 默认读取首个对象。左侧勾选字段或测点可投影列，留空读取全部。在数据表中单击列头排序、双击行查看详情，也可用上下键和回车。每页支持 1–1,000 行及自定义偏移。
- 默认预览每个选中对象前 5,000 行，可能只包含部分设备。勾选侧栏设备会查询该设备在当前条件下的全部数据。点击 **查询全部** 可载入完整范围，**重置** 恢复预览。
- 底栏显示当前行范围和预览覆盖的设备数。读取耗时较长时，同一位置会显示读取进度和 **取消** 按钮。曲线密集时会隐藏部分数据点标记，保留折线数据及孤立点。
- 在 **筛选** 中可组合 TAG 条件。时间及 TAG 条件会先传给原生读取程序。值域、排序和图表基于当前加载范围。值域条件可限定到一个测点，或匹配任一同时满足上下界的数值列。
- 默认展示原始时间，工具栏可选择 UTC 显示精度（秒、毫秒、微秒、纳秒）。**筛选 → 文件时间单位** 按时间戳量级自动推断，无法推断时跟随显示精度。相对时间或接近 1970 年的时间戳可能产生歧义，请手动指定文件单位。
- 时间框接受文件单位的原始整数，两端均包含在内。使用 **筛选** 中的 UTC 日期选择器会自动换算为文件单位。切换显示精度保留原始整数边界、窗口大小和导出值。悬停时间列或查看原始行可核对完整时间戳。
- 默认绘制第一个数值测点。勾选左侧测点时，图表同步展示所选测点中可绘制的曲线，各设备独立绘制。使用 **选择曲线** 可单独调整图表，取消全部勾选可显示所有适用曲线。下次修改左侧测点时重新同步。图例可隐藏曲线，拖动底部滑块或在图上滚动缩放。点击数据点定位记录，点击聚合点可查看时间窗口和代表行。
- 聚合支持最小值、最大值、平均值和非空计数。窗口使用文件时间单位，按时间零点对齐。最大值和最小值定位极值行，平均值和计数展示代表行。大序列自动使用 LTTB 分段降采样，包含断点时可额外保留空值。可同时绘制至多 64 条序列，总目标点数预算约 10 万。图表坐标和平均值采用双精度数。
- **导出** 可将完整筛选结果按当前排序保存为 CSV 或 JSON，不受页面、预览行数或曲线降采样限制。JSON 中的时间戳和 INT64 是十进制字符串。CSV 使用 `\N` 表示空值，空字符串使用 `""`，开头的反斜杠进行转义。图表可保存为 PNG 或 SVG。

## 运行边界

- 适用于受信任的本地文件。文件选择和最近访问使用 VS Code 自身功能。没有服务器目录、上传、共享视图或浏览器版。外部写入文件后通过右上角刷新重新加载。
- 每个编辑器使用独立 Worker。C++ 子进程复用同一个 Reader，按批次把数据传入临时 SQLite 数据库，当前查询的索引和元数据随编辑器关闭而释放。全量扫描、排序、统计和导出需要时间及临时磁盘空间。可取消进行中的读取。单次投影上限为 1,998 列，包含时间和设备标识。
- 读取 TIME、TAG 和 FIELD。额外的 ATTRIBUTE 定义只在 Schema 显示。数据表和导出可区分 NaN、正负无穷和空值，JSON 将三个非有限值分别写为字符串 `NaN`、`Infinity` 和 `-Infinity`，图表按断点显示。单个传输帧上限为 64 MiB。
- 表的编码信息、统计汇总和物理结构按需调用内置 CLI。统计视图中的非有限值可能显示为空，物理结构依赖 2.5.1 的 sketch 文本格式。

## 构建和验证

参见[构建指南](README.md#build-and-test)。使用与目标平台匹配的官方 2.5.1 SDK 压缩包。CI 校验 SDK、编译读取程序、运行测试，并从 Apache TsFile 官网的 SVG 生成 128 × 128 像素的插件图标。打包后检查发布者、平台和图标，再用解包后的 VSIX 验证树模型和表模型。

**VS Code Viewer** 工作流仅生成制品，不会发布到扩展市场。下载对应架构的 ZIP，解压后可得到 `.vsix` 和 SHA-256 校验文件。
