<!--
Licensed to the Apache Software Foundation (ASF) under one
or more contributor license agreements. See the NOTICE file
distributed with this work for additional information
regarding copyright ownership. The ASF licenses this file
to you under the Apache License, Version 2.0 (the
"License"); you may not use this file except in compliance
with the License. You may obtain a copy of the License at

    https://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing,
software distributed under the License is distributed on an
"AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
KIND, either express or implied. See the License for the
specific language governing permissions and limitations
under the License.
-->

# TsFile LabVIEW C wrapper

This directory provides a small C ABI over the TsFile C++ library. It avoids
passing C++ objects or pointer-containing structs through a LabVIEW Call
Library Function Node (CLFN).

[中文使用手册](README-zh.md) · [C API](tsfile_labview.h) · [Round-trip example](test_smoke.c)

## Build, test and install

Use CMake 3.16 or newer, C99 and C++11 compilers, threads and an
[installed TsFile SDK](../docs/dependencies.md) with the 2.5.1 C API.
The wrapper uses the SDK's Arrow C Data Interface for numeric batches. It
does not require a separate Arrow installation or LabVIEW to build and test.

Run from this directory. Set `TSFILE_PREFIX` to the SDK installation root.
The example installs the wrapper beside the SDK so that the loader can find
the matching runtime. Use a writable local prefix.

```sh
cmake -S . -B build -DCMAKE_PREFIX_PATH="$TSFILE_PREFIX" -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release --parallel
ctest --test-dir build -C Release --output-on-failure
cmake --install build --config Release --prefix "$TSFILE_PREFIX"
```

With CMake before 3.20, run `ctest -C Release --output-on-failure` from
`build/`. Set `-DBUILD_TESTING=OFF` for a library-only build.

### Loading the library

Select the wrapper in a Call Library Function Node (CLFN) with C calling
convention. Match the LabVIEW process architecture, compiler runtime and SDK.
For a shared SDK, deploy the matching TsFile runtime with the wrapper.

- Windows uses `tsfile_labview.dll`. Put the SDK DLL and its runtime dependencies
  on the DLL search path for both CTest and LabVIEW. Use the SDK's `bin`
  directory on `PATH` during testing.
- The installed macOS `libtsfile_labview.dylib` and Linux
  `libtsfile_labview.so` look for the SDK library beside the wrapper. Keep
  the SDK's versioned library names and symlinks together.
- A static, position-independent SDK can be linked into the wrapper. LabVIEW
  still loads a shared library.

