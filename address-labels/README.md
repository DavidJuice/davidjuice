# Address Labels (Google Apps Script)

Dedup AgencyBloc client export → 1 label row per household, names combined ("David Ju & Jane Kim").

## Setup (once)
1. Google Sheet → Extensions > Apps Script → paste `Code.gs` → Save.
2. Reload sheet → menu **Label Tools** appears. Approve permissions on first run.

## Each run
1. Paste AgencyBloc report into tab **Raw** (headers row 1).
2. **Label Tools > Build Labels**.
3. Use tab **Labels** for mail merge. Check tab **Review** first.

## Input columns (found by header name)
First Name · Middle Name · Last Name · Address · Address 2 · Zip Code · City · State.
No Full Name formula needed. Missing header → falls back to letters in `CONFIG.FALLBACK` (B, O–S). Alert after each run lists columns used.

## Output (Labels tab)
Full Name · Address · Address 2 · City · State · Zip Code · Note
- Names: same last → "David & Jane Ju"; different → "David Ju & Jane Kim"; mixed → "David & Minho Ju & Jane Kim".
- >5 people → yellow + Note. Fuzzy street match / city mismatch → light orange + Note.
- Review tab: rows with no address (not labeled) or no name, with Raw row #.

## Matching
- Address + Address 2 combined, normalized (St/Street, Apt/Unit/#/Ste, N/North, PO Box, punctuation, case).
- Same household = ZIP5 + house # + street + unit.
- Fuzzy: street ≤2 typos (same ZIP/house #/unit) → merged + flagged in Note.
- Missing ZIP → uses City+State instead.
