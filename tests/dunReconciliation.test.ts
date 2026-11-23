import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { declaredFromCurrent, declaredFromSnapshot, dunDraftFromRows, dunReconciliationSheets, emptyDunDraft, emptyDunCredit, finalizeDunDraft, readDunExtraction, readDunReportStore, reconcileDun, validDunDate, type DunCredit, type DunReport, type DeclaredDebtSource } from '../src/lib/dunReconciliation';

const rfc = 'RGI160414TR9';
const credit = (changes: Partial<DunCredit> = {}): DunCredit => ({ id: 'credito', lender: 'Banco Uno', account: '***001', currency: 'MXN', balance: 100, limit: null, lateDays: null, status: '', balanceDate: '2026-08-31', declaredLender: '', note: '', ...changes });
const report = (credits = [credit()]): DunReport => ({ id: 'dun', clientId: 'cliente', rfc, cutoff: '2026-08-31', consultedAt: '2026-09-05', sourceName: 'DUN.pdf', credits, notes: '', createdAt: '2026-10-29T10:00:00Z' });
const declared = (lines = [{ lender: 'Banco Uno', currency: 'MXN', balance: 100 }], cutoff: string | null = '2026-08-31'): DeclaredDebtSource => ({ lines, cutoff, source: 'Pasivos agosto' });
const statement = (changes: any = {}): any => ({ id: 'eff', clientId: 'cliente', periodDate: '2026-08-31', fileName: 'EEFF.pdf', rawLineItems: [
  { name: 'Préstamos bancarios y de otros organismos de corto plazo', value: 100, statementType: 'balance_general' },
  { name: 'Préstamos bancarios y de otros organismos de largo plazo', value: 50, statementType: 'balance_general' },
  { name: 'Total pasivo', value: 300, statementType: 'balance_general' },
], mappedData: {}, extraAccounts: [], ...changes });
const compare = (a = report(), b: DeclaredDebtSource | null = declared(), c: any = statement(), currency = 'MXN') => reconcileDun(a, b, c, currency, 'MXN', 'cliente', rfc);

test('DUN: conserva créditos y concilia por acreedor exacto y moneda sin duplicar el detalle', () => {
  const a=report([credit({id:'a',balance:70,lender:'BÁNCO UNO'}),credit({id:'b',balance:30})]);
  const result=compare(a);
  assert.equal(result.rows.length,1);
  assert.equal(result.rows[0].credits,2);
  assert.equal(result.rows[0].dun,100);
  assert.equal(result.rows[0].label,'Coincide');
  assert.equal(result.dunVsDeclared,0);
  assert.equal(a.credits.length,2);
});

test('nombres similares no prueban identidad; una equivalencia explícita del analista sí puede unirlos', () => {
  const a=report([credit({lender:'Banco Uno Financiera'})]);
  const result=compare(a);
  assert.equal(result.rows.length,2);
  assert.ok(result.rows.some(row=>row.label==='Sólo DUN · por aclarar'));
  assert.ok(result.rows.some(row=>row.label==='Sólo pasivos · por aclarar'));
  a.credits[0].declaredLender='Banco Uno';
  assert.equal(compare(a).rows[0].label,'Coincide');
  assert.deepEqual(compare(a).rows[0].dunLenders,['Banco Uno Financiera']);
});

test('no convierte ausencias, reportes vacíos ni saldos parciales en cero o en coincidencia', () => {
  assert.equal(compare(report([])).dunTotal,null);
  assert.equal(compare(report(),declared([])).declaredTotal,null);
  assert.equal(compare(report(),null).declaredTotal,null);
  const missing=compare(report([credit({id:'a',balance:100}),credit({id:'b',balance:null})]));
  assert.equal(missing.dunTotal,null);
  assert.equal(missing.rows[0].difference,null);
  assert.equal(missing.rows[0].label,'Saldo faltante');
  const zero=compare(report([credit({balance:0,status:'Cerrado'})]),declared([{lender:'Banco Uno',currency:'MXN',balance:0}]));
  assert.equal(zero.dunTotal,0);
  assert.equal(zero.rows[0].difference,0);
  assert.equal(zero.rows[0].label,'Coincide');
});

