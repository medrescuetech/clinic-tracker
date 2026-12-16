import React, { useEffect, useState } from 'react';
import api from '../services/api';

const queues = [
  ['REVIEW_MATCH', 'TBC: Possible matches'],
  ['REVIEW_NEW', 'TBC: New people'],
  ['AUTO_EXACT_NAME_DOB', 'Exact matches'],
  ['EXCLUDED', 'Excluded source rows'],
  ['MASTER', 'Master registry'],
];
const button = 'px-3 py-2 border rounded disabled:opacity-50';
function Modal({ title, onClose, children, top }) {
  return <div className={`fixed inset-0 bg-black/50 flex items-center justify-center p-4 ${top ? 'z-[60]' : 'z-50'}`} onClick={onClose}>
    <div className="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[90vh] overflow-y-auto p-4 space-y-4" onClick={e => e.stopPropagation()}>
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-xl font-semibold">{title}</h2>
        <button type="button" onClick={onClose} aria-label="Close review" className="text-gray-400 hover:text-gray-700 text-2xl leading-none px-1">×</button>
      </div>
      {children}
    </div>
  </div>;
}
const REASON_LABELS = {
  'dob-conflict': 'Same name, different DOB',
  'name-variant': 'Name spelling variant',
  'master-no-dob': 'Master has no DOB',
  'no-candidates': 'No matching master',
  'no-dob': 'No DOB recorded',
};

