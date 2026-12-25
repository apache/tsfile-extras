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

#include <tsfile/cwrapper/tsfile_cwrapper.h>

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

namespace {

// Private pipe protocol shared with src/native.js. All supported targets are
// little-endian. Strings use a byte count, so embedded newlines are ordinary
// data. Requests are serialized by the editor's worker.
constexpr uint32_t kMaxFrame = 64 * 1024 * 1024;

template <class T>
T readNumber() {
  T value;
  if (!std::cin.read(reinterpret_cast<char*>(&value), sizeof(value)))
    throw std::runtime_error("Incomplete request");
  return value;
}

std::string readString() {
  const auto size = readNumber<uint32_t>();
  if (size > kMaxFrame) throw std::runtime_error("Request too large");
  std::string value(size, '\0');
  if (!std::cin.read(value.data(), size) ||
      value.find('\0') != std::string::npos)
    throw std::runtime_error("Invalid request string");
  return value;
}

struct Frame {
  std::string data;

  template <class T>
  void put(T value) {
    data.append(reinterpret_cast<const char*>(&value), sizeof(value));
  }

  void bytes(const void* ptr, size_t length) {
    if (length > kMaxFrame) throw std::runtime_error("Value exceeds 64 MiB");
    put<uint32_t>(length);
    if (length) data.append(static_cast<const char*>(ptr), length);
  }

  void text(const std::string& value) { bytes(value.data(), value.size()); }

  void send() {
    if (data.size() > kMaxFrame)
      throw std::runtime_error("Frame exceeds 64 MiB");
    const uint32_t length = static_cast<uint32_t>(data.size());
    std::cout.write(reinterpret_cast<const char*>(&length), sizeof(length));
    std::cout.write(data.data(), length);
    if (!std::cout) throw std::runtime_error("Output closed");
    data.clear();
  }
};

void check(ERRNO err, const char* operation) {
  if (err)
    throw std::runtime_error(std::string(operation) + " failed (" +
                             std::to_string(err) + ")");
}

struct Catalog {
  TableSchema* tables = nullptr;
  DeviceSchema* devices = nullptr;
  DeviceID* ids = nullptr;
  uint32_t id_count = 0;
  uint32_t count = 0;

  ~Catalog() {
    if (tables) tsfile_free_table_schema_array(tables, count);
    if (devices) tsfile_free_device_schema_array(devices, count);
    if (ids) tsfile_free_device_id_array(ids, id_count);
  }

  // The first rows of an aligned table can all belong to one device.
  // Enumerate the device index without reading data pages or statistics.
  void tableDevices(TsFileReader reader, Frame& out) {
    check(tsfile_reader_get_all_devices(reader, &ids, &id_count),
          "Table devices");
    std::unordered_map<std::string, std::vector<const DeviceID*>> by_table;
    for (uint32_t i = 0; i < id_count; ++i)
      by_table[ids[i].table_name].push_back(&ids[i]);

    // Always send exact counts. Keep large lists out of the initial webview
    // message and let the user request them through the statistics view.
    // Reserve the count and inclusion flag for every table in this frame.
    const size_t required = out.data.size() + count * (sizeof(uint32_t) + 1);
    if (required > kMaxFrame) throw std::runtime_error("Frame exceeds 64 MiB");
    size_t budget = std::min<size_t>(4 * 1024 * 1024, kMaxFrame - required);
    for (uint32_t i = 0; i < count; ++i) {
      const auto& t = tables[i];
      const auto& list = by_table[t.table_name];
      out.put<uint32_t>(list.size());
      uint32_t tags = 0;
      for (int j = 0; j < t.column_num; ++j)
        if (t.column_schemas[j].column_category == TAG) ++tags;
      Frame keys;
      bool include =
          tags && list.size() <= 5000 && list.size() * tags <= budget;
      for (const auto* id : list) {
        if (!include) break;
        // Segment zero holds the table name. Trailing null TAGs may be absent.
        for (uint32_t j = 1; j <= tags; ++j) {
          const char* value = j < id->segment_count ? id->segments[j] : nullptr;
          const size_t length = value ? std::strlen(value) : 0;
          const size_t bytes = 1 + (value ? sizeof(uint32_t) + length : 0);
          if (bytes > budget - keys.data.size()) {
            include = false;
            break;
          }
          keys.put<uint8_t>(value ? TS_DATATYPE_STRING : TS_DATATYPE_NULL_TYPE);
          if (value) keys.bytes(value, length);
        }
      }
      out.put<uint8_t>(include);
      if (include) {
        out.data += keys.data;
        budget -= keys.data.size();
      }
    }
  }

