/**
 * Address Label Builder — AgencyBloc export → deduped mailing labels.
 *
 * Project files (Apps Script): Code.gs + Dialog.html
 *
 * Workflow:
 *   1. Menu: 📇 Client Lists > 🏷️ Build Address Labels → dialog opens.
 *   2. Drag & drop / choose the AgencyBloc report (.csv / .xlsx / .xls), or use the data already in "Raw".
 *   3. Pick filters (Agent Name, Coverage Type, Policy Status, Type, Status) → Build Labels.
 *   4. "Labels" = 1 row per household, names combined, flagged rows highlighted + Note,
 *      Person 1..N columns = names linked to each person's AgencyBloc record.
 *      "Review" = rows NOT labeled (missing address) or missing name.
 *
 * Columns are found by HEADER NAME. Header row auto-detected in first 15 rows.
 *
 * Names: same last name shortened → "David & Jane Ju"; different → "David Ju & Jane Kim".
 *
 * Matching rules (same household):
 *   - Address + Address 2 merged, normalized (case, punctuation, St/Street,
 *     Apt/Unit/#/Ste, N/North, PO Box, etc.)
 *   - Key = ZIP5 + house # + street + unit + city (must all match to combine).
 *   - Near-match (street typo ≤ 2 letters, or city differs) → NOT combined; flagged + Address Fixes.
 */

// ===== CONFIG (edit if AgencyBloc layout changes) =====
const CONFIG = {
  SOURCE_SHEET: 'Raw',
  OUTPUT_SHEET: 'Labels',
  REVIEW_SHEET: 'Review',
  FIXES_SHEET: 'Address Fixes',
  REL_SHEET: 'Relationships',
  PRINT_LOG_SHEET: 'Printed Labels',     // 1 row per generated Doc, newest on top
  // Dec 15, 2026: return-address (company) labels, 1 per client label, per branch.
  // agents = Agent Name as on the Labels tab (matched ignoring case, punctuation and word order).
  // Dec 15, 2026: office names per user (Lakewood address = "Tacoma Office"); name is used in Doc titles.
  BRANCHES: [
    { name: 'Lynnwood Office', agents: ['Pak, Kwang', 'Kim, Sng'],
      lines: ['Ace Insurance & Retirement Services, Inc.', '3301 184th St SW #115', 'Lynnwood, WA 98037'] },
    { name: 'Federal Way Office', agents: ['Chang, Yooncheong'],
      lines: ['Ace Insurance & Retirement Services, Inc.', '33100 Pacific Hwy S #1', 'Federal Way, WA 98003'] },
    { name: 'Tacoma Office', agents: ['Combs Lee, Ok'],
      lines: ['Ace Insurance & Retirement Services, Inc.', '8718 S Tacoma Way #H', 'Lakewood, WA 98499'] },
  ],
  RETURN_FONT: 9,   // company name is 188pt wide at Arial 10 > 180pt usable → wraps; 9pt fits on one line
  // Header aliases (matched case/space/punctuation-insensitive, first match wins).
  HEADERS: {
    ID:     ['Individual ID', 'Individual Id', 'IndividualID'],
    POLICY: ['Policy ID', 'Policy Id', 'PolicyID'],
    FIRST:  ['First Name', 'First'],
    MIDDLE: ['Middle Name', 'Middle', 'Middle Initial'],
    LAST:   ['Last Name', 'Last'],
    FULL:   ['Full Name', 'Name'],
    ADDR1:  ['Address', 'Address 1', 'Address Line 1', 'Street Address'],
    ADDR2:  ['Address 2', 'Address Line 2'],
    ZIP:    ['Zip Code', 'Zip', 'Postal Code'],
    CITY:   ['City'],
    STATE:  ['State'],
    AGENT:  ['Agent Name'],
    DOB:    ['Date of Birth', 'DOB', 'Birth Date', 'Birthdate'],
    CELL:   ['Cell Phone', 'Cellular Phone', 'Cellular Phone Number', 'Mobile Phone', 'Mobile', 'Cell'],   // Dec 17, 2026: text list
  },
  TEXT_SHEET: 'Text List',          // Dec 17, 2026: 1 row per cell number (no duplicates)
  TEXT_REVIEW_SHEET: 'Text Review', // cell numbers that aren't 10 digits
  OFFICE_FILTER: 'Office',          // virtual column (from Agent Name via BRANCHES), added in memory by readRaw_; Raw tab unchanged
  // Deceased: NEVER labeled. Policy-report columns checked for a "Deceased" value (plus Relationship report Deceased Date).
  DECEASED_STATUS_COLS: ['Status', 'Policy Status', 'Policy Holder Status', 'Type'],
  DECEASED_RE: /\b(deceased|died)\b/i,
  // Policy-report phone columns (ALL found ones are used for matching to the Relationship report).
  PHONES: ['Cell Phone', 'Home Phone', 'Business Phone', 'Phone', 'Phone Number', 'Mobile Phone',
           'Cellular Phone Number', 'Home Phone Number', 'Business Phone Number'],
  // Relationship report (AgencyBloc) headers.
  REL_HEADERS: {
    ID:       ['Individual - ID'],
    FIRST:    ['Individual - First Name'],
    MIDDLE:   ['Individual - Middle Name'],
    LAST:     ['Individual - Last Name'],
    DOB:      ['Individual - DOB'],
    DECEASED: ['Deceased Date'],
    PHONES:   ['Cellular Phone Number', 'Home Phone Number', 'Business Phone Number'],   // all used
    R_ID:     ['Relationship - Individual ID'],
    R_FIRST:  ['Relationship - First Name'],
    R_MIDDLE: ['Relationship - Middle Name'],
    R_LAST:   ['Relationship - Last Name'],
    R_DOB:    ['Relationship - DOB'],
  },
  // Filters shown in the dialog (exact header names; missing ones are hidden).
  FILTERS: ['Office', 'Agent Name', 'Coverage Type', 'Policy Status', 'Type', 'Status'],   // Dec 17, 2026: + Office
  FALLBACK: {},   // optional column letters if a header is missing, e.g. { ZIP: 'Q' } (letters shift if columns move)
  POLICY_LINK_TEMPLATE: 'https://app.agencybloc.com/policies/{id}/detail',     // used when Policy ID exists
  LINK_TEMPLATE: 'https://app.agencybloc.com/individuals/{id}/detail',         // fallback: no Policy ID
  INCLUDE_MIDDLE: false,      // Dec 17, 2026: no middle name/initial on labels (user). true = "David M Ju"
  MAX_PEOPLE: 5,              // more than this → highlight + note
  HIGHLIGHT_MAX: '#ffd966',   // yellow: > MAX_PEOPLE
  HIGHLIGHT_OTHER: '#fce5cd', // light orange: fuzzy match / city mismatch
  FIX_FONT: '#c5221f',
  FIX_FILL: '#f4cccc',        // light red fill: Address Fixes cells that differ from label
  FUZZY_MAX_EDITS: 2,         // near-match FLAG tolerance (never merges); 0 = no typo flags
  FUZZY_MIN_LENGTH: 5,        // don't fuzzy-match short street names (e.g. "OAK" vs "ASH")
};
const BLANK = '(blank)';

// ===== MENU =====
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('📇 Client Lists')   // Dec 17, 2026: was "Label Tools" (user: labels + text list)
    .addItem('🏷️ Build Address Labels', 'showBuildDialog')
    .addItem('🖨️ Print Labels (Avery 5160)', 'showPrintDialog')
    .addSeparator()
    .addItem('💬 Build Text Message List', 'showTextDialog')
    .addToUi();
}
function showTextDialog() { openDialog_('text', 'Build Text Message List'); }

function showBuildDialog() { openDialog_('build', 'Build Address Labels'); }
function showPrintDialog() { openDialog_('print', 'Print Labels (Avery 5160)'); }
function openDialog_(mode, title) {
  const t = HtmlService.createTemplateFromFile('Dialog');
  t.mode = mode;
  SpreadsheetApp.getUi().showModalDialog(t.evaluate().setWidth(760).setHeight(640), title);
}

// ===== DIALOG API (called from Dialog.html via google.script.run) =====

/** Uploaded file rows → written to "Raw" → filter options. */
function loadReport(rows) {
  if (!rows || !rows.length) throw new Error('File is empty.');
  const h = findHeaderRow(rows, CONFIG);
  if (h < 0) throw new Error('Could not find the header row (need "Address" + "Last Name" or "Full Name" in the first 15 rows).');
  const data = rows.slice(h);
  const width = Math.max.apply(null, data.map(r => r.length));
  const grid = data.map(r => { const o = r.map(v => v == null ? '' : String(v)); while (o.length < width) o.push(''); return o; });
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const out = addFullName(grid, CONFIG);
  const sh = ss.getSheetByName(CONFIG.SOURCE_SHEET) || ss.insertSheet(CONFIG.SOURCE_SHEET);
  sh.clear();
  sh.getRange(1, 1, out.length, out[0].length).setNumberFormat('@').setValues(out);
  sh.setFrozenRows(1);
  return getFilterData();
}

/** "Use data already in Raw tab": add/refresh Full Name column in place, then filter options. */
function loadFromRaw() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.SOURCE_SHEET);
  if (!sh || sh.getLastRow() < 2) throw new Error('No data in "' + CONFIG.SOURCE_SHEET + '" tab. Upload a report first.');
  const all = sh.getDataRange().getDisplayValues();
  const h = findHeaderRow(all, CONFIG);
  if (h < 0) throw new Error('Header row not found in "' + CONFIG.SOURCE_SHEET + '".');
  const fn = fullNameColumn(all.slice(h), CONFIG);
  if (fn) {
    if (fn.insert) sh.insertColumnBefore(fn.col + 1);
    sh.getRange(h + 1, fn.col + 1, fn.values.length, 1).setNumberFormat('@').setValues(fn.values.map(v => [v]));
  }
  return getFilterData();
}

