# Address Labels (Google Apps Script)

Dedup AgencyBloc client export → 1 label row per household, names combined ("David Ju & Jane Kim").

## Setup (once)
1. Google Sheet → Extensions > Apps Script → paste `Code.gs` → Save.
2. Reload sheet → menu **Label Tools** appears. Approve permissions on first run.

## Each run
1. Paste AgencyBloc report into tab **Raw** (headers row 1).
2. **Label Tools > Build Labels**.
3. Use tab **Labels** for mail merge. Check tab **Review** first.

## Input columns
B Full Name · O Address · P Address 2 · Q Zip · R City · S State (edit `CONFIG.COL` if layout changes)

## Matching
- Address + Address 2 combined, normalized (St/Street, Apt/Unit/#/Ste, N/North, PO Box, punctuation, case).
- Same household = ZIP5 + house # + street + unit.
- Fuzzy: street ≤2 typos (same ZIP/house #/unit) → merged + flagged in Review.
- Missing ZIP → uses City+State instead.
