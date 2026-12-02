import assert from 'node:assert/strict';
import test from 'node:test';
import type { FinancialStatement_DB } from '../src/db/index';
import { getMetric, standardRatios } from '../src/lib/financialMetrics';
import { normalizeAccountName, setAccountFeedbackCache } from '../src/lib/accountFeedback';

// DinamiCash oct-26: el fondeo viene como "Acreedores diversos a largo plazo"; la app no lo reconoce como deuda.
const stmt = (clientId: string): FinancialStatement_DB => ({
  id: clientId, clientId, period: '31 de octubre de 2026', periodDate: '2026-10-31', fileName: '', mappedData: {},
  rawLineItems: [
    { name: 'Total activo', value: 80_911_013, statementType: 'balance_general', role: 'total', parent: '' },
    { name: 'Acreedores diversos a corto plazo', value: 17_215, statementType: 'balance_general', role: 'detail', parent: 'Total pasivo' },
    { name: 'Acreedores diversos a largo plazo', value: 65_000_142, statementType: 'balance_general', role: 'detail', parent: 'Total pasivo' },
    { name: 'Otros pasivos', value: 1_456_132, statementType: 'balance_general', role: 'detail', parent: 'Total pasivo' },
    { name: 'Total pasivo', value: 66_473_489, statementType: 'balance_general', role: 'subtotal', parent: '' },
    { name: 'Total capital contable', value: 14_437_524, statementType: 'balance_general', role: 'subtotal', parent: '' },
  ],
} as unknown as FinancialStatement_DB);

test('sin corrección, acreedores diversos no es deuda (en otros clientes son cuentas operativas)', () => {
  setAccountFeedbackCache('otro', {});
  assert.equal(getMetric(stmt('otro'), 'totalDebt'), null);
});

test('la corrección del analista en Deuda total cuenta solo las cuentas elegidas y lo dice en la fórmula', () => {
  setAccountFeedbackCache('dc', { totalDebt: [normalizeAccountName('Acreedores diversos a largo plazo')] });
  const s = stmt('dc');
  assert.equal(getMetric(s, 'totalDebt'), 65_000_142);
  const de = standardRatios(s).find(r => r.key === 'debt_equity')!;
  assert.ok(Math.abs((de.value as number) - 65_000_142 / 14_437_524) < 1e-9);
  assert.ok(de.formula.includes('cuentas elegidas por el analista: acreedores diversos a largo plazo'));
  // Otro cliente con el mismo nombre de cuenta no se ve afectado.
  assert.equal(getMetric(stmt('otro'), 'totalDebt'), null);
});
