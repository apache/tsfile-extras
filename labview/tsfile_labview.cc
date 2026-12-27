/*
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * License); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

#include "tsfile_labview.h"

#include <climits>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <memory>
#include <mutex>
#include <new>
#include <string>
#include <unordered_map>
#include <vector>

#include "async_close.h"
#include "cwrapper/errno_define_c.h"
#include "cwrapper/tsfile_cwrapper.h"

// The cwrapper headers document status names as E_*, but errno_define_c.h
// defines them as RET_*. Alias the two codes this shim relies on.
#ifndef E_OK
#define E_OK RET_OK
#endif
#ifndef E_INVALID_ARG
#define E_INVALID_ARG RET_INVALID_ARG
#endif

namespace {

/* ---------- handle registry ---------- */
enum class Kind {
    kSchemaBuilder,
    kWriter,
    kTablet,
    kReader,
    kResultSet,
    kCloseTask
};

struct SchemaBuilderCtx {
    std::string table_name;
    std::vector<std::string> col_names;
    std::vector<TSDataType> col_types;
    std::vector<ColumnCategory> col_cats;
};

struct WriterCtx {
    WriteFile wf = nullptr;
    TsFileWriter writer = nullptr;
    std::vector<std::string> col_names;
    std::vector<TSDataType> col_types;
    std::vector<int32_t> i32_scratch;
    std::vector<float> f32_scratch;
    std::vector<double> f64_scratch;
};

struct CloseTaskCtx {
    std::shared_ptr<labview::AsyncCloseTask> task;
};

struct TabletCtx {
    uint32_t max_rows = 0;
    std::vector<std::string> col_names;
    std::vector<TSDataType> col_types;
    Tablet tablet = nullptr;  // built on finalize
    bool finalized = false;
};

struct ReaderCtx {
    TsFileReader reader = nullptr;
    size_t live_results = 0;
};

enum class ResultSetMode { kRow, kBatch };

struct ResultSetCtx {
    ReaderCtx* owner = nullptr;
    ResultSet rs = nullptr;

    ~ResultSetCtx() {
        if (rs) free_tsfile_result_set(&rs);
        if (owner) --owner->live_results;
    }

    std::vector<TSDataType> col_types;  // cached from metadata
    ResultSetMode mode = ResultSetMode::kRow;
    int32_t batch_rows = 0;
    int32_t value_column_count = 0;
};

struct Entry {
    Kind kind;
    void* ptr;
};

std::mutex g_mtx;
std::unordered_map<uint64_t, Entry> g_registry;
uint64_t g_next_id = 1;

labview::AsyncCloseCoordinator& close_coordinator() {
    static labview::AsyncCloseCoordinator coordinator;
    return coordinator;
}

uint64_t register_handle(Kind kind, void* ptr) {
    std::lock_guard<std::mutex> lock(g_mtx);
    uint64_t id = g_next_id++;
    g_registry[id] = Entry{kind, ptr};
    return id;
}

void* lookup(uint64_t id, Kind kind) {
    std::lock_guard<std::mutex> lock(g_mtx);
    auto it = g_registry.find(id);
    if (it == g_registry.end() || it->second.kind != kind) {
        return nullptr;
    }
    return it->second.ptr;
}

void* unregister(uint64_t id, Kind kind) {
    std::lock_guard<std::mutex> lock(g_mtx);
    auto it = g_registry.find(id);
    if (it == g_registry.end() || it->second.kind != kind) {
        return nullptr;
    }
    void* p = it->second.ptr;
    g_registry.erase(it);
    return p;
}

LV_Status close_writer(WriterCtx* ctx) noexcept {
    if (ctx == nullptr) {
        return E_INVALID_ARG;
    }

    LV_Status status = E_OK;
    try {
        if (ctx->writer != nullptr) {
            status = tsfile_writer_close(ctx->writer);
        }
    } catch (const std::bad_alloc&) {
        status = RET_OOM;
    } catch (...) {
        status = RET_FILE_CLOSE_ERR;
    }

    if (ctx->wf != nullptr) {
        free_write_file(&ctx->wf);
    }
    delete ctx;
    return status;
}

std::vector<int32_t>& block_scratch(WriterCtx* ctx, const int32_t*) {
    return ctx->i32_scratch;
}

std::vector<float>& block_scratch(WriterCtx* ctx, const float*) {
    return ctx->f32_scratch;
}

std::vector<double>& block_scratch(WriterCtx* ctx, const double*) {
    return ctx->f64_scratch;
}

// The SDK borrows the Arrow descriptors during write_arrow. All backing
// storage belongs to the caller, the writer scratch buffer or this stack frame.
struct NumericColumn {
    ArrowArray array{};
    ArrowSchema schema{};
    const void* buffers[2] = {};

    void bind(const char* name, const char* format, size_t rows,
              const void* data) {
        buffers[1] = data;
        array.length = rows;
        array.n_buffers = 2;
        array.buffers = buffers;
        array.release = [](ArrowArray* a) { a->release = nullptr; };
        schema.name = name;
        schema.format = format;
        schema.release = [](ArrowSchema* s) { s->release = nullptr; };
    }
};

const char* arrow_format(TSDataType type) {
    switch (type) {
        case TS_DATATYPE_INT32:
            return "i";
        case TS_DATATYPE_FLOAT:
            return "f";
        case TS_DATATYPE_DOUBLE:
            return "g";
        default:
            return nullptr;
    }
}

