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

# Building the Excel add-in

[User guide](README.md) · [使用说明](README-zh.md) · [Marketplace](MARKETPLACE.md)

## Build against an installed SDK

Run these commands from `excel/` with Node.js 22+, CMake 3.18+,
[Emscripten 4.0.21](https://emscripten.org/docs/getting_started/downloads.html)
activated and `TSFILE_HOME` set to the **installed Emscripten SDK prefix**
described below. Use a fresh build directory when switching SDKs.

```sh
npm ci --ignore-scripts
emcmake cmake -S . -B build -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_C_FLAGS=-sMEMORY64=2 -DTsFile_DIR="$TSFILE_HOME/lib/cmake/TsFile"
npm run build
npm test
npm run test:tree
npm run smoke
```

The build consumes `TsFile::tsfile` and the public
`tsfile/cwrapper/tsfile_cwrapper.h` API. Tree queries also depend
on SDK internals described below. The build does not fetch or build TsFile.
The staging script renders the [TsFile icon](../vscode/resources/tsfile.svg)
and copies the [table](../vscode/test/fixtures/complex_table.tsfile) and
[tree](../vscode/test/fixtures/complex_tree.tsfile) fixtures already in this
repository. They originate from the
[TsFile website](https://github.com/apache/tsfile/blob/d50399a0d/docs/src/.vuepress/public/home_icon.svg)
and the [TsFile CLI tests](https://github.com/apache/tsfile/tree/ac4183efe511182a3086ae14fa63e84764e265fb/cpp/test/tools/fixtures).
No VS Code build or installation is needed.

The build stages `dist/manifest.xml` and the static files in `dist/site/`.
It also creates the offline manifest generator `dist/preview.html` and the
Mac test manifest `dist/TsFile-Loopback-Test.xml` outside the served directory.
Use `npm run preview` to exercise the reader in a browser.
Follow the [sideload guide](README.md#try-the-add-in) to write to a workbook.

## Prepare a compatible SDK separately

The tested SDK is a static build of
[Apache TsFile at 1a4921d56](https://github.com/apache/tsfile/tree/1a4921d56a34317c64b2ace003d923876ee22141),
a **2.6.0 development snapshot**. This revision includes fixes for optional
footer fields and Java tree series with an empty device. The 2.5.1 release
worked with both built-in examples but failed those additional cases.

Set `SDK_SOURCE` to an independently obtained TsFile source directory,
`SDK_BUILD` to a new out-of-tree build directory, `TSFILE_HOME` to a separate
installation prefix, and `CODEC_CACHE` to the archive directory described in
the [upstream offline build instructions](https://github.com/apache/tsfile/blob/1a4921d56a34317c64b2ace003d923876ee22141/cpp/README.md).
This configuration needs the Snappy, LZ4, lzokay, zlib and Zstandard
archives. Run from `excel/` with the same Emscripten environment.

```sh
CFLAGS="-sMEMORY64=2" \
CXXFLAGS="-sMEMORY64=2 -fexceptions -Wno-error=pass-failed -include sys/types.h -I\"$PWD/native/compat\"" \
emcmake cmake -S "$SDK_SOURCE/cpp" -B "$SDK_BUILD" -G "Unix Makefiles" \
  -DCMAKE_INSTALL_PREFIX="$TSFILE_HOME" -DTSFILE_BUILD_SHARED=OFF \
  -DTSFILE_DEPENDENCY_OFFLINE=ON -DTSFILE_DEPENDENCY_CACHE="$CODEC_CACHE" \
  -DTSFILE_CXX_STANDARD=17 -DTSFILE_OPTIMIZATION_FLAGS=-O2 \
  -DENABLE_ANTLR4=OFF -DENABLE_S3=OFF -DENABLE_THREADS=OFF \
  -DENABLE_SIMD=OFF -DENABLE_MEM_STAT=OFF -DBUILD_TOOLS=OFF -DBUILD_TEST=OFF
cmake --build "$SDK_BUILD" --target tsfile --parallel 4
cmake --install "$SDK_BUILD"
```

Both sides use `-sMEMORY64=2`. This keeps the 64-bit C++ layout when
compiling and lowers memory accesses to wasm32 for the browser. With the
default 32-bit layout, the tested SDK reported allocation failures reading
empty measurement names in aligned time columns. Emscripten's CMake
toolchain detects the pointer size from `CMAKE_C_FLAGS`.

The [compatibility header](native/compat/execinfo.h) disables POSIX native
backtraces only for this SDK build. The forced system header supplies
`mode_t`, and the warning override keeps a missed Snappy vectorization
from failing the build. Use the Makefiles generator and the `tsfile`
target to avoid duplicate zlib archive targets under Ninja. No TsFile
source changes are required.

## Runtime and verification

The worker mounts the file as a read-only Blob using WORKERFS and the
SDK's positioned reads. Queries run one table or device at a time.
The pane pulls the next batch after Excel acknowledges the previous one.
The writer splits large requests below the
[Excel web payload limit](https://learn.microsoft.com/en-us/office/dev/add-ins/excel/performance)
and tracks newly created worksheet IDs for cleanup. Keep the worker,
JavaScript modules and Wasm file on the same origin.

### Tree queries

The C API parses full tree paths, which can conflate a measurement named
`a.b` on `root.d` with `b` on `root.d.a`. [The reader](native/reader.cpp)
uses the SDK's two-argument C++ `Path` constructor and `QueryExpression`
to pass each device and measurement separately. This relies on the C reader
handle wrapping a `storage::TsFileReader*`. Table queries use the C API.

In a fragmented tree file the chunk statistics of one device can exceed
the available Wasm memory when materialized together. For tree metadata
larger than 8 MiB, [tree_scan.cpp](native/tree_scan.cpp) walks the measurement
index and skips chunk lists during schema discovery. For aligned devices
the reader then advances one cursor per series alongside the shared clock.
The SDK decodes the pages, with a 16 MiB read cache for the small data
reads. The cursor windows start at 1–128 KiB per series and can grow to
8 MiB for an individual metadata record.

This path relies on the installed C++ implementation headers for
`TsFileIOReader`, `DeviceMetaIterator`, `TimeseriesIndex`, `ChunkMeta`,
`CachedRandomAccessReadFile`, `AlignedChunkReader` and `TableResultSet`.
It also relies on the SDK's series header layout and the C result handle
wrapping a C++ `ResultSet*`. Recheck these interfaces and the regression
test when changing SDK revisions.

### Tests

- `npm test` exercises projection, name collisions, cell types, payload
  splitting, sheet continuation and rollback against an in-memory workbook.
- `npm run test:tree` builds a separate Wasm test and runs it in Node.js.
  It checks dotted measurement names across devices through the worker's
  reader bindings, then creates an aligned file with many small chunks and
  verifies sparse values, long string statistics, index and row boundaries,
  and detection of a truncated chunk list.
- `npm run smoke` uses installed Google Chrome. `BROWSER=webkit npm run smoke`
  uses a matching Playwright WebKit installation. Both exercise the staged
  pane and real Wasm against the two fixtures with a simulated Office host.
  Set `SCREENSHOTS` to an existing directory to capture the pane.
- These commands were exercised on macOS 27.3 arm64 with CMake 3.30.3,
  Emscripten 4.0.21, Node.js 25.2, Chrome 159 and Playwright
  WebKit 27.2. A v3 fixture and the older `cpp/examples/test_cpp.tsfile`
  example failed to read.
- Excel for Mac 16.118.1 was exercised separately with a loopback test
  manifest. The saved workbooks were reopened in Excel and checked for
  table selection, device alignment, name collisions, literal strings,
  precision, filters, frozen headers and continuation after 1,048,575
  data rows. A cancelled import removed the new sheet. Production HTTPS
  hosting and other platforms need their own
  [host checks](MARKETPLACE.md#test-in-excel).

On this Mac host, a multi-cell `valuesAsJson` write containing a
20,000-character string failed with `GeneralException`. Single-cell
assignments preserved 32,767 characters. The writer queues strings over
16,384 UTF-16 units separately in the same sync. This threshold is
conservative and applies only to batching.
