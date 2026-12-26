<!--

Licensed to the Apache Software Foundation (ASF) under one
or more contributor license agreements.  See the NOTICE file
distributed with this work for additional information
regarding copyright ownership.  The ASF licenses this file
to you under the Apache License, Version 2.0 (the
"License"); you may not use this file except in compliance
with the License.  You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing,
software distributed under the License is distributed on an
"AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
KIND, either express or implied.  See the License for the
specific language governing permissions and limitations
under the License.

-->

# TsFile Importer for Excel

[简体中文](README-zh.md)

Open **Home → Open TsFile** in an editable workbook. Choose a local
`.tsfile`, drop one in the task pane, or use either built-in sample. The
add-in previews up to five rows. Choose **Import** to copy the full selection
into new worksheets. Keep the task pane open until the import finishes.

The command runs inside Excel. It leaves the original file unchanged and
does not register a system file association. Save the workbook as usual.
You can edit the imported cells independently of the source file.

## Worksheet layout

Each file is expected to use one model. The reader checks for table schemas
first and otherwise enumerates tree devices.

- **Table model** opens each selected table on its own sheet. All importable
  tables are selected initially. Click a table name to preview it and use
  the checkboxes to choose tables. The first column is `Time`, followed by
  TAG and FIELD columns in schema order. TIME is represented once. ATTRIBUTE
  columns are schema-only. A table with no rows still exports its header.
- **Tree model** opens a sheet named `Tree`. Rows are grouped by full
  `DeviceId` and ordered by time within each device. The columns are `Time`,
  `DeviceId`, then the union of measurement names in first-seen order.
  Identical names share a column, including across data types. Missing
  values are blank. The preview uses a dash for a missing value.

For example, one device can measure flow and temperature and a second can
measure rotational speed and temperature.

| Time | DeviceId | flow | temp | rpm |
| --- | --- | ---: | ---: | ---: |
| 1780272000000 | root.factory.pump_01 | 36.2 | 22.5 | |
| 1780272060000 | root.factory.pump_01 | | 22.75 | |
| 1780272000000 | root.factory.pump_02 | | 23 | 1420 |

## Data and limits

- Sheet names are sanitized, shortened to 31 UTF-16 units and made unique
  against the workbook. Existing sheets are preserved. A measurement named
  `Time` or `DeviceId` gets a suffix if the label is already in use.
- The first row is frozen. After 1,048,575 data rows the import continues on
  a new sheet with the same headers. The width limit is 16,384 columns.
  Values over 32,767 UTF-16 units or containing a null character cause an
  error. The add-in attempts to remove only its newly created sheets on
  failure or cancellation. If Excel closes during import, check for hidden
  sheets before retrying.
- Raw timestamps, TIMESTAMP values and INT64 values with more than 15 decimal
  digits are text to preserve precision. Other finite numbers and booleans
  are typed cells. DATE uses ISO date text, BLOB uses hexadecimal, and
  non-finite values use text. Strings and headers are written using
  [typed Excel cells](https://learn.microsoft.com/en-us/office/dev/add-ins/excel/excel-data-types-concepts)
  so formula-like data stays literal.
- The tested reader targets complete, unencrypted v4 files. SDK codec and
  metadata support applies. The documented build includes Snappy, LZ4,
  LZO, GZIP and Zstandard. The tested legacy v3 file could not be read.
- Parsing takes place in a browser worker using read-only file slices. Static
  assets, Office.js and optional samples need network access. The add-in
  does not upload your source file. Imported data follows the workbook's
  saving, synchronization and sharing settings. See [help and privacy](web/support.html).

## Try the add-in

Use an Excel host with ExcelApi 1.16, WebAssembly, module workers and
`FileReaderSync`. See [Build and test](BUILD.md) to generate `dist/`.
With the staged files and Node.js 22 or later, run the commands from this
directory. Browser preview works without Excel and has no workbook access.

```sh
npm run preview
```

### Hosted development preview

Serve only the contents of `dist/site/` from a trusted HTTPS directory
accessible to testers. Open `dist/preview.html` locally and enter that
directory URL to download `TsFile-Excel-Preview.xml`. Try both samples
in the linked preview before sharing the XML with testers. They can
sideload it without running a local server. The preview uses a separate
add-in ID from the Marketplace manifest.

### Local testing on Mac

Run `npm run mac-test` and copy `dist/TsFile-Loopback-Test.xml` into
`~/Library/Containers/com.microsoft.Excel/Data/Documents/wef/`. Create
the folder if needed. Restart Excel and select **Home → Add-ins →
Developer Add-ins → TsFile Local Test**. The ribbon command is
**Open TsFile Local**. This test server listens only on loopback port 3001.
Only open this add-in while your own server is running. Remove the test
manifest and restart Excel when finished.

### Local HTTPS

Use a trusted TLS certificate for `localhost` and its private
key. Keep both outside the served directory.

```sh
TLS_CERT="$CERT_FILE" TLS_KEY="$KEY_FILE" npm start
```

Sideload `dist/manifest.xml` while the HTTPS service is running.

### Sideloading instructions

Follow
Microsoft's [web](https://learn.microsoft.com/en-us/office/dev/add-ins/testing/sideload-office-add-ins-for-testing),
[Mac](https://learn.microsoft.com/en-us/office/dev/add-ins/testing/sideload-an-office-add-in-on-mac)
or [Windows](https://learn.microsoft.com/en-us/office/dev/add-ins/testing/create-a-network-shared-folder-catalog-for-task-pane-and-content-add-ins)
instructions. The add-in uses English and Simplified Chinese. See
[Marketplace preparation](MARKETPLACE.md) for hosting and certification.

## License

[Apache License 2.0](../LICENSE), [NOTICE](../NOTICE) and
[third-party notices](web/THIRD-PARTY.txt).
