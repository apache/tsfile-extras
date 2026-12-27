#[[
Licensed to the Apache Software Foundation (ASF) under one
or more contributor license agreements.  See the NOTICE file
distributed with this work for additional information
regarding copyright ownership.  The ASF licenses this file
to you under the Apache License, Version 2.0 (the
"License"); you may not use this file except in compliance
with the License.  You may obtain a copy of the License at

    https://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing,
software distributed under the License is distributed on an
"AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
KIND, either express or implied.  See the License for the
specific language governing permissions and limitations
under the License.
]]

cmake_minimum_required(VERSION 3.16)
project(tsfile_labview LANGUAGES C CXX)

include(GNUInstallDirs)
include(CTest)
find_package(TsFile CONFIG REQUIRED)
if(TsFile_VERSION VERSION_LESS 2.5.1)
    message(FATAL_ERROR "LabVIEW requires the TsFile 2.5.1 or newer C SDK")
endif()
find_package(Threads REQUIRED)

add_library(tsfile_labview SHARED tsfile_labview.cc async_close.cc)
target_compile_features(tsfile_labview PRIVATE cxx_std_11)
target_compile_definitions(tsfile_labview PRIVATE TSFILE_LABVIEW_EXPORTS)
target_link_libraries(tsfile_labview PRIVATE TsFile::tsfile Threads::Threads)
set_target_properties(tsfile_labview PROPERTIES
    CXX_VISIBILITY_PRESET hidden VISIBILITY_INLINES_HIDDEN YES)
if(WIN32)
    set_target_properties(tsfile_labview PROPERTIES PREFIX "")
elseif(APPLE)
    set_target_properties(tsfile_labview PROPERTIES INSTALL_RPATH "@loader_path")
else()
    set_target_properties(tsfile_labview PROPERTIES INSTALL_RPATH "$ORIGIN")
endif()

install(TARGETS tsfile_labview
    LIBRARY DESTINATION ${CMAKE_INSTALL_LIBDIR}
    ARCHIVE DESTINATION ${CMAKE_INSTALL_LIBDIR}
    RUNTIME DESTINATION ${CMAKE_INSTALL_BINDIR})
install(FILES tsfile_labview.h DESTINATION ${CMAKE_INSTALL_INCLUDEDIR})

if(BUILD_TESTING)
    foreach(name smoke read_only dump block block_read async_close config)
        add_executable(test_${name} test_${name}.c)
        target_compile_features(test_${name} PRIVATE c_std_99)
        target_link_libraries(test_${name} PRIVATE tsfile_labview)
        if(UNIX)
            target_link_libraries(test_${name} PRIVATE m)
        endif()
        add_test(NAME labview_${name} COMMAND test_${name})
    endforeach()
    target_link_libraries(test_config PRIVATE TsFile::tsfile)

    add_executable(test_coordinator test_async_close.cc async_close.cc)
    target_compile_features(test_coordinator PRIVATE cxx_std_11)
    target_link_libraries(test_coordinator PRIVATE TsFile::tsfile Threads::Threads)
    add_test(NAME labview_coordinator COMMAND test_coordinator)
    set_tests_properties(labview_coordinator labview_async_close PROPERTIES TIMEOUT 60)
endif()

option(BUILD_CODEC_BENCHMARK "Compare LabVIEW and SDK writes in one process" OFF)
if(BUILD_CODEC_BENCHMARK)
    get_target_property(sdk_type TsFile::tsfile TYPE)
    if(NOT sdk_type STREQUAL "SHARED_LIBRARY")
        message(FATAL_ERROR "The codec benchmark needs a shared SDK for common settings")
    endif()
    add_executable(benchmark_codec_matrix benchmark_codec_matrix.c)
    target_compile_features(benchmark_codec_matrix PRIVATE c_std_99)
    target_link_libraries(benchmark_codec_matrix PRIVATE tsfile_labview TsFile::tsfile)
    if(UNIX)
        target_link_libraries(benchmark_codec_matrix PRIVATE m)
    endif()
endif()
