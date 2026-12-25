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

[中文](https://github.com/apache/tsfile-extras/blob/main/vscode/README-zh.md)

Open a local `.tsfile` directly in VS Code. Inspect table and tree schemas,
filter rows, compare devices on a chart, and explore chunk groups, chunks and
pages. The editor is read-only and its controls are in Simplified Chinese.
The extension runs locally and includes the TsFile runtime and ECharts.
You do not need Python, a JDK or a separate TsFile installation.

## Install and use

The extension ID is `apache-tsfile.tsfile-viewer`. If you previously installed
`tsfile-local.tsfile-viewer`, disable it first. Both extensions register the
same editor and commands, and VS Code treats them as separate installations.

1. Choose the VSIX for the operating system and architecture of the extension
   host. In desktop VS Code 1.110 or newer, run **Extensions: Install from VSIX…**
   and select the file.
2. Open a trusted local workspace. Choose **TsFile: Open File…** or open a
   `.tsfile` directly. Use **Reopen Editor With…** to change the file association.
3. Pick a table and its devices or select tree devices. Adjust the time bounds
   and TAG filters. Click a chart point to locate its row. Save a view to
   remember the query and chart settings in the current workspace.
4. Export matching rows as CSV or JSON, or save the chart as PNG or SVG.

The filter sidebar belongs to the data preview. **Schema**, **统计** (statistics)
and **物理结构** (physical layout) use the full editor width and cover the whole
file. Search within a tab with Ctrl+F (Cmd+F on macOS). Returning to the preview
restores the sidebar and your selections.

In a table, **字段** counts FIELD columns and **设备** counts distinct TAG
combinations in the table index. One field can have a time series on many
devices. **Schema → 设备测点** lists those series. The sidebar loads device
names for up to 5,000 devices per table within a shared 4 MiB budget. For
larger lists, **列出所有设备** reads file statistics on demand.

The default preview reads up to 5,000 rows per selected object. It may cover
only some of the devices. Selecting a device in the sidebar queries its full
matching range. **重置** restores the preview. Value filters, sorting and plots
operate on the loaded range. Use **查询全部** for a complete scan. The chart
displays up to 64 series and reports how many were omitted.

The footer shows the current row range and the number of devices covered by
the preview. Longer reads show progress and a cancel button in the same space.
Dense charts hide most point markers while retaining the line data and
isolated points.

Row export always scans the full matching selection. Full scans and
sorting can use substantial temporary disk space. Refresh after external file
changes. JSON represents timestamps and INT64 values as decimal strings and
non-finite numbers as `"NaN"`, `"Infinity"` or `"-Infinity"`. Null stays null.
Non-finite values appear as gaps on the plot. CSV uses `\N` for nulls.

## Build and test

Use Node.js 24, pnpm 11.25.0, CMake 3.15+, a C++17 compiler and the extracted
[TsFile 2.5.1 shared SDK](https://tsfile.apache.org/zh/Download/#cpp-packages)
for your host. Select the SDK tarball, including headers, CMake targets, tools
and runtime. Set `TSFILE_HOME` to its extracted prefix. Local builds do not
download TsFile or require its source tree.

```sh
cd vscode
pnpm install --frozen-lockfile --ignore-scripts
pnpm run stage
pnpm test
pnpm run package
pnpm run verify
```

The stage command also accepts a prefix argument. Run `node scripts/example.js`
to generate `dist/pumps.tsfile` with two stations and gaps in one temperature
series. On a desktop with VS Code, `pnpm run smoke` installs the VSIX into an
isolated profile and opens three files. Set `CODE_BIN` and `CODE_APP` to the
CLI and desktop executable paths if needed.

## Distribution

The workflow targets Linux (Ubuntu 22.04 runners), macOS (12.0 native
deployment target) and Windows (MSVC Release with /MT), each on x64 and
ARM64. The Linux builds require glibc 2.34 or newer, libcurl.so.4 and
libuuid.so.1. VS Code and OS runtime requirements still apply.

Each job verifies a pinned SDK checksum, runs the reader and webview tests,
and packages a platform VSIX. The packaging script renders a 128 × 128 PNG
from the [Apache TsFile website icon](https://github.com/apache/tsfile/blob/d50399a0d/docs/src/.vuepress/public/home_icon.svg).
The job checks the publisher, target and icon in the archive, then queries
both models with the extracted binaries. The **VS Code Viewer** workflow
produces ZIP artifacts containing a VSIX and its SHA-256 checksum. It does
not publish to a registry.

## Reader and limits

Each editor owns a worker and a C++ subprocess. The process links to
`TsFile::tsfile` and uses the installed public C API. It reuses the reader
across queries and writes length-prefixed binary batches to a pipe. Cancelling
a read discards the process. The next query opens a new reader. SQLite holds
the current query in a private temporary database. The projection limit is
1,998 columns including time and device identity. A frame (catalog or batch)
is limited to 64 MiB. BLOBs are shown in hex. ATTRIBUTE columns are schema-only.

The bundled 2.5.1 CLI supplies table codec descriptions, statistics and
physical layout on demand. Its statistics output may represent non-finite
values as null. Physical layout depends on the SDK's sketch text format.
The data grid, chart and row export use the native reader independently.

The two small integration fixtures come from
[Apache TsFile at ac4183efe511](https://github.com/apache/tsfile/tree/ac4183efe511182a3086ae14fa63e84764e265fb/cpp/test/tools/fixtures).
They exercise multiple tree devices and table TAGs including null and empty strings.