  bool send(TsFileReader reader) {
    check(tsfile_reader_get_all_table_schemas_checked(reader, &tables, &count),
          "Table schema");
    const bool table = count != 0;
    if (!table)
      check(tsfile_reader_get_all_timeseries_schemas_checked(reader, &devices,
                                                             &count),
            "Tree schema");
    Frame out;
    out.put<uint8_t>(table);
    out.put(count);
    for (uint32_t i = 0; i < count; ++i) {
      if (table) {
        const auto& t = tables[i];
        out.text(t.table_name);
        out.put<uint32_t>(t.column_num);
        for (int j = 0; j < t.column_num; ++j) {
          const auto& c = t.column_schemas[j];
          out.text(c.column_name);
          out.put<uint8_t>(c.data_type);
          out.put<uint8_t>(c.column_category);
        }
      } else {
        const auto& d = devices[i];
        out.text(d.device_name);
        out.put<uint32_t>(d.timeseries_num);
        for (int j = 0; j < d.timeseries_num; ++j) {
          const auto& c = d.timeseries_schema[j];
          out.text(c.timeseries_name);
          out.put<uint8_t>(c.data_type);
          out.put<uint8_t>(FIELD);
          out.put<uint8_t>(c.encoding);
          out.put<uint8_t>(c.compression);
        }
      }
    }
    if (table) tableDevices(reader, out);
    out.send();
    std::cout.flush();
    return table;
  }
};

using Filter = std::unique_ptr<void, decltype(&tsfile_tag_filter_free)>;

Filter readFilters(TsFileReader reader, const std::string& table) {
  const bool any = readNumber<uint8_t>() != 0;
  const auto count = readNumber<uint32_t>();
  if (count > TSFILE_MAX_EXPRESSION_DEPTH)
    throw std::runtime_error("Too many TAG filters");
  Filter filter(nullptr, tsfile_tag_filter_free);
  for (uint32_t i = 0; i < count; ++i) {
    const auto name = readString();
    const auto op = readString();
    const auto value = readString();
    TagFilterOp kind;
    if (op == "eq")
      kind = TAG_FILTER_EQ;
    else if (op == "neq")
      kind = TAG_FILTER_NEQ;
    else if (op == "is-null")
      kind = TAG_FILTER_IS_NULL;
    else if (op == "not-null")
      kind = TAG_FILTER_IS_NOT_NULL;
    else
      throw std::runtime_error("Unknown TAG operation");
    TagFilterHandle handle = nullptr;
    check(tsfile_tag_filter_create_checked(reader, table.c_str(), name.c_str(),
                                           value.c_str(), kind, &handle),
          "TAG");
    Filter next(handle, tsfile_tag_filter_free);
    if (!filter) {
      filter = std::move(next);
      continue;
    }
    auto joined = any ? tsfile_tag_filter_or(filter.get(), next.get())
                      : tsfile_tag_filter_and(filter.get(), next.get());
    if (!joined) throw std::runtime_error("Cannot combine TAG filters");
    // Both inputs become owned by the expression only on success.
    filter.release();
    next.release();
    filter.reset(joined);
  }
  return filter;
}

struct Results {
  ResultSet rows = nullptr;
  ResultSetMetaData meta{};
  ~Results() {
    if (meta.column_names) free_result_set_meta_data(meta);
    if (rows) free_tsfile_result_set(&rows);
  }

