import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyAccount, withHierarchySections } from '../src/lib/accountClassification';

const bg = (name: string, parent: string | null) => ({ name, parent, statementType: 'balance_general' as const, value: 1 });
const sectionOf = (items: ReturnType<typeof bg>[], name: string) => {
  const it = withHierarchySections(items).find(i => i.name === name)!;
  return classifyAccount('balance_general', it.name, (it as any).sectionPath);
};

test('la jerarquía del estado decide la sección, no el nombre (caso Finerik / Flieben 3)', () => {
  const items = [
    bg('Total activo', null),
    bg('Activo circulante', 'Total activo'),
    bg('Efectivo y equivalentes de efectivo', 'Activo circulante'),
    bg('IVA por acreditar', 'Activo circulante'),
    bg('Estimación preventiva para riesgos crediticios', 'Total activo'),
    bg('Capital por cobrar', 'Total activo'),
    bg('Total pasivo y capital contable', null),
    bg('Total pasivo', 'Total pasivo y capital contable'),
    bg('Anticipo de clientes', 'Total pasivo'),
    bg('Préstamo Hexágono Capital', 'Total pasivo'),
    bg('Total capital contable', 'Total pasivo y capital contable'),
    bg('Resultado neto', 'Total capital contable'),
  ];
  assert.equal(sectionOf(items, 'Efectivo y equivalentes de efectivo'), 'ACTIVO');
  assert.equal(sectionOf(items, 'IVA por acreditar'), 'ACTIVO');
  assert.equal(sectionOf(items, 'Estimación preventiva para riesgos crediticios'), 'ACTIVO');
  assert.equal(sectionOf(items, 'Capital por cobrar'), 'ACTIVO');
  assert.equal(sectionOf(items, 'Anticipo de clientes'), 'PASIVO');
  assert.equal(sectionOf(items, 'Préstamo Hexágono Capital'), 'PASIVO');
  assert.equal(sectionOf(items, 'Resultado neto'), 'CAPITAL');
});

test('un padre que solo existe como nombre también decide la sección', () => {
  assert.equal(sectionOf([bg('Efectivo y equivalentes', 'Total activo a corto plazo')], 'Efectivo y equivalentes'), 'ACTIVO');
});

test('sin jerarquía: "equivalentes" no es IVA y los activos con palabras de impuesto/seguro van a activo', () => {
  assert.equal(classifyAccount('balance_general', 'Efectivo y equivalentes', null), 'ACTIVO');
  assert.equal(classifyAccount('balance_general', 'Seguros pagados por anticipado', null), 'ACTIVO');
  assert.equal(classifyAccount('balance_general', 'Impuestos a favor', null), 'ACTIVO');
  assert.equal(classifyAccount('balance_general', 'IVA por pagar', null), 'PASIVO');
});
