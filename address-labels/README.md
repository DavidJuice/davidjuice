# Address Labels (Google Apps Script)

AgencyBloc report → 1 label row per household, names combined, filtered by agent/coverage/status.

## Menu: 📇 Client Lists (Dec 17, 2026; was "Label Tools")
- 🏷️ Build Address Labels · 🖨️ Print Labels (Avery 5160) · 💬 Build Text Message List
- Step 1 always: download the AgencyBloc **Policy** report, upload it. (Individual report: not supported yet — needs its header row.)
- Filter counts are linked: each number = rows matching the OTHER filters + age; 0 → greyed (tick kept).
- **Office** filter (all flows): from Agent Name via `CONFIG.BRANCHES` (computed in memory; Raw tab unchanged).

## Text Message List
- Same upload → Relationship report (optional; only to exclude deceased) → filters (Office, Agent, status, age).
- **Text List** tab: First Name · Cell Phone (10 digits, numbers only) · Office · Agent Name. Sorted by office, then name.
- No duplicate numbers: shared number → names combined ("Ann & Bob"); same person w/ several policies → once.
- Only the Cell Phone column (not Home/Business). Missing cell → skipped (counted). Not 10 digits → **Text Review** tab.
- Deceased never included.

## Setup (once)
1. Google Sheet → Extensions > Apps Script.
2. `Code.gs`: replace contents with `Code.gs` from here.
3. `+` (Add file) > HTML → name it **Dialog** (exactly) → paste `Dialog.html`.
4. Save → reload sheet → menu **📇 Client Lists**. Approve permissions on first run.

## Each run
1. **📇 Client Lists > 🏷️ Build Address Labels**.
2. Drag & drop report (.csv/.xlsx/.xls) or click to choose. Or "Use data already in Raw tab".
2b. Modal asks: **upload Relationship report?** (drop file / Skip / use existing "Relationships" tab).
   - Used → same address shares a label ONLY if people are connected by a relationship (chains: A–B, B–C → one label). Unrelated people at same address → separate labels, Note "no relationship on file".
   - Policy report has no Individual ID → people matched by First + Last + DOB (middle initial must agree when both have one), then First + Last + phone (policy: Cell/Home/Business Phone; relationship: Cellular/Home/Business Phone Number). Every relationship type counts.
   - Deceased: NEVER labeled (no option). Caught by Relationship report Deceased Date, or policy Status / Policy Status / Policy Holder Status / Type = "Deceased"/"Died". All rows of that person excluded → Review tab.
   - Skipped → everyone at same address shares a label (old behavior).
   - Report loaded → choose on filter step: **Separate labels unless related** (default) or **1 label per address (ignore relationships)** — 2nd option still uses the report to exclude deceased.
- Names: no middle name / initial ("David M Ju" → "David Ju"); `CONFIG.INCLUDE_MIDDLE` = true to bring back.
3. Age (needs Date of Birth column): Under / Equal to / Over [age], Between [age]–[age] (inclusive), Turning [65] within [N] months. Age as of today; rows w/o valid DOB excluded when age filter on.
   Filters: Agent Name, Coverage Type, Policy Status, Type, Status (checkbox lists w/ counts; AND across filters, OR within). Live row count.
4. **Build Labels** → Labels + Review tabs written.

