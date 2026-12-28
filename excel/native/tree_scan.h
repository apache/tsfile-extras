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

#pragma once

#include <cstdint>
#include <map>
#include <string>
#include <vector>

namespace storage {
class ResultSet;
}

namespace excel {

// Byte range of one series' chunk list in the original, read-only file.
struct Series {
  std::string name;
  uint8_t type = 0;
  bool statistics = false;
  int64_t begin = 0;
  int64_t end = 0;
};

using TreeIndex = std::map<std::string, std::vector<Series>>;

// Leave the index empty for small footers handled by the standard C API.
int indexLargeTree(const char* path, TreeIndex& index);
int queryAligned(const char* path, const std::vector<Series>& series,
                 storage::ResultSet*& result);

}  // namespace excel
