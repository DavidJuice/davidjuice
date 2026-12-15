# Address Labels (Google Apps Script)

AgencyBloc report → 1 label row per household, names combined, filtered by agent/coverage/status.

## Setup (once)
1. Google Sheet → Extensions > Apps Script.
2. `Code.gs`: replace contents with `Code.gs` from here.
3. `+` (Add file) > HTML → name it **Dialog** (exactly) → paste `Dialog.html`.
4. Save → reload sheet → menu **Label Tools**. Approve permissions on first run.

## Each run
1. **Label Tools > Build Labels**.
2. Drag & drop report (.csv/.xlsx/.xls) or click to choose. Or "Use data already in Raw tab".
2b. Modal asks: **upload Relationship report?** (drop file / Skip / use existing "Relationships" tab).
   - Used → same address shares a label ONLY if people are connected by a relationship (chains: A–B, B–C → one label). Unrelated people at same address → separate labels, Note "no relationship on file".
   - Policy report has no Individual ID → people matched by First + Last + DOB (middle initial must agree when both have one), then First + Last + phone (policy: Cell/Home/Business Phone; relationship: Cellular/Home/Business Phone Number). Every relationship type counts.
   - Deceased: NEVER labeled (no option). Caught by Relationship report Deceased Date, or policy Status / Policy Status / Policy Holder Status / Type = "Deceased"/"Died". All rows of that person excluded → Review tab.
   - Skipped → everyone at same address shares a label (old behavior).
3. Age (needs Date of Birth column): Under / Equal to / Over [age], Between [age]–[age] (inclusive), Turning [65] within [N] months. Age as of today; rows w/o valid DOB excluded when age filter on.
   Filters: Agent Name, Coverage Type, Policy Status, Type, Status (checkbox lists w/ counts; AND across filters, OR within). Live row count.
4. **Build Labels** → Labels + Review tabs written.

## Output (Labels tab)
Agent Name · Full Name · Address · Address 2 · City · State · Zip Code · Note (no AgencyBloc links on this tab)
- Sorted by Agent Name (branch hand-out). Household w/ 2+ agents → all listed (most policies first) + light orange + Note "Multiple agents — choose one branch". Blank agent → last.
- Names: same last → "David & Jane Ju"; different → "David Ju & Jane Kim".
- >5 people → yellow + Note. Near-match (not combined) → light orange + Note.
- Only IDENTICAL addresses combined (after formatting: St/Street, Apt/#, case, ZIP+4, Ft/Fort). Near-matches (street typo ≤2 letters, or same street + different city) → NOT combined; separate labels, light orange, Note "NOT combined — possibly same address as Labels row N". People on the less common spelling → Address Fixes.
- **Address Fixes** tab: 1 row per POLICY whose address differs (person w/ 1 correct + 2 wrong policies → 2 rows). Name → `https://app.agencybloc.com/policies/{Policy ID}/detail` (no Policy ID → Individual page). Differing cells (Address / City) red. Labels Row jumps back. Likely Correct = most common spelling. Tie → all policies of everyone involved.
- Review tab: rows w/ no address (not labeled) or no name, with Raw row #.

## Columns (found by header name; header row auto-detected in top 15 rows)
Individual ID · First/Middle/Last Name · Address · Address 2 · Zip Code · City · State · filter columns.
On upload (or "Use data already in Raw tab"), script adds **Full Name** = TRIM(First Middle Last) as column B of Raw (existing Full Name column → refilled). No formula needed. Missing header → shown as "—" in build summary.
Edit `CONFIG` at top of Code.gs if AgencyBloc header names differ.

## Matching
- Address + Address 2 combined, normalized (St/Street, Apt/Unit/#/Ste, N/North, PO Box, punctuation, case).
- Same label = ZIP5 + house # + street + unit + city all match (unit = everything after Unit/Apt/#/Ste, e.g. "Unit R 315" → R315). Numbers must match exactly.
- Same person on multiple rows (multiple policies) → listed once (dedup by Individual ID).