test('la fecha de consulta no sustituye el saldo y un crédito actualizado en otro corte no se declara comparable', () => {
  const a=report(); a.consultedAt='2026-08-31'; a.cutoff='2026-07-31';
  assert.equal(compare(a).dunVsDeclared,null);
  const differentCredit=compare(report([credit({balanceDate:'2026-07-31'})]));
  assert.equal(differentCredit.rows[0].difference,null);
  assert.equal(differentCredit.dunVsDeclared,null);
  assert.match(differentCredit.rows[0].label,/Cortes distintos/);
  assert.equal(compare(report(),declared(undefined,null)).dunVsDeclared,null);
});

test('monedas separadas: no suma USD a MXN ni compara un subtotal de pasivos con la deuda completa de EEFF', () => {
  const a=report([credit(),credit({id:'usd',balance:500,currency:'USD'})]);
  const b=declared([{lender:'Banco Uno',currency:'MXN',balance:100},{lender:'Banco Uno',currency:'USD',balance:500}]);
  assert.equal(compare(a,b).dunTotal,100);
  assert.equal(compare(a,b).declaredTotal,100);
  assert.equal(compare(a,b).declaredVsStatement,null);
  const usd=compare(a,b,statement(),'USD');
  assert.equal(usd.dunTotal,500);
  assert.equal(usd.statementDebt,null);
  assert.equal(usd.declaredVsStatement,null);
});

test('contra EEFF compara deuda con costo, nunca total pasivo; sin deuda identificada queda N/D', () => {
  const result=compare(report(),declared([{lender:'Banco Uno',currency:'MXN',balance:150}]));
  assert.equal(result.statementDebt,150);
  assert.equal(result.declaredVsStatement,0);
  assert.equal(compare(report(),declared(),statement({periodDate:'2026-07-31'})).declaredVsStatement,null);
  assert.equal(compare(report(),declared(),statement({rawLineItems:[{name:'Total pasivo',value:300,statementType:'balance_general'}]})).statementDebt,null);
});

test('rechaza mezclar RFC, clientes o estados financieros de otra entidad', () => {
  assert.throws(()=>compare({...report(),rfc:'OTR160414TR9'}),/RFC/);
  assert.throws(()=>compare({...report(),clientId:'otro'}),/cliente/);
  assert.throws(()=>compare(report(),declared(),statement({clientId:'otro'})),/cliente/);
});

test('fuentes: historial conserva corte y pesos; saldos actuales no inventan fecha y se filtran por cliente', () => {
  const snapshot=declaredFromSnapshot({cutoff:'2026-08-31',createdAt:'',lines:[{lender:'Banco Uno',balance:100,term:'corto'}]});
  assert.equal(snapshot.cutoff,'2026-08-31'); assert.equal(snapshot.lines[0].currency,'MXN');
  const current=declaredFromCurrent([{clientId:'otro',lenderName:'Ajeno',currency:'MXN',currentBalance:100},{clientId:'cliente',lenderName:'Banco Uno',currency:'MXN',currentBalance:null}] as any,'cliente');
  assert.equal(current.cutoff,null); assert.equal(current.lines.length,1); assert.equal(current.lines[0].balance,null);
});

