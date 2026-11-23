import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReportTrend, ReportBars, ReportComposition } from '../src/components/report/ReportVisuals';

test('las tendencias no unen periodos sin dato y no sustituyen faltantes por cero', () => {
 const html=renderToStaticMarkup(React.createElement(ReportTrend,{title:'Evolución',labels:['Ene','Feb','Mar'],series:[{name:'Saldo',values:[10,null,30]}]}));
 const path=html.match(/<path d="([^"]*)"/)!;
 assert.equal((path[1].match(/M/g)||[]).length,2);
 assert.equal((path[1].match(/L/g)||[]).length,0);
 assert.match(renderToStaticMarkup(React.createElement(ReportTrend,{title:'Sin fuente',labels:['Ene'],series:[{name:'Saldo',values:[null]}]})),/Sin datos suficientes/);
});
test('las barras conservan signos y la composición no genera partes negativas', () => {
 const html=renderToStaticMarkup(React.createElement(ReportBars,{title:'Flujo',items:[{label:'Salida',value:-20},{label:'Entrada',value:40}]}));
 assert.match(html,/>-20</);
 const composition=renderToStaticMarkup(React.createElement(ReportComposition,{title:'Composición',items:Array.from({length:9},(_,i)=>({label:`Sector ${i}`,value:10}))}));
 assert.match(composition,/Otros/);
 assert.match(composition,/>90</);
});

test('las barras de concentración usan una escala de cien por ciento', () => {
 const html=renderToStaticMarkup(React.createElement(ReportBars,{title:'Concentración',percent:true,items:[{label:'Cliente',value:0.05}]}));
 assert.match(html,/width:5%/);
 assert.match(html,/>5.0%/);
});
