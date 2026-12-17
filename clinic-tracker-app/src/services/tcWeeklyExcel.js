import templateUrl from '../assets/tc-site-weekly-template.xlsx?url';
import api from './api';
import { fillTcTemplate } from './tcWeeklyExcelCore';

const isoAdd = (iso, days) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

// Downloads the filled TC Site Weekly Event Report workbook (identical to
// the site template: formulas, tables, styles and all charts preserved).
export async function exportTcWeeklyTemplate({ weekEnding, dayShift = '', nightShift = '' }) {
  const start = isoAdd(weekEnding, -6);
  const monthStart = weekEnding.slice(0, 8) + '01';

  const [events, monthEvents, tests, persons, clinicians, buf] = await Promise.all([
    api.getPatientEvents({ startDate: start, endDate: weekEnding }),
    api.getPatientEvents({ startDate: monthStart, endDate: weekEnding }),
    api.getTests({ dateFrom: start, dateTo: weekEnding }),
    api.getPersons(),
    api.getClinicians(),
    fetch(templateUrl).then(r => r.arrayBuffer()),
  ]);

  const out = fillTcTemplate(buf, { weekEnding, events, monthEvents, tests, persons, clinicians, dayShift, nightShift });
  const blob = new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `TC Site Weekly Event Report WE ${weekEnding}.xlsx`;
  a.click();
  URL.revokeObjectURL(a.href);
}