/** Relationship report rows → "Relationships" tab → summary. */
function loadRelationships(rows) {
  if (!rows || !rows.length) throw new Error('File is empty.');
  const h = findRelHeaderRow(rows, CONFIG);
  if (h < 0) throw new Error('Not a relationship report: need "Individual - ID" and "Relationship - Individual ID" headers in the first 15 rows.');
  const data = rows.slice(h);
  const width = Math.max.apply(null, data.map(r => r.length));
  const grid = data.map(r => { const o = r.map(v => v == null ? '' : String(v)); while (o.length < width) o.push(''); return o; });
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(CONFIG.REL_SHEET) || ss.insertSheet(CONFIG.REL_SHEET);
  sh.clear();
  sh.getRange(1, 1, grid.length, width).setNumberFormat('@').setValues(grid);
  sh.setFrozenRows(1);
  return relSummary();
}

/** Summary of the existing Relationships tab (or {exists:false}). */
function relSummary() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.REL_SHEET);
  if (!sh || sh.getLastRow() < 2) return { exists: false };
  const g = buildRelGraph(readRel_(), CONFIG);
  return { exists: true, rows: g.rows, links: g.links, deceased: g.deceasedCount };
}

function readRel_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.REL_SHEET);
  if (!sh || sh.getLastRow() < 2) throw new Error('No "' + CONFIG.REL_SHEET + '" tab. Upload the relationship report first.');
  const all = sh.getDataRange().getDisplayValues();
  const h = findRelHeaderRow(all, CONFIG);
  if (h < 0) throw new Error('Relationship headers not found in "' + CONFIG.REL_SHEET + '" tab.');
  return all.slice(h);
}

/** Filter options + per-row filter values (for live counts in the dialog). */
function getFilterData() {
  const all = readRaw_();
  const header = all[0];
  const fcols = filterColumns(header, CONFIG);
  const body = all.slice(1).filter(r => r.some(v => String(v).trim()));
  const filters = fcols.map(f => {
    const counts = {};
    body.forEach(r => { const v = clean_(r[f.idx]) || BLANK; counts[v] = (counts[v] || 0) + 1; });
    return { label: f.label, values: Object.keys(counts).sort().map(v => ({ v, n: counts[v] })) };
  });
  const cols = resolveColumns(header, CONFIG);
  return {
    rel: relSummary(),
    total: body.length,
    hasDob: cols.DOB != null,
    dobs: cols.DOB == null ? [] : body.map(r => { const d = parseDate(r[cols.DOB]); return d ? d.y + '-' + d.m + '-' + d.d : ''; }),
    filters,
    missing: CONFIG.FILTERS.filter(l => !fcols.some(f => f.label === l)),
    rowVals: body.map(r => fcols.map(f => clean_(r[f.idx]) || BLANK)),
  };
}

/** sel = {"Agent Name": ["Jane Doe", ...], ...}; a filter left out = no filter. */
/**
 * opts = {useRel: bool, group: 'rel' | 'address'}. Deceased people are always excluded.
 * Dec 17, 2026: group 'address' = 1 label per address even when a Relationship report is loaded
 * (report then only used to catch deceased). Default 'rel' = same address shares a label only if related.
 */
/**
 * Dec 17, 2026: shared by Build Labels + Build Text List. Raw rows → filtered person records
 * (+ Relationship report applied when opts.useRel: _fam groups and Deceased Date).
 */
function readRecords_(sel, age, opts) {
  const all = readRaw_();
  const header = all[0];
  const cols = resolveColumns(header, CONFIG);
  if (age && age.mode && cols.DOB == null) throw new Error('Age filter needs a "Date of Birth" / "DOB" column.');
  const kept = filterRows(all.slice(1), header, sel || {}, CONFIG, age, new Date());
  const get = (r, k) => cols[k] == null ? '' : clean_(r[cols[k]]);
  const normH = x => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const phoneCols = uniq_(CONFIG.PHONES.map(a => String(header.map(normH).indexOf(normH(a))))).map(Number).filter(i => i >= 0);
  const decCols = uniq_(CONFIG.DECEASED_STATUS_COLS.map(a => String(header.map(normH).indexOf(normH(a))))).map(Number).filter(i => i >= 0);
  const records = kept.map(x => ({
    row: x.i + 2, id: get(x.r, 'ID'), policyId: get(x.r, 'POLICY'),
    first: get(x.r, 'FIRST'), middle: get(x.r, 'MIDDLE'), last: get(x.r, 'LAST'), full: get(x.r, 'FULL'),
    addr1: get(x.r, 'ADDR1'), addr2: get(x.r, 'ADDR2'),
    zip: get(x.r, 'ZIP'), city: get(x.r, 'CITY'), state: get(x.r, 'STATE'),
    agent: get(x.r, 'AGENT'), cell: get(x.r, 'CELL'),
    dob: get(x.r, 'DOB'), phones: phoneCols.map(i => clean_(x.r[i])),
    _statusDeceased: decCols.some(i => CONFIG.DECEASED_RE.test(String(x.r[i] || ''))),
  })).map(r => toPerson(r, CONFIG))
    .filter(r => r.name || r.addr1 || r.addr2);
  let rel = null;
  if (opts && opts.useRel) {
    rel = buildRelGraph(readRel_(), CONFIG);
    rel.matched = applyRelationships(records, rel).matched;
  }
  return { records, rel, cols };
}

/**
 * Dec 17, 2026: Build Text Message List. 1 row per cell number: First Name(s) · Cell (10 digits) · Office · Agent.
 * Deceased excluded (Status column, + Relationship report Deceased Date when loaded). Filters/office via sel.
 */
function buildTextList(sel, age, opts) {
  opts = opts || {};
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const { records, cols } = readRecords_(sel, age, opts);
  if (cols.CELL == null) throw new Error('No cell phone column found (looked for: ' + CONFIG.HEADERS.CELL.join(', ') + ').');
  const dec = splitDeceased(records);
  const t = textList(dec.alive, CONFIG);
  const sh = writeSheet_(ss, CONFIG.TEXT_SHEET, ['First Name', 'Cell Phone', 'Office', 'Agent Name'], t.rows);
  const old = ss.getSheetByName(CONFIG.TEXT_REVIEW_SHEET);
  if (t.review.length) writeSheet_(ss, CONFIG.TEXT_REVIEW_SHEET, ['Name', 'Cell Phone (as in report)', 'Problem', 'Raw row'], t.review);
  else if (old) ss.deleteSheet(old);
  sh.activate();
  return { inputRows: records.length, numbers: t.rows.length, people: t.people, shared: t.shared, noCell: t.noCell,
           invalid: t.review.length, deceased: dec.deceased.length,
           offices: Object.keys(t.byOffice).map(o => ({ office: o, n: t.byOffice[o] })) };
}

function buildLabelsFiltered(sel, age, opts) {
  opts = opts || {};
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const { records, rel, cols } = readRecords_(sel, age, opts);
  // Deceased → never labeled (all rows of that person, even if only one row says so).
  const dec = splitDeceased(records);
  const deceased = dec.deceased, input = dec.alive;
  const byRel = !!rel && opts.group !== 'address';
  const result = groupHouseholds(input, CONFIG, { useRel: byRel });
  deceased.forEach(r => result.review.push(['Deceased (' + r._decWhy + ') — never labeled', r.name, r.addr1, r.addr2, r.city, r.state, r.zip, String(r.row)]));
  const labelsGid = (ss.getSheetByName(CONFIG.OUTPUT_SHEET) || ss.insertSheet(CONFIG.OUTPUT_SHEET)).getSheetId();
  const fx = writeFixes_(ss, result.labels, labelsGid);
  writeLabels_(ss, result.labels, fx);
  const offices = writeOfficeTabs_(ss, result.labels, fx);
  const fixRows = fx.count;
  writeSheet_(ss, CONFIG.REVIEW_SHEET,
    ['Issue', 'Full Name', 'Address', 'Address 2', 'City', 'State', 'Zip Code', 'Raw Row'],
    result.review);
  ss.getSheetByName(CONFIG.OUTPUT_SHEET).activate();

  return {
    inputRows: records.length,
    labels: result.labels.length,
    merged: input.length - result.labels.length - result.skipped,
    deceased: deceased.length,
    rel: rel ? { links: rel.links, matched: rel.matched, people: input.length, split: result.relSplit, byRel } : null,
    skipped: result.skipped,
    offices,
    flagged: result.labels.filter(h => h.note).length,
    review: result.review.length,
    fixes: fixRows,
    noIdColumn: cols.POLICY == null && cols.ID == null,
    noPolicyColumn: cols.POLICY == null,
    columns: Object.keys(cols).map(k => k + '=' + (cols[k] == null ? '—' : colLetter_(cols[k]))).join(', '),
  };
}

function readRaw_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.SOURCE_SHEET);
  if (!sh || sh.getLastRow() < 2) throw new Error('No data in "' + CONFIG.SOURCE_SHEET + '" tab. Upload a report first.');
  const all = sh.getDataRange().getDisplayValues();
  const h = findHeaderRow(all, CONFIG);
  if (h < 0) throw new Error('Header row not found in "' + CONFIG.SOURCE_SHEET + '".');
  return withOfficeColumn(all.slice(h), CONFIG);
}

