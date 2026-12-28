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

#include "../native/tree_scan.h"

#include <emscripten/emscripten.h>
#include <sys/stat.h>
#include <tsfile/reader/result_set.h>
#include <tsfile/writer/tsfile_writer.h>

#include <cstdio>
#include <cstdlib>
#include <memory>
#include <string>
#include <vector>

namespace {
constexpr char path[] = "fragmented.tsfile";
constexpr char device[] = "root.test.aligned";
constexpr int sensors = 32;
constexpr int rows = 5300;
const std::string label(1500, 'x');

void require(bool ok, const char* message) {
  if (!ok) {
    std::fprintf(stderr, "Failed: %s\n", message);
    std::exit(1);
  }
}

void verifyDottedMeasurements() {
  require(!mkdir("/input", 0755), "create reader mount point");
  storage::TsFileWriter writer;
  require(!writer.open("/input/data.tsfile"), "open tree writer");
  writer.set_generate_table_schema(false);
  auto put = [&](const std::string& name, const std::string& key,
                 int64_t value) {
    storage::MeasurementSchema schema(key, common::INT64, common::PLAIN,
                                      common::UNCOMPRESSED);
    require(!writer.register_timeseries(name, schema), "register series");
    storage::TsRecord row(7, name);
    require(!row.add_point(key, value), "add point");
    require(!writer.write_record(row), "write point");
  };
  put("root.d", "a.b", 11);
  put("root.d.a", "b", 22);
  require(!writer.close(), "close tree writer");

  // Both series spell root.d.a.b. Exercise the same bindings as the worker.
  EM_ASM({
    const assert = require('node:assert/strict');
    const reader = new Module.Reader();
    const results = new Map();
    for (const { name, columns } of reader.open().objects) {
      results.set(name, [reader.query(name, columns), reader.read(2)]);
    }
    reader.delete();
    assert.deepEqual(results.get('root.d'), [['a.b'], [['7', 11]]]);
    assert.deepEqual(results.get('root.d.a'), [['b'], [['7', 22]]]);
  });
}

void generate() {
  storage::TsFileWriter writer;
  require(!writer.open(path), "open writer");
  writer.set_generate_table_schema(false);
  std::vector<storage::MeasurementSchema*> columns;
  for (int i = 0; i < sensors; ++i)
    columns.push_back(
        new storage::MeasurementSchema("s" + std::to_string(i), common::INT64,
                                       common::PLAIN, common::UNCOMPRESSED));
  // The string statistics are longer than the initial series header window.
  columns.push_back(new storage::MeasurementSchema(
      "tag", common::STRING, common::PLAIN, common::UNCOMPRESSED));
  require(!writer.register_aligned_timeseries(device, columns),
          "register device");
  // Start with a page spanning two output blocks. Then flush each row to
  // produce sparse one-point chunks and indexes crossing many read windows.
  for (int i = 0; i < rows; ++i) {
    storage::TsRecord row(i, device);
    require(!row.add_point("s0", int64_t(i)), "time series");
    if (i % 3 == 0)
      require(!row.add_point("s1", int64_t(i + 7)), "sparse series");
    if (i % 31 == 0)
      require(!row.add_point("tag", common::String(label)), "string series");
    require(!writer.write_record_aligned(row), "write row");
    if (i >= 1199) require(!writer.flush(), "flush chunk");
  }
  require(!writer.close(), "close writer");
}

void verify() {
  excel::TreeIndex index;
  require(!excel::indexLargeTree(path, index), "read index");
  require(index.size() == 1 && index.count(device), "large index path");
  auto& columns = index.at(device);
  require(columns.size() == sensors + 2 && columns[0].name.empty(),
          "shared clock");
  storage::ResultSet* result = nullptr;
  require(!excel::queryAligned(path, columns, result), "start aligned scan");
  std::unique_ptr<storage::ResultSet> cursor(result);
  int i = 0;
  bool more = false;
  for (;;) {
    require(!cursor->next(more), "read next row");
    if (!more) break;
    require(cursor->get_int64_at(1) == i && cursor->get_int64_at(2) == i,
            "row order");
    require(cursor->is_null(3) == (i % 3 != 0), "sparse nulls");
    if (i % 3 == 0) require(cursor->get_int64_at(3) == i + 7, "sparse values");
    require(cursor->is_null(4), "empty chunk");
    require(cursor->is_null(sensors + 2) == (i % 31 != 0), "string nulls");
    if (i % 31 == 0)
      require(
          cursor->get_value<common::String*>(sensors + 2)->to_std_string() ==
              label,
          "string payload");
    ++i;
  }
  require(i == rows, "all rows read");
  cursor.reset();

  // A short value index must be a read failure, never a successful EOF.
  columns.back().end = columns.back().begin;
  require(!excel::queryAligned(path, columns, result), "start damaged scan");
  cursor.reset(result);
  require(cursor->next(more) == common::E_TSFILE_CORRUPTED,
          "mismatched chunks");
}

}  // namespace

int main() {
  require(!storage::libtsfile_init(), "initialize SDK");
  verifyDottedMeasurements();
  std::puts("Passed dotted tree measurements");
  require(!storage::set_max_degree_of_index_node(4), "multi-level index");
  generate();
  verify();
  storage::libtsfile_destroy();
  std::puts("Passed large aligned tree scan");
}
