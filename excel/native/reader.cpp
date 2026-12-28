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

#include <emscripten/bind.h>
#include <tsfile/cwrapper/errno_define_c.h>
#include <tsfile/cwrapper/tsfile_cwrapper.h>
#include <tsfile/reader/tsfile_reader.h>

#include <cstdint>
#include <memory>
#include <new>
#include <stdexcept>
#include <string>
#include <vector>

#include "tree_scan.h"

namespace {
using emscripten::val;
constexpr char kPath[] = "/input/data.tsfile";

void fail(const std::string& message) {
  val::global("Error").new_(message).throw_();
}

void check(ERRNO code, const char* operation) {
  if (code == RET_OOM) fail("memory");
  if (code) fail(std::string(operation) + " (" + std::to_string(code) + ")");
}

// The C API reparses full paths, so root.d / a.b would query root.d.a / b.
// Pass the two components to the SDK separately, even for a single series.
int queryDevice(TsFileReader reader, std::string device,
                std::vector<std::string>& columns,
                storage::ResultSet*& result) {
  try {
    auto query = std::make_unique<storage::QueryExpression>();
    for (auto& column : columns) {
      storage::Path path(device, column);
      if (path.device_id_->get_device_name() != device) return RET_INVALID_PATH;
      query->add_select_series(path);
    }
    // TsFileReader takes ownership of the expression, including on failure.
    auto* source = static_cast<storage::TsFileReader*>(reader);
    return source->query(query.release(), result);
  } catch (const std::bad_alloc&) {
    return RET_OOM;
  } catch (const std::runtime_error&) {
    return RET_INVALID_PATH;
  }
}

struct Catalog {
  TableSchema* tables = nullptr;
  DeviceSchema* devices = nullptr;
  uint32_t count = 0;

  ~Catalog() {
    if (tables) tsfile_free_table_schema_array(tables, count);
    if (devices) tsfile_free_device_schema_array(devices, count);
  }
};

// One reader per dedicated worker, with at most one open cursor. The worker
// mounts the selected File read-only under a constant path using WORKERFS.
class Reader {
 public:
  ~Reader() {
    closeQuery();
    if (reader_) tsfile_reader_close(reader_);
  }

  val open() {
    ERRNO error = 0;
    check(tsfile_set_file_read_backend(TSFILE_READ_BACKEND_PREAD), "pread");
    reader_ = tsfile_reader_new(kPath, &error);
    check(error, "Open TsFile");
    if (!reader_) fail("Missing reader");

    Catalog catalog;
    check(tsfile_reader_get_all_table_schemas_checked(reader_, &catalog.tables,
                                                      &catalog.count),
          "Table schema");
    table_ = catalog.count > 0;
    if (!table_) check(excel::indexLargeTree(kPath, index_), "Tree index");
    if (!table_ && index_.empty()) {
      check(tsfile_reader_get_all_timeseries_schemas_checked(
                reader_, &catalog.devices, &catalog.count),
            "Tree schema");
    }

    val result = val::object();
    val objects = val::array();
    for (const auto& [name, columns] : index_) {
      val object = val::object();
      object.set("name", name);
      val names = val::array();
      for (const auto& column : columns) {
        if (!column.name.empty()) names.call<void>("push", column.name);
      }
      object.set("columns", names);
      objects.call<void>("push", object);
    }
    for (uint32_t i = 0; i < catalog.count; ++i) {
      val object = val::object();
      val names = val::array();
      if (table_) {
        const auto& table = catalog.tables[i];
        object.set("name", std::string(table.table_name));
        for (int j = 0; j < table.column_num; ++j) {
          const auto& column = table.column_schemas[j];
          if (column.column_category == TAG || column.column_category == FIELD)
            names.call<void>("push", std::string(column.column_name));
        }
      } else {
        const auto& device = catalog.devices[i];
        object.set("name", std::string(device.device_name));
        for (int j = 0; j < device.timeseries_num; ++j) {
          names.set(j,
                    std::string(device.timeseries_schema[j].timeseries_name));
        }
      }
      object.set("columns", names);
      objects.set(i, object);
    }
    result.set("model", table_ ? std::string("table") : std::string("tree"));
    result.set("objects", objects);
    return result;
  }