test('revisión: RFC obligatorio, fechas reales, números ausentes N/D, cero real y conversión explícita de unidad', () => {
  const draft={...emptyDunDraft(),rfc,cutoff:'2026-08-31',sourceName:'DUN.pdf',unit:1000,credits:[{...emptyDunCredit('a'),lender:'Banco Uno',currency:'MXN',balance:'1,234.50',limit:'0',lateDays:'30'}]};
  const saved=finalizeDunDraft(draft,rfc,'cliente','id','fecha');
  assert.equal(saved.credits[0].balance,1234500); assert.equal(saved.credits[0].limit,0); assert.equal(saved.credits[0].lateDays,30); assert.equal(saved.credits[0].balanceDate,draft.cutoff);
  assert.equal(finalizeDunDraft({...draft,credits:[{...draft.credits[0],balance:''}]},rfc,'cliente','id','fecha').credits[0].balance,null);
  assert.throws(()=>finalizeDunDraft(draft,'','cliente','id','fecha'),/RFC/);
  assert.throws(()=>finalizeDunDraft({...draft,rfc:'OTR160414TR9'},rfc,'cliente','id','fecha'),/RFC/);
  assert.throws(()=>finalizeDunDraft({...draft,cutoff:'2026-02-30'},rfc,'cliente','id','fecha'),/fecha/);
  assert.throws(()=>finalizeDunDraft({...draft,cutoff:'',consultedAt:'2026-08-31'},rfc,'cliente','id','fecha'),/corte/);
  assert.throws(()=>finalizeDunDraft({...draft,credits:[]},rfc,'cliente','id','fecha'),/deuda cero/);
  for(const changes of [{balance:'N/D'},{balance:'-1'},{currency:''},{lateDays:'1.5'},{balanceDate:'2026-13-01'}]) assert.throws(()=>finalizeDunDraft({...draft,credits:[{...draft.credits[0],...changes}]},rfc,'cliente','id','fecha'));
  assert.equal(validDunDate('2024-02-29'),true); assert.equal(validDunDate('2026-02-29'),false);
});

test('importación DUN: saldo actual no es pago ni vencido, y MOP no se transforma en días', () => {
  const draft=dunDraftFromRows([['Reporte'],['Otorgante','Saldo vencido','Pago','Saldo actual','Moneda','MOP','Cuenta'],['Banco Uno','40','5','100','MXN','03','***001']]);
  assert.equal(draft.credits[0].balance,'100'); assert.equal(draft.credits[0].lateDays,''); assert.equal(draft.credits[0].account,'***001');
  assert.throws(()=>dunDraftFromRows([['Otorgante','Pago'],['Banco Uno',5]]),/encabezados/);
  assert.throws(()=>dunDraftFromRows([['Otorgante','Saldo actual','Saldo'],['Banco Uno',100,200]]),/más de una/);
  assert.throws(()=>dunDraftFromRows([['Otorgante','Saldo actual'],['Total',100]]),/totales/);
});

test('lectura automática sólo prepara revisión: RFC y fechas ausentes no se completan con el cliente esperado', () => {
  const draft=readDunExtraction({credits:[{lender:'Banco Uno',balance:0,limit:null}]});
  assert.equal(draft.rfc,''); assert.equal(draft.cutoff,''); assert.equal(draft.credits[0].balance,'0'); assert.equal(draft.credits[0].limit,''); assert.equal(draft.credits[0].currency,'');
  assert.throws(()=>readDunExtraction({saldo:100}),/tabla/);
});

test('un historial corrupto o de otra entidad no se sustituye por una lista vacía al guardar', () => {
  assert.deepEqual(readDunReportStore([report()],'cliente'),[report()]);
  assert.throws(()=>readDunReportStore({},'cliente'),/historial/);
  assert.throws(()=>readDunReportStore([{...report(),clientId:'otro'}],'cliente'),/otro cliente/);
  assert.throws(()=>readDunReportStore([report([credit({balance:'100' as any})])],'cliente'),/detalle/);
  assert.throws(()=>readDunReportStore([report(),report()],'cliente'),/historial/);
});

test('Excel conserva fechas, diferencias no comparables, detalle y notas sin generar incumplimientos', () => {
  const a=report(); a.notes='Aclaración pendiente con el cliente';
  const b=declared(undefined,'2026-07-31');
  const sheets=dunReconciliationSheets(a,b,statement(),'MXN',compare(a,b));
  assert.equal(sheets.length,2);
  assert.ok(sheets[0].rows.some(row=>row[0]==='DUN menos pasivos'&&row[1]==='No comparable'));
  assert.ok(sheets[0].rows.some(row=>row[0]==='Notas del analista'&&row[1]===a.notes));
  assert.equal(sheets[1].rows[2][3],100);
  const source=readFileSync('src/components/report/ReportView.tsx','utf8');
  assert.ok(source.includes('<DunReportSummary'));
  assert.ok(!source.includes("label: 'Score Buró', value: '712'"));
  assert.ok(!source.includes('Reporte Buró de Crédito actualizado — Score 712'));
});