template <typename T>
LV_Status write_block(LV_Handle writer, const int64_t* ts, const T* data,
                      int32_t nrows, int32_t ncols, TSDataType expected_type,
                      bool column_major = false) {
    auto* wctx = static_cast<WriterCtx*>(lookup(writer, Kind::kWriter));
    if (wctx == nullptr || wctx->writer == nullptr || ts == nullptr ||
        data == nullptr || nrows <= 0 || ncols <= 0 ||
        static_cast<size_t>(ncols) != wctx->col_names.size() ||
        wctx->col_names.size() != wctx->col_types.size()) {
        return E_INVALID_ARG;
    }

    for (TSDataType type : wctx->col_types) {
        if (type != expected_type) {
            return RET_TYPE_NOT_MATCH;
        }
    }

    const size_t rows = static_cast<size_t>(nrows);
    const size_t cols = static_cast<size_t>(ncols);
    const size_t max_size = std::numeric_limits<size_t>::max();
    if (rows >= (1u << 30) || rows > max_size / sizeof(int64_t) ||
        rows > max_size / cols || rows * cols > max_size / sizeof(T)) {
        return E_INVALID_ARG;
    }

    try {
        std::vector<T>& scratch = block_scratch(wctx, data);
        if (!column_major) scratch.resize(rows * cols);
        std::vector<NumericColumn> columns(cols + 1);
        std::vector<ArrowArray*> arrays(cols + 1);
        std::vector<ArrowSchema*> schemas(cols + 1);
        columns[0].bind("time", "l", rows, ts);
        for (size_t col = 0; col < cols; ++col) {
            const T* column = data + col * rows;
            if (!column_major) {
                T* dest = scratch.data() + col * rows;
                for (size_t row = 0; row < rows; ++row) {
                    dest[row] = data[row * cols + col];
                }
                column = dest;
            }
            columns[col + 1].bind(wctx->col_names[col].c_str(),
                                  arrow_format(expected_type), rows, column);
        }
        for (size_t i = 0; i < columns.size(); ++i) {
            arrays[i] = &columns[i].array;
            schemas[i] = &columns[i].schema;
        }
        NumericColumn batch;
        batch.bind("", "+s", rows, nullptr);
        batch.array.n_buffers = 1;
        batch.array.n_children = batch.schema.n_children = columns.size();
        batch.array.children = arrays.data();
        batch.schema.children = schemas.data();
        return tsfile_writer_write_arrow(wctx->writer, &batch.array,
                                         &batch.schema, 0);
    } catch (const std::bad_alloc&) {
        return RET_OOM;
    } catch (...) {
        return RET_FILE_WRITE_ERR;
    }
}

}  // namespace

/* ===================== global configuration ===================== */
// In SDK 2.5.1 the first file open initializes (and resets) codec defaults.
// Initialize through the public in-memory API before accepting any settings.
static LV_Status ensure_codec_defaults() {
    static const LV_Status status = []() -> LV_Status {
        ERRNO err = E_OK;
        WriteFile file = write_file_new_memory(&err);
        if (!file) return err != E_OK ? err : RET_OOM;
        free_write_file(&file);
        return err;
    }();
    return status;
}

uint8_t lv_tsfile_get_global_compression() {
    return ensure_codec_defaults() == E_OK ? get_global_compression() : 255;
}

uint8_t lv_tsfile_get_datatype_encoding(uint8_t dtype) {
    return ensure_codec_defaults() == E_OK ? get_datatype_encoding(dtype) : 255;
}

LV_Status lv_tsfile_set_global_compression(uint8_t compression) {
    const LV_Status err = ensure_codec_defaults();
    return err == E_OK ? set_global_compression(compression) : err;
}

LV_Status lv_tsfile_set_datatype_encoding(uint8_t dtype, uint8_t enc) {
    const LV_Status err = ensure_codec_defaults();
    return err == E_OK ? set_datatype_encoding(dtype, enc) : err;
}

/* ===================== schema builder ===================== */
LV_Handle lv_tsfile_schema_builder_new(const char* table_name) {
    auto* ctx = new SchemaBuilderCtx();
    if (table_name != nullptr) {
        ctx->table_name = table_name;
    }
    return register_handle(Kind::kSchemaBuilder, ctx);
}

LV_Status lv_tsfile_schema_builder_add_column(LV_Handle builder,
                                              const char* name,
                                              uint8_t data_type,
                                              uint8_t category) {
    auto* ctx =
        static_cast<SchemaBuilderCtx*>(lookup(builder, Kind::kSchemaBuilder));
    if (ctx == nullptr || name == nullptr) {
        return E_INVALID_ARG;
    }
    ctx->col_names.emplace_back(name);
    ctx->col_types.push_back(static_cast<TSDataType>(data_type));
    ctx->col_cats.push_back(static_cast<ColumnCategory>(category));
    return E_OK;
}

void lv_tsfile_schema_builder_free(LV_Handle builder) {
    auto* ctx = static_cast<SchemaBuilderCtx*>(
        unregister(builder, Kind::kSchemaBuilder));
    delete ctx;
}

/* ===================== writer ===================== */
LV_Status lv_tsfile_writer_open(const char* path, LV_Handle schema_builder,
                                uint64_t mem_threshold_bytes,
                                LV_Handle* out_writer) {
    if (out_writer == nullptr) {
        return E_INVALID_ARG;
    }
    *out_writer = 0;
    if (!path || !*path) return E_INVALID_ARG;
    auto* sb = static_cast<SchemaBuilderCtx*>(
        lookup(schema_builder, Kind::kSchemaBuilder));
    if (sb == nullptr || sb->col_names.empty()) {
        return E_INVALID_ARG;
    }

    ERRNO err = E_OK;
    WriteFile wf = write_file_new(path, &err);
    if (wf == nullptr || err != E_OK) {
        return err != E_OK ? err : E_INVALID_ARG;
    }

    // Build a transient TableSchema; cwrapper copies it internally.
    const int n = static_cast<int>(sb->col_names.size());
    std::vector<ColumnSchema> cols(n);
    for (int i = 0; i < n; ++i) {
        cols[i].column_name = const_cast<char*>(sb->col_names[i].c_str());
        cols[i].data_type = sb->col_types[i];
        cols[i].column_category = sb->col_cats[i];
    }
    TableSchema schema;
    schema.table_name = const_cast<char*>(sb->table_name.c_str());
    schema.column_schemas = cols.data();
    schema.column_num = n;

    TsFileWriter writer = nullptr;
    if (mem_threshold_bytes > 0) {
        writer = tsfile_writer_new_with_memory_threshold(
            wf, &schema, mem_threshold_bytes, &err);
    } else {
        writer = tsfile_writer_new(wf, &schema, &err);
    }
    if (writer == nullptr || err != E_OK) {
        free_write_file(&wf);
        return err != E_OK ? err : E_INVALID_ARG;
    }

    WriterCtx* ctx = nullptr;
    try {
        ctx = new WriterCtx();
        ctx->wf = wf;
        ctx->writer = writer;
        ctx->col_names = sb->col_names;
        ctx->col_types = sb->col_types;
        *out_writer = register_handle(Kind::kWriter, ctx);
        return E_OK;
    } catch (...) {
        delete ctx;
        tsfile_writer_close(writer);
        free_write_file(&wf);
        return RET_OOM;
    }
}