## Output (Labels tab)
Agent Name · Full Name · Address · Address 2 · City · State · Zip Code · Note · Print? (checkbox for printing selected rows; no AgencyBloc links on this tab)
- **Office tabs** (Dec 17, 2026): every Build also writes "Labels – Lynnwood Office", "Labels – Federal Way Office", "Labels – Tacoma Office" (+ "Labels – No office" if any agent isn't in `CONFIG.BRANCHES`). Same rows/colors as Labels, by primary agent. Rebuilt each Build; old "Labels – …" tabs deleted (don't type notes there). Printing still reads the main Labels tab.
- Sorted by Agent Name (branch hand-out). Household w/ 2+ agents → all listed (most policies first). Note "Multiple offices — choose one branch" + light orange ONLY if agents are in different offices (Dec 17, 2026). Blank agent → last.
- Names: same last → "David & Jane Ju"; different → "David Ju & Jane Kim".
- >5 people → yellow + Note. Near-match (not combined) → light orange + Note.
- Only IDENTICAL addresses combined (after formatting: St/Street, Apt/#, case, ZIP+4, Ft/Fort). Near-matches (street typo ≤2 letters, or same street + different city) → NOT combined; separate labels, light orange, Note "NOT combined — possibly same address as Labels row N". People on the less common spelling → Address Fixes.
- **Address Fixes** tab: 1 row per POLICY whose address differs (person w/ 1 correct + 2 wrong policies → 2 rows). Name → `https://app.agencybloc.com/policies/{Policy ID}/detail` (no Policy ID → Individual page). Differing cells (Address / City) red. Labels Row jumps back. Likely Correct = most common spelling. Tie → all policies of everyone involved.
- Review tab: rows w/ no address (not labeled) or no name, with Raw row #.

## Print labels (Avery 5160)
**📇 Client Lists > 🖨️ Print Labels (Avery 5160)**, or "Print labels" button after Build. Reads the current Labels tab (edit/delete rows there first if needed).
- Which: All · By agent (tick agents; optional separate Doc per agent) · Only rows ticked in **Print?** column (pick individual addresses).
- **Separate client Doc per office** (default on): client labels split by office via `CONFIG.BRANCHES`; agents w/o office → "No office" Doc. Order: office client Doc, then its return Doc.
- Multi-agent label → counted under the first agent listed.
- Layout: text position Bottom (default) / Middle / Top · Start at label # (partial sheet, first Doc only) · Arial, font 7–12 (default 10), Bold (default off), cell vertical alignment Bottom (= Word Table Properties → Cell → Bottom).
- **Company return-address labels** (checkbox, default on): 1 per client label, per branch (by primary agent), separate Doc per branch, start at label 1, Arial 9 (company name doesn't fit one line at 10). Branch ↔ agent list = `CONFIG.BRANCHES` in Code.gs (Lynnwood Office: Pak, Kwang + Kim, Sng · Federal Way Office: Chang, Yooncheong · Tacoma Office: Combs Lee, Ok — Lakewood address). Agent match ignores case/punctuation/word order. Agent not listed / blank → no return labels, shown in red in dialog.
- Label text: Name / Address (+ Address 2 same line, own line if long) / City, ST ZIP. State names → 2-letter.
- Output (Dec 16, 2026: switched from Google Docs → **Word .docx**; Docs fit only 9 rows/page): .docx files in the spreadsheet's Drive folder = same as Word Mailings › Labels › Avery US Letter 5160 mail merge (rows exactly 1", cell vertical alignment Bottom, fields indented 0.08"). Download buttons in the dialog (file sent straight to your computer); Drive links in **Printed Labels** tab (newest on top; Drive page → Download). Open in Word → print at 100%.
- State always 2 letters (Labels tab + labels).
- Show label outlines (optional): gray borders that PRINT. Normally off; in Word use Table Layout › View Gridlines (non-printing). First use asks for Docs + Drive permission.
- Print: File → Print → Scale **100% / Actual size**, Letter, no "fit to page". Test on plain paper held behind a 5160 sheet first; printers shift ±1–2 mm.
- Long names/addresses wrap → can overflow 1" label. Check Doc before printing; shorten in Labels tab.

## Columns (found by header name; header row auto-detected in top 15 rows)
Individual ID · First/Middle/Last Name · Address · Address 2 · Zip Code · City · State · filter columns.
On upload (or "Use data already in Raw tab"), script adds **Full Name** = TRIM(First Middle Last) as column B of Raw (existing Full Name column → refilled). No formula needed. Missing header → shown as "—" in build summary.
Edit `CONFIG` at top of Code.gs if AgencyBloc header names differ.

## Matching
- Address + Address 2 combined, normalized (St/Street, Apt/Unit/#/Ste, N/North, PO Box, punctuation, case).
- Same label = ZIP5 + house # + street + unit + city all match (unit = everything after Unit/Apt/#/Ste, e.g. "Unit R 315" → R315). Numbers must match exactly.
- Same person on multiple rows (multiple policies) → listed once (dedup by Individual ID).