function writeLabels_(ss, labels, fx) {
  const header = ['Agent Name', 'Full Name', 'Address', 'Address 2', 'City', 'State', 'Zip Code', 'Note', 'Print?'];
  const NOTE_COL = 8, PRINT_COL = 9;
  const rows = labels.map((h, i) => [h.agent, h.names, h.addr1, h.addr2, h.city, stateAbbr(h.state), h.zip, noteText_(h, fx, i).text, false]);   // Dec 16, 2026: state as 2 letters (user)
  const sh = writeSheet_(ss, CONFIG.OUTPUT_SHEET, header, rows);
  if (!labels.length) return;
  sh.getRange(2, PRINT_COL, labels.length, 1).setNumberFormat('General').insertCheckboxes().uncheck();
  // Note: fix names link to their row on the Address Fixes tab
  sh.getRange(2, NOTE_COL, labels.length, 1).setRichTextValues(labels.map((h, i) => {
    const nt = noteText_(h, fx, i);
    const b = SpreadsheetApp.newRichTextValue().setText(nt.text);
    nt.links.forEach(l => b.setLinkUrl(l.start, l.end, l.url));
    return [b.build()];
  }));
  labels.forEach((h, i) => {
    if (h.color) sh.getRange(i + 2, 1, 1, header.length).setBackground(h.color);
  });
  sh.autoResizeColumns(1, header.length);
}

/**
 * Dec 17, 2026: one tab per office ("Labels – Lynnwood Office", …) = copy of the Labels rows for that office
 * (by primary agent, CONFIG.BRANCHES); agents without an office → "Labels – No office". Rebuilt on every Build;
 * old "Labels – …" tabs from earlier runs are deleted. Printing still reads the main Labels tab.
 */
function writeOfficeTabs_(ss, labels, fx) {
  const PREFIX = CONFIG.OUTPUT_SHEET + ' – ';
  const header = ['Agent Name', 'Full Name', 'Address', 'Address 2', 'City', 'State', 'Zip Code', 'Note'];
  const groups = officeGroups(labels, CONFIG);
  const keep = {};
  groups.forEach(g => {
    const tab = PREFIX + g.office;
    keep[tab] = 1;
    const rows = g.idx.map(i => { const h = labels[i]; return [h.agent, h.names, h.addr1, h.addr2, h.city, stateAbbr(h.state), h.zip, noteText_(h, fx, i).text]; });
    const sh = writeSheet_(ss, tab, header, rows);
    g.idx.forEach((i, k) => { if (labels[i].color) sh.getRange(k + 2, 1, 1, header.length).setBackground(labels[i].color); });
  });
  ss.getSheets().forEach(sh => { const n = sh.getName(); if (n.indexOf(PREFIX) === 0 && !keep[n]) ss.deleteSheet(sh); });
  return groups.map(g => ({ office: g.office, n: g.idx.length }));
}

/** Dec 17, 2026: append virtual "Office" column (from Agent Name) to Raw grid in memory → Office filter works everywhere. */
function withOfficeColumn(grid, cfg) {
  if (!grid.length) return grid;
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const h = grid[0].map(norm);
  const ai = cfg.HEADERS.AGENT.map(a => h.indexOf(norm(a))).find(i => i >= 0);
  if (ai == null || h.indexOf(norm(cfg.OFFICE_FILTER)) >= 0) return grid;
  return grid.map((r, i) => {
    if (!i) return r.concat(cfg.OFFICE_FILTER);
    const b = branchFor(r[ai], cfg);
    return r.concat(b ? b.name : (String(r[ai] || '').trim() ? 'No office' : ''));
  });
}

/** "(206) 555-1234" / "1-206-555-1234" → "2065551234"; '' if not a 10-digit US number. */
function cellDigits(s) {
  let d = String(s || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  return /^[2-9]\d{9}$/.test(d) ? d : '';
}

/** Records → {rows:[[first names, digits, office, agent]], review, people, shared, noCell, byOffice}. 1 row per number. */
function textList(records, cfg) {
  const byNum = {}, order = [], review = [], seenBad = {};
  let noCell = 0;
  const people = {};
  records.forEach(r => {
    const raw = String(r.cell || '').trim();
    if (!raw) { noCell++; return; }
    const d = cellDigits(raw);
    if (!d) {
      const k = r.name + '|' + raw;
      if (!seenBad[k]) { seenBad[k] = 1; review.push([r.name, raw, 'Not a 10-digit US number', String(r.row)]); }
      return;
    }
    const first = r.first || r.given || r.name;
    if (!byNum[d]) { byNum[d] = { names: [], keys: {}, agents: {} }; order.push(d); }
    const e = byNum[d], pk = (first + '|' + (r.last || '')).toLowerCase();
    people[pk + '|' + d] = 1;
    if (!e.keys[pk]) { e.keys[pk] = 1; if (e.names.indexOf(first) < 0) e.names.push(first); }
    e.agents[r.agent || ''] = (e.agents[r.agent || ''] || 0) + 1;
  });
  const offIdx = {};
  (cfg.BRANCHES || []).forEach((b, i) => { offIdx[b.name] = i; });
  const rows = order.map(d => {
    const e = byNum[d];
    const agent = Object.keys(e.agents).sort((a, b) => e.agents[b] - e.agents[a])[0];   // most policies on this number
    const b = branchFor(agent, cfg);
    return [listJoin(e.names), d, b ? b.name : (agent ? 'No office' : ''), agent];
  }).sort((x, y) => ((offIdx[x[2]] != null ? offIdx[x[2]] : 99) - (offIdx[y[2]] != null ? offIdx[y[2]] : 99)) || x[0].localeCompare(y[0]));
  const byOffice = {};
  rows.forEach(r => { const k = r[2] || '(blank)'; byOffice[k] = (byOffice[k] || 0) + 1; });
  return { rows, review, people: Object.keys(people).length, shared: rows.filter(r => r[0].indexOf('&') >= 0).length, noCell, byOffice };
}

/** Labels → [{office, idx:[label index...]}] in CONFIG.BRANCHES order, then 'No office'. Primary agent = first in "A / B". */
function officeGroups(labels, cfg) {
  const by = {}, NONE = 'No office';
  labels.forEach((h, i) => {
    const b = branchFor(String(h.agent || '').split(' / ')[0], cfg), k = b ? b.name : NONE;
    (by[k] = by[k] || []).push(i);
  });
  return (cfg.BRANCHES || []).map(b => b.name).concat(NONE).filter(k => by[k]).map(k => ({ office: k, idx: by[k] }));
}

/** Note text + link ranges: "Street spelling differs → See Address Fixes: Jane Kim, Min Ju" (names → Address Fixes rows). */
function noteText_(h, fx, labelIdx) {
  let text = h.note || '';
  const links = [];
  if (h.fixes && h.fixes.length) {
    text += (text ? ' → ' : '') + 'See Address Fixes: ';
    h.fixes.forEach((f, k) => {
      if (k) text += ', ';
      const row = fx && fx.rowOf[labelIdx + ':' + k];
      if (row) links.push({ start: text.length, end: text.length + f.name.length, url: '#gid=' + fx.gid + '&range=A' + row });
      text += f.name;
    });
  }
  return { text, links };
}

/**
 * Address Fixes tab: one row per POLICY whose address differs from the label address.
 * Person name → AgencyBloc policy page. Labels Row → jumps back to the label.
 * Returns {count, gid, rowOf: {"labelIdx:fixIdx": first sheet row}}.
 */
function writeFixes_(ss, labels, labelsGid) {
  const header = ['Person (click → AgencyBloc policy)', 'Policy ID', 'Issue', 'Their Address', 'Their Address 2', 'Their City',
                  'State', 'Zip', 'Likely Correct (most common)', 'Their Labels Row', 'Agent Name'];
  const rows = [], meta = [], rowOf = {};
  labels.forEach((h, i) => h.fixes.forEach((f, k) => f.policies.forEach(pol => {
    if (rowOf[i + ':' + k] == null) rowOf[i + ':' + k] = rows.length + 2;
    rows.push([f.name, pol.policyId, f.issue, pol.addr1, pol.addr2, pol.city, pol.state, pol.zip,
               f.compareTo, String(i + 2), pol.agent]);
    meta.push(pol);
  })));
  const sh = writeSheet_(ss, CONFIG.FIXES_SHEET, header, rows);
  const out = { count: rows.length, gid: sh.getSheetId(), rowOf };
  if (!rows.length) return out;

  const link = (text, url) => { const b = SpreadsheetApp.newRichTextValue().setText(text); if (url) b.setLinkUrl(url); return b.build(); };
  sh.getRange(2, 1, rows.length, 1).setRichTextValues(rows.map((r, k) => [link(r[0], meta[k].url)]));
  sh.getRange(2, 10, rows.length, 1).setRichTextValues(rows.map(r => [link(r[9], '#gid=' + labelsGid + '&range=A' + r[9])]));
  // Red = exact cells that disagree with the label address (Their Address, Their City) + Issue text.
  meta.forEach((pol, k) => {
    const r = k + 2, cells = [];
    if (pol.diffStreet) cells.push(4);
    if (pol.diffCity) cells.push(6);
    cells.forEach(c => sh.getRange(r, c).setFontColor(CONFIG.FIX_FONT).setFontWeight('bold').setBackground(CONFIG.FIX_FILL));
    if (cells.length) sh.getRange(r, 3).setFontColor(CONFIG.FIX_FONT);
  });
  sh.autoResizeColumns(1, header.length);
  return out;
}

// ===== PRINT: Avery 5160 Word (.docx) =====

const AVERY_5160 = {           // inches → points (72/in). Letter 8.5x11, 3 cols x 10 rows.
  COLS: 3, ROWS: 10,
  LABEL_W: 189, LABEL_H: 72,   // 2.625" x 1"
  GAP_W: 9,                    // 0.125" between columns
  MARGIN_TOP: 36, MARGIN_SIDE: 13.5,   // 0.5", 0.1875"
  MARGIN_BOTTOM: 12,           // Dec 16, 2026: was 30 → only 9 rows/page printed (user). 12 = 24pt slack; position unaffected (rows start at top margin)
  PAD_SIDE: 7,                 // text inset inside each label
};

/** Labels tab → [{row, agent, agents[], name, addr1, addr2, city, state, zip, print}] (reads what's on the tab, incl. manual edits). */
function readLabelsTab_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.OUTPUT_SHEET);
  if (!sh || sh.getLastRow() < 2) throw new Error('No labels yet. Run Build Labels first.');
  const v = sh.getDataRange().getValues();
  const h = v[0].map(x => String(x).trim().toLowerCase());
  const c = n => h.indexOf(n.toLowerCase());
  const col = { agent: c('Agent Name'), name: c('Full Name'), a1: c('Address'), a2: c('Address 2'), city: c('City'),
                state: c('State'), zip: c('Zip Code'), print: c('Print?') };
  if (col.name < 0 || col.a1 < 0) throw new Error('Labels tab is missing "Full Name" / "Address" headers.');
  const g = (r, i) => i < 0 ? '' : clean_(r[i]);
  return v.slice(1).map((r, i) => {
    const agent = g(r, col.agent);
    return { row: i + 2, agent, agents: agent ? agent.split(' / ').map(x => x.trim()) : [], name: g(r, col.name),
             addr1: g(r, col.a1), addr2: g(r, col.a2), city: g(r, col.city), state: g(r, col.state), zip: g(r, col.zip),
             print: col.print >= 0 && r[col.print] === true };
  }).filter(x => x.name || x.addr1);
}

