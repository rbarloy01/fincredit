import React, { useEffect, useMemo, useRef, useState } from 'react';
import { db, type Client, type FinancialStatement_DB, type InstitutionalLiability_DB } from '../../db';
import type { AISettings } from '../../services/ai';
import { readDunPdf } from '../../services/dunDocument';
import { sheetToRows } from '../../lib/sheetRows';
import { LIABILITY_HISTORY_KEY, type LiabilityHistoryStore } from '../../lib/liabilityHistory';
import { DUN_REPORTS_KEY, declaredFromCurrent, declaredFromSnapshot, dunDraftFromRows, dunReconciliationSheets, emptyDunCredit, emptyDunDraft, finalizeDunDraft, readDunReportStore, reconcileDun, type DunDraft, type DunReport, type DunCreditDraft } from '../../lib/dunReconciliation';
import { loadExportModule } from '../../lib/exportLoader';
import { reserveDownloadTarget } from '../../lib/browserDownload';

interface Props { client: Client; statements: FinancialStatement_DB[]; liabilities: InstitutionalLiability_DB[]; aiSettings: AISettings }
const input = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm';
const money = (value: number | null) => value === null ? 'N/D' : value.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const creditLabels = { lender: 'Otorgante', account: 'Cuenta', currency: 'Moneda', balance: 'Saldo actual', limit: 'Límite', balanceDate: 'Actualización del saldo', lateDays: 'Días de atraso', status: 'Estatus reportado' };

