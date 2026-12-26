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

const en = {
  title: 'Open TsFile', choose: 'Choose a file', drop: 'or drop a .tsfile here',
  try: 'Try a sample', table: 'Table model', tree: 'Tree model',
  tables: 'Two tables, each on its own sheet', devices: 'Three devices aligned by device and time',
  privacy: 'This add-in reads files locally. Imported data follows your workbook’s sharing settings.',
  help: 'Help and privacy', change: 'Change file', selection: 'Tables', all: 'Select all',
  preview: 'Preview', noRows: 'This table has no rows. Only its headers will be imported.',
  complete: 'Import complete', again: 'Open another file', cancel: 'Cancel',
  loading: 'Reading the file…', writing: 'Creating worksheets…',
  tableHint: 'Each selected table opens on a new worksheet. Choose a table name to preview it.',
  treeHint: 'Rows are grouped by DeviceId and sorted by Time. Missing measurements stay blank.',
  noExcel: 'Open this add-in in Excel to import the data.',
  version: 'This add-in needs Excel with ExcelApi 1.16 or later and WebAssembly.',
  invalid: 'Choose a complete TsFile. Check that the writer closed the file.',
  legacy: 'The reader cannot open this older v3 file. Use a TsFile v4 export.',
  skip: 'Some tables cannot be imported. Check the column limits or select other tables.',
  one: 'Choose one .tsfile at a time.',
  empty: 'No tables or measurements were found in this file.',
  noColumns: 'This table has no TAG or FIELD columns to import.',
  tooWide: 'Excel allows up to 16,384 columns, including the time and device columns.',
  cellLimit: 'A value exceeds 32,767 characters or contains a null character. Excel cannot store it.',
  schema: 'The returned columns do not match the file schema. Check this file in TsFile Viewer.',
  decode: 'Cannot read the file. Check the TsFile version, compression and encoding.',
  memory: 'The TsFile reader ran out of memory. Try a smaller file or compact the file before importing.',
  sample: 'The sample could not be loaded. Check your connection or choose a local file.',
  cleanup: 'Excel could not finish cleanup. Check the workbook for new hidden sheets before retrying.',
  writeError: 'Import failed. Check workbook protection and available memory, then try again.',
  cancelled: 'Cancelled.',
  columns: n => n + ' columns',
  dimensions: (n, width) => n + (n === 1 ? ' row' : ' rows') + ' × ' + width + ' columns',
  count: n => n + ' devices',
  import: (tree, n) => tree ? 'Import into Excel' : 'Import ' + n + (n === 1 ? ' table' : ' tables'),
  progress: (name, n) => name + ' · ' + n + ' rows written',
  totals: (n, count) => n + ' rows on ' + count + (count === 1 ? ' new sheet' : ' new sheets'),
};

const zh = {
  title: '打开 TsFile', choose: '选择文件', drop: '或将 .tsfile 文件拖到这里',
  try: '试用示例', table: '表模型', tree: '树模型',
  tables: '两张表，分别导入独立工作表', devices: '三台设备，按设备和时间对齐',
  privacy: '插件仅在本地读取文件。导入后的数据遵循工作簿的共享设置。',
  help: '帮助与隐私说明', change: '更换文件', selection: '选择表', all: '全选',
  preview: '数据预览', noRows: '这张表没有数据，将只导入表头。',
  complete: '导入完成', again: '打开其他文件', cancel: '取消',
  loading: '正在读取文件…', writing: '正在创建工作表…',
  tableHint: '每张选中的表会导入独立工作表。点击表名可切换预览。',
  treeHint: '按 DeviceId 分组，组内按 Time 升序排列。缺失的测点值留空。',
  noExcel: '请在 Excel 中打开此插件以导入数据。',
  version: '需要支持 ExcelApi 1.16 或更高版本及 WebAssembly 的 Excel。',
  invalid: '请选择完整的 TsFile 文件，并确认写入端已关闭文件。',
  legacy: '读取器无法打开此旧版 v3 文件，请使用 v4 格式的 TsFile。',
  skip: '部分表无法导入。请检查列数限制，或选择其他表。',
  one: '请一次选择一个 .tsfile 文件。',
  empty: '文件中没有找到表或测点。',
  noColumns: '此表没有可导入的 TAG 或 FIELD 列。',
  tooWide: '包括时间和设备列在内，Excel 最多支持 16,384 列。',
  cellLimit: '某个值超过 32,767 个字符或包含空字符，Excel 无法存储。',
  schema: '查询列与文件结构不一致。请使用 TsFile Viewer 检查该文件。',
  decode: '读取失败。请检查文件版本、压缩方式和编码。',
  memory: 'TsFile 读取器内存不足。请尝试较小的文件，或合并文件中的小数据块后再导入。',
  sample: '无法加载示例。请检查网络或改用本地文件。',
  cleanup: 'Excel 未能完成清理，请检查工作簿中是否有新增的隐藏工作表。',
  writeError: '导入失败。请检查工作簿保护设置和可用内存后重试。',
  cancelled: '已取消。',
  columns: n => n + ' 列',
  dimensions: (n, width) => n + ' 行 × ' + width + ' 列',
  count: n => n + ' 台设备',
  import: (tree, n) => tree ? '导入 Excel' : '导入 ' + n + ' 张表',
  progress: (name, n) => name + ' · 已写入 ' + n + ' 行',
  totals: (n, count) => '共 ' + n + ' 行，已新建 ' + count + ' 张工作表',
};

export function strings(language) {
  return /^zh/i.test(language) ? zh : en;
}
