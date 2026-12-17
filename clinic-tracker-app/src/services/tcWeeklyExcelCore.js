import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';

// ── TC Site Weekly Event Report — template-driven Excel export ───────────
// Fills the real Excel template in-place at XML level so charts, styles,
// tables and formulas are preserved byte-for-byte. fullCalcOnLoad is set so
// Excel refreshes every INDEX/MATCH formula (and chart) on open.

const REPORT_SHEET = 'Site Weekly Event Report ';

// Report-sheet category rows (fixed layout in the template)
const LOCATION_ROWS = [
  ['Eye', 13], ['Ear', 14], ['Face', 15], ['Head', 16], ['Neck', 17],
  ['Back', 18], ['Trunk', 19], ['Shoulder & Arms', 20], ['Hands & Fingers', 21],
  ['Hips & Legs', 22], ['Feet & Toes', 23], ['Internal Organs', 24],
  ['Multiple', 25], ['General / Unspecified', 26], ['Skin', 27], ['Systemic', 28],
];
const TYPE_ROWS = [
  ['Fracture', 13], ['Dislocation', 14], ['Sprains & Strains', 15],
  ['Intracranial', 16], ['Internal', 17], ['Amputation', 18],
  ['Open Wound', 19], ['Superficial', 20], ['Contusion / Crush', 21],
  ['Foreign Body', 22], ['Burns', 23], ['Poisoning', 24],
  ['Environmental', 25], ['Multiple Injuries', 26], ['Other / Unspecified', 27],
  ['Bites/Stings', 28], ['Vomitting/Diarrhoea', 29], ['Flu like illness', 30],
  ['Infectious - Other', 31],
];
const NWR_ROWS = [['NWR', 13], ['NWR Review', 14], [null, 15], ['NWR Hospital', 16]]; // row15 = MTC literal
const WRCLASS_ROWS = [['WR', 19], [null, 20], [null, 21], ['WR Review', 22]]; // MTI/LTI literals
const OUTCOME_ROWS = [['WR Dr Consult', 25], ['WR Dr Refer', 26], ['WR Hospital', 27], ['WR Return to Work', 28]];
const AOD_ROWS = [
  ['Pre-Employment/RTW', 33], ['Random', 34], ['Cause', 35],
  ['Post Incident', 36], ['Port Authority', 37], ['Blanket', 38],
];

const AOD_TYPE_MAP = [
  [/pre.?employ|return to work|\brtw\b/i, 'Pre-Employment/RTW'],
  [/random/i, 'Random'],
  [/cause/i, 'Cause'],
  [/post.?inc/i, 'Post Incident'],
  [/port/i, 'Port Authority'],
  [/blanket/i, 'Blanket'],
  [/attend|\bdna\b|no.?show/i, 'Did Not Attend'],
];

