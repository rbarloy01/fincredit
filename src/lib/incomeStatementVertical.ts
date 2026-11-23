import type { FinancialStatement_DB } from '../db';
import type { ClientConcept } from './clientConcepts';
import { evaluateDefinedConcept } from './financialMetrics';
import { financialCalculationValue } from './financialCalculation';
import { BASE_CONSOLIDATION_RULES } from './accountConsolidation';

const normalized = (name: string) => name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
// Sólo cuentas que representan ventas/ingresos completos; nunca una partida parcial por contener «ingresos».
const SALES_NAMES = [
  'ventas netas', 'total de ventas netas', 'total ventas netas', 'net sales', 'net revenue', 'net revenues',
  'total ingresos netos', 'total de ingresos netos', 'ingresos netos',
  'ventas totales', 'total de ventas', 'total ventas', 'total sales',
  'ingresos totales', 'total de ingresos', 'total ingresos', 'total revenue', 'total revenues', 'total income',
  'ventas', 'ingresos', 'sales', 'revenue', 'revenues', 'income',
];

export function incomeStatementVerticalBase(
  statement: FinancialStatement_DB,
  selected = '',
  concepts: ClientConcept[] = [],
): { label: string; value: number | null } {
  if (selected.startsWith('concept:')) {
    const concept = concepts.find(item => item.id === selected.slice(8));
    return { label: concept?.name || 'Concepto no disponible', value: concept ? evaluateDefinedConcept(concept, statement) : null };
  }
  if (selected) {
    const items = statement.rawLineItems.filter(item => `${item.statementType || 'otro'}||${item.name}` === selected);
    return { label: selected.split('||').slice(1).join('||') || selected, value: items.length && items.every(item => Number.isFinite(item.value)) ? items.reduce((sum, item) => sum + item.value, 0) : null };
  }
  for (const name of SALES_NAMES) {
    const matches = statement.rawLineItems.filter(item => item.statementType === 'estado_resultados' && normalized(item.name) === name);
    if (!matches.length) continue;
    const value = matches[0].value;
    return { label: matches[0].name, value: Number.isFinite(value) && matches.every(item => item.value === value) ? value : null };
  }
  // En un ER financiero sin ventas reportadas, los ingresos del negocio son
  // intereses + comisiones cobradas, antes de gastos y márgenes. Exigimos ambos
  // componentes y la estructura financiera para no tomar ingresos parciales.
  const incomeItems = statement.rawLineItems.filter(item => item.statementType === 'estado_resultados');
  const financialStructure = incomeItems.some(item => ['margen financiero', 'margen financiero por intermediacion', 'resultado por servicios'].includes(normalized(item.name)));
  if (financialStructure) {
    const component = (aliases: string[]) => {
      const names = aliases.map(normalized);
      const matches = incomeItems.filter(item => names.includes(normalized(item.name)));
      return matches.length && matches.every(item => Number.isFinite(item.value) && item.value === matches[0].value) ? matches[0] : null;
    };
    const aliasesFor = (metric: 'interestIncome' | 'feeIncome') => BASE_CONSOLIDATION_RULES.filter(rule => rule.metric === metric).flatMap(rule => rule.aliases);
    const interest = component(aliasesFor('interestIncome'));
    const fees = component(aliasesFor('feeIncome'));
    if (interest && fees) {
      const value = interest.value + fees.value;
      return { label: `${interest.name} + ${fees.name}`, value: Number.isFinite(value) ? value : null };
    }
  }
  // Compatibilidad exclusiva con registros antiguos sin detalle: el resumen no sustituye cuentas presentes.
  const legacy = statement.rawLineItems.length === 0 ? statement.mappedData?.revenue : null;
  return { label: legacy !== null && legacy !== undefined ? 'Ventas / ingresos (registro sin detalle)' : 'Ventas / ingresos no identificados', value: Number.isFinite(legacy) ? legacy : null };
}

export function incomeStatementVerticalValue(statement: FinancialStatement_DB, selected = '', concepts: ClientConcept[] = []) {
  const concept = selected.startsWith('concept:') ? concepts.find(item => item.id === selected.slice(8)) : undefined;
  return financialCalculationValue(statement, `incomeVertical:${selected}:${JSON.stringify(concept?.tokens || [])}`, () => incomeStatementVerticalBase(statement, selected, concepts).value);
}

export function incomeStatementVerticalPercent(value: number | null, base: number | null): number | null {
  return value !== null && base !== null && Number.isFinite(value) && Number.isFinite(base) && base !== 0 ? value / base : null;
}
