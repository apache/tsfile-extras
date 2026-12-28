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

# Prepare TsFile Importer for Microsoft Marketplace

The [add-in only manifest](manifest.xml) defines a task pane and a
**Home → Open TsFile** command. The ExcelApi 1.16 requirement covers
`Range.valuesAsJson`. The add-in requests `ReadWriteDocument` to inspect
worksheet names, create worksheets and write cells. No login, native
reader installation or server-side data processing is required.

## Stage and host

1. [Build the add-in](BUILD.md). Check the SDK release, attribution,
   publisher identity and rights to the name and logo before distribution.
   Keep the manifest ID stable for updates to the same listing. Use the
   publisher name registered in Partner Center and increment the version
   for updates.
2. Set `ADDIN_BASE_URL` to the public HTTPS directory that will serve the
   site. Include any subdirectory. Generate the deployment manifest locally.

   ```sh
   node scripts/manifest.js "$ADDIN_BASE_URL"
   ```

3. Serve the contents of `dist/site/` at that URL. The files include
   `taskpane.html`, `support.html`, icons, sample files and notices. Serve
   JavaScript modules with a JavaScript MIME type and `reader.wasm` as
   `application/wasm`. Allow the Excel web client to frame the task pane.
   Check that the site permits same-origin workers, Wasm compilation and
   the [Microsoft-hosted Office.js library](https://appsforoffice.microsoft.com/lib/1/hosted/office.js).
   Use a publicly trusted certificate and keep all private keys outside
   the web root. Check that the icons and support page work without login.
4. Use the [Microsoft manifest validator](https://learn.microsoft.com/en-us/office/dev/add-ins/testing/troubleshoot-manifest).
   The XML validation command sends the manifest to Microsoft's validation
   service. Run the first command for the development manifest. Use the
   second after the production site is reachable.

   ```sh
   npx office-addin-manifest@3.0.1 validate manifest.xml
   npx office-addin-manifest@3.0.1 validate -p dist/manifest.xml
   ```

The staging command only writes local files. Running it without a URL
restores the development manifest for `https://localhost:3000/`.

## Test in Excel

Sideload the deployment manifest in Excel on the web, Windows and Mac and
test every other host covered by the offer and the declared API set.
Verify host support for module workers, WebAssembly and local file selection.
Check the following in fresh, editable workbooks with both English and
Simplified Chinese settings.

1. Open **Home → Open TsFile**. Choose **Table model** under **Try a sample**.
   Switch the preview to `table2`. With both boxes checked, import and
   verify two new sheets. Confirm that the 20 data rows in `table2` include
   a missing TAG, an empty TAG and the text `null`.
2. Repeat with only one table checked. The first import must remain intact
   and the repeated sheet name must have a suffix.
3. Choose the tree sample. Verify 60 data rows across three devices,
   13 columns beginning with `Time` and `DeviceId`, and empty cells for
   measurements absent on a device. Test filters and frozen headers.
4. Use a local file containing a long timestamp and formula-like strings.
   Include a 32,767-character text field alongside other cells. Verify
   literal text in the formula bar and the full length after reopening.
   Cancel a long import and check for orphaned sheets. Test a truncated
   file and verify the workbook is unchanged.

## Submit through Partner Center

Use the [submission guide](https://learn.microsoft.com/en-us/partner-center/marketplace-offers/add-in-submission-guide)
and [publishing checklist](https://learn.microsoft.com/en-us/partner-center/marketplace-offers/checklist).
Supply the production XML manifest, publisher and support contacts, listing
text and screenshots from the actual Office hosts. Provide a support URL,
a publisher-approved privacy policy covering this add-in and a separate
license or terms URL. Review the [bundled help and privacy text](web/support.html)
against the actual hosting and logging practices. The sample steps above
can be included in the certification notes. Follow the
[Office Add-in certification policies, section 1120](https://learn.microsoft.com/en-us/legal/marketplace/certification-policies).
Successful manifest validation does not constitute Marketplace approval.
