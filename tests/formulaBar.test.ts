import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBarText, tokensToBarText, finalizeFormulaTokens } from '../src/lib/formulaBar.ts';

const labels = { netIncome: 'Utilidad Neta', ebitda: 'EBITDA', totalDebt: 'Deuda Total', 'account:balance_general::Caja': 'Caja', 'account:estado_resultados::Otros': 'Otros', 'account:balance_general::Otros': 'Otros' };

test('multiplicar por -1 se puede escribir', () => {
  assert.deepEqual(parseBarText('[Utilidad Neta] * -1', labels), { tokens: ['ref:netIncome', '*', 'num:-1'], errors: [] });
  assert.deepEqual(parseBarText('-[Utilidad Neta]', labels).tokens, ['num:-1', '*', 'ref:netIncome']);
  assert.deepEqual(parseBarText('[Deuda Total] - -[EBITDA]', labels).tokens, ['ref:totalDebt', '-', 'num:-1', '*', 'ref:ebitda']);
});

test('números con comas, decimales, porcentaje y nombres sin corchetes', () => {
  assert.deepEqual(parseBarText('(caja + 500,000.5) / deuda total', labels).tokens, ['(', 'ref:account:balance_general::Caja', '+', 'num:500000.5', ')', '/', 'ref:totalDebt']);
  assert.deepEqual(parseBarText('[EBITDA] * 15%', labels).tokens, ['ref:ebitda', '*', 'num:0.15']);
});

test('ida y vuelta texto ⇄ tokens, incluidas cuentas repetidas y del mes', () => {
  const tokens = ['(', 'ref:month:netIncome', '+', 'ref:account:balance_general::Otros', ')', '*', 'num:-1'];
  const text = tokensToBarText(tokens, labels);
  assert.equal(text, '([Utilidad Neta (del mes)] + [account:balance_general::Otros]) * -1');
  assert.deepEqual(parseBarText(text, labels).tokens, tokens);
});

test('errores claros en vez de guardar algo roto', () => {
  assert.match(parseBarText('[Utilidad] /', labels).errors[0], /termina en un operador/);
  assert.match(parseBarText('[Nada] + 1', labels).errors[0], /No encontré/);
  assert.match(parseBarText('[Otros] + 1', labels).errors[0], /más de un estado/);
  assert.match(parseBarText('([EBITDA] + 1', labels).errors[0], /cerrar un paréntesis/);
});

test('los botones que dejan un menos al inicio también se corrigen', () => {
  assert.deepEqual(finalizeFormulaTokens(['-', 'ref:ebitda', '/', 'ref:totalDebt']).tokens, ['num:-1', '*', 'ref:ebitda', '/', 'ref:totalDebt']);
});
