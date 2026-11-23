import test from 'node:test';
import assert from 'node:assert/strict';
import { reportedEquity } from '../src/lib/reportedEquity';
import { getMetric, standardRatios } from '../src/lib/financialMetrics';

const statement = (lines: Array<[string,number]>, mappedEquity=51331000): any => ({id:'capital',clientId:'prueba-capital',periodDate:'2026-08-31',period:'Ago 2026',rawLineItems:lines.map(([name,value])=>({name,value,statementType:'balance_general'})),mappedData:{equity:mappedEquity,totalAssets:67387000},extraAccounts:[]});

test('capital de Red Girasol: usa el total reportado, sin sumar subtotales y componentes ni un resumen distinto', () => {
  const cut=statement([['Capital social',4740000],['Aportaciones para futuros aumentos de capital formalizadas en asamblea',14768000],['Prima en venta de acciones',31824000],['Capital contribuido',51331000],['Resultados acumulados (incluye resultado del ejercicio)',-38431000],['Capital ganado',-38431000],['Total capital contable',12900000],['Total activo',67387000],['Total pasivo y capital contable',67387000]]);
  assert.equal(reportedEquity(cut),12900000);
  assert.equal(getMetric(cut,'equity'),12900000);
  assert.equal(standardRatios(cut).find(r=>r.key==='capitalization')?.value,12900000/67387000);
});

test('capital reportado cero o negativo es válido; totales contradictorios no se resuelven con mapped_data', () => {
  for(const value of [0,-100]) assert.equal(getMetric(statement([['Total capital contable',value]]),'equity'),value);
  assert.equal(getMetric(statement([['Total capital contable',100],['Capital contable',200]]),'equity'),null);
  assert.equal(reportedEquity(statement([['Total pasivo y capital contable',100],['Capital contribuido',50]])),undefined);
  assert.equal(getMetric(statement([['Efectivo',100]]),'equity'),null);
  assert.equal(getMetric(statement([],250),'equity'),250);
});

test('el capital explícito no se descarta por igualar el activo cuando no hay pasivo', () => {
  assert.equal(getMetric(statement([['Total capital contable',100],['Total pasivo y capital contable',100]]),'equity'),100);
});