LV_Status lv_tsfile_writer_write(LV_Handle writer, LV_Handle tablet) {
    auto* wctx = static_cast<WriterCtx*>(lookup(writer, Kind::kWriter));
    auto* tctx = static_cast<TabletCtx*>(lookup(tablet, Kind::kTablet));
    if (wctx == nullptr || tctx == nullptr || tctx->tablet == nullptr) {
        return E_INVALID_ARG;
    }
    return tsfile_writer_write(wctx->writer, tctx->tablet);
}

LV_Status lv_tsfile_write_block_i32(LV_Handle writer, const int64_t* ts,
                                    const int32_t* data, int32_t nrows,
                                    int32_t ncols) {
    return write_block(writer, ts, data, nrows, ncols, TS_DATATYPE_INT32);
}

LV_Status lv_tsfile_write_block_f32(LV_Handle writer, const int64_t* ts,
                                    const float* data, int32_t nrows,
                                    int32_t ncols) {
    return write_block(writer, ts, data, nrows, ncols, TS_DATATYPE_FLOAT);
}

LV_Status lv_tsfile_write_block_f64(LV_Handle writer, const int64_t* ts,
                                    const double* data, int32_t nrows,
                                    int32_t ncols) {
    return write_block(writer, ts, data, nrows, ncols, TS_DATATYPE_DOUBLE);
}

LV_Status lv_tsfile_write_block_i32_column_major(LV_Handle writer,
                                                 const int64_t* ts,
                                                 const int32_t* data,
                                                 int32_t nrows, int32_t ncols) {
    return write_block(writer, ts, data, nrows, ncols, TS_DATATYPE_INT32, true);
}

LV_Status lv_tsfile_write_block_f32_column_major(LV_Handle writer,
                                                 const int64_t* ts,
                                                 const float* data,
                                                 int32_t nrows, int32_t ncols) {
    return write_block(writer, ts, data, nrows, ncols, TS_DATATYPE_FLOAT, true);
}

LV_Status lv_tsfile_write_block_f64_column_major(LV_Handle writer,
                                                 const int64_t* ts,
                                                 const double* data,
                                                 int32_t nrows, int32_t ncols) {
    return write_block(writer, ts, data, nrows, ncols, TS_DATATYPE_DOUBLE,
                       true);
}

LV_Status lv_tsfile_writer_flush(LV_Handle writer) {
    auto* ctx = static_cast<WriterCtx*>(lookup(writer, Kind::kWriter));
    if (ctx == nullptr || ctx->writer == nullptr) {
        return E_INVALID_ARG;
    }
    try {
        return tsfile_writer_flush(ctx->writer);
    } catch (const std::bad_alloc&) {
        return RET_OOM;
    } catch (...) {
        return RET_FILE_WRITE_ERR;
    }
}

LV_Status lv_tsfile_writer_close_ex(LV_Handle writer, int32_t async_close,
                                    LV_Handle* out_close_task) {
    if (out_close_task == nullptr) {
        return E_INVALID_ARG;
    }
    *out_close_task = 0;
    if (async_close != 0 && async_close != 1) {
        return E_INVALID_ARG;
    }

    auto* ctx = static_cast<WriterCtx*>(unregister(writer, Kind::kWriter));
    if (ctx == nullptr) {
        return E_INVALID_ARG;
    }

    if (async_close == 0) {
        return close_writer(ctx);
    }

    std::shared_ptr<labview::AsyncCloseTask> task;
    LV_Status submit_status = E_OK;
    try {
        submit_status = close_coordinator().Submit(
            [ctx] { return close_writer(ctx); }, &task);
    } catch (...) {
        return close_writer(ctx);
    }
    if (task == nullptr) {
        return submit_status;
    }

    CloseTaskCtx* task_ctx = nullptr;
    try {
        task_ctx = new CloseTaskCtx();
        task_ctx->task = task;
        *out_close_task = register_handle(Kind::kCloseTask, task_ctx);
        return E_OK;
    } catch (...) {
        delete task_ctx;
        return task->Wait();
    }
}

LV_Status lv_tsfile_close_task_wait(LV_Handle close_task) {
    auto* ctx =
        static_cast<CloseTaskCtx*>(unregister(close_task, Kind::kCloseTask));
    if (ctx == nullptr || ctx->task == nullptr) {
        delete ctx;
        return E_INVALID_ARG;
    }

    LV_Status status = E_OK;
    try {
        status = ctx->task->Wait();
    } catch (const std::bad_alloc&) {
        status = RET_OOM;
    } catch (...) {
        status = RET_FILE_CLOSE_ERR;
    }
    delete ctx;
    return status;
}

LV_Status lv_tsfile_writer_close(LV_Handle writer) {
    LV_Handle unused_task = 0;
    return lv_tsfile_writer_close_ex(writer, 0, &unused_task);
}

/* ===================== tablet builder ===================== */
LV_Handle lv_tsfile_tablet_new(uint32_t max_rows) {
    auto* ctx = new TabletCtx();
    ctx->max_rows = max_rows;
    return register_handle(Kind::kTablet, ctx);
}

LV_Status lv_tsfile_tablet_add_column(LV_Handle tablet, const char* name,
                                      uint8_t dtype) {
    auto* ctx = static_cast<TabletCtx*>(lookup(tablet, Kind::kTablet));
    if (ctx == nullptr || name == nullptr || ctx->finalized) {
        return E_INVALID_ARG;
    }
    ctx->col_names.emplace_back(name);
    ctx->col_types.push_back(static_cast<TSDataType>(dtype));
    return E_OK;
}

