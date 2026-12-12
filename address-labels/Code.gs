/**
 * Address Label Builder — AgencyBloc export → deduped mailing labels.
 *
 * Project files (Apps Script): Code.gs + Dialog.html
 *
 * Workflow:
 *   1. Menu: Label Tools > Build Labels → dialog opens.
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
 *   - Key = ZIP5 + house # + street + unit.
 *   - Fuzzy: same ZIP5 + house # + unit AND street name ≤ 2 typos → merged + flagged.
 */

// ===== CONFIG (edit if AgencyBloc layout changes) =====
const CONFIG = {
  SOURCE_SHEET: 'Raw',
  OUTPUT_SHEET: 'Labels',
  REVIEW_SHEET: 'Review',
  // Header aliases (matched case/space/punctuation-insensitive, first match wins).
  HEADERS: {
    ID:     ['Individual ID', 'Individual Id', 'IndividualID'],
    FIRST:  ['First Name', 'First'],
    MIDDLE: ['Middle Name', 'Middle', 'Middle Initial'],
    LAST:   ['Last Name', 'Last'],
    FULL:   ['Full Name', 'Name'],
    ADDR1:  ['Address', 'Address 1', 'Address Line 1', 'Street Address'],
    ADDR2:  ['Address 2', 'Address Line 2'],
    ZIP:    ['Zip Code', 'Zip', 'Postal Code'],
    CITY:   ['City'],
    STATE:  ['State'],
  },
  // Filters shown in the dialog (exact header names; missing ones are hidden).
  FILTERS: ['Agent Name', 'Coverage Type', 'Policy Status', 'Type', 'Status'],
  FALLBACK: { FULL: 'B', ADDR1: 'O', ADDR2: 'P', ZIP: 'Q', CITY: 'R', STATE: 'S' },
  LINK_TEMPLATE: 'https://app.agencybloc.com/individuals/{id}/detail',
  INCLUDE_MIDDLE: true,       // "David M Ju" vs "David Ju"
  MAX_PEOPLE: 5,              // more than this → highlight + note
  HIGHLIGHT_MAX: '#ffd966',   // yellow: > MAX_PEOPLE
  HIGHLIGHT_OTHER: '#fce5cd', // light orange: fuzzy match / city mismatch
  FUZZY_MAX_EDITS: 2,         // street-name typo tolerance; 0 = disable fuzzy
  FUZZY_MIN_LENGTH: 5,        // don't fuzzy-match short street names (e.g. "OAK" vs "ASH")
};
const BLANK = '(blank)';

// ===== MENU =====
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Label Tools')
    .addItem('Build Labels', 'showBuildDialog')
    .addToUi();
}

function showBuildDialog() {
  const html = HtmlService.createHtmlOutputFromFile('Dialog').setWidth(760).setHeight(640);
  SpreadsheetApp.getUi().showModalDialog(html, 'Build Address Labels');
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
  const sh = ss.getSheetByName(CONFIG.SOURCE_SHEET) || ss.insertSheet(CONFIG.SOURCE_SHEET);
  sh.clear();
  sh.getRange(1, 1, grid.length, width).setNumberFormat('@').setValues(grid);
  sh.setFrozenRows(1);
  return getFilterData();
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
  return {
    total: body.length,
    filters,
    missing: CONFIG.FILTERS.filter(l => !fcols.some(f => f.label === l)),
    rowVals: body.map(r => fcols.map(f => clean_(r[f.idx]) || BLANK)),
  };
}

/** sel = {"Agent Name": ["Jane Doe", ...], ...}; a filter left out = no filter. */
function buildLabelsFiltered(sel) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const all = readRaw_();
  const header = all[0];
  const cols = resolveColumns(header, CONFIG);
  const kept = filterRows(all.slice(1), header, sel || {}, CONFIG);
  const get = (r, k) => cols[k] == null ? '' : clean_(r[cols[k]]);

  const records = kept.map(x => ({
    row: x.i + 2, id: get(x.r, 'ID'),
    first: get(x.r, 'FIRST'), middle: get(x.r, 'MIDDLE'), last: get(x.r, 'LAST'), full: get(x.r, 'FULL'),
    addr1: get(x.r, 'ADDR1'), addr2: get(x.r, 'ADDR2'),
    zip: get(x.r, 'ZIP'), city: get(x.r, 'CITY'), state: get(x.r, 'STATE'),
  })).map(r => toPerson(r, CONFIG))
    .filter(r => r.name || r.addr1 || r.addr2);

  const result = groupHouseholds(records, CONFIG);
  writeLabels_(ss, result.labels, cols.ID != null);
  writeSheet_(ss, CONFIG.REVIEW_SHEET,
    ['Issue', 'Full Name', 'Address', 'Address 2', 'City', 'State', 'Zip Code', 'Raw Row'],
    result.review);
  ss.getSheetByName(CONFIG.OUTPUT_SHEET).activate();

  return {
    inputRows: records.length,
    labels: result.labels.length,
    merged: records.length - result.labels.length - result.skipped,
    skipped: result.skipped,
    flagged: result.labels.filter(h => h.note).length,
    review: result.review.length,
    noIdColumn: cols.ID == null,
    columns: Object.keys(cols).map(k => k + '=' + (cols[k] == null ? '—' : colLetter_(cols[k]))).join(', '),
  };
}

function readRaw_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.SOURCE_SHEET);
  if (!sh || sh.getLastRow() < 2) throw new Error('No data in "' + CONFIG.SOURCE_SHEET + '" tab. Upload a report first.');
  const all = sh.getDataRange().getDisplayValues();
  const h = findHeaderRow(all, CONFIG);
  if (h < 0) throw new Error('Header row not found in "' + CONFIG.SOURCE_SHEET + '".');
  return all.slice(h);
}

