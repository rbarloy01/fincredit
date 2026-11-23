import test from 'node:test';
import assert from 'node:assert/strict';
import type { FinancialStatement_DB } from '../src/db';
import { incomeStatementVerticalBase, incomeStatementVerticalPercent } from '../src/lib/incomeStatementVertical';
import { buildER, buildFriendlyStatementSheets } from '../src/lib/export';

const statement = (lines: Array<[string,number]>, revenue=9999): FinancialStatement_DB => ({
  id:'corte',clientId:'prueba',period:'Dic 2025',periodDate:'2025-12-31',
  rawLineItems:lines.map(([name,value])=>({name,value,statementType:'estado_resultados'})),
  mappedData:{revenue},extraAccounts:[],
}) as FinancialStatement_DB;

test('vertical ER: divide cada cuenta entre ventas netas, nunca la primera partida de ingresos ni el resumen', () => {
  const cut=statement([['Otros ingresos',20],['Ingresos por intereses',80],['Ventas netas',1000],['Costo de ventas',600],['Resultado neto',100]]);
  assert.deepEqual(incomeStatementVerticalBase(cut),{label:'Ventas netas',value:1000});
  assert.equal(incomeStatementVerticalPercent(600,incomeStatementVerticalBase(cut).value),0.6);
  assert.equal(incomeStatementVerticalPercent(1000,incomeStatementVerticalBase(cut).value),1);
  assert.equal(incomeStatementVerticalPercent(100,incomeStatementVerticalBase(cut).value),0.1);
  assert.equal(cut.mappedData.revenue,9999);
});

test('sin ventas o total de ingresos identificados: N/D; una partida parcial o un gasto no se convierten en base', () => {
  for(const lines of [[['Ingresos por intereses',80],['Gastos financieros',20]],[['Otros ingresos',50]],[['Costo de ventas',600]]] as Array<Array<[string,number]>>) {
    const base=incomeStatementVerticalBase(statement(lines));
    assert.equal(base.value,null);
    assert.equal(incomeStatementVerticalPercent(10,base.value),null);
  }
  assert.equal(incomeStatementVerticalPercent(10,0),null);
  assert.equal(incomeStatementVerticalPercent(0,1000),0);
  assert.equal(incomeStatementVerticalBase(statement([['Total ingresos',0]])).value,0);
});

test('la base es del mismo periodo; entiende totales en inglés y conserva la selección explícita sin sustituirla si falta', () => {
  const a=statement([['Total ingresos',1000],['Base elegida',500]]);
  const b=statement([['Total revenue',2000]]);
  assert.equal(incomeStatementVerticalPercent(100,incomeStatementVerticalBase(a).value),0.1);
  assert.equal(incomeStatementVerticalPercent(100,incomeStatementVerticalBase(b).value),0.05);
  assert.equal(incomeStatementVerticalBase(a,'estado_resultados||Base elegida').value,500);
  assert.equal(incomeStatementVerticalBase(b,'estado_resultados||Base elegida').value,null);
  assert.equal(incomeStatementVerticalBase(a,'concept:c',[{id:'c',name:'Base calculada',tokens:['num:250']}]).value,250);
});

test('Excel ER usa la misma base de ventas: no suma ventas, otros ingresos, costos y utilidades como denominador', () => {
  const cut=statement([['Otros ingresos',20],['Ventas netas',1000],['Costo de ventas',600],['Resultado neto',100]]);
  const sheet=buildER([cut]);
  const base=sheet.rows.find(row=>row[0]==='BASE DEL ANÁLISIS VERTICAL')!;
  assert.ok(base);
  assert.equal((base[2] as any).raw ?? base[2],1000);
  const friendly=buildFriendlyStatementSheets([cut],'Prueba');
  assert.ok(friendly);
  const vertical=friendly.find(sheet=>sheet.name==='Análisis vertical')!;
  assert.ok(vertical.rows.some(row=>row[0]==='Base del análisis vertical'&&String(row[1]).includes('Ventas netas: 1000')));
});


test('el Excel conserva una base por concepto aunque su nombre coincida con una cuenta reportada', () => {
  const cut=statement([['Ventas netas',1000],['Costo de ventas',600],['Resultado neto',100]]);
  const concepts=[{id:'c',name:'Ventas netas',tokens:['num:250']}];
  const bases={'Estado de Resultados':'concept:c'};
  const sheets=buildFriendlyStatementSheets([cut],'Prueba',bases,concepts)!;
  const vertical=sheets.find(sheet=>sheet.name==='Análisis vertical')!;
  const cost=vertical.rows.find(row=>String(row[0]).trim()==='Costo de ventas')!;
  assert.match(String((cost[1] as any).raw), /\/250/);
  const flat=buildER([cut],bases,concepts);
  const base=flat.rows.find(row=>row[0]==='BASE DEL ANÁLISIS VERTICAL')!;
  assert.equal((base[2] as any).raw ?? base[2],250);
});

test('Red Girasol: ER financiero usa intereses más comisiones cobradas antes de gastos y márgenes', () => {
  const cut=statement([['Comisiones cobradas',1000],['Comisiones pagadas',-200],['Resultado por servicios',800],['Ingresos por intereses',500],['Gastos por intereses',-100],['Margen financiero',400],['Margen financiero por intermediación',1200],['Otros ingresos (egresos) de la operación',50],['Resultado neto',-300]]);
  const base=incomeStatementVerticalBase(cut);
  assert.deepEqual(base,{label:'Ingresos por intereses + Comisiones cobradas',value:1500});
  assert.equal(incomeStatementVerticalPercent(-300,base.value),-0.2);
  const flat=buildER([cut]);
  const flatBase=flat.rows.find(row=>row[0]==='BASE DEL ANÁLISIS VERTICAL')!;
  assert.equal((flatBase[2] as any).raw ?? flatBase[2],1500);
  const sheets=buildFriendlyStatementSheets([cut],'Red Girasol')!;
  const vertical=sheets.find(sheet=>sheet.name==='Análisis vertical')!;
  assert.ok(vertical.rows.some(row=>row[0]==='Base del análisis vertical'&&String(row[1]).includes(`${base.label}: 1500`)));
  const result=vertical.rows.find(row=>String(row[0]).trim()==='Resultado neto')!;
  assert.match(String((result[1] as any).raw),/\/1500/);
});

test('base financiera: no inventa un componente ausente ni mezcla ingresos parciales con ventas reportadas', () => {
  for(const lines of [
    [['Ingresos por intereses',500],['Margen financiero',400]],
    [['Comisiones cobradas',1000],['Resultado por servicios',800]],
    [['Ingresos por intereses',500],['Comisiones cobradas',1000]],
    [['Ingresos por intereses',500],['Comisiones cobradas',1000],['Ingresos por comisiones',2000],['Margen financiero',400]],
  ] as Array<Array<[string,number]>>) assert.equal(incomeStatementVerticalBase(statement(lines)).value,null);
  const reported=statement([['Ventas netas',2000],['Ingresos por intereses',500],['Comisiones cobradas',1000],['Margen financiero',400]]);
  assert.equal(incomeStatementVerticalBase(reported).value,2000);
  const zero=statement([['Ingresos por intereses',500],['Comisiones cobradas',0],['Margen financiero',400]]);
  assert.equal(incomeStatementVerticalBase(zero).value,500);
  assert.equal(incomeStatementVerticalBase(zero,'estado_resultados||Ventas netas').value,null);
});
