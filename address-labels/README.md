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
3. Age (needs Date of Birth column): Under / Equal to / Over [age], Between [age]–[age] (inclusive), Turning [65] within [N] months. Age as of today; rows w/o valid DOB excluded when age filter on.
   Filters: Agent Name, Coverage Type, Policy Status, Type, Status (checkbox lists w/ counts; AND across filters, OR within). Live row count.
4. **Build Labels** → Labels + Review tabs written.

## Output (Labels tab)
Full Name · Address · Address 2 · City · State · Zip Code · Note (no AgencyBloc links on this tab)
- Names: same last → "David & Jane Ju"; different → "David Ju & Jane Kim".
- >5 people → yellow + Note. Fuzzy street match / city mismatch → light orange + Note.
- Different address in same household (street typo / city): majority address used on label. Note lists people to fix ("See Address Fixes: Jane Kim"), each name jumps to their Address Fixes row.
- **Address Fixes** tab: 1 row per POLICY whose address differs (person w/ 1 correct + 2 wrong policies → 2 rows). Name → `https://app.agencybloc.com/policies/{Policy ID}/detail` (no Policy ID → Individual page). Differing cells (Address / City) red. Labels Row jumps back. Tie → all policies of everyone involved.
- Review tab: rows w/ no address (not labeled) or no name, with Raw row #.

## Columns (found by header name; header row auto-detected in top 15 rows)
Individual ID · First/Middle/Last Name · Address · Address 2 · Zip Code · City · State · filter columns.
On upload (or "Use data already in Raw tab"), script adds **Full Name** = TRIM(First Middle Last) as column B of Raw (existing Full Name column → refilled). No formula needed. Missing header → shown as "—" in build summary.
Edit `CONFIG` at top of Code.gs if AgencyBloc header names differ.

## Matching
- Address + Address 2 combined, normalized (St/Street, Apt/Unit/#/Ste, N/North, PO Box, punctuation, case).
- Same household = ZIP5 + house # + street + unit (unit = everything after Unit/Apt/#/Ste, e.g. "Unit R 315" → R315). Fuzzy street (≤2 letter typos, numbers must match exactly) → merged + flagged.
- Same person on multiple rows (multiple policies) → listed once (dedup by Individual ID).
