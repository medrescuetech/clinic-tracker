import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fillTcTemplate } from '../../src/services/tcWeeklyExcelCore.js';

const TEMPLATE = new URL('../../src/assets/tc-site-weekly-template.xlsx', import.meta.url);

const fixture = () => ({
  weekEnding: '2026-12-13',
  events: [
    { EventDate: '2026-12-08', EventTime: '09:15', WrNwr: 'WR', BodyLocation: 'Eye', InjuryType: 'Foreign Body', RtwPlan: 'Return to Work', PersonID: 1 },
    { EventDate: '2026-12-09', EventTime: '14:30', WrNwr: 'WR', BodyLocation: 'Hands & Fingers', InjuryType: 'Open Wound', RtwPlan: 'Dr Consult', PersonID: 2 },
    { EventDate: '2026-12-10', EventTime: '08:00', WrNwr: 'WR Review', BodyLocation: 'Back', InjuryType: 'Sprains & Strains', RtwPlan: 'Return to Work', PersonID: 1 },
    { EventDate: '2026-12-11', EventTime: '11:45', WrNwr: 'NWR', BodyLocation: null, InjuryType: 'Flu like illness', PersonID: 3 },
    { EventDate: '2026-12-12', EventTime: '16:00', WrNwr: 'NWR Hospital', PersonID: 3 },
  ],
  monthEvents: [],
  tests: [
    { TestTypeName: 'Random Drug', OralResult: 'Negative' },
    { TestTypeName: 'Random Drug', OralResult: 'Non-Negative' },
    { TestTypeName: 'Pre-Employment', OralResult: 'Negative' },
    { TestTypeName: 'Breath Alcohol', FinalBACOutcome: 'Positive' },
    { TestTypeName: 'For Cause', OralResult: 'Negative' },
    { TestTypeName: 'Post Incident', OralResult: 'Negative' },
  ],
  persons: [
    { PersonID: 1, FullName: 'SMITH, John', DateOfBirth: '1980-05-09', Position: 'Surveyor' },
    { PersonID: 2, FullName: 'JONES, Amy', DateOfBirth: '1995-07-20', Position: 'Pipe Fitter' },
    { PersonID: 3, FullName: 'BROWN, Kim', DateOfBirth: '1970-01-01', Position: 'TA' },
  ],
  clinicians: [{ Name: 'T. Bohringer' }, { Name: 'D. Rivadillo' }],
  dayShift: 'Tess Bohringer',
  nightShift: 'Don Rivadillo',
});

test('template fill produces valid workbook with correct values and intact charts', async () => {
  const template = readFileSync(TEMPLATE);
  const out = fillTcTemplate(template, fixture());
  assert.ok(out.length > 50000, 'output suspiciously small');

  const dir = mkdtempSync(join(tmpdir(), 'tcexcel-'));
  const outPath = join(dir, 'out.xlsx');
  writeFileSync(outPath, out);

  // Validate with python/openpyxl via exec
  const { execFileSync } = await import('node:child_process');
  const py = execFileSync('python', ['-c', `
import openpyxl, warnings, sys, json
warnings.filterwarnings('ignore')
wb = openpyxl.load_workbook(sys.argv[1])
ws = wb['Site Weekly Event Report ']
res = {}
res['B4'] = str(ws['B4'].value)
res['B10'] = ws['B10'].value
res['F10'] = ws['F10'].value
res['charts'] = len(ws._charts)
res['fm_charts'] = len(wb['FormulaMaster']._charts)
loc = wb['Patient_WR_Location']
res['loc'] = [[r[0].value, r[1].value] for r in loc.iter_rows(min_row=2, max_col=2) if r[0].value]
log = wb['Patient_WR_Outcome']
res['log'] = [[str(c.value) for c in r] for r in log.iter_rows(min_row=2, max_col=6) if r[0].value is not None]
res['nn'] = wb['AOD_NonNegative']['A2'].value
data = wb['Data']
res['totals'] = [data['B1'].value, data['B2'].value]
res['clin'] = [data.cell(row=r, column=4).value for r in range(2,6)]
print(json.dumps(res))
`, outPath], { encoding: 'utf-8' });
  const res = JSON.parse(py);

  assert.equal(res.B4, '2026-12-13 00:00:00');
  assert.match(res.B10, /Day shift: Tess Bohringer/);
  assert.match(res.F10, /Night Shift: Don Rivadillo/);
  assert.equal(res.charts, 11, 'report sheet charts lost');
  assert.equal(res.fm_charts, 11, 'FormulaMaster charts lost');

  const locMap = Object.fromEntries(res.loc.map(([k, v]) => [k, v]));
  assert.equal(locMap['Eye'], 1);
  assert.equal(locMap['Hands & Fingers'], 1);
  assert.equal(locMap['Back'], 1);
  assert.equal(locMap['Ear'], 0);

  assert.equal(res.nn, 2, 'non-negative total (drug + alcohol)');
  assert.equal(res.totals[0], 5, 'week treatments');
  assert.deepEqual(res.clin.slice(0, 2), ['D. Rivadillo', 'T. Bohringer']);

  assert.equal(res.log.length, 3, 'WR log rows');
  assert.match(res.log[0][3], /SMITH, John/);
  assert.equal(res.log[0][4], '09/05/1980');
});