/** For the print step: agents (by PRIMARY agent = first listed) with counts, total, ticked. */
function getPrintOptions() {
  const L = readLabelsTab_();
  const n = {};
  L.forEach(x => { const a = x.agents[0] || BLANK; n[a] = (n[a] || 0) + 1; });
  return {
    total: L.length,
    checked: L.filter(x => x.print).length,
    multiAgent: L.filter(x => x.agents.length > 1).length,
    agents: Object.keys(n).sort().map(a => { const b = branchFor(a, CONFIG); return { v: a, n: n[a], branch: b ? b.name : '' }; }),
  };
}

/** Agent name → branch from CONFIG.BRANCHES, or null. Match ignores case, punctuation, word order. */
function agentKey_(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean).sort().join(' '); }
function branchFor(agent, cfg) {
  const k = agentKey_(agent);
  if (!k) return null;
  return (cfg.BRANCHES || []).find(b => b.agents.some(a => agentKey_(a) === k)) || null;
}

/** Return-label batches: per branch, 1 company label per client label (by primary agent). unmatched = {agent: n}. */
function returnBatches(items, cfg) {
  const by = {}, unmatched = {};
  items.forEach(x => {
    const a = x.agents[0] || BLANK, b = branchFor(a, cfg);
    if (!b) { unmatched[a] = (unmatched[a] || 0) + 1; return; }
    (by[b.name] = by[b.name] || { branch: b, n: 0, agents: {} }).n++;
    by[b.name].agents[a] = 1;
  });
  return { batches: (cfg.BRANCHES || []).filter(b => by[b.name]).map(b => ({ branch: b, count: by[b.name].n, agents: Object.keys(by[b.name].agents) })), unmatched };
}

/**
 * opts = {mode: 'all'|'agent'|'checked', agents: [..], perAgentDoc: bool, align: 'BOTTOM'|'CENTER'|'TOP',
 *         startAt: 1-30, fontSize: 7-12, bold: bool (default false), outline: bool, returnLabels: bool, perOffice: bool}
 * Returns {docs: [{title, url, count, ...}], unmatched: ['Agent (n)', ...]}.
 * Returns [{title, url, count}].
 */
function printLabels(opts) {
  const L = readLabelsTab_();
  const start = Math.min(30, Math.max(1, parseInt(opts.startAt, 10) || 1));
  const font = Math.min(12, Math.max(7, parseInt(opts.fontSize, 10) || 10));
  const primary = x => x.agents[0] || BLANK;
  let pick = L;
  if (opts.mode === 'checked') pick = L.filter(x => x.print);
  if (opts.mode === 'agent') { const set = new Set(opts.agents || []); pick = L.filter(x => set.has(primary(x))); }
  if (!pick.length) throw new Error('No labels selected.');

  const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH.mm');   // no ':' (invalid in Windows file names)
  const batches = [];
  if (opts.perOffice) {   // Dec 15, 2026: 1 client Doc per office (branch), in CONFIG.BRANCHES order; agents w/o office last
    const by = {}, NONE = 'No office';
    pick.forEach(x => { const b = branchFor(primary(x), CONFIG), k = b ? b.name : NONE; (by[k] = by[k] || []).push(x); });
    (CONFIG.BRANCHES || []).map(b => b.name).concat(NONE).filter(k => by[k])
      .forEach(k => batches.push({ title: 'Labels 5160 - ' + k + ' - ' + stamp, items: by[k], office: k }));
  } else if (opts.mode === 'agent' && opts.perAgentDoc) {
    const by = {};
    pick.forEach(x => { (by[primary(x)] = by[primary(x)] || []).push(x); });
    Object.keys(by).sort().forEach(a => batches.push({ title: 'Labels 5160 - ' + a + ' - ' + stamp, items: by[a] }));
  } else {
    batches.push({ title: 'Labels 5160 - ' + (opts.mode === 'agent' ? (opts.agents || []).join(' / ').slice(0, 60)
                                              : opts.mode === 'checked' ? 'selected' : 'all') + ' - ' + stamp, items: pick });
  }
  const folder = (() => { try { return DriveApp.getFileById(SpreadsheetApp.getActiveSpreadsheet().getId()).getParents().next(); } catch (e) { return null; } })();   // .docx saved next to this sheet
  const align = opts.align || 'BOTTOM', outline = !!opts.outline, bold = opts.bold === true;   // Dec 15, 2026: bold off by default (user)
  const out = batches.map((b, i) => {   // "Start at #" (partial sheet) applies to the first Doc only
    const st = i === 0 ? start : 1;
    const doc = buildAveryDocx_(b.title, b.items.map(labelLines), { start: st, font, align, outline, bold }, folder);
    const agents = uniq_(b.items.map(primary)).join(' / ');
    return { title: b.title, url: doc.url, b64: doc.b64, count: b.items.length, agents, start: st, office: b.office || '' };
  });
  if (opts.returnLabels) {   // Dec 15, 2026: company return labels, separate Doc per branch, always start at label 1
    const rb = returnBatches(pick, CONFIG);
    rb.batches.forEach(x => {
      const title = 'Return labels 5160 - ' + x.branch.name + ' - ' + stamp;
      const doc = buildAveryDocx_(title, Array(x.count).fill(x.branch.lines), { start: 1, font: CONFIG.RETURN_FONT, align, outline, bold }, folder);
      const r = { title, url: doc.url, b64: doc.b64, count: x.count, agents: x.agents.join(' / '), start: 1, ret: true, office: x.branch.name };
      const at = out.map(d => d.office).lastIndexOf(x.branch.name);   // per office: client Doc then its return Doc
      if (at >= 0) out.splice(at + 1, 0, r); else out.push(r);
    });
    out.unmatched = Object.keys(rb.unmatched).map(a => a + ' (' + rb.unmatched[a] + ')');
  }
  writePrintLog_(out, { mode: opts.mode, align, font: font + (bold ? ' bold' : ''), outline });
  return { docs: out, unmatched: out.unmatched || [] };
}

/** "Printed Labels" tab: one row per Doc, newest on top, Doc title links to the Doc. */
function writePrintLog_(docs, o) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const head = ['Created', 'Word file (click → Drive → Download)', 'Labels', 'Sheets', 'Which', 'Agent(s)', 'Text position', 'Start at #', 'Font', 'Outlines'];
  let sh = ss.getSheetByName(CONFIG.PRINT_LOG_SHEET);
  if (!sh) {
    sh = ss.insertSheet(CONFIG.PRINT_LOG_SHEET);
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold').setBackground('#e8eaed');
    sh.setFrozenRows(1);
    sh.setColumnWidth(2, 340); sh.setColumnWidth(6, 220);
  }
  const which = { all: 'All', agent: 'By agent', checked: 'Ticked rows' }[o.mode] || o.mode;
  const pos = { BOTTOM: 'Bottom', CENTER: 'Middle', TOP: 'Top' }[o.align] || o.align;
  const now = new Date();
  const rows = docs.map(d => [now, d.title, d.count, Math.ceil((d.count + d.start - 1) / 30), d.ret ? 'Return (company)' : which, d.agents, pos, d.start,
    d.ret ? CONFIG.RETURN_FONT + (o.font.indexOf('bold') > 0 ? ' bold' : '') : o.font, o.outline ? 'Yes' : 'No']);
  sh.insertRowsAfter(1, rows.length);
  sh.getRange(2, 1, rows.length, head.length).setValues(rows).setBackground(null).setFontWeight('normal');
  sh.getRange(2, 1, rows.length, 1).setNumberFormat('yyyy-mm-dd hh:mm');
  sh.getRange(2, 2, rows.length, 1).setRichTextValues(docs.map(d =>
    [SpreadsheetApp.newRichTextValue().setText(d.title + '.docx').setLinkUrl(d.url).build()]));
}

/**
 * Dec 16, 2026: output switched Google Doc → Word .docx (user: Google Docs layout didn't fit 5160).
 * Same result as Word: Mailings > Labels > Avery US Letter 5160 > mail merge > Finish & Merge.
 * Rows are EXACTLY 1" (Word hRule=exact) → always 10 rows x 3 per page. Returns {id, url, b64}.
 */