LV_Status lv_tsfile_tablet_finalize_columns(LV_Handle tablet) {
    auto* ctx = static_cast<TabletCtx*>(lookup(tablet, Kind::kTablet));
    if (ctx == nullptr || ctx->finalized || ctx->col_names.empty() ||
        ctx->max_rows == 0) {
        return E_INVALID_ARG;
    }
    const uint32_t n = static_cast<uint32_t>(ctx->col_names.size());
    std::vector<char*> names(n);
    for (uint32_t i = 0; i < n; ++i) {
        names[i] = const_cast<char*>(ctx->col_names[i].c_str());
    }
    ERRNO err = E_OK;
    ctx->tablet =
        tablet_new(names.data(), ctx->col_types.data(), n, ctx->max_rows, &err);
    if (ctx->tablet == nullptr) {
        return err != E_OK ? err : RET_OOM;
    }
    ctx->finalized = true;
    return E_OK;
}

LV_Status lv_tsfile_tablet_set_timestamp(LV_Handle tablet, uint32_t row,
                                         int64_t ts) {
    auto* ctx = static_cast<TabletCtx*>(lookup(tablet, Kind::kTablet));
    if (ctx == nullptr || ctx->tablet == nullptr) {
        return E_INVALID_ARG;
    }
    return tablet_add_timestamp(ctx->tablet, row, ts);
}

#define LV_TABLET_SET_IMPL(suffix, ctype, cwrap)                            \
    LV_Status lv_tsfile_tablet_set_##suffix(LV_Handle tablet, uint32_t row, \
                                            uint32_t col, ctype v) {        \
        auto* ctx = static_cast<TabletCtx*>(lookup(tablet, Kind::kTablet)); \
        if (ctx == nullptr || ctx->tablet == nullptr) {                     \
            return E_INVALID_ARG;                                           \
        }                                                                   \
        return cwrap(ctx->tablet, row, col, v);                             \
    }

LV_TABLET_SET_IMPL(i32, int32_t, tablet_add_value_by_index_int32_t)
LV_TABLET_SET_IMPL(i64, int64_t, tablet_add_value_by_index_int64_t)
LV_TABLET_SET_IMPL(f32, float, tablet_add_value_by_index_float)
LV_TABLET_SET_IMPL(f64, double, tablet_add_value_by_index_double)

#undef LV_TABLET_SET_IMPL

LV_Status lv_tsfile_tablet_set_bool(LV_Handle tablet, uint32_t row,
                                    uint32_t col, int32_t v) {
    auto* ctx = static_cast<TabletCtx*>(lookup(tablet, Kind::kTablet));
    if (ctx == nullptr || ctx->tablet == nullptr) {
        return E_INVALID_ARG;
    }
    return tablet_add_value_by_index_bool(ctx->tablet, row, col, v != 0);
}

LV_Status lv_tsfile_tablet_set_str(LV_Handle tablet, uint32_t row, uint32_t col,
                                   const char* v, int32_t len) {
    auto* ctx = static_cast<TabletCtx*>(lookup(tablet, Kind::kTablet));
    if (ctx == nullptr || ctx->tablet == nullptr || v == nullptr || len < 0) {
        return E_INVALID_ARG;
    }
    return tablet_add_value_by_index_string_with_len(ctx->tablet, row, col, v,
                                                     len);
}

void lv_tsfile_tablet_free(LV_Handle tablet) {
    auto* ctx = static_cast<TabletCtx*>(unregister(tablet, Kind::kTablet));
    if (ctx == nullptr) {
        return;
    }
    if (ctx->tablet != nullptr) {
        free_tablet(&ctx->tablet);
    }
    delete ctx;
}

/* ===================== reader ===================== */
LV_Status lv_tsfile_reader_open(const char* path, LV_Handle* out_reader) {
    if (out_reader == nullptr) {
        return E_INVALID_ARG;
    }
    *out_reader = 0;
    if (!path || !*path) return E_INVALID_ARG;
    ERRNO err = E_OK;
    TsFileReader reader = tsfile_reader_new(path, &err);
    if (reader == nullptr || err != E_OK) {
        return err != E_OK ? err : E_INVALID_ARG;
    }
    try {
        std::unique_ptr<ReaderCtx> ctx(new ReaderCtx());
        ctx->reader = reader;
        *out_reader = register_handle(Kind::kReader, ctx.get());
        ctx.release();
        return E_OK;
    } catch (...) {
        tsfile_reader_close(reader);
        return RET_OOM;
    }
}

LV_Status lv_tsfile_reader_close(LV_Handle reader) {
    // Result sets borrow the SDK reader until the last block has been freed.
    auto* ctx = static_cast<ReaderCtx*>(lookup(reader, Kind::kReader));
    if (!ctx || ctx->live_results != 0) return E_INVALID_ARG;
    unregister(reader, Kind::kReader);
    ERRNO err = E_OK;
    if (ctx->reader != nullptr) {
        err = tsfile_reader_close(ctx->reader);
    }
    delete ctx;
    return err;
}

namespace {
// Split a newline-separated list into owned strings.
std::vector<std::string> split_lines(const char* s) {
    std::vector<std::string> out;
    if (s == nullptr) {
        return out;
    }
    std::string cur;
    for (const char* p = s; *p != '\0'; ++p) {
        if (*p == '\n') {
            out.push_back(cur);
            cur.clear();
        } else {
            cur.push_back(*p);
        }
    }
    out.push_back(cur);
    return out;
}
}  // namespace