function writeLabels_(ss, labels, withLinks) {
  const base = ['Full Name', 'Address', 'Address 2', 'City', 'State', 'Zip Code', 'Note'];
  const nLinks = withLinks ? Math.max(0, ...labels.map(h => h.people.length)) : 0;
  const header = base.concat(Array.from({ length: nLinks }, (_, i) => 'Person ' + (i + 1)));
  const rows = labels.map(h => {
    const r = [h.names, h.addr1, h.addr2, h.city, h.state, h.zip, h.note];
    for (let i = 0; i < nLinks; i++) r.push(h.people[i] ? h.people[i].name : '');
    return r;
  });
  const sh = writeSheet_(ss, CONFIG.OUTPUT_SHEET, header, rows);
  if (!labels.length) return;

  if (nLinks) {
    const rich = labels.map(h => {
      const out = [];
      for (let i = 0; i < nLinks; i++) {
        const p = h.people[i];
        const b = SpreadsheetApp.newRichTextValue().setText(p ? p.name : '');
        if (p && p.url) b.setLinkUrl(p.url);
        out.push(b.build());
      }
      return out;
    });
    sh.getRange(2, base.length + 1, labels.length, nLinks).setRichTextValues(rich);
  }
  labels.forEach((h, i) => {
    if (h.color) sh.getRange(i + 2, 1, 1, header.length).setBackground(h.color);
  });
  sh.autoResizeColumns(1, header.length);
}

// ===== CORE (pure; no Sheets calls — testable) =====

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
function filterRows(body, header, sel, cfg) {
  const active = filterColumns(header, cfg)
    .filter(f => Array.isArray(sel[f.label]))
    .map(f => ({ idx: f.idx, set: new Set(sel[f.label]) }));
  const out = [];
  body.forEach((r, i) => {
    if (!r.some(v => String(v).trim())) return;
    if (active.every(f => f.set.has(clean_(r[f.idx]) || BLANK))) out.push({ r, i });
  });
  return out;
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
    given = parts.join(' ');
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

/** Unique people (by Individual ID, else name) → [{name, url}] for link columns. */
function peopleLinks(recs, cfg) {
  const seen = {};
  const out = [];
  recs.forEach(r => {
    if (!r.name && !r.id) return;
    const k = r.id ? 'ID:' + r.id : 'N:' + r.name.toUpperCase();
    if (seen[k]) return;
    seen[k] = true;
    out.push({ name: r.name || ('ID ' + r.id), url: r.id ? cfg.LINK_TEMPLATE.replace('{id}', encodeURIComponent(r.id)) : '' });
  });
  return out;
}

function listJoin(a) {
  if (a.length <= 2) return a.join(' & ');
  return a.slice(0, -1).join(', ') + ' & ' + a[a.length - 1];
}

function groupHouseholds(records, cfg) {
  const groups = [];          // {key, parts, recs[], fuzzy:boolean}
  const byKey = {};
  const byLoose = {};         // zip|house|unit → [group]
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

    if (!g && cfg.FUZZY_MAX_EDITS > 0 && p.house && p.street.length >= cfg.FUZZY_MIN_LENGTH) {
      (byLoose[p.loose] || []).some(cand => {
        if (cand.parts.street.length >= cfg.FUZZY_MIN_LENGTH &&
            levenshtein(cand.parts.street, p.street) <= cfg.FUZZY_MAX_EDITS) {
          g = cand; g.fuzzy = true; return true;
        }
        return false;
      });
    }

    if (!g) {
      g = { key: p.key, parts: p, recs: [], fuzzy: false };
      groups.push(g);
      byKey[p.key] = g;
      (byLoose[p.loose] = byLoose[p.loose] || []).push(g);
    } else {
      byKey[p.key] = g;
    }
    g.recs.push(rec);
    if (!rec.name) review.push(['Missing name', '', rec.addr1, rec.addr2, rec.city, rec.state, rec.zip, String(rec.row)]);
  });

  const labels = groups.map(g => {
    const best = pickBestAddress_(g.recs);
    const n = formatNames(g.recs);
    const notes = [];
    let color = '';
    if (n.count > cfg.MAX_PEOPLE) {
      notes.push(n.count + ' people at this address (>' + cfg.MAX_PEOPLE + ')');
      color = cfg.HIGHLIGHT_MAX;
    }
    if (g.fuzzy) notes.push('Street spelling differs across rows — verify merge');
    const cities = uniq_(g.recs.map(r => r.city.toUpperCase()).filter(Boolean));
    if (cities.length > 1) notes.push('City differs: ' + cities.join(' / '));
    if (notes.length && !color) color = cfg.HIGHLIGHT_OTHER;
    return {
      names: n.text, count: n.count,
      addr1: best.addr1, addr2: best.addr2,
      city: best.city, state: best.state, zip: formatZip(best.zip),
      note: notes.join('; '), color,
      rows: g.recs.map(r => r.row).join(', '),
      people: peopleLinks(g.recs, cfg),
    };
  });

  return { labels, review, skipped };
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
      if (j < tokens.length) { unit.push(tokens[j].replace(/-/g, '')); i = j; }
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
    key: [area, house, streetStr, unitStr].join('|'),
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
if (typeof module !== 'undefined') module.exports = { findHeaderRow, filterColumns, filterRows, peopleLinks, groupHouseholds, parseAddress, normalizeZip, formatZip, formatNames, toPerson, resolveColumns, levenshtein, CONFIG };
