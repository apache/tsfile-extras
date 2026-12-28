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

#include "tree_scan.h"

#include <tsfile/file/cached_random_access_read_file.h>
#include <tsfile/file/local_random_access_read_file.h>
#include <tsfile/reader/device_meta_iterator.h>
#include <tsfile/reader/table_result_set.h>

#include <algorithm>
#include <memory>
#include <utility>

namespace excel {
namespace {
using common::E_OK;
using common::E_TSFILE_CORRUPTED;
using common::SerializationUtil;
using storage::RandomAccessReadFile;

constexpr size_t kMaxRecord = 8 * 1024 * 1024;
constexpr size_t kWindowBudget = 8 * 1024 * 1024;

// A single leaf can contain hundreds of MiB of serialized chunk statistics.
// Keep a cursor per column. If a variable-length entry straddles a buffer
// boundary, retry it from its original offset with a fresh window.
class Window {
 public:
  Window(int64_t begin, int64_t end, size_t size)
      : pos_(begin), end_(end), size_(size) {}

  bool done() const { return pos_ == end_; }
  int64_t position() const { return pos_; }

  template <class Decode>
  int read(RandomAccessReadFile& file, Decode decode) {
    size_t wanted = size_;
    for (;;) {
      if (pos_ >= end_ || pos_ < 0 || end_ > file.file_size())
        return E_TSFILE_CORRUPTED;
      if (used_ == buffer_.size()) {
        buffer_.resize(std::min<int64_t>(wanted, end_ - pos_));
        int32_t count = 0;
        int ret = file.read(pos_, buffer_.data(), buffer_.size(), count);
        if (ret) return ret;
        if (count != static_cast<int32_t>(buffer_.size()))
          return common::E_FILE_READ_ERR;
        used_ = 0;
      }
      common::ByteStream in;
      const size_t available = buffer_.size() - used_;
      in.wrap_from(buffer_.data() + used_, available);
      int ret = decode(in);
      if (!ret) {
        if (!in.read_pos() || in.read_pos() > available)
          return E_TSFILE_CORRUPTED;
        used_ += in.read_pos();
        pos_ += in.read_pos();
        return E_OK;
      }
      if (!common::deserialize_buf_not_enough(ret) ||
          available == static_cast<size_t>(end_ - pos_))
        return ret;
      if (available >= kMaxRecord) return common::E_OVERFLOW;
      wanted = std::clamp(available * 2, size_, kMaxRecord);
      used_ = buffer_.size();
    }
  }