LV_Status lv_tsfile_write_file_f64(const char* tsfile_path,
                                   const char* table_name,
                                   const char* column_names_newline_separated,
                                   const int64_t* ts, const double* data,
                                   int32_t nrows, int32_t ncols) {
    if (tsfile_path == nullptr || table_name == nullptr ||
        column_names_newline_separated == nullptr || ts == nullptr ||
        data == nullptr || *tsfile_path == '\0' || *table_name == '\0' ||
        nrows <= 0 || ncols <= 0) {
        return E_INVALID_ARG;
    }

    LV_Handle builder = 0;
    LV_Handle writer = 0;
    try {
        const std::vector<std::string> names =
            split_lines(column_names_newline_separated);
        if (names.size() != static_cast<size_t>(ncols)) {
            return E_INVALID_ARG;
        }
        for (const std::string& name : names) {
            if (name.empty()) {
                return E_INVALID_ARG;
            }
        }

        builder = lv_tsfile_schema_builder_new(table_name);
        if (builder == 0) {
            return RET_OOM;
        }
        for (const std::string& name : names) {
            const LV_Status add_status = lv_tsfile_schema_builder_add_column(
                builder, name.c_str(), LV_TYPE_DOUBLE, LV_CAT_FIELD);
            if (add_status != E_OK) {
                lv_tsfile_schema_builder_free(builder);
                return add_status;
            }
        }

        LV_Status status =
            lv_tsfile_writer_open(tsfile_path, builder, 0, &writer);
        lv_tsfile_schema_builder_free(builder);
        builder = 0;
        if (status != E_OK) {
            return status;
        }

        status = lv_tsfile_write_block_f64(writer, ts, data, nrows, ncols);
        const LV_Status close_status = lv_tsfile_writer_close(writer);
        writer = 0;
        return status != E_OK ? status : close_status;
    } catch (const std::bad_alloc&) {
        if (builder != 0) {
            lv_tsfile_schema_builder_free(builder);
        }
        if (writer != 0) {
            lv_tsfile_writer_close(writer);
        }
        return RET_OOM;
    } catch (...) {
        if (builder != 0) {
            lv_tsfile_schema_builder_free(builder);
        }
        if (writer != 0) {
            lv_tsfile_writer_close(writer);
        }
        return RET_FILE_WRITE_ERR;
    }
}

LV_Status lv_tsfile_write_demo(const char* tsfile_path, int32_t nrows) {
    if (tsfile_path == nullptr || *tsfile_path == '\0' || nrows <= 0 ||
        nrows > INT32_MAX / 10) {
        return E_INVALID_ARG;
    }

    LV_Handle builder = 0;
    LV_Handle writer = 0;
    LV_Handle tablet = 0;
    LV_Status status = E_OK;

    try {
        builder = lv_tsfile_schema_builder_new("demo");
        if (builder == 0) {
            status = RET_OOM;
            goto cleanup;
        }
        status = lv_tsfile_schema_builder_add_column(
            builder, "device", LV_TYPE_STRING, LV_CAT_TAG);
        if (status != E_OK) {
            goto cleanup;
        }
        status = lv_tsfile_schema_builder_add_column(
            builder, "temp", LV_TYPE_DOUBLE, LV_CAT_FIELD);
        if (status != E_OK) {
            goto cleanup;
        }
        status = lv_tsfile_schema_builder_add_column(
            builder, "cnt", LV_TYPE_INT32, LV_CAT_FIELD);
        if (status != E_OK) {
            goto cleanup;
        }
        status = lv_tsfile_writer_open(tsfile_path, builder, 0, &writer);
        if (status != E_OK) {
            goto cleanup;
        }

        tablet = lv_tsfile_tablet_new(static_cast<uint32_t>(nrows));
        if (tablet == 0) {
            status = RET_OOM;
            goto cleanup;
        }
        status = lv_tsfile_tablet_add_column(tablet, "device", LV_TYPE_STRING);
        if (status != E_OK) {
            goto cleanup;
        }
        status = lv_tsfile_tablet_add_column(tablet, "temp", LV_TYPE_DOUBLE);
        if (status != E_OK) {
            goto cleanup;
        }
        status = lv_tsfile_tablet_add_column(tablet, "cnt", LV_TYPE_INT32);
        if (status != E_OK) {
            goto cleanup;
        }
        status = lv_tsfile_tablet_finalize_columns(tablet);
        if (status != E_OK) {
            goto cleanup;
        }

        for (int32_t row = 0; row < nrows; ++row) {
            status = lv_tsfile_tablet_set_timestamp(tablet, row, row + 1);
            if (status != E_OK) {
                goto cleanup;
            }
            status = lv_tsfile_tablet_set_str(tablet, row, 0, "sensorA", 7);
            if (status != E_OK) {
                goto cleanup;
            }
            status = lv_tsfile_tablet_set_f64(tablet, row, 1,
                                              20.0 + 0.5 * std::sin(row));
            if (status != E_OK) {
                goto cleanup;
            }
            status = lv_tsfile_tablet_set_i32(tablet, row, 2, row * 10);
            if (status != E_OK) {
                goto cleanup;
            }
        }
        status = lv_tsfile_writer_write(writer, tablet);
    } catch (const std::bad_alloc&) {
        status = RET_OOM;
    } catch (...) {
        status = RET_FILE_WRITE_ERR;
    }

cleanup:
    if (tablet != 0) {
        lv_tsfile_tablet_free(tablet);
    }
    if (writer != 0) {
        const LV_Status close_status = lv_tsfile_writer_close(writer);
        if (status == E_OK) {
            status = close_status;
        }
    }
    if (builder != 0) {
        lv_tsfile_schema_builder_free(builder);
    }
    return status;
}

static LV_Status query_table(LV_Handle reader, const char* table_name,
                             const char* columns, int64_t start_time,
                             int64_t end_time, int32_t batch_rows,
                             LV_Handle* out_result_set) {
    if (!out_result_set) return E_INVALID_ARG;
    *out_result_set = 0;
    auto* owner = static_cast<ReaderCtx*>(lookup(reader, Kind::kReader));
    if (!owner || !table_name || !*table_name) return E_INVALID_ARG;
    try {
        auto names = split_lines(columns);
        if (names.empty() || names.size() >= INT32_MAX) return E_INVALID_ARG;
        std::vector<char*> pointers;
        for (auto& name : names) {
            if (name.empty()) return E_INVALID_ARG;
            pointers.push_back(&name[0]);
        }
        std::unique_ptr<ResultSetCtx> ctx(new ResultSetCtx());
        ctx->batch_rows = batch_rows;
        ctx->value_column_count = static_cast<int32_t>(names.size());
        ctx->mode =
            batch_rows > 0 ? ResultSetMode::kBatch : ResultSetMode::kRow;
        const auto count = static_cast<uint32_t>(names.size());
        ERRNO err = E_OK;
        if (batch_rows > 0) {
            ctx->rs = tsfile_query_table_batch(
                owner->reader, table_name, pointers.data(), count, start_time,
                end_time, nullptr, batch_rows, &err);
        } else {
            ctx->rs =
                tsfile_query_table(owner->reader, table_name, pointers.data(),
                                   count, start_time, end_time, &err);
        }
        if (err != E_OK || !ctx->rs) return err != E_OK ? err : E_INVALID_ARG;

        // C metadata is one-based. LabVIEW exposes the timestamp as column 0.
        ctx->col_types.reserve(names.size() + 1);
        ResultSetMetaData meta = tsfile_result_set_get_metadata(ctx->rs);
        const int n = tsfile_result_set_metadata_get_column_num(meta);
        if (n != ctx->value_column_count + 1) {
            free_result_set_meta_data(meta);
            return RET_TSBLOCK_DATA_INCONSISTENCY;
        }
        for (int i = 1; i <= n; ++i) {
            ctx->col_types.push_back(
                tsfile_result_set_metadata_get_data_type(meta, i));
        }
        free_result_set_meta_data(meta);
        ctx->owner = owner;
        ++owner->live_results;
        *out_result_set = register_handle(Kind::kResultSet, ctx.get());
        ctx.release();
        return E_OK;
    } catch (const std::bad_alloc&) {
        return RET_OOM;
    } catch (...) {
        return RET_FILE_READ_ERR;
    }
}