  void cell(Frame& out, uint32_t col) {
    if (tsfile_result_set_is_null_by_index(rows, col)) {
      out.put<uint8_t>(TS_DATATYPE_NULL_TYPE);
      return;
    }
    const auto type = meta.data_types[col - 1];
    out.put<uint8_t>(type);
    switch (type) {
      case TS_DATATYPE_BOOLEAN:
        out.put<uint8_t>(tsfile_result_set_get_value_by_index_bool(rows, col));
        break;
      case TS_DATATYPE_DATE:
      case TS_DATATYPE_INT32:
        out.put<int32_t>(
            tsfile_result_set_get_value_by_index_int32_t(rows, col));
        break;
      case TS_DATATYPE_TIMESTAMP:
      case TS_DATATYPE_INT64:
        out.put<int64_t>(
            tsfile_result_set_get_value_by_index_int64_t(rows, col));
        break;
      case TS_DATATYPE_FLOAT:
        out.put<float>(tsfile_result_set_get_value_by_index_float(rows, col));
        break;
      case TS_DATATYPE_DOUBLE:
        out.put<double>(tsfile_result_set_get_value_by_index_double(rows, col));
        break;
      case TS_DATATYPE_STRING:
      case TS_DATATYPE_TEXT:
      case TS_DATATYPE_BLOB: {
        uint8_t* bytes = nullptr;
        uint32_t size = 0;
        check(tsfile_result_set_get_value_by_index_binary(rows, col, &bytes,
                                                          &size),
              "Read bytes");
        std::unique_ptr<void, decltype(&tsfile_free_buffer)> guard(
            bytes, tsfile_free_buffer);
        out.bytes(bytes, size);
        break;
      }
      default:
        throw std::runtime_error("Unsupported result type");
    }
  }

  void stream(int limit) {
    meta = tsfile_result_set_get_metadata(rows);
    if (meta.column_num <= 0)
      throw std::runtime_error("Missing result columns");
    Frame out;
    out.put<uint32_t>(meta.column_num);
    for (int i = 0; i < meta.column_num; ++i) out.text(meta.column_names[i]);
    out.send();
    ERRNO err = 0;
    while (limit != 0 && tsfile_result_set_next(rows, &err)) {
      for (int i = 1; i <= meta.column_num; ++i) cell(out, i);
      if (out.data.size() >= 65536) out.send();
      if (limit > 0) --limit;
    }
    check(err, "Read rows");
    if (!out.data.empty()) out.send();
    out.send();  // A zero-length frame commits this query.
    std::cout.flush();
  }
};

void query(TsFileReader reader, bool table) {
  const auto name = readString();
  const auto start = readNumber<int64_t>();
  const auto end = readNumber<int64_t>();
  const auto limit = readNumber<int32_t>();
  const auto count = readNumber<uint32_t>();
  if (!count || count > 1998) throw std::runtime_error("Invalid projection");
  std::vector<std::string> columns(count);
  std::vector<char*> names;
  for (auto& column : columns) {
    column = readString();
    if (!table) column = name + "." + column;
    names.push_back(column.data());
  }
  Filter filter = readFilters(reader, name);
  Results result;
  ERRNO err = 0;
  if (table)
    result.rows =
        tsfile_reader_query_table(reader, name.c_str(), names.data(), count,
                                  start, end, 0, limit, filter.get(), 0, &err);
  else
    result.rows =
        tsfile_reader_query_tree(reader, names.data(), count, start, end, &err);
  check(err, "Query");
  if (!result.rows) throw std::runtime_error("Missing result set");
  result.stream(limit);
}

}  // namespace

int main() {
#ifdef _WIN32
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
#endif
  std::ios::sync_with_stdio(false);
  std::cin.tie(nullptr);
  try {
    const auto file = readString();
    ERRNO err = 0;
    std::unique_ptr<void, decltype(&tsfile_reader_close)> reader(
        tsfile_reader_new(file.c_str(), &err), tsfile_reader_close);
    check(err, "Open TsFile");
    if (!reader) throw std::runtime_error("Cannot open file");
    const bool table = Catalog().send(reader.get());
    while (std::cin.peek() != EOF) query(reader.get(), table);
    return 0;
  } catch (const std::exception& ex) {
    std::cerr << "TsFile error: " << ex.what() << '\n';
    return 1;
  }
}
