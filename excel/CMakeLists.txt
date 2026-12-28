# Licensed to the Apache Software Foundation (ASF) under one
# or more contributor license agreements.  See the NOTICE file
# distributed with this work for additional information
# regarding copyright ownership.  The ASF licenses this file
# to you under the Apache License, Version 2.0 (the
# "License"); you may not use this file except in compliance
# with the License.  You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing,
# software distributed under the License is distributed on an
# "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
# KIND, either express or implied.  See the License for the
# specific language governing permissions and limitations
# under the License.

cmake_minimum_required(VERSION 3.18)
project(TsFileExcel LANGUAGES CXX)

if(NOT EMSCRIPTEN)
  message(FATAL_ERROR "Configure with emcmake and an Emscripten-built static TsFile SDK")
endif()
# Match the SDK's 64-bit pointer layout, then lower to ordinary wasm32
# memory at link time. Native browser Memory64 support is not required.
if(NOT CMAKE_SIZEOF_VOID_P EQUAL 8)
  message(FATAL_ERROR "Configure with -DCMAKE_C_FLAGS=-sMEMORY64=2 (see BUILD.md)")
endif()
find_package(TsFile CONFIG REQUIRED)
get_target_property(sdk_type TsFile::tsfile TYPE)
if(NOT sdk_type STREQUAL "STATIC_LIBRARY")
  message(FATAL_ERROR "The Excel reader requires a static TsFile SDK")
endif()

add_library(tree_scan STATIC native/tree_scan.cpp)
target_compile_features(tree_scan PUBLIC cxx_std_17)
target_compile_options(tree_scan PUBLIC -fexceptions -sMEMORY64=2)
target_link_libraries(tree_scan PUBLIC TsFile::tsfile)
target_link_options(tree_scan INTERFACE
  -fexceptions -sMEMORY64=2 -sDYNAMIC_EXECUTION=0
  -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576
)

add_executable(reader native/reader.cpp)
target_link_libraries(reader PRIVATE tree_scan)
target_link_options(reader PRIVATE
  -lembind -lworkerfs.js
  -sENVIRONMENT=worker -sMODULARIZE=1 -sEXPORT_ES6=1
  -sEXPORTED_RUNTIME_METHODS=FS,WORKERFS
)

# Generate and read synthetic files inside the test's in-memory filesystem.
add_executable(tree_scan_test EXCLUDE_FROM_ALL test/tree_scan_test.cpp native/reader.cpp)
target_link_libraries(tree_scan_test PRIVATE tree_scan)
target_link_options(tree_scan_test PRIVATE -lembind -sENVIRONMENT=node -sEXIT_RUNTIME=1)
set_target_properties(tree_scan_test PROPERTIES SUFFIX ".cjs")