LV_Status lv_tsfile_query_table(LV_Handle reader, const char* table_name,
                                const char* columns, int64_t start_time,
                                int64_t end_time, LV_Handle* out_result_set) {
    return query_table(reader, table_name, columns, start_time, end_time, 0,
                       out_result_set);
}

LV_Status lv_tsfile_query_table_batch(LV_Handle reader, const char* table_name,
                                      const char* columns, int64_t start_time,
                                      int64_t end_time, int32_t batch_rows,
                                      LV_Handle* out_result_set) {
    if (batch_rows <= 0) {
        if (out_result_set) *out_result_set = 0;
        return E_INVALID_ARG;
    }
    return query_table(reader, table_name, columns, start_time, end_time,
                       batch_rows, out_result_set);
}

/* ===================== result set ===================== */
int32_t lv_tsfile_rs_next(LV_Handle rs, LV_Status* out_err) {
    auto* ctx = static_cast<ResultSetCtx*>(lookup(rs, Kind::kResultSet));
    if (ctx == nullptr || ctx->mode != ResultSetMode::kRow) {
        if (out_err != nullptr) {
            *out_err = E_INVALID_ARG;
        }
        return 0;
    }
    ERRNO err = E_OK;
    bool has = tsfile_result_set_next(ctx->rs, &err);
    if (out_err != nullptr) {
        *out_err = err;
    }
    return has ? 1 : 0;
}

int32_t lv_tsfile_rs_column_count(LV_Handle rs) {
    auto* ctx = static_cast<ResultSetCtx*>(lookup(rs, Kind::kResultSet));
    if (ctx == nullptr) {
        return -1;
    }
    return static_cast<int32_t>(ctx->col_types.size());
}

uint8_t lv_tsfile_rs_column_type(LV_Handle rs, uint32_t col) {
    auto* ctx = static_cast<ResultSetCtx*>(lookup(rs, Kind::kResultSet));
    if (ctx == nullptr || col >= ctx->col_types.size()) {
        return 255;  // TS_DATATYPE_INVALID
    }
    return static_cast<uint8_t>(ctx->col_types[col]);
}

int32_t lv_tsfile_rs_is_null(LV_Handle rs, uint32_t col) {
    auto* ctx = static_cast<ResultSetCtx*>(lookup(rs, Kind::kResultSet));
    if (ctx == nullptr || ctx->mode != ResultSetMode::kRow ||
        col >= ctx->col_types.size()) {
        return 1;
    }
    return tsfile_result_set_is_null_by_index(ctx->rs, col + 1) ? 1 : 0;
}

int32_t lv_tsfile_rs_get_i32(LV_Handle rs, uint32_t col) {
    auto* ctx = static_cast<ResultSetCtx*>(lookup(rs, Kind::kResultSet));
    if (ctx == nullptr || ctx->mode != ResultSetMode::kRow ||
        col >= ctx->col_types.size()) {
        return 0;
    }
    return tsfile_result_set_get_value_by_index_int32_t(ctx->rs, col + 1);
}

int64_t lv_tsfile_rs_get_i64(LV_Handle rs, uint32_t col) {
    auto* ctx = static_cast<ResultSetCtx*>(lookup(rs, Kind::kResultSet));
    if (ctx == nullptr || ctx->mode != ResultSetMode::kRow ||
        col >= ctx->col_types.size()) {
        return 0;
    }
    return tsfile_result_set_get_value_by_index_int64_t(ctx->rs, col + 1);
}

float lv_tsfile_rs_get_f32(LV_Handle rs, uint32_t col) {
    auto* ctx = static_cast<ResultSetCtx*>(lookup(rs, Kind::kResultSet));
    if (ctx == nullptr || ctx->mode != ResultSetMode::kRow ||
        col >= ctx->col_types.size()) {
        return 0.0f;
    }
    return tsfile_result_set_get_value_by_index_float(ctx->rs, col + 1);
}

double lv_tsfile_rs_get_f64(LV_Handle rs, uint32_t col) {
    auto* ctx = static_cast<ResultSetCtx*>(lookup(rs, Kind::kResultSet));
    if (ctx == nullptr || ctx->mode != ResultSetMode::kRow ||
        col >= ctx->col_types.size()) {
        return 0.0;
    }
    return tsfile_result_set_get_value_by_index_double(ctx->rs, col + 1);
}

int32_t lv_tsfile_rs_get_bool(LV_Handle rs, uint32_t col) {
    auto* ctx = static_cast<ResultSetCtx*>(lookup(rs, Kind::kResultSet));
    if (ctx == nullptr || ctx->mode != ResultSetMode::kRow ||
        col >= ctx->col_types.size()) {
        return 0;
    }
    return tsfile_result_set_get_value_by_index_bool(ctx->rs, col + 1) ? 1 : 0;
}