function buildAveryDocx_(title, labels, o, folder) {
  const parts = averyDocxParts(labels, o);
  const blobs = Object.keys(parts).map(n => Utilities.newBlob(parts[n], 'application/xml', n));
  const docx = Utilities.zip(blobs, title + '.docx')
    .setContentType('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  const f = folder ? folder.createFile(docx) : DriveApp.createFile(docx);
  // Dec 17, 2026: uc?export=download link gave "403" (user; likely several Google accounts signed in) →
  // dialog downloads the file itself from b64; sheet links go to the Drive file page.
  return { id: f.getId(), url: f.getUrl(), b64: Utilities.base64Encode(docx.getBytes()) };
}

// ===== CORE (pure; no Sheets calls — testable) =====

/**
 * .docx files (as strings) for Avery 5160. Twips (1/1440"): label 2.625" = 3780, gap 0.125" = 180, row 1" = 1440,
 * top margin 0.5" = 720, side 0.1875" = 270 → 270 + 3*3780 + 2*180 + 270 = 12240 = 8.5".
 * o = {start, font (pt), bold, align: BOTTOM|CENTER|TOP, outline}. labels = [[line, ...], ...].
 */
function averyDocxParts(labels, o) {
  const T = { LABEL: 3780, GAP: 180, ROW: 1440, TOP: 720, SIDE: 270, INDENT: 115 };   // INDENT 0.08" = "indent all fields a little"
  const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const va = { BOTTOM: 'bottom', CENTER: 'center', TOP: 'top' }[o.align] || 'bottom';
  const sz = Math.round((o.font || 10) * 2);
  const rpr = '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>' + (o.bold ? '<w:b/>' : '') +
              '<w:sz w:val="' + sz + '"/><w:szCs w:val="' + sz + '"/></w:rPr>';
  const para = (text, last) => '<w:p><w:pPr><w:spacing w:before="0" w:after="' + (last && va === 'bottom' ? 80 : 0) +
    '" w:line="240" w:lineRule="auto"/><w:ind w:left="' + T.INDENT + '" w:right="72"/>' + rpr + '</w:pPr>' +
    (text ? '<w:r>' + rpr + '<w:t xml:space="preserve">' + esc(text) + '</w:t></w:r>' : '') + '</w:p>';
  const cell = (w, lines) => '<w:tc><w:tcPr><w:tcW w:w="' + w + '" w:type="dxa"/><w:vAlign w:val="' + va + '"/></w:tcPr>' +
    (lines && lines.length ? lines.map((t, i) => para(t, i === lines.length - 1)).join('') : '<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr></w:p>') + '</w:tc>';
  const gap = '<w:tc><w:tcPr><w:tcW w:w="' + T.GAP + '" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr></w:p></w:tc>';
  const rows = layoutCells(labels, o.start || 1, 3).map(r =>
    '<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="' + T.ROW + '" w:hRule="exact"/></w:trPr>' +
    cell(T.LABEL, r[0]) + gap + cell(T.LABEL, r[1]) + gap + cell(T.LABEL, r[2]) + '</w:tr>').join('');
  const b = o.outline ? 'single" w:sz="4" w:space="0" w:color="9E9E9E' : 'nil';
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(k => '<w:' + k + ' w:val="' + b + '"/>').join('');
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const doc = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ' + W + '><w:body>' +
    '<w:tbl><w:tblPr><w:tblW w:w="' + (3 * T.LABEL + 2 * T.GAP) + '" w:type="dxa"/><w:tblLayout w:type="fixed"/>' +
    '<w:tblBorders>' + borders + '</w:tblBorders><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="0" w:type="dxa"/>' +
    '<w:bottom w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar><w:tblLook w:val="0000"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="' + T.LABEL + '"/><w:gridCol w:w="' + T.GAP + '"/><w:gridCol w:w="' + T.LABEL + '"/>' +
    '<w:gridCol w:w="' + T.GAP + '"/><w:gridCol w:w="' + T.LABEL + '"/></w:tblGrid>' + rows + '</w:tbl>' +
    '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr></w:p>' +   // Word needs a paragraph after a table; 1pt
    '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="' + T.TOP + '" w:right="' + T.SIDE + '" w:bottom="0" w:left="' + T.SIDE +
    '" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>';
  return {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': doc,
  };
}

/** "Washington" / "washington" / "WA" → "WA"; unknown values kept as typed. */
function stateAbbr(s) {
  const t = String(s || '').trim(), u = t.toUpperCase();
  if (STATE_ABBR[u]) return STATE_ABBR[u];
  return /^[A-Z]{2}$/.test(u) ? u : t;
}

const STATE_ABBR = { ALABAMA: 'AL', ALASKA: 'AK', ARIZONA: 'AZ', ARKANSAS: 'AR', CALIFORNIA: 'CA', COLORADO: 'CO',
  CONNECTICUT: 'CT', DELAWARE: 'DE', 'DISTRICT OF COLUMBIA': 'DC', FLORIDA: 'FL', GEORGIA: 'GA', HAWAII: 'HI', IDAHO: 'ID',
  ILLINOIS: 'IL', INDIANA: 'IN', IOWA: 'IA', KANSAS: 'KS', KENTUCKY: 'KY', LOUISIANA: 'LA', MAINE: 'ME', MARYLAND: 'MD',
  MASSACHUSETTS: 'MA', MICHIGAN: 'MI', MINNESOTA: 'MN', MISSISSIPPI: 'MS', MISSOURI: 'MO', MONTANA: 'MT', NEBRASKA: 'NE',
  NEVADA: 'NV', 'NEW HAMPSHIRE': 'NH', 'NEW JERSEY': 'NJ', 'NEW MEXICO': 'NM', 'NEW YORK': 'NY', 'NORTH CAROLINA': 'NC',
  'NORTH DAKOTA': 'ND', OHIO: 'OH', OKLAHOMA: 'OK', OREGON: 'OR', PENNSYLVANIA: 'PA', 'RHODE ISLAND': 'RI',
  'SOUTH CAROLINA': 'SC', 'SOUTH DAKOTA': 'SD', TENNESSEE: 'TN', TEXAS: 'TX', UTAH: 'UT', VERMONT: 'VT', VIRGINIA: 'VA',
  WASHINGTON: 'WA', 'WEST VIRGINIA': 'WV', WISCONSIN: 'WI', WYOMING: 'WY', 'PUERTO RICO': 'PR', GUAM: 'GU' };

/** One label → lines: Name / street (+ Address 2 on same line if it fits, else own line) / City, ST ZIP. */
function labelLines(x) {
  const lines = [];
  if (x.name) lines.push(x.name);
  const street = [x.addr1, x.addr2].filter(Boolean).join(' ');
  if (street.length <= 34 || !x.addr2) lines.push(street); else { lines.push(x.addr1); lines.push(x.addr2); }
  const st = stateAbbr(x.state);
  const zip = x.zip ? formatZip(x.zip) : '';
  lines.push([x.city ? x.city + ',' : '', st, zip].filter(Boolean).join(' '));
  return lines.filter(Boolean);
}

/** Labels → rows of 3 cells, first (start-1) cells blank (reuse a partly used sheet). */
function layoutCells(labels, start, cols) {
  const flat = new Array(Math.max(0, start - 1)).fill(null).concat(labels);
  const rows = [];
  for (let i = 0; i < flat.length; i += cols) {
    const r = flat.slice(i, i + cols);
    while (r.length < cols) r.push(null);
    rows.push(r);
  }
  return rows;
}

/**
 * Full Name = TRIM(First Middle Last). Needs First and/or Last Name headers.
 * Existing "Full Name" column → refilled in place (blank result keeps old value); else new column B.
 * Returns {insert, col (0-based), values (header first)} or null.
 */
function fullNameColumn(grid, cfg) {
  const norm = x => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const h = grid[0].map(norm);
  const find = k => { let i = -1; cfg.HEADERS[k].some(a => (i = h.indexOf(norm(a))) >= 0); return i; };
  const f = find('FIRST'), m = find('MIDDLE'), l = find('LAST');
  if (f < 0 && l < 0) return null;
  const existing = h.indexOf('fullname');
  const cell = (r, i) => i < 0 ? '' : String(r[i] == null ? '' : r[i]);
  const values = ['Full Name'].concat(grid.slice(1).map(r => {
    const v = [cell(r, f), cell(r, m), cell(r, l)].join(' ').replace(/\s+/g, ' ').trim();
    return v || (existing >= 0 ? cell(r, existing) : '');
  }));
  return existing >= 0 ? { insert: false, col: existing, values } : { insert: true, col: 1, values };
}

/** Grid with Full Name column added/refilled (see fullNameColumn). */
function addFullName(grid, cfg) {
  const fn = fullNameColumn(grid, cfg);
  if (!fn) return grid;
  return grid.map((r, i) => {
    const o = r.slice();
    if (fn.insert) o.splice(fn.col, 0, fn.values[i]); else o[fn.col] = fn.values[i];
    return o;
  });
}

/** Index of header row: first of top 15 rows with an Address header + a name header. */
function findHeaderRow(rows, cfg) {
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const has = (h, k) => cfg.HEADERS[k].some(a => h.indexOf(norm(a)) >= 0);
  for (let i = 0; i < Math.min(15, rows.length); i++) {
    const h = (rows[i] || []).map(norm);
    if (has(h, 'ADDR1') && (has(h, 'LAST') || has(h, 'FULL'))) return i;
  }
  return -1;
}

/** [{label, idx}] for configured filters present in header. */
function filterColumns(header, cfg) {
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const h = header.map(norm);
  return cfg.FILTERS.map(l => ({ label: l, idx: h.indexOf(norm(l)) })).filter(f => f.idx >= 0);
}

/** Keep rows matching ALL filters (OR within a filter). Returns [{r, i}] (i = index in body). */
function filterRows(body, header, sel, cfg, age, today) {
  const active = filterColumns(header, cfg)
    .filter(f => Array.isArray(sel[f.label]))
    .map(f => ({ idx: f.idx, set: new Set(sel[f.label]) }));
  const dobCol = resolveColumns(header, cfg).DOB;
  const useAge = age && age.mode && dobCol != null;
  const out = [];
  body.forEach((r, i) => {
    if (!r.some(v => String(v).trim())) return;
    if (!active.every(f => f.set.has(clean_(r[f.idx]) || BLANK))) return;
    if (useAge && !ageMatches(parseDate(r[dobCol]), age, today || new Date())) return;
    out.push({ r, i });
  });
  return out;
}

// ===== RELATIONSHIPS =====

function findRelHeaderRow(rows, cfg) {
  const norm = x => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  for (let i = 0; i < Math.min(15, rows.length); i++) {
    const h = (rows[i] || []).map(norm);
    if (h.indexOf(norm(cfg.REL_HEADERS.ID[0])) >= 0 && h.indexOf(norm(cfg.REL_HEADERS.R_ID[0])) >= 0) return i;
  }
  return -1;
}

/** Identity keys for one person: ID, name+DOB, name+phone (10 digits). Same person if any key matches. */
/**
 * Identity keys for one person: ID, First+Last+DOB, First+Last+phone (10 digits). Same person if any key matches.
 * Middle name: returned as .mi (initial); matching requires middle initials to agree when BOTH sides have one.
 */
function identityKeys(id, first, middle, last, dob, phones) {
  const keys = [];
  const up = x => String(x || '').toUpperCase().replace(/[^A-Z]/g, '');
  const f = up(first), l = up(last);
  if (id) keys.push('ID:' + String(id).trim());
  const d = parseDate(dob);
  if (f && l && d) keys.push('ND:' + f + '|' + l + '|' + d.y + '-' + d.m + '-' + d.d);
  (phones || []).forEach(p => {
    const digits = String(p || '').replace(/\D/g, '').slice(-10);
    if (f && l && digits.length === 10) keys.push('NP:' + f + '|' + l + '|' + digits);
  });
  keys.mi = up(middle).slice(0, 1);
  return uniqKeys_(keys);
}
function uniqKeys_(keys) { const mi = keys.mi; const o = keys.filter((k, i) => keys.indexOf(k) === i); o.mi = mi; return o; }

/**
 * Relationship report → union-find of people connected by "same person" or "has a relationship"
 * (every relationship type; chains A–B–C = one group). rows[0] = header.
 * Returns {has, find, union, deceased:Set(keys), mid:Map(key→Set(initials)), links, rows, deceasedCount}.
 */
function buildRelGraph(rows, cfg) {
  const norm = x => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const h = rows[0].map(norm);
  const col = k => { let i = -1; cfg.REL_HEADERS[k].some(a => (i = h.indexOf(norm(a))) >= 0); return i; };
  const phoneCols = cfg.REL_HEADERS.PHONES.map(a => h.indexOf(norm(a))).filter(i => i >= 0);
  const c = {};
  ['ID', 'FIRST', 'MIDDLE', 'LAST', 'DOB', 'DECEASED', 'R_ID', 'R_FIRST', 'R_MIDDLE', 'R_LAST', 'R_DOB'].forEach(k => c[k] = col(k));
  const v = (r, i) => i < 0 ? '' : clean_(r[i]);

  const parent = new Map();
  const find = k => { let x = k; while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const add = k => { if (!parent.has(k)) parent.set(k, k); };
  const union = (a, b) => { add(a); add(b); const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  const mid = new Map();
  const noteMid = ks => ks.forEach(k => { if (ks.mi && k.indexOf('ID:') !== 0) { if (!mid.has(k)) mid.set(k, new Set()); mid.get(k).add(ks.mi); } });
  const deceased = new Set();
  let links = 0, n = 0, dc = 0;

  rows.slice(1).forEach(r => {
    if (!r.some(x => String(x).trim())) return;
    n++;
    const ik = identityKeys(v(r, c.ID), v(r, c.FIRST), v(r, c.MIDDLE), v(r, c.LAST), v(r, c.DOB), phoneCols.map(i => v(r, i)));
    if (!ik.length) return;
    ik.forEach(k => union(ik[0], k));
    noteMid(ik);
    if (v(r, c.DECEASED)) { if (!ik.some(k => deceased.has(k))) dc++; ik.forEach(k => deceased.add(k)); }
    const rk = identityKeys(v(r, c.R_ID), v(r, c.R_FIRST), v(r, c.R_MIDDLE), v(r, c.R_LAST), v(r, c.R_DOB), []);
    if (rk.length) { rk.forEach(k => union(rk[0], k)); noteMid(rk); union(ik[0], rk[0]); links++; }
  });
  return { has: k => parent.has(k), find, union, deceased, mid, links, rows: n, deceasedCount: dc };
}

/** Tag each record with _fam (relationship group) and _deceased. Unknown people → their own group. */
function applyRelationships(records, g) {
  let matched = 0;
  const keysOf = r => identityKeys(r.id, r.first || r.given, r.middle, r.last, r.dob, r.phones || [r.phone]);
  // A name key matches only if middle initials don't conflict (both present and different → no match).
  const known = ks => ks.filter(k => g.has(k) && (!ks.mi || !g.mid.has(k) || g.mid.get(k).has(ks.mi)));
  records.forEach(r => {           // same person across rows/keys
    const kn = known(keysOf(r));
    for (let i = 1; i < kn.length; i++) g.union(kn[0], kn[i]);
  });
  records.forEach(r => {
    const keys = keysOf(r);
    const kn = known(keys);
    if (kn.length) matched++;
    r._fam = kn.length ? 'F:' + g.find(kn[0]) : 'SOLO:' + (keys[0] || personKey_(r));
    r._deceased = kn.some(k => g.deceased.has(k));
  });
  return { matched };
}

/** Records → {alive, deceased}. Deceased if Relationship report Deceased Date (r._deceased) or a status column says so. */
function splitDeceased(records) {
  const dead = {};
  records.forEach(r => {
    const why = r._deceased ? 'Relationship report Deceased Date' : r._statusDeceased ? 'Status column' : '';
    if (why) dead[personKey_(r)] = dead[personKey_(r)] || why;
  });
  const alive = [], deceased = [];
  records.forEach(r => {
    const why = dead[personKey_(r)];
    if (why) { r._decWhy = why; deceased.push(r); } else alive.push(r);
  });
  return { alive, deceased };
}

// ===== AGE (keep in sync with Dialog.html) =====

/** "1/5/1960", "01-05-60", "1960-01-05" → {y, m, d} (m 1-12) or null. 2-digit year → 19xx/20xx (never future). */
function parseDate(v) {
  const s = String(v == null ? '' : v).trim();
  let y, m, d, k;
  if ((k = s.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/))) { y = +k[1]; m = +k[2]; d = +k[3]; }
  else if ((k = s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2}|\d{4})(\D|$)/))) {
    m = +k[1]; d = +k[2]; y = +k[3];
    if (k[3].length === 2) { const cy = new Date().getFullYear() % 100; y += y > cy ? 1900 : 2000; }
  } else return null;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900) return null;
  return { y, m, d };
}