export default function DunReconciliationPanel({ client, statements, liabilities, aiSettings }: Props) {
  const [reports, setReports] = useState<DunReport[]>([]);
  const [history, setHistory] = useState<LiabilityHistoryStore>({ snapshots: [] });
  const [selectedId, setSelectedId] = useState('');
  const [liabilityId, setLiabilityId] = useState('');
  const [statementId, setStatementId] = useState('');
  const [currency, setCurrency] = useState<string>(client.currency);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [draft, setDraft] = useState<DunDraft | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [page, setPage] = useState(0);
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [sourceDocumentId, setSourceDocumentId] = useState<string | undefined>();
  const [sheets, setSheets] = useState<Array<{ name: string; rows: unknown[][] }>>([]);
  const [sheetIndex, setSheetIndex] = useState(0);
  const request = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);

  const reload = async () => {
    const token = ++request.current;
    setLoading(true); setLoaded(false); setError('');
    try {
      const [saved, snapshots] = await Promise.all([
        db.getClientSetting<DunReport[]>(client.id, DUN_REPORTS_KEY, [], { strict: true }),
        db.getClientSetting<LiabilityHistoryStore>(client.id, LIABILITY_HISTORY_KEY, { snapshots: [] }, { strict: true }),
      ]);
      if (token !== request.current) return;
      if (!Array.isArray(saved) || !Array.isArray(snapshots?.snapshots)) throw new Error('El historial tiene un formato inválido. No se sustituyó por un historial vacío.');
      const own = readDunReportStore(saved, client.id).sort((a, b) => a.cutoff.localeCompare(b.cutoff) || a.createdAt.localeCompare(b.createdAt));
      setReports(own); setHistory(snapshots); setLoaded(true); setSelectedId(own.at(-1)?.id || '');
    } catch (e: any) { if (token === request.current) setError(e.message || 'No se pudo cargar la conciliación.'); }
    finally { if (token === request.current) setLoading(false); }
  };
  useEffect(() => { setDraft(null); setReports([]); setHistory({ snapshots: [] }); setCurrency(client.currency); setSourceFile(null); setSourceDocumentId(undefined); setSheets([]); void reload(); return () => { request.current++; }; }, [client.id]);
  const report = reports.find(item => item.id === selectedId) || null;
  const ownStatements = useMemo(() => statements.filter(item => item.clientId === client.id).sort((a, b) => a.periodDate.localeCompare(b.periodDate)), [statements, client.id]);
  useEffect(() => {
    setLiabilityId(history.snapshots.find(snapshot => snapshot.cutoff === report?.cutoff)?.cutoff || history.snapshots.at(-1)?.cutoff || 'actuales');
    setStatementId(ownStatements.find(statement => statement.periodDate === report?.cutoff)?.id || ownStatements.at(-1)?.id || '');
  }, [report?.id, history, ownStatements]);
  const snapshot = history.snapshots.find(item => item.cutoff === liabilityId);
  const declared = liabilityId === 'actuales' ? declaredFromCurrent(liabilities, client.id) : snapshot ? declaredFromSnapshot(snapshot) : null;
  const statement = ownStatements.find(item => item.id === statementId) || null;
  const result = useMemo(() => {
    if (!report) return { comparison: null, error: '' };
    try { return { comparison: reconcileDun(report, declared, statement, currency, client.currency, client.id, client.taxId), error: '' }; }
    catch (e: any) { return { comparison: null, error: e.message }; }
  }, [report, history, liabilityId, liabilities, statement, currency, client.id, client.taxId, client.currency]);
  const comparison = result.comparison;
  const currencies = [...new Set([client.currency, ...report?.credits.map(row => row.currency) || [], ...liabilities.map(row => row.currency)])];
  const lenders = [...new Set([...history.snapshots.flatMap(item => item.lines.map(line => line.lender)), ...liabilities.map(line => line.lenderName)])].sort();

  const openDraft = (next: DunDraft, file: File | null = null, originalId?: string) => {
    setDraft(next); setSourceFile(file); setSourceDocumentId(originalId); setReviewed(false); setPage(0); setError(''); setMessage(''); setSheets([]);
  };
  const importFile = async (file: File) => {
    const token = request.current;
    setBusy('Leyendo DUN…'); setError(''); setReviewed(false);
    try {
      if (file.size > 25 * 1024 * 1024) throw new Error('El archivo supera 25 MB. Usa una versión más ligera o captura manual.');
      if (/\.pdf$/i.test(file.name)) {
        const next = await readDunPdf(file, aiSettings);
        if (token === request.current) openDraft(next, file);
      } else if (/\.(xlsx|xls|csv)$/i.test(file.name)) {
        const XLSX = await import('xlsx');
        const workbook = /\.csv$/i.test(file.name)
          ? XLSX.read(await file.text(), { type: 'string', raw: true })
          : XLSX.read(await file.arrayBuffer(), { type: 'array' });
        const tables = workbook.SheetNames.map(name => ({ name, rows: sheetToRows<unknown[]>(XLSX, workbook.Sheets[name], { header: 1, defval: '', raw: false }) }));
        if (token !== request.current) return;
        setSourceFile(file); setSourceDocumentId(undefined); setSheets(tables); setSheetIndex(0); setDraft(null);
      } else throw new Error('Usa PDF, Excel o CSV.');
    } catch (e: any) { if (token === request.current) setError(e.message || 'No se pudo leer el DUN. Puedes capturarlo manualmente.'); }
    finally { if (token === request.current) setBusy(''); }
  };
  const readSheet = () => {
    try { const next = dunDraftFromRows(sheets[sheetIndex].rows); next.sourceName = sourceFile?.name || ''; openDraft(next, sourceFile); }
    catch (e: any) { setError(e.message); }
  };
  const updateRow = (id: string, field: keyof DunCreditDraft, value: string) => {
    setReviewed(false); setDraft(current => current ? { ...current, credits: current.credits.map(row => row.id === id ? { ...row, [field]: value } : row) } : current);
  };
  const save = async () => {
    if (!draft || !reviewed || !loaded) return;
    const token = request.current;
    setBusy('Guardando revisión…'); setError('');
    try {
      const next = finalizeDunDraft(draft, client.taxId, client.id, crypto.randomUUID(), new Date().toISOString());
      next.sourceDocumentId = sourceDocumentId;
      if (sourceFile) {
        const doc = await db.uploadClientDocument(client.id, sourceFile, 'other', { purpose: 'dun_buro', cutoff: next.cutoff, rfc: next.rfc });
        if (!doc.id || !doc.storagePath) throw new Error('No se pudo conservar el original en almacenamiento privado. No se guardó el DUN; intenta de nuevo.');
        next.sourceDocumentId = doc.id;
        if (token === request.current) { setSourceDocumentId(doc.id); setSourceFile(null); }
      }
      if (token !== request.current) return;
      const current = readDunReportStore(await db.getClientSetting<unknown>(client.id, DUN_REPORTS_KEY, [], { strict: true }), client.id);
      const saved = [...current, next].sort((a, b) => a.cutoff.localeCompare(b.cutoff) || a.createdAt.localeCompare(b.createdAt));
      await db.setClientSetting(client.id, DUN_REPORTS_KEY, saved);
      if (token !== request.current) return;
      setReports(saved); setSelectedId(next.id); setDraft(null); setMessage('Revisión guardada. Los pasivos, EEFF y covenants conservan sus datos.');
    } catch (e: any) { if (token === request.current) setError(e.message || 'No se pudo guardar. La revisión permanece en pantalla.'); }
    finally { if (token === request.current) setBusy(''); }
  };
  const exportExcel = async (template = false) => {
    const target = reserveDownloadTarget();
    setBusy('Preparando Excel…'); setError('');
    try {
      const { exportToExcel } = await loadExportModule();
      if (template) await exportToExcel([{ name: 'Créditos DUN', rows: [['Acreedor', 'Cuenta', 'Moneda', 'Saldo actual', 'Límite de crédito', 'Fecha de actualización', 'Días de atraso', 'Estatus']] }], 'Plantilla_DUN', target);
      else if (report && comparison) await exportToExcel(dunReconciliationSheets(report, declared, statement, currency, comparison), `Conciliacion_DUN_${client.name}_${report.cutoff}`, target);
    } catch (e: any) { setError(e.message || 'No se pudo exportar.'); }
    finally { setBusy(''); }
  };
  const downloadOriginal = async () => {
    if (!report?.sourceDocumentId) return;
    setBusy('Descargando original…'); setError('');
    try {
      const blob = await db.downloadSourceDocument(report.sourceDocumentId);
      const url = URL.createObjectURL(blob), anchor = document.createElement('a');
      anchor.href = url; anchor.download = report.sourceName; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e: any) { setError(e.message || 'No se pudo descargar el original.'); }
    finally { setBusy(''); }
  };

  return <section className="space-y-5">
    <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
      <h2 className="text-xl font-black text-slate-900">DUN / Buró · Pasivos · EEFF</h2>
      <p className="text-sm text-slate-600">Compara el DUN recibido de Syntage con el fondeo declarado y la deuda del balance. Las diferencias quedan por aclarar; esta revisión no marca incumplimientos.</p>
      <div className="flex flex-wrap gap-2">
        <button disabled={loading || !loaded || !!busy} className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-50" onClick={() => fileInput.current?.click()}>Cargar DUN</button>
        <input ref={fileInput} type="file" className="hidden" accept=".pdf,.xlsx,.xls,.csv" aria-label="Archivo DUN" onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void importFile(file); }} />
        <button disabled={loading || !loaded || !!busy} className="rounded-xl border px-4 py-2 text-sm font-bold" onClick={() => openDraft({ ...emptyDunDraft(), rfc: client.taxId, credits: [emptyDunCredit(crypto.randomUUID())] })}>Captura manual</button>
        <button disabled={!!busy} className="rounded-xl border px-4 py-2 text-sm font-bold" onClick={() => void exportExcel(true)}>Plantilla Excel</button>
        <button disabled={!!busy || loading} className="rounded-xl border px-4 py-2 text-sm font-bold" onClick={() => void reload()}>Actualizar fuentes</button>
      </div>
      {loading && <p role="status">Cargando reportes y cortes de pasivos…</p>}
      {busy && <p role="status" className="text-sm font-bold text-indigo-700">{busy}</p>}
      {(error || result.error) && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error || result.error}</p>}
      {message && <p role="status" className="text-sm text-emerald-700">{message}</p>}
      {!!sheets.length && <div className="flex gap-2 items-center"><select aria-label="Hoja del DUN" className={input} value={sheetIndex} onChange={e => setSheetIndex(Number(e.target.value))}>{sheets.map((sheet, index) => <option key={sheet.name} value={index}>{sheet.name}</option>)}</select><button className="border rounded-lg px-3 py-2 shrink-0" onClick={readSheet}>Revisar tabla</button></div>}
    </div>

    {draft && <div className="rounded-2xl border border-indigo-200 bg-white p-5 space-y-4">
      <h3 className="font-black text-lg">Revisar antes de guardar</h3>
      <p className="text-sm text-slate-600">Confirma RFC, unidad, moneda y saldos contra el documento. La fecha de consulta no sustituye el corte; captura la actualización propia de cada crédito si difiere. Los campos vacíos se conservan como N/D.</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {(['rfc', 'sourceName', 'cutoff', 'consultedAt'] as const).map(field => <label key={field} className="text-sm font-bold">{{ rfc: 'RFC del consultado', sourceName: 'Documento de origen', cutoff: 'Corte de los saldos', consultedAt: 'Fecha de consulta (opcional)' }[field]}<input className={input} type={field === 'cutoff' || field === 'consultedAt' ? 'date' : 'text'} value={draft[field]} onChange={e => { setReviewed(false); setDraft({ ...draft, [field]: e.target.value }); }} /></label>)}
        <label className="text-sm font-bold">Unidad del documento<select className={input} value={draft.unit} onChange={e => { setReviewed(false); setDraft({ ...draft, unit: Number(e.target.value) }); }}><option value={1}>Unidades monetarias</option><option value={1000}>Miles (× 1,000)</option><option value={1000000}>Millones (× 1,000,000)</option></select></label>
      </div>
      <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr>{['Otorgante', 'Cuenta / contrato', 'Moneda', 'Saldo actual', 'Límite (opcional)', 'Actualización del saldo', 'Días de atraso', 'Estatus reportado', 'Equivalencia en pasivos (opcional)', 'Nota', ''].map(label => <th key={label} className="min-w-[150px] px-2 py-2 text-left">{label}</th>)}</tr></thead><tbody>
        {draft.credits.slice(page * 50, (page + 1) * 50).map(row => <tr key={row.id}>
          {(['lender', 'account', 'currency', 'balance', 'limit', 'balanceDate', 'lateDays', 'status'] as const).map(field => <td key={field} className="p-1"><input aria-label={`${creditLabels[field]} ${row.id}`} className={input} type={field === 'balanceDate' ? 'date' : 'text'} value={row[field]} onChange={e => updateRow(row.id, field, e.target.value)} /></td>)}
          <td className="p-1"><select aria-label={`Equivalencia ${row.id}`} className={input} value={row.declaredLender} onChange={e => updateRow(row.id, 'declaredLender', e.target.value)}><option value="">Sólo nombre exacto</option>{lenders.map(name => <option key={name}>{name}</option>)}</select></td>
          <td className="p-1"><input aria-label={`Nota ${row.id}`} className={input} value={row.note} onChange={e => updateRow(row.id, 'note', e.target.value)} /></td>
          <td><button aria-label={`Quitar crédito ${row.id}`} className="text-rose-700" onClick={() => { setReviewed(false); setDraft({ ...draft, credits: draft.credits.filter(item => item.id !== row.id) }); }}>Quitar</button></td>
        </tr>)}
      </tbody></table></div>
      <div className="flex gap-3 flex-wrap items-center"><button className="border rounded-lg p-2" onClick={() => { setReviewed(false); setDraft({ ...draft, credits: [...draft.credits, emptyDunCredit(crypto.randomUUID())] }); setPage(Math.floor(draft.credits.length / 50)); }}>Agregar crédito</button><button disabled={page === 0} onClick={() => setPage(page - 1)}>Anterior</button><span>{draft.credits.length} créditos · página {page + 1}</span><button disabled={(page + 1) * 50 >= draft.credits.length} onClick={() => setPage(page + 1)}>Siguiente</button></div>
      <label className="block text-sm font-bold">Notas del analista<textarea className={input} value={draft.notes} onChange={e => { setReviewed(false); setDraft({ ...draft, notes: e.target.value }); }} /></label>
      <label className="flex gap-2 items-start text-sm"><input type="checkbox" checked={reviewed} onChange={e => setReviewed(e.target.checked)} />Revisé todas las filas, el RFC, las fechas, las monedas y la unidad contra el DUN original.</label>
      <div className="flex gap-2"><button disabled={!reviewed || !loaded || !!busy} className="bg-indigo-600 text-white rounded-xl px-4 py-2 font-bold disabled:opacity-40" onClick={() => void save()}>Guardar revisión</button><button disabled={!!busy} className="border rounded-xl px-4 py-2" onClick={() => setDraft(null)}>Cancelar</button></div>
    </div>}

    {loaded && !loading && !report && <p className="rounded-2xl border p-5 text-slate-600">Aún no hay DUN revisados para este cliente. Carga el reporte o captura sus créditos. La ausencia de reporte no se interpreta como deuda cero.</p>}
    {report && <div className="rounded-2xl border bg-white p-5 space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="text-sm font-bold">DUN revisado<select aria-label="DUN revisado" className={input} value={selectedId} onChange={e => setSelectedId(e.target.value)}>{[...reports].reverse().map(item => <option key={item.id} value={item.id}>{item.cutoff} · {item.sourceName} · revisión {new Date(item.createdAt).toLocaleString('es-MX')}</option>)}</select></label>
        <label className="text-sm font-bold">Pasivos enviados<select aria-label="Corte de pasivos" className={input} value={liabilityId} onChange={e => setLiabilityId(e.target.value)}><option value="actuales">Actuales · sin corte confirmado</option>{[...history.snapshots].reverse().map(item => <option key={item.cutoff} value={item.cutoff}>{item.cutoff} · {item.source || 'Historial'}</option>)}</select></label>
        <label className="text-sm font-bold">Estado financiero<select aria-label="Corte de EEFF" className={input} value={statementId} onChange={e => setStatementId(e.target.value)}><option value="">Sin EEFF</option>{[...ownStatements].reverse().map(item => <option key={item.id} value={item.id}>{item.periodDate} · {item.fileName}</option>)}</select></label>
        <label className="text-sm font-bold">Moneda<select aria-label="Moneda de conciliación" className={input} value={currency} onChange={e => setCurrency(e.target.value)}>{currencies.map(item => <option key={item}>{item}</option>)}</select></label>
      </div>
      <p className="text-xs text-slate-500">RFC {report.rfc} · Consulta {report.consultedAt || 'N/D'} · Corte DUN {report.cutoff}. El historial de pasivos legado está expresado en MXN; otras monedas se muestran por separado.</p>
      <div className="flex gap-2 flex-wrap"><button disabled={!!busy || !comparison} className="border rounded-xl px-3 py-2 font-bold" onClick={() => void exportExcel()}>Excel de conciliación</button>{report.sourceDocumentId && <button disabled={!!busy} className="border rounded-xl px-3 py-2" onClick={() => void downloadOriginal()}>Original DUN</button>}<button disabled={!!busy} className="border rounded-xl px-3 py-2" onClick={() => openDraft({ ...report, unit: 1, credits: report.credits.map(row => ({ ...row, balance: row.balance === null ? '' : String(row.balance), limit: row.limit === null ? '' : String(row.limit), lateDays: row.lateDays === null ? '' : String(row.lateDays) })) }, null, report.sourceDocumentId)}>Nueva revisión</button></div>
      {comparison && <>
        <div className="grid gap-3 sm:grid-cols-3">{[['Saldo DUN', comparison.dunTotal], ['Fondeo declarado', comparison.declaredTotal], ['Deuda con costo EEFF', comparison.statementDebt]].map(([label, value]) => <div key={String(label)} className="rounded-xl bg-slate-50 p-4"><p className="text-xs font-bold text-slate-500">{label}</p><p className="text-lg font-black">{currency} {money(value as number | null)}</p></div>)}</div>
        <p className="text-sm text-slate-600">{comparison.scopeNote}</p><p className="text-sm text-slate-600">{comparison.statementNote}</p>
        <div className="flex gap-4 flex-wrap text-sm font-bold"><span>DUN − pasivos: {comparison.dunVsDeclared === null ? 'No comparable' : `${currency} ${money(comparison.dunVsDeclared)}`}</span><span>Pasivos − EEFF: {comparison.declaredVsStatement === null ? 'No comparable' : `${currency} ${money(comparison.declaredVsStatement)}`}</span></div>
        <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr>{['Acreedor', 'Créditos DUN', 'Saldo DUN', 'Saldo pasivos', 'Diferencia', 'Revisión'].map(label => <th className="px-3 py-2 text-left whitespace-nowrap" key={label}>{label}</th>)}</tr></thead><tbody>{comparison.rows.map(row => <tr key={row.key} className="border-t"><td className="px-3 py-2 font-bold">{row.lender}<span className="block text-xs font-normal text-slate-500">DUN: {row.dunLenders.join(' / ') || 'Sin registro'} · {row.currency}</span></td><td className="px-3 py-2">{row.credits || '—'}</td><td className="px-3 py-2 whitespace-nowrap">{money(row.dun)}</td><td className="px-3 py-2 whitespace-nowrap">{money(row.declared)}</td><td className="px-3 py-2 whitespace-nowrap">{row.difference === null ? 'No comparable' : money(row.difference)}</td><td className={`px-3 py-2 font-bold ${row.label === 'Coincide' ? 'text-emerald-700' : 'text-amber-700'}`}>{row.label}</td></tr>)}</tbody></table></div>
        {report.notes && <p className="text-sm whitespace-pre-wrap"><b>Notas:</b> {report.notes}</p>}
        <details><summary className="cursor-pointer font-bold">Detalle de los {report.credits.length} créditos del DUN</summary><div className="overflow-x-auto mt-3"><table className="w-full text-xs"><thead><tr>{['Otorgante', 'Cuenta', 'Moneda', 'Saldo', 'Límite', 'Actualización', 'Atraso reportado', 'Estatus reportado', 'Nota'].map(label => <th key={label} className="p-2 text-left">{label}</th>)}</tr></thead><tbody>{report.credits.map(row => <tr key={row.id} className="border-t">{[row.lender, row.account || 'N/D', row.currency, money(row.balance), money(row.limit), row.balanceDate, row.lateDays === null ? 'N/D' : `${row.lateDays} días`, row.status || 'N/D', row.note].map((value, index) => <td className="p-2" key={index}>{value}</td>)}</tr>)}</tbody></table></div></details>
      </>}
    </div>}
  </section>;
}