LV_Status lv_tsfile_rs_get_str(LV_Handle rs, uint32_t col, char* out_buf,
                               int32_t buf_size, int32_t* out_actual_len) {
    auto* ctx = static_cast<ResultSetCtx*>(lookup(rs, Kind::kResultSet));
    if (ctx == nullptr || ctx->mode != ResultSetMode::kRow ||
        col >= ctx->col_types.size()) {
        return E_INVALID_ARG;
    }
    char* val = tsfile_result_set_get_value_by_index_string(ctx->rs, col + 1);
    if (val == nullptr) {
        if (out_actual_len != nullptr) {
            *out_actual_len = 0;
        }
        if (out_buf != nullptr && buf_size > 0) {
            out_buf[0] = '\0';
        }
        return E_OK;
    }
    int32_t full = static_cast<int32_t>(std::strlen(val));
    if (out_actual_len != nullptr) {
        *out_actual_len = full;
    }
    if (out_buf != nullptr && buf_size > 0) {
        int32_t copy = full < (buf_size - 1) ? full : (buf_size - 1);
        std::memcpy(out_buf, val, copy);
        out_buf[copy] = '\0';
    }
    tsfile_free_buffer(val);  // cwrapper transfers ownership of this string
    return E_OK;
}

namespace {

// Release both SDK outputs on every path, including a partial conversion.
struct ReadBatch {
    ArrowArray array{};
    ArrowSchema schema{};

    ~ReadBatch() {
        if (array.release) array.release(&array);
        if (schema.release) schema.release(&schema);
    }
};

template <typename T>
LV_Status read_numeric_block(LV_Handle rs, int64_t* out_ts, T* out_data,
                             uint8_t* out_is_null, int32_t capacity_rows,
                             int32_t ncols, int32_t* out_rows,
                             TSDataType expected_type) {
    if (out_rows == nullptr) {
        return E_INVALID_ARG;
    }
    *out_rows = 0;
    auto* ctx = static_cast<ResultSetCtx*>(lookup(rs, Kind::kResultSet));
    if (ctx == nullptr || ctx->mode != ResultSetMode::kBatch ||
        out_ts == nullptr || out_data == nullptr || capacity_rows <= 0 ||
        ncols <= 0 || capacity_rows < ctx->batch_rows ||
        ncols != ctx->value_column_count) {
        return E_INVALID_ARG;
    }
    const size_t rows = static_cast<size_t>(capacity_rows);
    const size_t cols = static_cast<size_t>(ncols);
    if (rows > std::numeric_limits<size_t>::max() / sizeof(int64_t) ||
        rows > std::numeric_limits<size_t>::max() / cols ||
        rows * cols > std::numeric_limits<size_t>::max() / sizeof(T) ||
        ctx->col_types.size() != cols + 1) {
        return E_INVALID_ARG;
    }
    for (size_t col = 1; col < ctx->col_types.size(); ++col) {
        if (ctx->col_types[col] != expected_type) {
            return RET_TYPE_NOT_MATCH;
        }
    }

    try {
        ReadBatch batch;
        ERRNO err = tsfile_result_set_get_next_tsblock_as_arrow(
            ctx->rs, &batch.array, &batch.schema);
        if (err == RET_NO_MORE_DATA) return E_OK;
        if (err != E_OK) return err;

        const ArrowArray& array = batch.array;
        if (array.length < 0 || array.length > capacity_rows ||
            array.n_children != static_cast<int64_t>(cols + 1) ||
            batch.schema.n_children != array.n_children || !array.children ||
            !batch.schema.children) {
            return RET_TSBLOCK_DATA_INCONSISTENCY;
        }
        const size_t count = static_cast<size_t>(array.length);
        for (size_t i = 0; i <= cols; ++i) {
            const ArrowArray* child = array.children[i];
            const ArrowSchema* field = batch.schema.children[i];
            if (!child || !field || !field->format ||
                child->length < array.length || child->offset < 0 ||
                child->n_buffers < 2 || !child->buffers || !child->buffers[1]) {
                return RET_TSBLOCK_DATA_INCONSISTENCY;
            }
            if (i == 0) {
                if (child->null_count != 0 ||
                    (std::strcmp(field->format, "l") != 0 &&
                     std::strcmp(field->format, "tsn:") != 0)) {
                    return RET_TYPE_NOT_MATCH;
                }
                const auto* times =
                    static_cast<const int64_t*>(child->buffers[1]);
                std::memcpy(out_ts, times + child->offset,
                            count * sizeof(int64_t));
                continue;
            }
            if (std::strcmp(field->format, arrow_format(expected_type)) != 0) {
                return RET_TYPE_NOT_MATCH;
            }
            const auto* valid = static_cast<const uint8_t*>(child->buffers[0]);
            const auto* values = static_cast<const T*>(child->buffers[1]);
            for (size_t row = 0; row < count; ++row) {
                const size_t src = child->offset + row;
                const size_t dst = row * cols + (i - 1);
                const bool missing =
                    valid && !(valid[src / 8] & (1u << (src % 8)));
                out_data[dst] = missing ? T{} : values[src];
                if (out_is_null) out_is_null[dst] = missing;
            }
        }
        *out_rows = static_cast<int32_t>(count);
        return E_OK;
    } catch (const std::bad_alloc&) {
        return RET_OOM;
    } catch (...) {
        return E_INVALID_ARG;
    }
}

}  // namespace

LV_Status lv_tsfile_rs_read_block_i32(LV_Handle rs, int64_t* out_ts,
                                      int32_t* out_data, uint8_t* out_is_null,
                                      int32_t capacity_rows, int32_t ncols,
                                      int32_t* out_rows) {
    return read_numeric_block(rs, out_ts, out_data, out_is_null, capacity_rows,
                              ncols, out_rows, TS_DATATYPE_INT32);
}

LV_Status lv_tsfile_rs_read_block_f32(LV_Handle rs, int64_t* out_ts,
                                      float* out_data, uint8_t* out_is_null,
                                      int32_t capacity_rows, int32_t ncols,
                                      int32_t* out_rows) {
    return read_numeric_block(rs, out_ts, out_data, out_is_null, capacity_rows,
                              ncols, out_rows, TS_DATATYPE_FLOAT);
}