/** Whole years old on `today`. */
function ageOn(dob, today) {
  let a = today.getFullYear() - dob.y;
  const tm = today.getMonth() + 1, td = today.getDate();
  if (tm < dob.m || (tm === dob.m && td < dob.d)) a--;
  return a;
}

/**
 * age = {mode, a, b, months}
 *  under: age < a · equal: age = a · over: age > a · between: a ≤ age ≤ b (inclusive)
 *  turning: turns `a` (e.g. 65) after today and within `months` months from today
 * No/invalid DOB → excluded whenever an age filter is on.
 */
function ageMatches(dob, age, today) {
  if (!dob) return false;
  const n = ageOn(dob, today);
  const a = Number(age.a), b = Number(age.b);
  switch (age.mode) {
    case 'under':   return n < a;
    case 'equal':   return n === a;
    case 'over':    return n > a;
    case 'between': return n >= Math.min(a, b) && n <= Math.max(a, b);
    case 'turning': {
      const bday = new Date(dob.y + a, dob.m - 1, dob.d);                   // a-th birthday (Feb 29 → Mar 1)
      const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate());
      const end = new Date(t0.getFullYear(), t0.getMonth() + Number(age.months), t0.getDate());
      return bday > t0 && bday <= end;
    }
    default: return true;
  }
}

/** Header row → {FIRST: idx, ...}. Header match wins; else FALLBACK letter; else null. */
function resolveColumns(header, cfg) {
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const h = header.map(norm);
  const out = {};
  Object.keys(cfg.HEADERS).forEach(k => {
    let idx = -1;
    cfg.HEADERS[k].some(alias => (idx = h.indexOf(norm(alias))) >= 0);
    if (idx < 0 && cfg.FALLBACK[k]) idx = letterToIndex_(cfg.FALLBACK[k]);
    out[k] = idx >= 0 ? idx : null;
  });
  // Full Name not needed when First+Last exist.
  if (out.FIRST != null && out.LAST != null) delete out.FULL;
  return out;
}

/** Adds given / last / name. Uses First/Middle/Last if present, else splits Full Name (last word = last name). */
function toPerson(r, cfg) {
  let given, last;
  if (r.first || r.last) {
    given = [r.first, cfg.INCLUDE_MIDDLE ? r.middle : ''].filter(Boolean).join(' ');
    last = r.last;
  } else {
    const parts = (r.full || '').split(' ').filter(Boolean);
    last = parts.length > 1 ? parts.pop() : '';
    given = cfg.INCLUDE_MIDDLE ? parts.join(' ') : (parts[0] || '');   // "David M Ju" → "David Ju"
  }
  r.given = given;
  r.last = last;
  r.name = [given, last].filter(Boolean).join(' ');
  return r;
}

