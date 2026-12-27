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

[中文](README-zh.md)

Apache TsFile Extras brings together integrations between
[Apache TsFile](https://github.com/apache/tsfile) and external systems, including
adapters, usage guides, and examples. These integrations let applications read
and write TsFile through other systems and combine TsFile with their storage
and query capabilities.

## Integrations

| Integration | Description |
| --- | --- |
| [SQLite](sqlite/README.md) | Combine SQLite's mutable data with compressed historical data in TsFile, with SQL access through a single logical table. |
| [DuckDB](duckdb/README.md) | Query TsFile with DuckDB SQL and export query results to TsFile. |
| [VS Code](vscode/README.md) | Open local TsFile data in a read-only editor, inspect metadata, plot time series, and export filtered rows. |
| [LabVIEW](labview/README.md) | Read and write multi-channel TsFile data from a Call Library Function Node and close rotated files in the background. |

## Development

Integrations are organized by external system and use the installed TsFile SDK.
Build requirements and usage instructions are documented by each integration.
See [SDK dependencies](docs/dependencies.md) for SDK configuration and
[CONTRIBUTING.md](CONTRIBUTING.md) for contribution guidelines.

## License

[Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) for attribution.
