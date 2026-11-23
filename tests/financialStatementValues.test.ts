import test from 'node:test';
import assert from 'node:assert/strict';
import { indexFinancialStatementValues } from '../src/lib/financialStatementValues';
import type { FinancialStatement_DB } from '../src/db';

const statement = (values: number[]): FinancialStatement_DB => ({
  id: 'mismo-id', clientId: 'cliente', rawLineItems: values.map(value => ({name:'Cuenta', statementType:'estado_resultados', value})),
}) as FinancialStatement_DB;

test('el índice conserva sumas y ceros, sin unir conceptos por similitud ni tipos diferentes', () => {
  const source = statement([10, -10]);
  source.rawLineItems.push({name:'Cuenta', statementType:'balance_general', value:50}, {name:'Otra cuenta', statementType:'estado_resultados', value:20});
  const values = indexFinancialStatementValues([source]).get(source)!;
  assert.equal(values.get('estado_resultados||Cuenta'), 0);
  assert.equal(values.get('balance_general||Cuenta'), 50);
  assert.equal(values.get('estado_resultados||Otra cuenta'), 20);
  assert.equal(values.get('estado_resultados||Ausente') ?? null, null);
});

test('el índice distingue objetos con el mismo ID y una nueva lectura incorpora las correcciones', () => {
  const a = statement([10]), b = {...statement([20]), clientId:'otro'};
  const before = indexFinancialStatementValues([a,b]);
  assert.equal(before.get(a)?.get('estado_resultados||Cuenta'),10);
  assert.equal(before.get(b)?.get('estado_resultados||Cuenta'),20);
  a.rawLineItems[0].value = 30;
  const after = indexFinancialStatementValues([a,b]);
  assert.equal(after.get(a)?.get('estado_resultados||Cuenta'),30);
  assert.equal(before.get(a)?.get('estado_resultados||Cuenta'),10);
});