  val query(const std::string& name, const val& columns) {
    closeQuery();
    auto names = emscripten::vecFromJSArray<std::string>(columns);
    const auto device = index_.find(name);
    const bool aligned = device != index_.end() && !device->second.empty() &&
                         device->second.front().name.empty();
    ERRNO error = 0;
    if (table_) {
      std::vector<char*> fields;
      for (auto& column : names) fields.push_back(column.data());
      rows_ = tsfile_reader_query_table(reader_, name.c_str(), fields.data(),
                                        fields.size(), INT64_MIN, INT64_MAX, 0,
                                        -1, nullptr, 0, &error);
    } else {
      storage::ResultSet* result = nullptr;
      error = aligned ? excel::queryAligned(kPath, device->second, result)
                      : queryDevice(reader_, name, names, result);
      rows_ = result;
    }
    check(error, "Query");
    if (!rows_) fail("Missing result set");
    meta_ = tsfile_result_set_get_metadata(rows_);
    if (meta_.column_num != static_cast<int>(names.size() + 1))
      fail("Unexpected column count");

    // Column 1 is the time axis. Let the caller match the rest by name,
    // since the SDK can return a different projection order.
    const std::string prefix = !table_ && !aligned ? name + "." : "";
    val actual = val::array();
    for (int i = 1; i < meta_.column_num; ++i) {
      std::string column(meta_.column_names[i]);
      if (!prefix.empty()) {
        if (column.rfind(prefix, 0) != 0) fail("schema");
        column.erase(0, prefix.size());
      }
      actual.set(i - 1, column);
    }
    return actual;
  }

  val read(int limit) {
    val batch = val::array();
    size_t bytes = 0;
    ERRNO error = 0;
    for (int i = 0; rows_ && i < limit && bytes < 256 * 1024; ++i) {
      if (!tsfile_result_set_next(rows_, &error)) {
        check(error, "Read rows");
        closeQuery();
        break;
      }
      val row = val::array();
      for (int j = 0; j < meta_.column_num; ++j) row.set(j, cell(j + 1, bytes));
      batch.set(i, row);
    }
    return batch;
  }

 private:
  void closeQuery() {
    if (meta_.column_names) free_result_set_meta_data(meta_);
    meta_ = {};
    if (rows_) free_tsfile_result_set(&rows_);
    rows_ = nullptr;
  }

  val cell(int index, size_t& bytes) {
    if (tsfile_result_set_is_null_by_index(rows_, index)) return val::null();
    const auto type = meta_.data_types[index - 1];
    switch (type) {
      case TS_DATATYPE_BOOLEAN:
        return val(tsfile_result_set_get_value_by_index_bool(rows_, index));
      case TS_DATATYPE_INT32:
        return val(tsfile_result_set_get_value_by_index_int32_t(rows_, index));
      case TS_DATATYPE_DATE: {
        auto date = std::to_string(
            tsfile_result_set_get_value_by_index_int32_t(rows_, index));
        if (date.size() < 8) date.insert(0, 8 - date.size(), '0');
        return val(date.insert(4, "-").insert(7, "-"));
      }
      case TS_DATATYPE_TIMESTAMP:
      case TS_DATATYPE_INT64: {
        const auto n =
            tsfile_result_set_get_value_by_index_int64_t(rows_, index);
        // Never round timestamps or >15-digit integers through Excel doubles.
        if (index == 1 || type == TS_DATATYPE_TIMESTAMP ||
            n > 999999999999999LL || n < -999999999999999LL)
          return val(std::to_string(n));
        return val(static_cast<double>(n));
      }
      case TS_DATATYPE_FLOAT:
        return val(tsfile_result_set_get_value_by_index_float(rows_, index));
      case TS_DATATYPE_DOUBLE:
        return val(tsfile_result_set_get_value_by_index_double(rows_, index));
      case TS_DATATYPE_STRING:
      case TS_DATATYPE_TEXT:
      case TS_DATATYPE_BLOB: {
        uint8_t* data = nullptr;
        uint32_t size = 0;
        check(tsfile_result_set_get_value_by_index_binary(rows_, index, &data,
                                                          &size),
              "Read bytes");
        std::unique_ptr<void, decltype(&tsfile_free_buffer)> guard(
            data, tsfile_free_buffer);
        bytes += size;
        if (type != TS_DATATYPE_BLOB)
          return val(size ? std::string(reinterpret_cast<char*>(data), size)
                          : std::string());
        const char* digits = "0123456789abcdef";
        std::string hex("0x");
        for (uint32_t i = 0; i < size; ++i) {
          hex += digits[data[i] >> 4];
          hex += digits[data[i] & 15];
        }
        return val(hex);
      }
      default:
        fail("Unsupported TsFile data type");
        return val::null();
    }
  }

  bool table_ = false;
  excel::TreeIndex index_;
  TsFileReader reader_ = nullptr;
  ResultSet rows_ = nullptr;
  ResultSetMetaData meta_{};
};

EMSCRIPTEN_BINDINGS(tsfile) {
  emscripten::class_<Reader>("Reader")
      .constructor<>()
      .function("open", &Reader::open)
      .function("query", &Reader::query)
      .function("read", &Reader::read);
}
}  // namespace
