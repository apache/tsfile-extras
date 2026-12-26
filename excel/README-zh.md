<!--

Licensed to the Apache Software Foundation (ASF) under one
or more contributor license agreements.  See the NOTICE file
distributed with this work for additional information
regarding copyright ownership.  The ASF licenses this file
to you under the Apache License, Version 2.0 (the
"License"); you may not use this file except in compliance
with the License.  You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing,
software distributed under the License is distributed on an
"AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
KIND, either express or implied.  See the License for the
specific language governing permissions and limitations
under the License.

-->

# Excel 的 TsFile 导入工具

[English](README.md)

在可编辑的 Excel 工作簿中选择 **开始 → 打开 TsFile**，选择本地 `.tsfile` 文件或将文件拖入任务窗格，
也可以试用内置的两份示例。预览最多显示前五行，点击 **导入** 会读取所选数据的全部行。
导入期间请保持任务窗格打开。

插件从 Excel 功能区启动，不注册系统文件关联。导入后可以编辑单元格，按平常的方式保存工作簿。
原始 TsFile 文件保持不变。

## 工作表布局

每个文件使用一种模型。读取器先检查表结构，没有表结构时再枚举树模型设备。

- **表模型**默认选中所有可导入的表。点击表名切换预览，通过复选框选择要导入的表。
  每张表各占一张工作表。首列为 `Time`，之后是按文件结构顺序排列的 TAG 和 FIELD 列。
  TIME 列只展示一次。ATTRIBUTE 属于结构信息，不写入单元格。空表会保留表头。
- **树模型**默认采用 `ALIGN BY DEVICE` 方式写入名为 `Tree` 的工作表。
  按完整设备路径分组，设备内按时间升序排列。表头依次为 `Time`、`DeviceId` 和所有设备测点名的并集。
  测点列按首次出现的顺序排列。不同设备的同名测点共用一列，即使类型不同也保留各自的值。
  缺值在预览中显示为短横线，在 Excel 中留空。

例如，两台泵都有温度测点，其中一台还记录流量，另一台记录转速，导入后显示如下。

| Time | DeviceId | flow | temp | rpm |
| --- | --- | ---: | ---: | ---: |
| 1780272000000 | root.factory.pump_01 | 36.2 | 22.5 | |
| 1780272060000 | root.factory.pump_01 | | 22.75 | |
| 1780272000000 | root.factory.pump_02 | | 23 | 1420 |

## 数据与限制

- 导入只创建新工作表，自动处理非法字符、超过 31 个 UTF-16 单元的表名和工作表重名。
  若测点与保留表头重名，会添加序号，例如 `Time (2)`。
- 每张工作表冻结首行，最多容纳 1,048,575 行数据。超出时自动新建工作表续写并重复表头。
  包括时间和设备列在内，最多支持 16,384 列。值超过 32,767 个 UTF-16 单元或含空字符时会报错。
  取消或失败时，插件会尝试清理本次创建的工作表。如果 Excel 意外关闭，重试前请检查是否有新增的隐藏工作表。
- 原始时间戳、TIMESTAMP 和超过 15 位的 INT64 按文本导入，保留完整精度。其他有限数值和布尔值
  保留其单元格类型。DATE 使用 ISO 日期文本，BLOB 使用十六进制，非有限浮点数使用文本。
  表头和字符串使用[明确的单元格类型](https://learn.microsoft.com/en-us/office/dev/add-ins/excel/excel-data-types-concepts)写入，
  以等号开头的字符串也按文本处理。
- 验证范围是完整、未加密的 v4 文件。具体编码和元数据支持取决于 TsFile SDK。
  本文档对应的构建启用了 Snappy、LZ4、LZO、GZIP 和 Zstandard。旧版 v3 文件可能无法读取。
- 插件在本地工作线程中按需读取文件片段，不上传源文件。
  插件资源、Office.js 和可选示例需要网络访问。导入后的数据遵循工作簿的保存、同步和共享设置。
  详见[帮助与隐私说明](web/support.html#zh)。

## 试用与旁加载

需要支持 ExcelApi 1.16、WebAssembly、模块化 Worker 和 `FileReaderSync` 的 Excel。
从源码构建时先按[构建与测试指南](BUILD.md)生成 `dist/`。已有构建产物时，可在本目录使用 Node.js 22 或更高版本启动。

```sh
npm run preview
```

在浏览器打开终端显示的地址即可试读文件。普通浏览器中只开放预览。

### 统一托管试用

只将 `dist/site/` 的内容部署到测试者可访问、证书受信任的 HTTPS 目录。维护者在本机打开
`dist/preview.html`，填入实际部署目录，下载 `TsFile-Excel-Preview.xml`。先在预览页试读
两份示例，再把 XML 提供给开发测试者旁加载。测试者无需运行本地服务。
试用清单使用独立的加载项 ID。

### Mac 本机测试

运行 `npm run mac-test`，把 `dist/TsFile-Loopback-Test.xml` 复制到
`~/Library/Containers/com.microsoft.Excel/Data/Documents/wef/`，如果目录不存在则创建它。
重启 Excel，在 **开始 → 加载项 → 开发人员加载项** 中选择 **TsFile 本机测试**。
功能区命令为 **打开 TsFile 本机测试**。该服务仅监听本机回环地址的 3001 端口。
请仅在自己的测试服务运行时使用此入口，测试结束后移除这份清单并重启 Excel。

### 本机 HTTPS

为 `localhost` 准备受本机信任的 TLS 证书和私钥，存放在站点目录之外。

```sh
TLS_CERT="$CERT_FILE" TLS_KEY="$KEY_FILE" npm start
```

保持 HTTPS 服务运行，旁加载 `dist/manifest.xml`。

### 各平台旁加载说明

- [网页版 Excel](https://learn.microsoft.com/en-us/office/dev/add-ins/testing/sideload-office-add-ins-for-testing)中打开工作簿，
  在“开始 → 加载项”的高级选项中选择“上传我的加载项”。
- [Mac](https://learn.microsoft.com/en-us/office/dev/add-ins/testing/sideload-an-office-add-in-on-mac)
  使用 Excel 的 `wef` 目录。
- [Windows](https://learn.microsoft.com/en-us/office/dev/add-ins/testing/create-a-network-shared-folder-catalog-for-task-pane-and-content-add-ins)
  可使用受信任的共享文件夹目录。

插件根据 Office 语言显示简体中文或英文。公开分发时需将 `dist/site/` 部署到正式 HTTPS 站点，
用该站点地址生成清单，完成各平台实测并通过 Partner Center 提交。
详见[商店发布准备](MARKETPLACE.md)。

## 许可证

[Apache License 2.0](../LICENSE)、[NOTICE](../NOTICE) 和[第三方声明](web/THIRD-PARTY.txt)。
