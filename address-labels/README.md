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
Full Name · Address · Address 2 · City · State · Zip Code · Note · Person 1..N
- Person N = person's name, linked to `https://app.agencybloc.com/policies/{Policy ID}/detail` (1st matching policy row; no Policy ID → `/individuals/{Individual ID}/detail`). One column per person; # columns = largest household.
- Names: same last → "David & Jane Ju"; different → "David Ju & Jane Kim".
- >5 people → yellow + Note. Fuzzy street match / city mismatch → light orange + Note.
- Different address in same household (street typo / city): majority address used on label; people with the other address → Note links ("Fix in AgencyBloc: Jane Kim"), red Person cells, and **Address Fixes** tab (1 row per person, linked, their address vs label address). Differing cells (Address / City) in red. Tie → everyone linked.
- Review tab: rows w/ no address (not labeled) or no name, with Raw row #.

## Columns (found by header name; header row auto-detected in top 15 rows)
Individual ID · First/Middle/Last Name · Address · Address 2 · Zip Code · City · State · filter columns.
Edit `CONFIG` at top of Code.gs if AgencyBloc header names differ.

## Matching
- Address + Address 2 combined, normalized (St/Street, Apt/Unit/#/Ste, N/North, PO Box, punctuation, case).
- Same household = ZIP5 + house # + street + unit. Fuzzy street (≤2 typos) → merged + flagged.
- Same person on multiple rows (multiple policies) → listed once (dedup by Individual ID).