/**
 * People → label name.
 *  same last:  "David & Jane Ju", "David, Jane & Min Ju"
 *  different:  "David Ju & Jane Kim"
 *  mixed:      "David & Min Ju & Jane Kim"
 */
function formatNames(people) {
  const seen = {};
  const byLast = [];
  const idx = {};
  people.forEach(p => {
    if (!p.name) return;
    const nk = p.name.toUpperCase();
    if (seen[nk]) return;
    seen[nk] = true;
    const lk = p.last ? p.last.toUpperCase() : '\u0000' + nk; // no last name → own group
    if (idx[lk] == null) { idx[lk] = byLast.length; byLast.push({ last: p.last, givens: [] }); }
    byLast[idx[lk]].givens.push(p.given);
  });
  const groups = byLast.map(g => {
    const givens = g.givens.filter(Boolean);
    return [listJoin(givens), g.last].filter(Boolean).join(' ');
  });
  return { text: groups.length <= 2 ? groups.join(' & ') : groups.slice(0, -1).join(', ') + ' & ' + groups[groups.length - 1],
           count: Object.keys(seen).length };
}

/** AgencyBloc link for a row: its Policy ID page, else Individual page, else ''. */
function linkFor(r, cfg) {
  if (r.policyId) return cfg.POLICY_LINK_TEMPLATE.replace('{id}', encodeURIComponent(r.policyId));
  if (r.id) return cfg.LINK_TEMPLATE.replace('{id}', encodeURIComponent(r.id));
  return '';
}

function personKey_(r) {
  if (r.id) return 'ID:' + r.id;
  const d = parseDate(r.dob);
  return 'N:' + (r.name || '').toUpperCase() + (d ? '|' + d.y + '-' + d.m + '-' + d.d : '');
}

/**
 * Every policy row of one person that needs fixing (address ≠ label address; tie → all their rows).
 * Deduped by Policy ID. Each: {policyId, url, addr fields, diffStreet, diffCity}.
 */
function fixPolicies(recs, pk, v, cfg) {
  const seen = {};
  const out = [];
  recs.forEach(r => {
    if (personKey_(r) !== pk) return;
    const diffStreet = r._street !== v.majority.street, diffCity = r._city !== v.majority.city;
    if (!v.tie && !diffStreet && !diffCity) return;
    const k = r.policyId || ('ROW:' + r.row);
    if (seen[k]) return;
    seen[k] = true;
    out.push({ policyId: r.policyId, agent: r.agent || '', url: linkFor(r, cfg), addr1: r.addr1, addr2: r.addr2, city: r.city,
               state: r.state, zip: formatZip(r.zip), diffStreet, diffCity });
  });
  return out;
}

/**
 * Group a household's rows by address variant (street + city), counting unique people.
 * Majority variant = label address; people on other variants = need fixing in AgencyBloc.
 */
function addressVariants(recs) {
  const vars = [];
  const byV = {};
  recs.forEach(r => {
    const k = r._street + '|' + r._city;
    if (!byV[k]) { byV[k] = { street: r._street, city: r._city, recs: [], people: {} }; vars.push(byV[k]); }
    byV[k].recs.push(r);
    byV[k].people[personKey_(r)] = r;
  });
  const size = v => Object.keys(v.people).length;
  const sorted = vars.slice().sort((a, b) => size(b) - size(a));  // stable: ties keep first-seen order
  const majority = sorted[0];
  const tie = sorted.length > 1 && size(sorted[1]) === size(majority);
  const minority = [];
  const seen = {};
  // Tie: can't tell which spelling is right → list everyone so all can be checked.
  (tie ? sorted : sorted.slice(1)).forEach(v => Object.keys(v.people).forEach(pk => {
    if (seen[pk]) return;   // person listed once; fixPolicies() keeps only their rows that differ
    seen[pk] = true;
    minority.push({ rec: v.people[pk], pk });
  }));
  return { majority, minority, tie };
}

/** Unique Agent Names of a label's rows, most policy rows first (ties: A→Z). */
function agentsOf(recs) {
  const n = {};
  recs.forEach(r => { if (r.agent) n[r.agent] = (n[r.agent] || 0) + 1; });
  return Object.keys(n).sort((a, b) => n[b] - n[a] || (a < b ? -1 : 1));
}

function listJoin(a) {
  if (a.length <= 2) return a.join(' & ');
  return a.slice(0, -1).join(', ') + ' & ' + a[a.length - 1];
}

/**
 * Same label ONLY when the normalized address is identical (ZIP5 + house # + street + unit + city).
 * Near-matches (street typo ≤ FUZZY_MAX_EDITS letters, or same street but different city) are NOT
 * combined: they stay separate labels, get flagged, and their people go to the Address Fixes tab.
 */
function groupHouseholds(records, cfg, opts) {
  opts = opts || {};
  const groups = [];          // {key, parts, recs[]}
  const byKey = {};
  const byLoose = {};         // zip|house|unit → [group]
  const parent = [];          // union-find over group index: near-match clusters
  const find = i => parent[i] === i ? i : (parent[i] = find(parent[i]));
  const review = [];
  let skipped = 0;

  records.forEach(rec => {
    if (!rec.addr1 && !rec.addr2) {
      skipped++;
      review.push(['Missing address — not labeled', rec.name, '', '', rec.city, rec.state, rec.zip, String(rec.row)]);
      return;
    }
    const p = parseAddress(rec);
    let g = byKey[p.key];
    if (!g) {
      g = { idx: groups.length, key: p.key, parts: p, recs: [] };
      groups.push(g);
      parent.push(g.idx);
      byKey[p.key] = g;
      // Near-match detection (flag only, never merge)
      (byLoose[p.loose] || []).forEach(cand => {
        const sameStreet = cand.parts.street === p.street;   // → city differs
        const typo = cfg.FUZZY_MAX_EDITS > 0 && p.house &&
          p.street.length >= cfg.FUZZY_MIN_LENGTH && cand.parts.street.length >= cfg.FUZZY_MIN_LENGTH &&
          sameNumbers_(cand.parts.street, p.street) &&
          levenshtein(cand.parts.street, p.street) <= cfg.FUZZY_MAX_EDITS;
        if (sameStreet || typo) parent[find(g.idx)] = find(cand.idx);
      });
      (byLoose[p.loose] = byLoose[p.loose] || []).push(g);
    }
    rec._street = p.street;
    rec._city = normCity(rec.city);
    rec._group = g.idx;
    g.recs.push(rec);
    if (!rec.name) review.push(['Missing name', '', rec.addr1, rec.addr2, rec.city, rec.state, rec.zip, String(rec.row)]);
  });

  // Label units: whole address group, or (with relationship report) one unit per relationship group.
  const units = [];
  const unitsOfGroup = {};
  let relSplit = 0;
  groups.forEach(g => {
    let parts = [g.recs];
    if (opts.useRel) {
      const byFam = {}, order = [];
      g.recs.forEach(r => { if (!byFam[r._fam]) { byFam[r._fam] = []; order.push(r._fam); } byFam[r._fam].push(r); });
      parts = order.map(f => byFam[f]);
      if (parts.length > 1) relSplit += parts.length - 1;
    }
    unitsOfGroup[g.idx] = parts.map(recs => {
      const u = { idx: units.length, g, recs };
      recs.forEach(r => { r._unit = u.idx; });
      units.push(u);
      return u;
    });
  });
  // Sort labels by primary Agent Name (branch hand-out); stable within an agent.
  units.forEach(u => { u.agents = agentsOf(u.recs); u.ord = u.idx; });
  units.sort((a, b) => {
    const x = (a.agents[0] || '\uffff').toUpperCase(), y = (b.agents[0] || '\uffff').toUpperCase();
    return x < y ? -1 : x > y ? 1 : a.ord - b.ord;
  });
  units.forEach((u, i) => { u.idx = i; u.recs.forEach(r => { r._unit = i; }); });
  const rowsOf = gs => [].concat.apply([], gs.map(g => unitsOfGroup[g.idx].map(u => u.idx + 2)));

  // Clusters of near-matching addresses → majority address = likely correct; others → Address Fixes.
  const clusters = {};
  groups.forEach(g => { const c = find(g.idx); (clusters[c] = clusters[c] || []).push(g); });
  const fixesByUnit = {}, nearNote = {};
  Object.keys(clusters).forEach(c => {
    const gs = clusters[c];
    if (gs.length < 2) return;
    const recs = [].concat.apply([], gs.map(g => g.recs));
    const v = addressVariants(recs);
    const best = pickBestAddress_(v.majority.recs);
    const correct = [best.addr1, best.addr2].filter(Boolean).join(' ') + ', ' + best.city + ' ' + best.state + ' ' + formatZip(best.zip);
    v.minority.forEach(x => {
      const pols = fixPolicies(recs, x.pk, v, cfg);
      if (!pols.length) return;
      const ui = x.rec._unit;
      (fixesByUnit[ui] = fixesByUnit[ui] || []).push({
        name: x.rec.name || ('ID ' + x.rec.id),
        id: x.rec.id,
        policies: pols,
        compareTo: correct,
        issue: v.tie ? 'Addresses disagree (tie) — confirm which is correct'
          : [x.rec._street !== v.majority.street ? 'Street spelling' : '', x.rec._city !== v.majority.city ? 'City' : '']
              .filter(Boolean).join(' + ') + ' differs',
      });
    });
    gs.forEach(g => {
      const others = gs.filter(o => o !== g);
      const why = uniq_(others.map(o => o.parts.street !== g.parts.street ? 'street spelling differs' : 'city differs'));
      nearNote[g.idx] = 'NOT combined — possibly same address as Labels row ' + rowsOf(others).join(', ') +
        ' (' + why.join(', ') + ')' + (v.tie ? '; tie' : '');
    });
  });

  const labels = units.map(u => {
    const n = formatNames(u.recs);
    const notes = [];
    let color = '';
    if (n.count > cfg.MAX_PEOPLE) {
      notes.push(n.count + ' people at this address (>' + cfg.MAX_PEOPLE + ')');
      color = cfg.HIGHLIGHT_MAX;
    }
    if (nearNote[u.g.idx]) { notes.push(nearNote[u.g.idx]); if (!color) color = cfg.HIGHLIGHT_OTHER; }
    const sibs = unitsOfGroup[u.g.idx].filter(o => o !== u);
    if (sibs.length) notes.push('Same address as Labels row ' + sibs.map(o => o.idx + 2).join(', ') + ' — no relationship on file, separate label');
    // Dec 17, 2026: flag only when the agents are in DIFFERENT offices (user: Kim, Sng + Pak, Kwang = same branch).
    const offs = uniq_(u.agents.map(a => { const br = branchFor(a, cfg); return br ? br.name : a; }));
    if (offs.length > 1) { notes.push('Multiple offices (' + u.agents.join(' / ') + ') — choose one branch'); if (!color) color = cfg.HIGHLIGHT_OTHER; }
    const best = pickBestAddress_(u.recs);
    return {
      agent: u.agents.join(' / '),
      names: n.text, count: n.count,
      addr1: best.addr1, addr2: best.addr2,
      city: best.city, state: best.state, zip: formatZip(best.zip),
      note: notes.join('; '), color, fixes: fixesByUnit[u.idx] || [],
      rows: u.recs.map(r => r.row).join(', '),
    };
  });

  return { labels, review, skipped, relSplit };
}