const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const escXml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const excelSerial = iso => {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
};
const timeFraction = t => {
  const m = String(t || '').match(/(\d{1,2})[:.](\d{2})/);
  return m ? (parseInt(m[1], 10) * 60 + parseInt(m[2], 10)) / 1440 : null;
};
const fmtDob = v => {
  const m = String(v || '').match(/(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : (v || '');
};

// ── low-level sheet editing ──────────────────────────────────────────────
const getRow = (xml, n) => xml.match(new RegExp(`<row[^>]*\\br="${n}"[^>]*(?:/>|>.*?</row>)`, 's'));

const cellS = (rowXml, ref) =>
  rowXml.match(new RegExp(`<c r="${ref}"[^>]*`))?.[0].match(/\bs="\d+"/)?.[0] || '';

function setCellInRow(rowXml, ref, kind, value) {
  const s = cellS(rowXml, ref);
  let cell;
  if (kind === 'n') cell = `<c r="${ref}"${s ? ' ' + s : ''}><v>${value}</v></c>`;
  else if (kind === 'str') cell = `<c r="${ref}"${s ? ' ' + s : ''} t="inlineStr"><is><t xml:space="preserve">${escXml(value)}</t></is></c>`;
  else cell = `<c r="${ref}"${s ? ' ' + s : ''}/>`;
  const re = new RegExp(`<c r="${ref}"(?: [^>]*)?(?:/>|>.*?</c>)`, 's');
  return re.test(rowXml)
    ? rowXml.replace(re, cell)
    : rowXml.replace(/<\/row>\s*$/, cell + '</row>');
}

function editCells(xml, edits) {
  const byRow = {};
  for (const [ref, e] of Object.entries(edits)) {
    const n = ref.match(/\d+/)[0];
    (byRow[n] = byRow[n] || []).push([ref, e]);
  }
  for (const [n, cells] of Object.entries(byRow)) {
    const m = getRow(xml, n);
    if (!m) continue;
    let row = m[0];
    for (const [ref, e] of cells) row = setCellInRow(row, ref, e.k, e.v);
    xml = xml.replace(m[0], row);
  }
  return xml;
}

function rebuildSheetData(xml, headerRowXml, dataRowsXml, dimRef) {
  const sd = xml.match(/<sheetData>[\s\S]*<\/sheetData>/)[0];
  xml = xml.replace(sd, `<sheetData>${headerRowXml}${dataRowsXml}</sheetData>`);
  return xml.replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="${dimRef}"/>`);
}

// Rewrite rows 2..N of a two-column helper sheet (category, count).
function rewriteCountTable(xml, rows, colA = 'A', colB = 'B') {
  const header = xml.match(/<row[^>]*\br="1"[^>]*(?:\/>|>.*?<\/row>)/s)[0];
  const r2 = xml.match(/<row[^>]*\br="2"[^>]*(?:\/>|>.*?<\/row>)/s)?.[0] || header;
  const sA = cellS(r2, `${colA}2`), sB = cellS(r2, `${colB}2`);
  const body = rows.map(([name, count], i) => {
    const r = i + 2;
    return `<row r="${r}"><c r="${colA}${r}"${sA ? ' ' + sA : ''} t="inlineStr"><is><t xml:space="preserve">${escXml(name)}</t></is></c><c r="${colB}${r}"${sB ? ' ' + sB : ''}><v>${count}</v></c></row>`;
  }).join('');
  return { xml: rebuildSheetData(xml, header, body, `A1:${colB}${rows.length + 1}`), endRow: rows.length + 1 };
}

function patchTableRef(xml, ref) {
  return xml.replace(/ref="A1:B\d+"/g, `ref="${ref}"`).replace(/ref="A1:A\d+"/g, `ref="${ref}"`);
}

// Resolve workbook sheet name -> xl/worksheets/sheetN.xml
function sheetMap(files) {
  const wb = strFromU8(files['xl/workbook.xml']);
  const rels = strFromU8(files['xl/_rels/workbook.xml.rels']);
  const ridToTarget = {};
  for (const m of rels.matchAll(/<Relationship[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g))
    ridToTarget[m[1]] = m[2];
  const out = {};
  for (const m of wb.matchAll(/<sheet[^>]*\/>/g)) {
    const tag = m[0];
    const name = tag.match(/name="([^"]+)"/)?.[1];
    const rid = tag.match(/r:id="([^"]+)"/)?.[1];
    let target = name && ridToTarget[rid];
    if (!target) continue;
    if (!target.startsWith('xl/')) target = 'xl/' + target.replace(/^\//, '');
    out[name] = target;
  }
  return out;
}

function tableForSheet(files, sheetPath) {
  const relPath = sheetPath.replace('xl/worksheets/', 'xl/worksheets/_rels/') + '.rels';
  if (!files[relPath]) return null;
  const rels = strFromU8(files[relPath]);
  const m = rels.match(/Type="[^"]*\/table"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Type="[^"]*\/table"/);
  const target = m?.[1] || m?.[2];
  if (!target) return null;
  return 'xl/' + target.replace(/^\.\.\//, '').replace(/^\//, '');
}

// ── chart value caches ───────────────────────────────────────────────────
function expandRange(range) {
  const m = range.match(/\$?([A-Z]+)\$?(\d+):\$?([A-Z]+)\$?(\d+)/);
  if (!m) return [];
  const out = [];
  for (let r = +m[2]; r <= +m[4]; r++) {
    for (let c = m[1].charCodeAt(0); c <= m[3].charCodeAt(0); c++)
      out.push(String.fromCharCode(c) + r);
  }
  return out;
}

function updateChartCaches(xml, getVal) {
  return xml.replace(/<c:numRef><c:f>([^<]+)<\/c:f>(<c:numCache>)[\s\S]*?<\/c:numCache><\/c:numRef>/g,
    (whole, f, open) => {
      const inner = f.replace(/^\(|\)$/g, '').split(',')
        .map(p => p.trim())
        .filter(p => p.includes('$'));
      const vals = inner.flatMap(expandRange).map(getVal);
      if (!vals.length) return whole;
      const pts = vals.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join('');
      return `<c:numRef><c:f>${f}</c:f>${open}<c:formatCode>General</c:formatCode><c:ptCount val="${vals.length}"/>${pts}</c:numCache></c:numRef>`;
    });
}

// ── aggregation ──────────────────────────────────────────────────────────
const isWr = e => /^\s*wr/i.test(e.WrNwr || '');
const isNwr = e => /^\s*(nwr|camp)/i.test(e.WrNwr || '');

function countBy(items, keyFn) {
  const m = new Map();
  for (const it of items) {
    const k = keyFn(it);
    if (k == null) continue;
    m.set(k, (m.get(k) || 0) + 1);
  }
  return m;
}

function canonCounts(countMap, canonLabels) {
  const lookup = new Map(canonLabels.map(l => [norm(l), l]));
  const out = new Map(canonLabels.map(l => [l, 0]));
  const extras = new Map();
  for (const [k, v] of countMap) {
    const c = lookup.get(norm(k));
    if (c) out.set(c, out.get(c) + v);
    else if (k) extras.set(k, (extras.get(k) || 0) + v);
  }
  return { counts: out, extras };
}

function outcomeOf(e) {
  const p = norm(e.RtwPlan);
  if (/consult/.test(p)) return 'WR Dr Consult';
  if (/refer/.test(p)) return 'WR Dr Refer';
  if (/hospital/.test(p)) return 'WR Hospital';
  if (/return|rtw|work/.test(p)) return 'WR Return to Work';
  return null;
}

function aodType(name) {
  for (const [re, cat] of AOD_TYPE_MAP) if (re.test(name || '')) return cat;
  return null;
}

// ── fill ─────────────────────────────────────────────────────────────────
// Returns the finished workbook bytes (Uint8Array).
export function fillTcTemplate(templateBytes, { weekEnding, events, monthEvents, tests, persons, clinicians, dayShift = '', nightShift = '' }) {
  const personById = new Map(persons.map(p => [p.PersonID, p]));
  const wrEvents = events.filter(isWr);

  const loc = canonCounts(countBy(wrEvents, e => e.BodyLocation), LOCATION_ROWS.map(r => r[0]));
  const typ = canonCounts(countBy(wrEvents, e => e.InjuryType), TYPE_ROWS.map(r => r[0]));
  const out = canonCounts(countBy(wrEvents, outcomeOf), OUTCOME_ROWS.map(r => r[0]));
  const wrClass = countBy(wrEvents, e => (e.WrNwr || '').trim());
  const nwrClass = countBy(events.filter(isNwr), e => {
    const v = norm(e.WrNwr);
    if (/hospital/.test(v)) return 'NWR Hospital';
    if (/review/.test(v)) return 'NWR Review';
    return 'NWR';
  });
  const aodCounts = new Map();
  let nnDrug = 0, nnAlc = 0;
  for (const t of tests) {
    const cat = aodType(t.TestTypeName || t.TestTypeCode) || (t.TestTypeName || 'Other / Unspecified');
    aodCounts.set(cat, (aodCounts.get(cat) || 0) + 1);
    const drug = [t.OralResult, t.UrineResult, t.FinalDrugOutcome].includes('Non-Negative') || t.IsNonNegative === 1;
    const alc = t.FinalBACOutcome === 'Positive' || t.FinalBACOutcome === 'Non-Negative';
    if (drug) nnDrug++;
    if (alc && !drug) nnAlc++;
  }
  aodCounts.set('Non-Negative Drug Tests', nnDrug);
  aodCounts.set('Non-Negative Alcohol Tests', nnAlc);

  // report-sheet value map (also feeds chart caches)
  const vals = {};
  LOCATION_ROWS.forEach(([label, r]) => { vals[`D${r}`] = loc.counts.get(label) || 0; vals[`C${r}`] = vals[`D${r}`]; });
  TYPE_ROWS.forEach(([label, r]) => { vals[`F${r}`] = typ.counts.get(label) || 0; });
  NWR_ROWS.forEach(([label, r]) => { vals[`H${r}`] = label ? (nwrClass.get(label) || 0) : 0; });
  vals.H17 = [13, 14, 15, 16].reduce((a, r) => a + (vals[`H${r}`] || 0), 0);
  WRCLASS_ROWS.forEach(([label, r]) => { vals[`H${r}`] = label ? (wrClass.get(label) || 0) : 0; });
  vals.H23 = [19, 20, 21, 22].reduce((a, r) => a + (vals[`H${r}`] || 0), 0);
  OUTCOME_ROWS.forEach(([label, r]) => { vals[`H${r}`] = out.counts.get(label) || 0; });
  AOD_ROWS.forEach(([label, r]) => { vals[`H${r}`] = aodCounts.get(label) || 0; });
  vals.H39 = AOD_ROWS.reduce((a, [, r]) => a + vals[`H${r}`], 0);
  vals.H40 = nnDrug + nnAlc;
  vals.H41 = nnDrug;
  vals.H42 = nnAlc;
  vals.H43 = vals.H17 + vals.H23;

  const files = unzipSync(new Uint8Array(templateBytes));
  const sheets = sheetMap(files);
  const reportPath = sheets[REPORT_SHEET];
  if (!reportPath) throw new Error('Report sheet not found in template');

  // helper tables
  const helperData = {
    'Patient_WR_Location': [loc.counts, loc.extras, LOCATION_ROWS.map(r => r[0])],
    'Patient_WR_Type': [typ.counts, typ.extras, TYPE_ROWS.map(r => r[0])],
    'WR_Injury_Outcome': [out.counts, out.extras, OUTCOME_ROWS.map(r => r[0])],
    'Patient_WR_Class': [new Map([...wrClass].filter(([k]) => k === 'WR' || k === 'WR Review')), new Map(), ['WR', 'WR Review']],
    'Patient_NWR_Class': [nwrClass, new Map(), ['NWR', 'NWR Hospital', 'NWR Review']],
    'AOD_Weekly_Summary (2)': [aodCounts, new Map(), ['Blanket', 'Cause', 'Did Not Attend', 'Non-Negative Alcohol Tests', 'Non-Negative Drug Tests', 'Port Authority', 'Post Incident', 'Pre-Employment/RTW', 'Random']],
  };
  for (const [sheetName, [counts, extras, canonical]] of Object.entries(helperData)) {
    const path = sheets[sheetName];
    if (!path) continue;
    const seen = new Set();
    const rows = [
      ...canonical.map(l => [l, counts.get(l) || 0]),
      ...[...extras.entries()].sort(),
    ].filter(([k]) => !seen.has(k) && seen.add(k));
    const res = rewriteCountTable(strFromU8(files[path]), rows);
    files[path] = strToU8(res.xml);
    const tablePath = tableForSheet(files, path);
    if (tablePath && files[tablePath])
      files[tablePath] = strToU8(patchTableRef(strFromU8(files[tablePath]), `A1:B${res.endRow}`));
  }

  // AOD_NonNegative: single value cell A2
  const nnPath = sheets['AOD_NonNegative'];
  if (nnPath) files[nnPath] = strToU8(editCells(strFromU8(files[nnPath]), { A2: { k: 'n', v: vals.H40 } }));

  // Patient_WR_Outcome: incident log rows
  const logPath = sheets['Patient_WR_Outcome'];
  if (logPath) {
    let xml = strFromU8(files[logPath]);
    const header = xml.match(/<row[^>]*\br="1"[^>]*(?:\/>|>.*?<\/row>)/s)[0];
    const r2 = xml.match(/<row[^>]*\br="2"[^>]*(?:\/>|>.*?<\/row>)/s)?.[0] || header;
    const st = ['A', 'B', 'C', 'D', 'E', 'F'].map(c => cellS(r2, `${c}2`));
    const logRows = wrEvents
      .slice()
      .sort((a, b) => String(a.EventDate).localeCompare(String(b.EventDate)) || String(a.EventTime || '').localeCompare(String(b.EventTime || '')))
      .map((e, i) => {
        const r = i + 2;
        const p = e.PersonID ? personById.get(e.PersonID) : null;
        const name = e.PersonName || p?.FullName || e.PatientName || '';
        const role = p?.Position || p?.Occupation || e.Workgroup || '';
        const dob = fmtDob(p?.DateOfBirth || p?.DOB || e.DOB);
        const tf = timeFraction(e.EventTime);
        return `<row r="${r}">` +
          `<c r="A${r}"${st[0] ? ' ' + st[0] : ''}><v>${excelSerial(e.EventDate)}</v></c>` +
          (tf != null ? `<c r="B${r}"${st[1] ? ' ' + st[1] : ''}><v>${tf}</v></c>` : `<c r="B${r}"${st[1] ? ' ' + st[1] : ''}/>`) +
          `<c r="C${r}"${st[2] ? ' ' + st[2] : ''} t="inlineStr"><is><t>${escXml((e.WrNwr || 'WR').trim())}</t></is></c>` +
          `<c r="D${r}"${st[3] ? ' ' + st[3] : ''} t="inlineStr"><is><t xml:space="preserve">${escXml(name)}</t></is></c>` +
          `<c r="E${r}"${st[4] ? ' ' + st[4] : ''} t="inlineStr"><is><t>${escXml(dob)}</t></is></c>` +
          `<c r="F${r}"${st[5] ? ' ' + st[5] : ''} t="inlineStr"><is><t xml:space="preserve">${escXml(role)}</t></is></c></row>`;
      }).join('');
    xml = rebuildSheetData(xml, header, logRows, `A1:F${Math.max(wrEvents.length + 1, 2)}`);
    files[logPath] = strToU8(xml);
  }

  // Data sheet: treatment totals + clinician roster
  const dataPath = sheets['Data'];
  if (dataPath) {
    let xml = strFromU8(files[dataPath]);
    xml = editCells(xml, {
      B1: { k: 'n', v: events.length },
      B2: { k: 'n', v: monthEvents.length },
    });
    const names = clinicians.map(c => c.Name || c.FullName).filter(Boolean).sort();
    const edits = {};
    names.forEach((n, i) => { edits[`D${i + 2}`] = { k: 'str', v: n }; });
    for (let r = names.length + 2; r <= 19; r++) edits[`D${r}`] = { k: 'blank' };
    files[dataPath] = strToU8(editCells(xml, edits));
  }

  // Report sheet: dates, medics, static column C mirror, cleared comments
  let repXml = strFromU8(files[reportPath]);
  const repEdits = {
    B4: { k: 'n', v: excelSerial(weekEnding) },
    B10: { k: 'str', v: 'Day shift: ' + dayShift },
    F10: { k: 'str', v: ' Night Shift: ' + nightShift },
    B46: { k: 'blank' },
    B48: { k: 'blank' },
    B50: { k: 'blank' },
  };
  LOCATION_ROWS.forEach(([label, r]) => { repEdits[`C${r}`] = { k: 'n', v: vals[`D${r}`] }; });
  repXml = editCells(repXml, repEdits);
  files[reportPath] = strToU8(repXml);

  // Recalc on open so all INDEX/MATCH formulas refresh
  let wbXml = strFromU8(files['xl/workbook.xml']);
  if (/<calcPr[^>]*\/>/.test(wbXml)) {
    wbXml = wbXml.replace(/<calcPr[^>]*\/>/, m => m.includes('fullCalcOnLoad') ? m : m.replace('/>', ' fullCalcOnLoad="1"/>'));
  } else {
    wbXml = wbXml.replace('</workbook>', '<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>');
  }
  files['xl/workbook.xml'] = strToU8(wbXml);

  // Refresh chart value caches so non-Excel viewers show current numbers too
  const getVal = ref => vals[ref] ?? 0;
  for (const name of Object.keys(files)) {
    if (/^xl\/charts\/chart\d+\.xml$/.test(name))
      files[name] = strToU8(updateChartCaches(strFromU8(files[name]), getVal));
  }

  return zipSync(files, { level: 6 });
}
