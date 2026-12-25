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

# Apache TsFile Extras

[English](README.md)

Apache TsFile Extras 用于维护 [Apache TsFile](https://github.com/apache/tsfile)
与外部系统的集成方案，包括适配代码、使用文档和示例。
通过这些集成，应用可以在其他系统中读写 TsFile，并结合各系统的存储和查询能力使用时序数据。

## 集成

| 系统 | 功能 |
| --- | --- |
| [SQLite](sqlite/README.md) | 使用 SQLite 管理可修改的数据，使用 TsFile 压缩存储历史数据，通过同一逻辑表进行 SQL 查询。 |
| [DuckDB](duckdb/README.md) | 使用 DuckDB SQL 查询 TsFile，并将查询结果导出为 TsFile。 |
| [MCP](mcp/README-zh.md) | 只读 Model Context Protocol (MCP) 服务端（`tsfile-mcp`），基于 `tsfile-cli` 提供 TsFile 发现、元数据检查、过滤下推查询与可选 DuckDB SQL 聚合。 |

## 开发

各集成按外部系统组织，复用已安装的 TsFile SDK。
构建要求和使用方法见对应集成的文档；SDK 配置方式见
[依赖说明](docs/dependencies.md)，贡献要求见 [贡献指南](CONTRIBUTING.md)。

## 许可证

本项目采用 [Apache License 2.0](LICENSE)，归属说明见 [NOTICE](NOTICE)。
