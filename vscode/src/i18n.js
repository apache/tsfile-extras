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

'use strict';

// The extension host and each reader worker use the same VS Code display language.
// Keep native and OS diagnostics intact when adding a localized explanation.
const { workerData } = require('node:worker_threads');

const messages = {
  exportFormat: ['Unsupported export format.', '不支持的导出格式'],
  localFile: ['Choose a local .{0} file.', '请选择本地 .{0} 文件'],
  imageSize: ['The image is too large.', '图像过大'],
  imageFormat: ['Invalid image format.', '图像格式错误'],
  workerExit: ['The reader worker exited ({0}).', '读取进程退出 ({0})'],
  saveView: ['Save current filters and chart settings', '保存当前筛选与图表设置'],
  viewName: [
    'Enter a new name. This view is saved only in this workspace.',
    '请输入新名称。视图仅保存在本工作区。',
  ],
  nameLength: ['Enter 1–80 characters.', '请输入 1–80 个字符'],
  nameExists: ['A view with this name already exists.', '此名称已存在'],
  deleteView: ['Select a saved view to delete', '选择要删除的本地视图'],
  localOnly: ['TsFile Viewer only supports local files.', 'TsFile 查看器仅支持本地文件'],
  regularFile: ['Select a regular TsFile file.', '请选择普通 TsFile 文件'],
  operation: ['Unknown operation.', '未知操作'],
  integer: ['Enter an integer timestamp or value.', '请输入整数时间或数值'],
  int64: ['Value outside the INT64 range.', '超出 INT64 范围'],
  selection: ['Select a valid table or device.', '请选择有效的表或设备'],
  timeRange: ['Start time cannot be later than end time.', '开始时间不能晚于结束时间'],
  tag: ['Invalid TAG filter.', '无效的 TAG 条件'],
  noMeasurements: ['The selection has no readable measurements.', '选中的对象没有可读取的测点'],
  tooManyColumns: [
    'Select fewer measurements in the sidebar. The limit is 1,998 columns including time and device.',
    '列数过多，请在左侧选择部分测点（至多 1,998 列，含时间与设备）',
  ],
  bounds: ['Minimum cannot exceed maximum.', '最小值不能超过最大值'],
  numericRange: ['Enter a valid numeric range.', '请输入有效的数值范围'],
  numericColumn: ['Select a numeric column to filter by value.', '数值过滤需要选择数值列'],
  header: ['Incomplete TsFile header.', 'TsFile 文件头不完整'],
  aggregation: ['Unknown aggregation.', '未知聚合方式'],
  window: ['The aggregation window must be a positive integer.', '聚合窗口必须是正整数'],
  invalidName: ['Invalid TsFile name or filter.', 'TsFile 名称或筛选条件无效'],
  requestSize: ['Request too large.', '请求过大'],
  truncated: ['Truncated TsFile value.', 'TsFile 数据不完整'],
  dataType: ['Unsupported TsFile data type {0}.', '不支持的 TsFile 数据类型 {0}'],
  column: ['Unsupported column {0}.', '不支持的列 {0}'],
  noObjects: ['No readable tables or devices in this file.', '文件中没有可读的表或设备'],
  frameSize: ['Invalid TsFile frame size.', 'TsFile 数据帧大小无效'],
  backend: ['TsFile reader failed. {0}', 'TsFile 读取失败。{0}'],
  backendExit: ['TsFile reader exited ({0}).', 'TsFile 读取程序退出 ({0})'],
  columnCount: ['Unexpected number of TsFile result columns.', 'TsFile 结果列数与预期不符'],
  columnNames: ['Unexpected TsFile result columns. {0}', 'TsFile 结果列与预期不符。{0}'],
  cli: ['TsFile command {0} failed. {1}', 'TsFile 命令 {0} 执行失败。{1}'],
};

function languageFor(language) {
  return /^zh(?:-|$)/i.test(language) ? 'zh-CN' : 'en';
}

function translator(language) {
  const index = languageFor(language) === 'zh-CN' ? 1 : 0;
  return (key, ...values) => {
    const pair = messages[key];
    return (pair[index] ?? pair[0]).replace(/\{(\d+)\}/g, (_, n) => values[n]);
  };
}

// The standalone reader (tests and archive verification) defaults to English.
module.exports = { languageFor, translator, readerText: translator(workerData?.language) };