 private:
  int64_t pos_, end_;
  size_t size_, used_ = 0;
  std::vector<char> buffer_;
};

// Read only the header of each TimeseriesIndex. Use the SDK decoders for
// variable-length names and typed statistics and skip the entire chunk list.
int leaf(RandomAccessReadFile& file, int64_t pos, int64_t end,
         std::vector<Series>& columns) {
  while (pos < end) {
    Series col;
    Window header(pos, end, 1024);
    uint32_t bytes = 0;
    int ret = header.read(file, [&](common::ByteStream& in) {
      uint8_t flags;
      int err = SerializationUtil::read_ui8(flags, in);
      if (!err) err = SerializationUtil::read_var_str(col.name, in);
      if (!err) err = SerializationUtil::read_ui8(col.type, in);
      if (!err) err = SerializationUtil::read_var_uint(bytes, in);
      if (err) return err;
      col.statistics = (flags & 0x3f) != 0;
      common::PageArena arena;
      arena.init(512, common::MOD_TSFILE_READER);
      storage::TimeseriesIndex index;
      index.set_data_type(static_cast<common::TSDataType>(col.type));
      return index.deserialize_statistic(in, &arena);
    });
    if (ret) return ret;
    col.begin = header.position();
    if (bytes > end - col.begin) return E_TSFILE_CORRUPTED;
    pos = col.end = col.begin + bytes;
    if (col.name.empty() && (!columns.empty() || col.type != common::VECTOR))
      return E_TSFILE_CORRUPTED;
    columns.push_back(std::move(col));
  }
  return E_OK;
}

using Node = storage::MetaIndexNode;
using NodePtr = std::unique_ptr<Node, decltype(&Node::self_deleter)>;

int measurements(storage::TsFileIOReader& io, Node& node, int64_t upper,
                 std::vector<Series>& columns, unsigned depth = 0) {
  if (depth > 64) return E_TSFILE_CORRUPTED;
  for (size_t i = 0; i < node.children_.size(); ++i) {
    auto begin = node.children_[i]->get_offset();
    auto end = i + 1 == node.children_.size()
                   ? node.end_offset_
                   : node.children_[i + 1]->get_offset();
    if (begin < 0 || begin >= end || end > upper) return E_TSFILE_CORRUPTED;
    int ret;
    if (node.node_type_ == storage::LEAF_MEASUREMENT) {
      ret = leaf(*io.get_read_file(), begin, end, columns);
    } else if (node.node_type_ == storage::INTERNAL_MEASUREMENT) {
      common::PageArena arena;
      arena.init(512, common::MOD_TSFILE_READER);
      Node* child = nullptr;
      if (end - begin > INT32_MAX) return common::E_OVERFLOW;
      ret = io.read_device_meta_index(begin, end, arena, child, true);
      NodePtr owned(child, Node::self_deleter);
      if (!ret) ret = measurements(io, *child, begin, columns, depth + 1);
    } else {
      return common::E_INVALID_NODE_TYPE;
    }
    if (ret) return ret;
  }
  return E_OK;
}

// Use the same lifetime convention as the SDK's series scan iterator.
// destroy() releases the placement-constructed reader's members itself.
struct DestroyChunks {
  void operator()(storage::AlignedChunkReader* reader) const {
    reader->destroy();
    common::mem_free(reader);
  }
};

class AlignedBlocks final : public storage::TsBlockReader {
 public:
  explicit AlignedBlocks(const std::vector<Series>& columns)
      : columns_(columns), metadata_(columns.size()), block_(&tuple_, 1024) {
    const size_t size =
        std::clamp<size_t>(kWindowBudget / columns.size(), 1024, 128 * 1024);
    for (const auto& col : columns)
      windows_.emplace_back(col.begin, col.end, size);
    for (size_t i = 1; i < metadata_.size(); ++i)
      values_.push_back(&metadata_[i]);
    scratch_.init(8192, common::MOD_TSFILE_READER);
    pages_.init(4096, common::MOD_TSFILE_READER);
  }

  int init(const char* path) {
    auto source = std::make_unique<storage::LocalRandomAccessReadFile>();
    int ret = source->open(path);
    if (ret) return ret;
    // Each metadata cursor already buffers its own reads. Only cache the tiny
    // adjacent page and chunk reads, which would otherwise cross into
    // FileReaderSync millions of times. The cache owns the underlying file.
    metadataFile_ = source.get();
    storage::ReadCacheOptions options;
    options.capacity_bytes = 16 * 1024 * 1024;
    options.max_readahead_blocks = 0;
    file_ = storage::make_cached_read_file(std::move(source), options);
    tuple_.push_back(common::ColumnSchema("time", common::INT64));
    for (size_t i = 1; i < columns_.size(); ++i)
      tuple_.push_back(common::ColumnSchema(
          columns_[i].name, static_cast<common::TSDataType>(columns_[i].type)));
    ret = block_.init();
    if (ret) return ret;
    void* buf = common::mem_alloc(sizeof(storage::AlignedChunkReader),
                                  common::MOD_CHUNK_READER);
    if (!buf) return common::E_OOM;
    chunks_.reset(new (buf) storage::AlignedChunkReader);
    return chunks_->init(file_.get(), common::String(), common::VECTOR,
                         nullptr);
  }

  int has_next(bool& available) override {
    available = ready_;
    if (ready_) return E_OK;
    block_.reset();
    pages_.reset();
    while (block_.get_row_count() < block_.get_max_row_count()) {
      if (!loaded_ || !chunks_->has_more_data()) {
        if (windows_[0].done()) {
          for (const auto& w : windows_)
            if (!w.done()) return E_TSFILE_CORRUPTED;
          break;
        }
        int ret = loadChunk();
        if (ret) return ret;
        loaded_ = true;
      }
      const auto before = block_.get_row_count();
      int ret = chunks_->get_next_page(&block_, nullptr, pages_);
      if (ret == common::E_NO_MORE_DATA)
        loaded_ = false;
      else if (ret)
        return ret;
      else if (before == block_.get_row_count() && chunks_->has_more_data())
        return E_TSFILE_CORRUPTED;
    }
    available = ready_ = block_.get_row_count() != 0;
    return E_OK;
  }

