export const REPORT_CLIENT_SECTIONS = [
  { id: 'underwriting', tab: 'monitor', label: 'Underwriting' },
  { id: 'crm', tab: 'crm', label: 'CRM' },
  { id: 'companyOverview', tab: 'company_overview', label: 'Company Overview' },
  { id: 'transactions', tab: 'transacciones', label: 'Transacciones' },
  { id: 'financialStatements', tab: 'estados', label: 'Estados Financieros' },
  { id: 'cashFlow', tab: 'flujo', label: 'Flujo de Efectivo' },
  { id: 'reconciliation', tab: 'auditoria', label: 'Conciliación' },
  { id: 'loanTape', tab: 'loantape', label: 'Loan Tape' },
  { id: 'aforo', tab: 'aforo', label: 'Aforo' },
  { id: 'institutionalLiabilities', tab: 'pasivos_institucionales', label: 'Pasivos Institucionales' },
  { id: 'dun', tab: 'dun', label: 'DUN / Buró' },
  { id: 'financialCovenants', tab: 'cov_financiero', label: 'Indicadores Financieros' },
  { id: 'conditions', tab: 'hacer_no_hacer', label: 'Condiciones · Hacer / No Hacer' },
  { id: 'externalCovenants', tab: 'cov_externos', label: 'Calificaciones, Buró y SAT' },
] as const;
export type ClientReportSectionId = typeof REPORT_CLIENT_SECTIONS[number]['id'];
export type ReportBlockId = ClientReportSectionId | 'payment' | 'documentation' | 'opinion' | 'coBorrowers';
export const defaultReportBlocks = () => [
  { id: 'payment' as ReportBlockId, label: 'Cobranza', visible: true, order: 10 },
  { id: 'aforo' as ReportBlockId, label: 'Aforo', visible: true, order: 20 },
  { id: 'financialCovenants' as ReportBlockId, label: 'Indicadores Financieros', visible: true, order: 30 },
  { id: 'opinion' as ReportBlockId, label: 'Comentarios · Primera página', visible: true, order: 35 },
  ...REPORT_CLIENT_SECTIONS.filter(s => !['aforo', 'financialCovenants'].includes(s.id)).map((s, i) => ({ id: s.id as ReportBlockId, label: s.label, visible: true, order: 40 + i * 10 })),
  // Co-acreditados: va junto a Transacciones (orden 70); se omite solo si el cliente no comparte ninguna facility.
  { id: 'coBorrowers' as ReportBlockId, label: 'Co-acreditados', visible: true, order: 75 },
  { id: 'documentation' as ReportBlockId, label: 'Documentación', visible: true, order: 200 },
];


export interface ReportBlockConfig {
  id: ReportBlockId;
  label: string;
  visible: boolean;
  order: number;
}

export const normalizeReportBlocks = (saved: unknown): ReportBlockConfig[] => {
  const byId = new Map(
    Array.isArray(saved)
      ? saved
          .filter((block): block is Partial<ReportBlockConfig> & { id: ReportBlockId } =>
            !!block && typeof block === 'object' && defaultReportBlocks().some(defaultBlock => defaultBlock.id === (block as any).id))
          .map(block => [block.id, block])
      : [],
  );
  let nextOrder = Math.max(0, ...Array.from(byId.values()).map(b => typeof b.order === 'number' ? b.order : 0));
  return defaultReportBlocks().map(defaultBlock => {
    const savedBlock = byId.get(defaultBlock.id);
    return {
      ...defaultBlock,
      visible: typeof savedBlock?.visible === 'boolean' ? savedBlock.visible : defaultBlock.visible,
      order: typeof savedBlock?.order === 'number' ? savedBlock.order : (nextOrder += 10),
    };
  }).sort((a, b) => a.order - b.order).map((block, index) => ({ ...block, order: (index + 1) * 10 }));
};