export default function Reconciliation() {
  const [queue, setQueue] = useState('REVIEW_MATCH');
  const [status, setStatus] = useState('PENDING');
  const [excludedSource, setExcludedSource] = useState('MASTER_EXCLUDED');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState(() => new URLSearchParams(window.location.search).get('search') || '');
  const [reason, setReason] = useState('');
  const [listing, setListing] = useState({ rows: [], total: 0, counts: [] });
  const [detail, setDetail] = useState(null);
  const [registryDetail, setRegistryDetail] = useState(null);
  const [source, setSource] = useState(null);
  const [masterSearch, setMasterSearch] = useState('');
  const [masters, setMasters] = useState([]);
  const [masterKey, setMasterKey] = useState('');
  const [personSearch, setPersonSearch] = useState('');
  const [people, setPeople] = useState([]);
  const [personId, setPersonId] = useState('');
  const [note, setNote] = useState('');
  const [separate, setSeparate] = useState(false);
  const [recordId, setRecordId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    setDetail(null); setSource(null); setRegistryDetail(null); setError('');
    setListing({ rows: [], total: 0, counts: [] });
    const query = new URLSearchParams({ queue, status, page, search, reason });
    api.request(queue === 'EXCLUDED' ? `/reconciliation/excluded?page=${page}&source=${excludedSource}` : queue === 'MASTER' ? `/reconciliation/registry?${query}` : `/reconciliation?${query}`)
      .then(data => { if (active) setListing(queue === 'EXCLUDED' ? { rows: data, total: null, counts: [] } : data); })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [queue, status, page, search, reason, revision, excludedSource]);

  async function perform(fn) {
    setBusy(true); setError('');
    try { await fn(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function openIdentity(key) {
    setSource(null); setMasterKey(''); setPersonId(''); setMasters([]); setPeople([]); setNote('');
    const data = await api.request(`/reconciliation/${key}`);
    setDetail(data);
    setMasterKey(data.identity.MasterKey || '');
  }
  async function openSource(key) {
    setSource(await api.request(`/reconciliation/source/${key}`));
    setRecordId(''); setSeparate(false); setNote('');
  }
  async function identityDecision(action) {
    if (action === 'NEW' && !window.confirm('Create a distinct new person rather than linking a master or existing patient? If the name already exists, add a decision note explaining why this is a different person.')) return;
    if (action === 'LINK_MASTER' && personId && !window.confirm('Use this master identity for the selected existing patient? This updates their name/DOB, or merges their history into an existing exact master patient and deactivates the duplicate. Original details are retained in the audit trail.')) return;
    await api.request(`/reconciliation/${detail.identity.IdentityKey}/decision`, { method: 'POST', body: JSON.stringify({
      version: detail.identity.Version, action, masterKey, personId: Number(personId) || null, existingPersonId: Number(personId) || null, confirmMerge: action === 'LINK_MASTER' && !!personId, confirmDistinct: action === 'NEW', note,
    }) });
    await openIdentity(detail.identity.IdentityKey);
  }
  async function sourceDecision(action) {
    await api.request(`/reconciliation/source/${source.row.SourceKey}/decision`, { method: 'POST', body: JSON.stringify({
      version: source.row.Version, action, recordId: Number(recordId) || null, confirmSeparate: separate, note,
    }) });
    if (detail) await openIdentity(detail.identity.IdentityKey);
    else { setSource(null); setRevision(n => n + 1); }
  }
  const candidateList = [...new Map([...(detail?.candidates || []), ...masters].map(m => [m.MasterKey, m])).values()];

  return <div className="space-y-4">
    <h1 className="text-2xl font-bold">Historical data review</h1>
    <p className="text-gray-600">Staged history is visible here but is not included in clinical totals until imported. Resolving a person does not automatically import or discard their events. Administrator sign-in is required.</p>
    {error && <div role="alert" className="p-3 bg-red-50 text-red-800 rounded">{error}</div>}
    <div className="flex flex-wrap gap-2">
      {queues.map(([key, label]) => <button key={key} disabled={busy} className={`${button} ${queue === key ? 'bg-blue-100' : ''}`} onClick={() => { setQueue(key); setPage(1); }}>{label}</button>)}
    </div>
    <div className="flex gap-3">
      <label>Name <input className="border rounded p-2" value={search} disabled={busy || queue === 'EXCLUDED'} onChange={e => { setSearch(e.target.value); setPage(1); }} /></label>
      <label>Status <select className="border rounded p-2" value={status} disabled={busy || queue === 'EXCLUDED'} onChange={e => { setStatus(e.target.value); setPage(1); }}><option value="PENDING">Pending</option><option value="RESOLVED">Resolved / event review</option></select></label>
      {!['EXCLUDED', 'MASTER'].includes(queue) && status === 'PENDING' && (
        <label>Reason <select className="border rounded p-2" value={reason} disabled={busy} onChange={e => { setReason(e.target.value); setPage(1); }}>
          <option value="">All reasons</option>
          {Object.entries(REASON_LABELS).map(([key, label]) => <option key={key} value={key}>{label}{listing.reasons?.[key] ? ` (${listing.reasons[key]})` : ''}</option>)}
        </select></label>
      )}
      <button className={button} disabled={busy} onClick={() => setRevision(n => n + 1)}>Refresh queues</button>
    </div>
    {queue === 'EXCLUDED' && <label className="block">Excluded source <select className="border p-2" value={excludedSource} onChange={e => { setExcludedSource(e.target.value); setPage(1); }}>{['MASTER_EXCLUDED', 'AOD', 'PATIENT', 'AOD_BASE', 'NON_ATTENDANCE', 'ALL'].map(s => <option key={s} value={s}>{s}</option>)}</select></label>}
    <p>{listing.total == null ? 'Excluded rows (100 per page)' : `${listing.total} identities in this queue`}</p>
    <div className="overflow-x-auto bg-white rounded border">
      <table className="w-full text-left"><thead><tr><th className="p-2">Recorded name / source</th><th>DOB / reason</th><th>Status</th><th>Review</th></tr></thead>
        <tbody>{listing.rows.map(row => <tr className="border-t" key={row.IdentityKey || row.SourceKey || row.MasterKey}>
          <td className="p-2">{row.FullName || row.SourceName || `${row.Source} · ${row.Sheet} · row ${row.RowNumber}`}</td>
          <td>{row.IdentityKey ? [row.DOB || 'No DOB', row.PendingReason && REASON_LABELS[row.PendingReason]].filter(Boolean).join(' · ') : (row.DOB || row.Reason || 'Not recorded')}</td><td>{row.Status}</td>
          <td><button className={button} disabled={busy} onClick={() => perform(async () => { if (row.MasterKey && !row.IdentityKey) setRegistryDetail(row); else if (row.IdentityKey) await openIdentity(row.IdentityKey); else await openSource(row.SourceKey); })}>Review</button></td>
        </tr>)}</tbody></table>
    </div>
    <div className="flex gap-3 items-center"><button className={button} disabled={busy || page === 1} onClick={() => setPage(p => p - 1)}>Previous</button><span>Page {page}</span><button className={button} disabled={busy || (listing.total == null ? listing.rows.length < 100 : page * 30 >= listing.total)} onClick={() => setPage(p => p + 1)}>Next</button></div>
    {registryDetail && <Modal title={`${registryDetail.FullName} · ${registryDetail.DOB || 'DOB missing'}`} onClose={() => setRegistryDetail(null)}>
      <p>{registryDetail.Workgroup} · Master source row {registryDetail.SourceRow}</p>
      <pre className="whitespace-pre-wrap text-sm">{JSON.stringify(JSON.parse(registryDetail.RawJSON), null, 2)}</pre>
      <button className={button} disabled={busy} onClick={() => perform(async () => { const result = await api.request(`/reconciliation/registry/${registryDetail.MasterKey}/activate`, { method: 'POST', body: '{}' }); setRegistryDetail(null); window.alert(`Master person is available as patient #${result.personId}`); })}>Add / reuse master patient</button>
    </Modal>}
    {detail && <Modal title={`${detail.identity.SourceName} — ${detail.identity.DOB || 'DOB not recorded'}`} onClose={() => setDetail(null)}>
      <div className="flex flex-wrap items-center gap-3">
        {(() => { const idx = listing.rows.findIndex(r => r.IdentityKey === detail.identity.IdentityKey);
          const prev = idx > 0 ? listing.rows[idx - 1] : null, next = idx >= 0 && idx < listing.rows.length - 1 ? listing.rows[idx + 1] : null;
          return <>
            <span>Status: {detail.identity.Status}{detail.identity.PersonID ? ` · Patient #${detail.identity.PersonID}` : ''}{listing.rows[idx]?.PendingReason ? ` · ${REASON_LABELS[listing.rows[idx].PendingReason]}` : ''}</span>
            <span className="ml-auto flex gap-2 items-center text-sm text-gray-500">
            {idx >= 0 && `${idx + 1} of ${listing.rows.length}`}
            <button className={button} disabled={busy || !prev} onClick={() => prev?.IdentityKey && openIdentity(prev.IdentityKey)}>← Prev</button>
            <button className={button} disabled={busy || !next} onClick={() => next?.IdentityKey && openIdentity(next.IdentityKey)}>Next →</button>
          </span>
          </>; })()}
      </div>
      {detail.identity.Status === 'PENDING' && <>
        <h3 className="font-semibold">Master registry candidates</h3>
        <div className="flex gap-2"><input aria-label="Search master registry" className="border p-2" value={masterSearch} onChange={e => setMasterSearch(e.target.value)} /><button className={button} disabled={busy || !masterSearch.trim()} onClick={() => perform(async () => setMasters(await api.request(`/reconciliation/masters?search=${encodeURIComponent(masterSearch)}`)))}>Search master</button></div>
        <select aria-label="Master candidate" className="border p-2 w-full" value={masterKey} onChange={e => setMasterKey(e.target.value)}><option value="">Select master person</option>{candidateList.map(m => <option key={m.MasterKey} value={m.MasterKey}>{m.FullName} · {m.DOB || 'DOB missing'} · {m.Workgroup} {m.Reason ? `· ${m.Reason}` : ''}</option>)}</select>
        <h3 className="font-semibold">Existing application patient (optional when choosing a master)</h3>
        <div className="flex gap-2"><input aria-label="Search existing patients" className="border p-2" value={personSearch} onChange={e => setPersonSearch(e.target.value)} /><button className={button} disabled={busy || !personSearch.trim()} onClick={() => perform(async () => setPeople(await api.request(`/reconciliation/people?search=${encodeURIComponent(personSearch)}`)))}>Search patients</button></div>
        <select aria-label="Existing patient" className="border p-2 w-full" value={personId} onChange={e => setPersonId(e.target.value)}><option value="">No existing patient selected</option>{people.map(p => <option key={p.PersonID} value={p.PersonID}>#{p.PersonID} · {p.FullName} · {p.DateOfBirth || 'DOB missing'}</option>)}</select>
        <p className="text-sm text-amber-800">Linking a master to a selected existing patient applies the authoritative name and DOB. If an exact master patient already exists, confirmation merges the selected patient’s history into that master patient and deactivates the duplicate. No history is deleted.</p>
        <label>Decision note <input className="border p-2 w-full" value={note} onChange={e => setNote(e.target.value)} /></label>
        <div className="flex flex-wrap gap-2">
          <button className={button} disabled={busy || !masterKey} onClick={() => perform(() => identityDecision('LINK_MASTER'))}>Use master identity</button>
          <button className={button} disabled={busy || !personId} onClick={() => perform(() => identityDecision('LINK_EXISTING'))}>Link existing patient</button>
          <button className={button} disabled={busy} onClick={() => perform(() => identityDecision('NEW'))}>Create new person</button>
          <button className={button} disabled={busy} onClick={() => perform(() => identityDecision('HOLD'))}>Leave pending</button>
        </div>
      </>}
      <h3 className="font-semibold">Original historical records</h3>
      {detail.sources.map(row => <div key={row.SourceKey} className="border rounded p-2 flex justify-between"><span>{row.Source} · {row.Sheet} · row {row.RowNumber} · {row.Status}</span><button className={button} disabled={busy} onClick={() => perform(() => openSource(row.SourceKey))}>Inspect record</button></div>)}
      <details><summary>Decision audit trail ({detail.audit.length})</summary>{detail.audit.map(a => <div className="border p-2" key={a.AuditID}>{a.CreatedAt} · {a.Action} · User #{a.UserID}<pre className="whitespace-pre-wrap text-sm">{a.Details}</pre></div>)}</details>
    </Modal>}
    {source && <Modal top title={`Source: ${source.row.Source} · row ${source.row.RowNumber} · ${source.row.Status}`} onClose={() => setSource(null)}>
      <pre className="whitespace-pre-wrap text-sm bg-gray-50 p-3">{JSON.stringify(JSON.parse(source.row.RawJSON), null, 2)}</pre>
      <h3 className="font-semibold">Existing events for this person and date ({source.existing.length})</h3>
      {source.existing.map(e => <pre className="whitespace-pre-wrap border p-2 text-sm" key={e.TestID || e.EventID}>{JSON.stringify(e, null, 2)}</pre>)}
      {source.row.Status === 'PENDING' && <>
        <label className="block">Decision note <input className="border p-2 w-full" value={note} onChange={e => setNote(e.target.value)} /></label>
        <label className="block"><input type="checkbox" checked={separate} onChange={e => setSeparate(e.target.checked)} /> I compared same-day history; this is a separate event.</label>
        <select aria-label="Duplicate existing event" className="border p-2" value={recordId} onChange={e => setRecordId(e.target.value)}><option value="">Select duplicate event</option>{source.existing.map(e => <option key={e.TestID || e.EventID} value={e.TestID || e.EventID}>Existing #{e.TestID || e.EventID} · {e.TestTime || e.EventTime || 'time not recorded'}</option>)}</select>
        <div className="flex flex-wrap gap-2"><button className={button} disabled={busy || source.row.Disposition !== 'STAGED' || !['AOD', 'PATIENT'].includes(source.row.Source)} onClick={() => perform(() => sourceDecision('IMPORT'))}>Import into clinical history</button><button className={button} disabled={busy || !recordId} onClick={() => perform(() => sourceDecision('DUPLICATE'))}>Mark as existing duplicate</button><button className={button} disabled={busy || !note.trim()} onClick={() => perform(() => sourceDecision('EXCLUDE'))}>Exclude with reason</button><button className={button} disabled={busy} onClick={() => perform(() => sourceDecision('HOLD'))}>Leave pending</button></div>
      </>}
    </Modal>}
  </div>;
}