LV_Status lv_tsfile_rs_read_block_f64(LV_Handle rs, int64_t* out_ts,
                                      double* out_data, uint8_t* out_is_null,
                                      int32_t capacity_rows, int32_t ncols,
                                      int32_t* out_rows) {
    return read_numeric_block(rs, out_ts, out_data, out_is_null, capacity_rows,
                              ncols, out_rows, TS_DATATYPE_DOUBLE);
}

void lv_tsfile_rs_free(LV_Handle rs) {
    delete static_cast<ResultSetCtx*>(unregister(rs, Kind::kResultSet));
}

LV_Status lv_tsfile_dump_to_csv(const char* tsfile_path,
                                const char* csv_out_path) {
    if (tsfile_path == nullptr || csv_out_path == nullptr) {
        return E_INVALID_ARG;
    }

    ERRNO err = E_OK;
    TsFileReader reader = tsfile_reader_new(tsfile_path, &err);
    if (reader == nullptr || err != E_OK) {
        return err != E_OK ? err : E_INVALID_ARG;
    }

    // 1) Discover the first table name via the device list.
    DeviceID* devices = nullptr;
    uint32_t ndev = 0;
    err = tsfile_reader_get_all_devices(reader, &devices, &ndev);
    if (err != E_OK || devices == nullptr || ndev == 0) {
        if (devices != nullptr) {
            tsfile_free_device_id_array(devices, ndev);
        }
        tsfile_reader_close(reader);
        return err != E_OK ? err : E_INVALID_ARG;
    }
    std::string table_name =
        devices[0].table_name != nullptr ? devices[0].table_name : "";
    tsfile_free_device_id_array(devices, ndev);
    if (table_name.empty()) {
        tsfile_reader_close(reader);
        return E_INVALID_ARG;
    }

    // 2) Fetch the table schema to learn every column name.
    TableSchema schema =
        tsfile_reader_get_table_schema(reader, table_name.c_str());
    std::vector<std::string> cols;
    for (int i = 0; i < schema.column_num; ++i) {
        if (schema.column_schemas != nullptr &&
            schema.column_schemas[i].column_name != nullptr) {
            cols.emplace_back(schema.column_schemas[i].column_name);
        }
    }
    free_table_schema(schema);
    if (cols.empty()) {
        tsfile_reader_close(reader);
        return E_INVALID_ARG;
    }

    std::vector<char*> col_ptrs(cols.size());
    for (size_t i = 0; i < cols.size(); ++i) {
        col_ptrs[i] = const_cast<char*>(cols[i].c_str());
    }

    // 3) Query the whole time range for those columns.
    ResultSet rs = tsfile_query_table(
        reader, table_name.c_str(), col_ptrs.data(),
        static_cast<uint32_t>(col_ptrs.size()), LLONG_MIN, LLONG_MAX, &err);
    if (rs == nullptr || err != E_OK) {
        tsfile_reader_close(reader);
        return err != E_OK ? err : E_INVALID_ARG;
    }

    // 4) Read result-set metadata (cwrapper indexing is 1-based; column 1 is
    // the timestamp).
    ResultSetMetaData meta = tsfile_result_set_get_metadata(rs);
    int cnum = tsfile_result_set_metadata_get_column_num(meta);
    if (cnum <= 0) {
        free_result_set_meta_data(meta);
        free_tsfile_result_set(&rs);
        tsfile_reader_close(reader);
        return E_INVALID_ARG;
    }
    std::vector<TSDataType> types(static_cast<size_t>(cnum) + 1,
                                  TS_DATATYPE_INVALID);

    FILE* f = std::fopen(csv_out_path, "w");
    if (f == nullptr) {
        free_result_set_meta_data(meta);
        free_tsfile_result_set(&rs);
        tsfile_reader_close(reader);
        return E_INVALID_ARG;
    }

    // Header row + cache column types.
    for (int i = 1; i <= cnum; ++i) {
        char* nm = tsfile_result_set_metadata_get_column_name(meta, i);
        types[i] = tsfile_result_set_metadata_get_data_type(meta, i);
        if (i > 1) {
            std::fputc(',', f);
        }
        if (nm != nullptr) {
            std::fputs(nm, f);
        }
    }
    std::fputc('\n', f);
    free_result_set_meta_data(meta);

    // 5) Stream every row.
    err = E_OK;
    while (tsfile_result_set_next(rs, &err) && err == E_OK) {
        for (int i = 1; i <= cnum; ++i) {
            if (i > 1) {
                std::fputc(',', f);
            }
            if (tsfile_result_set_is_null_by_index(rs, i)) {
                continue;
            }
            switch (types[i]) {
                case TS_DATATYPE_BOOLEAN:
                    std::fprintf(
                        f, "%d",
                        tsfile_result_set_get_value_by_index_bool(rs, i) ? 1
                                                                         : 0);
                    break;
                case TS_DATATYPE_INT32:
                    std::fprintf(
                        f, "%d",
                        tsfile_result_set_get_value_by_index_int32_t(rs, i));
                    break;
                case TS_DATATYPE_INT64:
                case TS_DATATYPE_TIMESTAMP:
                    std::fprintf(
                        f, "%lld",
                        static_cast<long long>(
                            tsfile_result_set_get_value_by_index_int64_t(rs,
                                                                         i)));
                    break;
                case TS_DATATYPE_FLOAT:
                    std::fprintf(
                        f, "%g",
                        static_cast<double>(
                            tsfile_result_set_get_value_by_index_float(rs, i)));
                    break;
                case TS_DATATYPE_DOUBLE:
                    std::fprintf(
                        f, "%g",
                        tsfile_result_set_get_value_by_index_double(rs, i));
                    break;
                case TS_DATATYPE_TEXT:
                case TS_DATATYPE_STRING:
                case TS_DATATYPE_BLOB: {
                    char* sv =
                        tsfile_result_set_get_value_by_index_string(rs, i);
                    if (sv != nullptr) {
                        std::fputs(sv, f);
                        tsfile_free_buffer(sv);
                    }
                    break;
                }
                default:
                    break;
            }
        }
        std::fputc('\n', f);
    }

    std::fclose(f);
    free_tsfile_result_set(&rs);
    tsfile_reader_close(reader);
    return err;
}
