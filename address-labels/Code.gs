/**
 * Address Label Builder — AgencyBloc export → deduped mailing labels.
 *
 * Workflow:
 *   1. Paste AgencyBloc report into sheet "Raw" (headers in row 1).
 *   2. Menu: Label Tools > Build Labels.
 *   3. Output sheet "Labels" = 1 row per household, names combined.
 *      Output sheet "Review" = rows needing a human look.
 *
 * Matching rules (same household):
 *   - Address + Address 2 merged into one string, then normalized
 *     (case, punctuation, St/Street, Apt/Unit/#/Ste, N/North, PO Box, etc.)
 *   - Key = ZIP5 + house # + street + unit.
 *   - Fuzzy: same ZIP5 + house # + unit AND street name ≤ 2 typos → merged,
 *     but flagged in "Review" for verification.
 */

// ===== CONFIG (edit if AgencyBloc layout changes) =====
const CONFIG = {
  SOURCE_SHEET: 'Raw',
  OUTPUT_SHEET: 'Labels',
  REVIEW_SHEET: 'Review',
  HEADER_ROWS: 1,
  COL: { NAME: 'B', ADDR1: 'O', ADDR2: 'P', ZIP: 'Q', CITY: 'R', STATE: 'S' },
  NAME_JOIN: ' & ',        // "David Ju & Jane Kim"
  FUZZY_MAX_EDITS: 2,      // street-name typo tolerance; 0 = disable fuzzy
  FUZZY_MIN_LENGTH: 5,     // don't fuzzy-match short street names (e.g. "OAK" vs "ASH")
};

// ===== MENU =====
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Label Tools')
    .addItem('Build Labels', 'buildLabels')
    .addToUi();
}

// ===== MAIN =====
function buildLabels() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const src = ss.getSheetByName(CONFIG.SOURCE_SHEET);
  if (!src) throw new Error('Sheet "' + CONFIG.SOURCE_SHEET + '" not found. Paste the report into a tab named "' + CONFIG.SOURCE_SHEET + '".');

  // Display values: keeps ZIP leading zeros/formatting as shown.
  const data = src.getDataRange().getDisplayValues().slice(CONFIG.HEADER_ROWS);
  const c = colIndexes_(CONFIG.COL);

  const records = data.map((r, i) => ({
    row: i + CONFIG.HEADER_ROWS + 1,
    name: clean_(r[c.NAME]),
    addr1: clean_(r[c.ADDR1]),
    addr2: clean_(r[c.ADDR2]),
    zip: clean_(r[c.ZIP]),
    city: clean_(r[c.CITY]),
    state: clean_(r[c.STATE]),
  })).filter(r => r.name || r.addr1 || r.addr2);

  const result = groupHouseholds(records, CONFIG);

  writeSheet_(ss, CONFIG.OUTPUT_SHEET,
    ['Full Name', 'Address', 'Address 2', 'City', 'State', 'Zip Code', '# People', 'Source Rows'],
    result.labels.map(h => [h.names, h.addr1, h.addr2, h.city, h.state, h.zip, h.count, h.rows]));

  writeSheet_(ss, CONFIG.REVIEW_SHEET,
    ['Issue', 'Full Name', 'Address', 'Address 2', 'City', 'State', 'Zip Code', 'Source Rows'],
    result.review);

  SpreadsheetApp.getUi().alert(
    'Done.\n\n' +
    'Input rows: ' + records.length + '\n' +
    'Labels: ' + result.labels.length + '\n' +
    'Rows merged away: ' + (records.length - result.labels.length - result.skipped) + '\n' +
    'Skipped (no address): ' + result.skipped + '\n' +
    'Review items: ' + result.review.length);
}

// ===== CORE (pure; no Sheets calls — testable) =====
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
    const names = uniq_(g.recs.map(r => r.name).filter(Boolean));
    const h = {
      names: joinNames(names, cfg.NAME_JOIN),
      addr1: best.addr1, addr2: best.addr2,
      city: best.city, state: best.state, zip: formatZip(best.zip),
      count: names.length,
      rows: g.recs.map(r => r.row).join(', '),
    };
    if (g.fuzzy) {
      review.push(['Fuzzy match (street spelling differs) — verify merge', h.names, h.addr1, h.addr2, h.city, h.state, h.zip, h.rows]);
    }
    if (names.length >= 4) {
      review.push(['4+ names on one label — check fit', h.names, h.addr1, h.addr2, h.city, h.state, h.zip, h.rows]);
    }
    const cities = uniq_(g.recs.map(r => r.city.toUpperCase()).filter(Boolean));
    if (cities.length > 1) {
      review.push(['City differs across merged rows: ' + cities.join(' / '), h.names, h.addr1, h.addr2, h.city, h.state, h.zip, h.rows]);
    }
    return h;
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

/** ["A"] → "A"; ["A","B"] → "A & B"; ["A","B","C"] → "A, B & C" */
function joinNames(names, sep) {
  if (names.length <= 2) return names.join(sep);
  return names.slice(0, -1).join(', ') + sep + names[names.length - 1];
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

function colIndexes_(map) {
  const out = {};
  Object.keys(map).forEach(k => {
    out[k] = map[k].toUpperCase().split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  });
  return out;
}

function writeSheet_(ss, name, header, rows) {
  const sh = ss.getSheetByName(name) || ss.insertSheet(name);
  sh.clear();
  const all = [header].concat(rows);
  sh.getRange(1, 1, all.length, header.length).setNumberFormat('@').setValues(all);
  sh.getRange(1, 1, 1, header.length).setFontWeight('bold');
  sh.setFrozenRows(1);
  sh.autoResizeColumns(1, header.length);
}

// Node test hook (ignored by Apps Script)
if (typeof module !== 'undefined') module.exports = { groupHouseholds, parseAddress, normalizeZip, formatZip, joinNames, levenshtein, CONFIG };
