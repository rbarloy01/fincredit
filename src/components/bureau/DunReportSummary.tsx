import React, { useEffect, useMemo, useState } from 'react';
import { db, type Client, type FinancialStatement_DB, type InstitutionalLiability_DB } from '../../db';
import { LIABILITY_HISTORY_KEY, type LiabilityHistoryStore } from '../../lib/liabilityHistory';
import { DUN_REPORTS_KEY, declaredFromCurrent, declaredFromSnapshot, readDunReportStore, reconcileDun, type DunReport } from '../../lib/dunReconciliation';

const amount = (value: number | null) => value === null ? 'N/D' : value.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
interface Props { client: Client; statements: FinancialStatement_DB[]; liabilities: InstitutionalLiability_DB[]; onReady: (ready: boolean) => void }

export default function DunReportSummary({ client, statements, liabilities, onReady }: Props) {
  const [reports, setReports] = useState<DunReport[]>([]);
  const [history, setHistory] = useState<LiabilityHistoryStore>({ snapshots: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    onReady(false); setLoading(true); setError(''); setReports([]);
    Promise.all([db.getClientSetting<DunReport[]>(client.id, DUN_REPORTS_KEY, [], { strict: true }), db.getClientSetting<LiabilityHistoryStore>(client.id, LIABILITY_HISTORY_KEY, { snapshots: [] }, { strict: true })])
      .then(([saved, snapshots]) => {
        if (!active) return;
        if (!Array.isArray(saved) || !Array.isArray(snapshots?.snapshots)) throw new Error('El historial DUN o de pasivos no tiene un formato válido.');
        setReports(readDunReportStore(saved, client.id)); setHistory(snapshots);
      }).catch((e: any) => { if (active) setError(e.message || 'No se pudo cargar la conciliación.'); })
      .finally(() => { if (active) { setLoading(false); onReady(true); } });
    return () => { active = false; };
  }, [client.id, onReady]);
  const data = useMemo(() => {
    const report = [...reports].sort((a, b) => a.cutoff.localeCompare(b.cutoff) || a.createdAt.localeCompare(b.createdAt)).at(-1);
    if (!report) return null;
    const snapshot = history.snapshots.find(item => item.cutoff === report.cutoff);
    const declared = snapshot ? declaredFromSnapshot(snapshot) : declaredFromCurrent(liabilities, client.id);
    const statement = statements.find(item => item.clientId === client.id && item.periodDate === report.cutoff) || null;
    try { return { report, declared, statement, comparison: reconcileDun(report, declared, statement, client.currency, client.currency, client.id, client.taxId), error: '' }; }
    catch (e: any) { return { report, declared, statement, comparison: null, error: e.message }; }
  }, [reports, history, statements, liabilities, client.id, client.taxId, client.currency]);
  return <div style={{ color: '#0f172a', fontSize: 10, lineHeight: 1.5 }}>
    <h3 style={{ fontSize: 17, margin: '0 0 8px', fontWeight: 900 }}>Conciliación DUN / Buró · Pasivos · EEFF</h3>
    <p>Fuente externa: DUN recibido mediante Syntage. Se compara contra el fondeo declarado y la deuda con costo; una diferencia no constituye incumplimiento.</p>
    {loading ? <p>Cargando conciliación…</p> : error || data?.error ? <p style={{ color: '#be123c' }}>{error || data?.error}</p> : !data ? <p>Sin DUN revisado para este cliente. No hay saldo de Buró ni score confirmado que mostrar. Carga y revisa el documento en la pestaña DUN / Buró.</p> : data.comparison && <>
      <p><b>RFC:</b> {data.report.rfc} · <b>Corte DUN:</b> {data.report.cutoff} · <b>Consulta:</b> {data.report.consultedAt || 'N/D'}<br /><b>Documento:</b> {data.report.sourceName}<br /><b>Corte pasivos:</b> {data.declared.cutoff || 'Sin confirmar'} · <b>Corte EEFF:</b> {data.statement?.periodDate || 'Sin EEFF del mismo corte'} · <b>Moneda:</b> {client.currency}</p>
      <table style={{ width: '100%', borderCollapse: 'collapse', margin: '12px 0' }}><tbody>{[
        ['Saldo DUN', amount(data.comparison.dunTotal)], ['Fondeo declarado', amount(data.comparison.declaredTotal)], ['Deuda con costo EEFF', amount(data.comparison.statementDebt)], ['DUN menos pasivos', data.comparison.dunVsDeclared === null ? 'No comparable' : amount(data.comparison.dunVsDeclared)], ['Pasivos menos EEFF', data.comparison.declaredVsStatement === null ? 'No comparable' : amount(data.comparison.declaredVsStatement)],
      ].map(([label, value]) => <tr key={label}><td style={{ padding: 7, borderBottom: '1px solid #e2e8f0', fontWeight: 700 }}>{label}</td><td style={{ padding: 7, borderBottom: '1px solid #e2e8f0', textAlign: 'right' }}>{value}</td></tr>)}</tbody></table>
      <p>{data.comparison.scopeNote}</p><p>{data.comparison.statementNote}</p>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 9 }}><thead><tr>{['Acreedor', 'DUN', 'Pasivos', 'Revisión'].map(label => <th key={label} style={{ textAlign: 'left', padding: 6, background: '#edf2ff' }}>{label}</th>)}</tr></thead><tbody>{data.comparison.rows.slice(0, 12).map(row => <tr key={row.key}><td style={{ padding: 6 }}>{row.lender}</td><td style={{ padding: 6 }}>{amount(row.dun)}</td><td style={{ padding: 6 }}>{amount(row.declared)}</td><td style={{ padding: 6 }}>{row.label}</td></tr>)}</tbody></table>
      {data.comparison.rows.length > 12 && <p>Se muestran 12 de {data.comparison.rows.length} acreedores. El detalle completo está en DUN / Buró y su Excel de conciliación.</p>}
      {data.report.notes && <p style={{ whiteSpace: 'pre-wrap' }}><b>Notas del analista:</b> {data.report.notes}</p>}
    </>}
    <p style={{ marginTop: 16, color: '#64748b' }}>Estatus fiscal registrado: {client.fiscalBuroStatus?.satAlCorriente === true ? 'Al corriente (capturado)' : client.fiscalBuroStatus?.satAlCorriente === false ? 'No al corriente (capturado)' : 'Sin dato'}{client.fiscalBuroStatus?.satNotes ? ` · ${client.fiscalBuroStatus.satNotes}` : ''}.</p>
  </div>;
}