  int next(common::TsBlock*& block) override {
    if (!ready_) return common::E_NO_MORE_DATA;
    block = &block_;
    ready_ = false;
    return E_OK;
  }

  void close() override { chunks_.reset(); }

 private:
  int loadChunk() {
    chunks_->reset();
    scratch_.reset();
    for (size_t i = 0; i < columns_.size(); ++i) {
      auto& meta = metadata_[i];
      meta.data_type_ = static_cast<common::TSDataType>(columns_[i].type);
      int ret = windows_[i].read(*metadataFile_, [&](common::ByteStream& in) {
        return meta.deserialize_from(in, columns_[i].statistics, &scratch_);
      });
      if (ret) return ret;
      if (meta.offset_of_chunk_header_ < 0 ||
          meta.offset_of_chunk_header_ >= columns_[0].begin)
        return E_TSFILE_CORRUPTED;
    }
    int ret = chunks_->load_by_aligned_meta_multi(&metadata_[0], values_);
    if (ret) return ret;
    for (size_t i = 0; i < values_.size(); ++i) {
      const auto& header = chunks_->get_value_chunk_header(i);
      if (header.data_type_ != columns_[i + 1].type ||
          header.measurement_name_ != columns_[i + 1].name)
        return E_TSFILE_CORRUPTED;
    }
    return E_OK;
  }

  const std::vector<Series>& columns_;
  std::unique_ptr<RandomAccessReadFile> file_;
  RandomAccessReadFile* metadataFile_ = nullptr;
  std::vector<Window> windows_;
  std::vector<storage::ChunkMeta> metadata_;
  std::vector<storage::ChunkMeta*> values_;
  common::TupleDesc tuple_;
  common::TsBlock block_;
  common::PageArena scratch_, pages_;
  std::unique_ptr<storage::AlignedChunkReader, DestroyChunks> chunks_;
  bool loaded_ = false, ready_ = false;
};

}  // namespace

int indexLargeTree(const char* path, TreeIndex& index) {
  storage::TsFileIOReader io;
  int ret = io.init(path);
  if (ret) return ret;
  const auto size = io.get_read_file()->file_size();
  constexpr int64_t small = 8 * 1024 * 1024;
  if (size <= small) return E_OK;
  storage::TsFileMeta* meta = nullptr;
  ret = io.get_tsfile_meta(meta);
  if (ret) return ret;
  if (meta->meta_offset_ < 0 || meta->meta_offset_ > size)
    return E_TSFILE_CORRUPTED;
  if (size - meta->meta_offset_ <= small) return E_OK;
  for (const auto& root : meta->table_metadata_index_node_map_) {
    storage::DeviceMetaIterator devices(&io, root.second.get(), nullptr);
    for (;;) {
      std::pair<std::shared_ptr<storage::IDeviceID>, Node*> device;
      ret = devices.next(device);
      if (ret == common::E_NO_MORE_DATA) break;
      if (ret) return ret;
      NodePtr node(device.second, Node::self_deleter);
      auto [entry, inserted] =
          index.try_emplace(device.first->get_device_name());
      if (!inserted) return E_TSFILE_CORRUPTED;
      ret = measurements(io, *node, size, entry->second);
      if (ret) return ret;
    }
  }
  return E_OK;
}

int queryAligned(const char* path, const std::vector<Series>& columns,
                 storage::ResultSet*& result) {
  if (columns.size() < 2 || !columns.front().name.empty())
    return common::E_INVALID_ARG;
  auto blocks = std::make_unique<AlignedBlocks>(columns);
  int ret = blocks->init(path);
  if (ret) return ret;
  std::vector<std::string> names;
  std::vector<common::TSDataType> types;
  for (size_t i = 1; i < columns.size(); ++i) {
    names.push_back(columns[i].name);
    types.push_back(static_cast<common::TSDataType>(columns[i].type));
  }
  result = new storage::TableResultSet(std::move(blocks), names, types);
  return E_OK;
}

}  // namespace excel
