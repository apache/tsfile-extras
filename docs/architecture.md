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

# Architecture

TsFile Extras organizes integrations by external system. Each module owns its
adapter, build configuration, documentation, examples, and tests.

## Project boundaries

TsFile core owns the file format, encoding, compression, general-purpose APIs,
and SDK packaging. Extras owns the code that connects those APIs to external
systems. General-purpose changes belong in the core project rather than a
private copy of TsFile inside an integration.

## Modules

- **SQLite:** the SQLite extension, including logical tables, sealing, and export.
- **DuckDB:** the DuckDB extension, SQL interface, and host-specific packaging.
- **VS Code** provides a read-only custom editor and a native TsFile reader.
- **Excel** reads a local file in a WebAssembly worker linked to the static
  TsFile SDK. The Office.js task pane writes batches into new worksheets.

Modules have independent build requirements. Working on one integration should
not require installing the other systems. Shared build helpers should be added
only when multiple modules need them.

## Dependencies

Integrations consume an installed TsFile SDK, including SDKs built locally and
installed into a separate prefix. They must not depend on the location of a
TsFile source or build tree. See [SDK dependencies](dependencies.md).

Static or shared linkage is selected per integration according to the host's
runtime and distribution requirements.

## Compatibility

Document the TsFile SDK version, host version, platform, architecture, and linkage
used for each supported configuration. A TsFile package being available for a
platform does not by itself establish compatibility with an integration.

Keep host-specific installation and distribution requirements with the module.
Changes to external registries should be reviewed separately from changes to
adapter code.