The native tests and Python FFI smoke checks were exercised on macOS 26.6.2
arm64 with Apple Clang 21, CMake 4.4.5 and the [TsFile 2.5.1
SDK](https://github.com/apache/tsfile/tree/ac4183efe511182a3086ae14fa63e84764e265fb/cpp)
built in Release mode with both shared and static linkage, threads and SIMD
enabled, ANTLR4, S3 and memory statistics disabled. These tests exercise the
C ABI outside LabVIEW. LabVIEW host versions, Windows and Linux builds have
not been verified here.

## Which API to use

- One file, one homogeneous DOUBLE array: call
  `lv_tsfile_write_file_f64`. It creates the schema, opens the file, writes one
  block, and closes the file in one CLFN call.
- Continuous acquisition: open one writer, call
  `lv_tsfile_write_block_f64` once per acquisition block, and close the writer
  when the file rolls over.
- Homogeneous numeric reads: create a batch result set with
  `lv_tsfile_query_table_batch`, then call the matching
  `lv_tsfile_rs_read_block_i32/f32/f64` function until it returns zero rows.
- Existing mixed-type applications: use the schema, writer, and tablet builder
  functions in `tsfile_labview.h`.

The block functions are available for `INT32`, `FLOAT`, and `DOUBLE`. A writer
used by a block function must have exactly `ncols` columns, and every column
must have the matching type.

## Array layout

`ts` contains `nrows` signed 64-bit timestamps. `data` contains
`nrows * ncols` values in row-major order:

```text
data[row * ncols + column]
```

If the device returns one contiguous buffer per channel in a single array,
use `lv_tsfile_write_block_i32_column_major`, `lv_tsfile_write_block_f32_column_major`
or `lv_tsfile_write_block_f64_column_major`. These take the same arguments
with `data[column * nrows + row]` and skip the interleaving copy. Reads always
return row-major data.

For a 9-channel interleaved LabVIEW acquisition, reshape the 2D buffer to a 1D array whose
first nine elements are the nine channels at the first timestamp. Configure
both array arguments as **Array Data Pointer**. Do not pass a LabVIEW array
handle or a pointer to a handle.

## Minimal one-call CLFN configuration

Configure `lv_tsfile_write_file_f64` with C calling convention:

| Parameter | LabVIEW configuration |
|---|---|
| return type | Signed 32-bit Integer, by value |
| `tsfile_path` | String, C String Pointer |
| `table_name` | String, C String Pointer |
| `column_names_newline_separated` | String, C String Pointer |
| `ts` | 1D I64 Array, Array Data Pointer |
| `data` | 1D DBL Array, Array Data Pointer |
| `nrows` | Signed 32-bit Integer, by value |
| `ncols` | Signed 32-bit Integer, by value |

For example, the column string for three channels is
`front_x\nfront_y\nfront_z`, where each `\n` represents an actual LF byte.
The return value is `0` on success.

The parent directory must already exist, and the output `.tsfile` path must
not already exist. Delete/rename the old file or use a new rolling-file name
before opening a writer.

## Streaming CLFN configuration

The streaming sequence is:

1. Create a schema builder and add all columns.
2. Call `lv_tsfile_writer_open` once. Configure `out_writer` as a U64 Pointer
   to Value.
3. Free the schema builder. Call `lv_tsfile_write_block_f64` for each block. Configure `writer` as U64
   by value, `ts` as 1D I64 Array Data Pointer, and `data` as 1D DBL Array Data
   Pointer.
4. Optionally call `lv_tsfile_writer_flush` at a controlled point. It is
   synchronous and leaves the writer open.
5. Close the file with either `lv_tsfile_writer_close` or the optional
   two-phase API described below.

The writer reuses a typed scratch buffer for row-major input. The caller retains ownership of both input
arrays, and the wrapper never stores their addresses after the call returns.

## Optional asynchronous close

Only `close` can move to the background; block writes and explicit flushes
remain synchronous. Configure `lv_tsfile_writer_close_ex` as follows:

| Parameter | LabVIEW configuration |
|---|---|
| return type | Signed 32-bit Integer, by value |
| `writer` | Unsigned 64-bit Integer, by value |
| `async_close` | Signed 32-bit Integer, by value (`0` or `1`) |
| `out_close_task` | Unsigned 64-bit Integer, Pointer to Value |

With `async_close=0`, the call closes synchronously and returns a zero task.
With `async_close=1`, the Writer Handle becomes invalid immediately and the
call returns a Close Task Handle. Pass that task by value to
`lv_tsfile_close_task_wait`; it waits without a timeout, returns the final file
close status, and consumes the task. Set both consumed Writer and Close Task
shift-register values to zero.

If the worker cannot be started, the wrapper closes synchronously and
returns the final status with a zero task. Only wait on nonzero tasks.
Serialize all operations on the same writer or on a reader and its result sets.
An early reader close fails until you free every result set.

The process has one background close slot. If a new asynchronous close is
submitted before the previous background close ends, the new submission waits
for the previous thread and then starts its own close. This bounds the helper
thread count at one. Always wait for the final Close Task before stopping the
application or unloading the library.

## Batch reads

Pass only homogeneous `INT32`, `FLOAT`, or `DOUBLE` value columns to
`lv_tsfile_query_table_batch`. Allocate `batch_rows` I64 timestamps and
`batch_rows * ncols` typed values, then call the matching block-read function.
Values use the same row-major indexing as writes. The optional byte-per-cell
null array uses `0` for valid and `1` for null; null numeric values are written
as zero. Status `0` with `out_rows == 0` means EOF.

`capacity_rows` must be at least the `batch_rows` used to create the query.
This is checked before the next TsBlock is consumed. Row-mode scalar getters
and batch-mode block functions must not be mixed on one result-set handle.

For exact LabVIEW CLFN mappings and acquisition-loop guidance, see
[the Chinese guide](README-zh.md).

## Acquisition and file rotation

`flush` and the legacy `close` are synchronous. The optional two-phase API can
move only close to one background thread. File size is not the only factor in
close latency: the writer may still need to encode buffered pages and
serialize chunk metadata, indexes, Bloom filters, footer data, and filesystem
writes.
Keep acquisition timing isolated with a Producer/Consumer design: the DAQ loop
enqueues blocks, while one writer loop owns write, flush, rotation, and close.
Typical starting batch sizes are 1,000 to 10,000 rows; benchmark real device
data before selecting codecs or rotation thresholds.

Use `benchmark_block.py --async-close` to report close submission, blocking
wait, and their total separately.

## Smoke checks and benchmarks

The Python scripts use the standard library and `ctypes`. With a single-config
build in `build/`, run the following from this directory. For other locations,
pass `--dll` with the full path to the wrapper library. Use a disposable
output directory as each benchmark replaces its own generated files.

```sh
python3 benchmark_block.py --smoke --output-dir build/bench
python3 benchmark_block.py --smoke --async-close --output-dir build/bench
python3 benchmark_read_block.py --smoke --output-dir build/bench
```

Remove `--smoke` for longer runs. With a shared SDK, configure with
`-DBUILD_CODEC_BENCHMARK=ON` to build the optional
[codec benchmark](benchmark_codec_matrix.c). Run `benchmark_codec_matrix`
without arguments to see the parameters. Supply a raw block of native doubles
in row-major order and a disposable output path. Run `core` and `wrapper`
separately with the same input and settings.

## Source

The adapter, tests, benchmarks and guides are derived from the
[Apache TsFile LabVIEW wrapper at 1b2bc1f](https://github.com/apache/tsfile/tree/1b2bc1f9a5a4d710bb21cc9f9b7161a303e7c5df/cpp/src/labview_wrapper)
under the [Apache License 2.0](../LICENSE). See [NOTICE](../NOTICE).
