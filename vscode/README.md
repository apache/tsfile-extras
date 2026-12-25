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

[Simplified Chinese guide](README-zh.md)

Open a local `.tsfile` in VS Code to check a schema, inspect individual rows
or compare measurements across devices. The viewer supports both table and
tree models and opens files read-only. It includes the TsFile runtime and
ECharts, so you can work locally without installing Python, a JDK or TsFile.

## Install

In desktop VS Code 1.110 or later, open **Extensions**, search for
`@id:apache-tsfile.tsfile-viewer` and select **Install**. You can also
[install Apache TsFile Viewer from the VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=apache-tsfile.tsfile-viewer).

The viewer follows the VS Code display language. It uses Simplified Chinese
for Chinese locales and English for all other languages. To switch, run
**Configure Display Language** in the Command Palette and restart VS Code
when prompted.

For offline installation, choose the VSIX matching the extension host
(Windows, macOS or Linux on x64 or ARM64). Run **Extensions: Install from VSIX…**
and select the file. See [Distribution](#distribution) for Linux requirements.

## Open and explore a file

1. Open a `.tsfile` in a trusted local workspace or run **TsFile: Open File…**.
   If another editor opens, choose **Reopen Editor With… → TsFile Viewer**.
2. In **Data preview**, select a table and its devices or select tree devices.
   Choose fields or measurements, set a time range and use **Filters** to
   narrow the results by TAG or value.
3. Click a chart point to locate its row. Use **Views…** to save the query and
   chart settings in this workspace.
4. Use **Export…** to save matching rows as CSV or JSON, or a chart as PNG or SVG.

The filter sidebar applies only to **Data preview**. **Schema**, **Statistics**
and **Physical layout** use the full editor width and cover the whole file.
Search within a tab with Ctrl+F (Cmd+F on macOS). Returning to the preview
restores the sidebar and your selections.

In the sidebar, **Fields** shows the number of FIELD columns in a table.
**Devices** shows the number of distinct TAG combinations in the table index.
A field can have a time series on each device. **Schema → Device measurements**
lists those series. The sidebar loads up to 5,000 device names per table,
with a shared limit of 4 MiB. Use **List all devices** to load larger lists
from the file statistics.

The default preview reads up to 5,000 rows per selected object. It may cover
only some of the devices. Selecting a device in the sidebar queries its full
matching range. **Reset** restores the preview. Value filters, sorting and plots
operate on the loaded range. Use **Query all** for a complete scan. The chart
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
[TsFile 2.5.1 shared SDK](https://tsfile.apache.org/Download/#cpp-packages)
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
