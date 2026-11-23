import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Report from '../src/components/report/ReportView';
import { defaultReportTransactionId, fitReportPage, reportMonitoringPeriods, reportCovenantEvaluation } from '../src/lib/monitoringReport';
import type { Client, Transaction, InstitutionalLiability_DB } from '../src/db';

test('el reporte actual abre una facility activa aunque la selección antigua esté terminada', () => {
  const txs = [{ id: 'vieja', monitoringPaused: true }, { id: 'actual', monitoringPaused: false }];
  assert.equal(defaultReportTransactionId(txs, 'vieja'), 'actual');
  assert.equal(defaultReportTransactionId(txs), 'actual');
  assert.equal(defaultReportTransactionId(txs, 'actual'), 'actual');
  assert.equal(defaultReportTransactionId(txs.slice(0, 1), 'vieja'), 'vieja');
  assert.equal(defaultReportTransactionId([]), '');
});

test('los periodos trimestrales, semestrales y anuales respetan los meses reales', () => {
  assert.deepEqual(reportMonitoringPeriods('2026-09', 'trimestral', 4), ['2026-09', '2026-06', '2026-03', '2025-12']);
  assert.deepEqual(reportMonitoringPeriods('2026-09', 'semestral', 3), ['2026-09', '2026-03', '2025-09']);
  assert.deepEqual(reportMonitoringPeriods('2026-09', 'anual', 3), ['2026-09', '2025-09', '2024-09']);
  assert.deepEqual(reportMonitoringPeriods('2026-01', 'mensual', 2), ['2026-01', '2025-12']);
});

test('la primera hoja PDF conserva el contenido entero dentro del área imprimible', () => {
  for (const height of [900, 1123, 1500, 2400]) {
    const page = fitReportPage(794, height);
    assert.ok(page.x >= 8 && page.y >= 8);
    assert.ok(page.x + page.width <= 202.001 && page.y + page.height <= 289.001);
    assert.ok(Math.abs(page.width / page.height - 794 / height) < 1e-8);
  }
});

test('la versión inversionista incluye comentarios en la primera hoja y los pasivos después', () => {
  const client = { id: 'qa', name: 'Cliente QA', status: 'activo', currency: 'MXN', creditType: [], paymentHistory: [], aforoHistory: [], documentation: [], opinion: 'Comentario que debe aparecer en primera página.', totalCreditValue: 1000 } as unknown as Client;
  const transactions = [{ id: 'activa', clientId: 'qa', name: 'Facility QA', originalAmount: 1000, currency: 'MXN' }] as Transaction[];
  const liabilities = [{ id: 'pasivo', clientId: 'qa', lenderName: 'Acreedor QA', liabilityType: 'prestamo_simple', originalAmount: 100, currentBalance: 80, currency: 'MXN', interestRate: 0.1, createdAt: '', updatedAt: '' }] as InstitutionalLiability_DB[];
  const html = renderToStaticMarkup(React.createElement(Report, { client, transactions, statements: [], covenants: [], loanTapes: [], institutionalLiabilities: liabilities, onClientUpdate() {}, onClose() {} }));
  const first = html.slice(html.indexOf('id="pdf-page-1"'), html.indexOf('data-report-page="supplemental"'));
  assert.match(first, /Comentario que debe aparecer en primera página/);
  assert.doesNotMatch(first, /Pasivos Institucionales|Acreedor QA/);
  assert.match(html.slice(html.indexOf('data-report-page="supplemental"')), /Acreedor QA/);
});


test('aforo se monitorea con su propio corte aunque no exista estado financiero del mes', () => {
  const cov = { id:'aforo', clientId:'qa', transactionId:'actual', name:'Aforo', type:'financial', formula:'aforo:facility', operator:'gte', threshold:'1.35', description:'', createdAt:'', isCustom:true } as any;
  const cuts = [{ month:'2026-08', value:'1.20x', status:'bad', transactionId:'actual', evaluated:true }] as any;
  assert.deepEqual(reportCovenantEvaluation(cov,'2026-08',[],cuts),{value:1.2,status:'incumple'});
  assert.deepEqual(reportCovenantEvaluation({...cov,monitoringPaused:true},'2026-08',[],cuts),{value:1.2,status:'pausado'});
  assert.deepEqual(reportCovenantEvaluation(cov,'2026-07',[],cuts),{value:null,status:'sin_dato'});
  assert.deepEqual(reportCovenantEvaluation({...cov,transactionId:'otra'},'2026-08',[],cuts),{value:null,status:'sin_dato'});
});

test('el canvas contiene todas las pestañas del cliente, incluyendo condiciones y loan tape', async () => {
  const { REPORT_CLIENT_SECTIONS, defaultReportBlocks } = await import('../src/lib/reportSections');
  const expectedTabs = ['monitor','crm','company_overview','transacciones','estados','flujo','auditoria','loantape','aforo','pasivos_institucionales','dun','cov_financiero','hacer_no_hacer','cov_externos'];
  assert.deepEqual(REPORT_CLIENT_SECTIONS.map(s => s.tab), expectedTabs);
  const blocks = defaultReportBlocks();
  for (const section of REPORT_CLIENT_SECTIONS) assert.ok(blocks.some(b => b.id === section.id && b.visible));
  assert.equal(new Set(blocks.map(b => b.id)).size, blocks.length);
});

test('la versión inversionista exporta secciones de loan tape y condiciones aunque no haya análisis AI', () => {
  const client = { id:'qa',name:'Cliente QA',status:'activo',currency:'MXN',creditType:[],paymentHistory:[],aforoHistory:[],documentation:[],totalCreditValue:1000 } as unknown as Client;
  const tapes = [{ id:'tape',clientId:'qa',fileName:'cartera-real.xlsx',uploadDate:'2026-09-30',tapeType:'credito',extractedData:{_standardized:[{loan_id:'1',client:'Acreditado de prueba',amount:100,outstanding_balance:90,days_overdue:0,file_date:'2026-09-30'}]} }] as any;
  const html = renderToStaticMarkup(React.createElement(Report,{client,transactions:[],statements:[],covenants:[],loanTapes:tapes,onClientUpdate(){},onClose(){}}));
  assert.match(html, /data-report-block="loanTape"/);
  assert.match(html, /cartera-real.xlsx/);
  assert.match(html, /data-report-block="conditions"/);
  assert.match(html, /data-report-block="crm"/);
  assert.match(html, /data-report-block="cashFlow"/);
  assert.match(html, /data-report-block="reconciliation"/);
});


test('las plantillas antiguas recuperan las secciones nuevas sin perder selecciones ni crear órdenes repetidos', async () => {
  const {normalizeReportBlocks,REPORT_CLIENT_SECTIONS}=await import('../src/lib/reportSections');
  const blocks=normalizeReportBlocks([{id:'loanTape',visible:false,order:10},{id:'institutionalLiabilities',visible:true,order:20}]);
  assert.equal(blocks.find(b=>b.id==='loanTape')?.visible,false);
  for(const section of REPORT_CLIENT_SECTIONS) assert.ok(blocks.some(b=>b.id===section.id));
  assert.equal(new Set(blocks.map(b=>b.order)).size,blocks.length);
  assert.equal(blocks[0].id,'loanTape');
  assert.equal(blocks[1].id,'institutionalLiabilities');
});