const SUFFIX = {
  STREET: 'ST', STR: 'ST', ST: 'ST', AVENUE: 'AVE', AV: 'AVE', AVE: 'AVE',
  ROAD: 'RD', RD: 'RD', DRIVE: 'DR', DR: 'DR', BOULEVARD: 'BLVD', BLVD: 'BLVD',
  LANE: 'LN', LN: 'LN', COURT: 'CT', CT: 'CT', PLACE: 'PL', PL: 'PL',
  CIRCLE: 'CIR', CIR: 'CIR', TERRACE: 'TER', TER: 'TER', PARKWAY: 'PKWY', PKWY: 'PKWY',
  HIGHWAY: 'HWY', HWY: 'HWY', TRAIL: 'TRL', TRL: 'TRL', WAY: 'WAY', SQUARE: 'SQ', SQ: 'SQ',
  EXPRESSWAY: 'EXPY', FREEWAY: 'FWY', PLAZA: 'PLZ', POINT: 'PT', CROSSING: 'XING',
  NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W',
  NORTHEAST: 'NE', NORTHWEST: 'NW', SOUTHEAST: 'SE', SOUTHWEST: 'SW',
  FIRST: '1ST', SECOND: '2ND', THIRD: '3RD', FOURTH: '4TH', FIFTH: '5TH',
  SIXTH: '6TH', SEVENTH: '7TH', EIGHTH: '8TH', NINTH: '9TH', TENTH: '10TH',
  MOUNT: 'MT', SAINT: 'ST', FORT: 'FT',
};
const UNIT_WORDS = ['APARTMENT', 'APT', 'UNIT', 'SUITE', 'STE', 'NO', 'NUM', 'NUMBER', 'RM', 'ROOM', '#'];
const UNIT_RE = /^(APARTMENT|APT|UNIT|SUITE|STE|RM|ROOM)([0-9][0-9A-Z]*)$/;
const FLOOR_BLDG = { FLOOR: 'FL', FL: 'FL', FLR: 'FL', BUILDING: 'BLDG', BLDG: 'BLDG' };

/** "Ft. Lee" / "Fort Lee" → "FTLEE" (same abbreviations as streets). */
function normCity(c) {
  return String(c || '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean)
    .map(t => SUFFIX[t] || t).join('');
}

/** Returns {key, loose, house, street, unit, zip5}. */
function parseAddress(rec) {
  let s = (rec.addr1 + ' ' + rec.addr2).toUpperCase()
    .replace(/P\s*\.?\s*O\s*\.?\s*BOX/g, ' POBOX ')
    .replace(/POST OFFICE BOX/g, ' POBOX ')
    .replace(/#/g, ' # ')
    .replace(/[.,;:'"()]/g, ' ')
    .replace(/\s+-\s+|\s+-|-\s+/g, ' ')
    .replace(/\s+/g, ' ').trim();

  const tokens = s.split(' ');
  const street = [];
  const unit = [];
  let house = '';
  for (let i = 0; i < tokens.length; i++) {
    let t = tokens[i];
    const glued = t.match(UNIT_RE);
    if (glued) { unit.push(glued[2].replace(/-/g, '')); continue; }
    if (UNIT_WORDS.indexOf(t) >= 0) {
      // Skip stacked designators: "APT #3", "UNIT NO 3"
      let j = i + 1;
      while (j < tokens.length && UNIT_WORDS.indexOf(tokens[j]) >= 0) j++;
      // Unit value = all tokens up to the next designator: "UNIT R 315" → "R315", "#R-315" → "R315"
      const val = [];
      while (j < tokens.length && UNIT_WORDS.indexOf(tokens[j]) < 0 && !FLOOR_BLDG[tokens[j]]) val.push(tokens[j++]);
      if (val.length) unit.push(val.join('').replace(/-/g, ''));
      i = j - 1;
      continue;
    }
    if (FLOOR_BLDG[t] && i + 1 < tokens.length) {
      unit.push(FLOOR_BLDG[t] + tokens[i + 1]); i++; continue;
    }
    if (!house && street.length === 0 && /^\d+[A-Z]?(-\d+)?$/.test(t)) { house = t; continue; }
    street.push(SUFFIX[t] || t);
  }

  const zip5 = normalizeZip(rec.zip);
  // No ZIP → fall back to city+state so we never merge across towns.
  const area = zip5 || (rec.city + '|' + rec.state).toUpperCase().replace(/\s+/g, '');
  const streetStr = street.join(' ');
  const unitStr = unit.sort().join('/');
  return {
    key: [area, house, streetStr, unitStr, normCity(rec.city)].join('|'),   // city must match too
    loose: [area, house, unitStr].join('|'),
    house, street: streetStr, unit: unitStr, zip5,
  };
}

function normalizeZip(z) {
  const d = String(z || '').replace(/[^0-9]/g, '');
  if (!d) return '';
  if (d.length === 9) return d.slice(0, 5);
  if (d.length < 5) return ('00000' + d).slice(-5);   // Sheets stripped leading zero
  return d.slice(0, 5);
}

/** Display ZIP: restores leading zero, keeps ZIP+4 as 12345-6789. */
function formatZip(z) {
  const d = String(z || '').replace(/[^0-9]/g, '');
  if (!d) return '';
  if (d.length > 5 && d.length <= 9) return ('000000000' + d).slice(-9).replace(/^(\d{5})(\d{4})$/, '$1-$2');
  return ('00000' + d).slice(-5);
}

/** True if both strings contain the same numbers in the same order (typo tolerance is letters-only). */
function sameNumbers_(a, b) {
  const n = x => (x.match(/\d+/g) || []).join(',');
  return n(a) === n(b);
}

function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

// ===== HELPERS =====
/** Prefer the row whose address is most complete (has Address 2 / longest). */
function pickBestAddress_(recs) {
  return recs.slice().sort((x, y) => {
    const sx = (x.addr2 ? 1000 : 0) + (x.addr1 + x.addr2).length + (x.zip ? 100 : 0);
    const sy = (y.addr2 ? 1000 : 0) + (y.addr1 + y.addr2).length + (y.zip ? 100 : 0);
    return sy - sx;
  })[0];
}

function uniq_(arr) {
  const seen = {};
  return arr.filter(v => {
    const k = v.toUpperCase().replace(/\s+/g, ' ');
    if (seen[k]) return false;
    seen[k] = true; return true;
  });
}

function clean_(v) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); }

function letterToIndex_(L) {
  return L.toUpperCase().split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
}

function colLetter_(i) {
  let s = ''; i++;
  while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
  return s;
}

function writeSheet_(ss, name, header, rows) {
  const sh = ss.getSheetByName(name) || ss.insertSheet(name);
  sh.clear();
  const all = [header].concat(rows);
  sh.getRange(1, 1, all.length, header.length).setNumberFormat('@').setValues(all);
  sh.getRange(1, 1, 1, header.length).setFontWeight('bold');
  sh.setFrozenRows(1);
  sh.autoResizeColumns(1, header.length);
  return sh;
}

// Node test hook (ignored by Apps Script)
if (typeof module !== 'undefined') module.exports = { withOfficeColumn, cellDigits, textList, officeGroups, stateAbbr, averyDocxParts, branchFor, returnBatches, agentKey_, labelLines, layoutCells, STATE_ABBR, AVERY_5160, agentsOf, splitDeceased, identityKeys, buildRelGraph, applyRelationships, findRelHeaderRow, fullNameColumn, addFullName, parseDate, ageOn, ageMatches, addressVariants, noteText_, fixPolicies, findHeaderRow, filterColumns, filterRows, groupHouseholds, parseAddress, normalizeZip, formatZip, formatNames, toPerson, resolveColumns, levenshtein, CONFIG };
