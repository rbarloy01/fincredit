import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeLoanTapeCsv } from '../src/lib/loanTapeCsv';

test('CSV UTF-8 conserva encabezados y nombres con acentos, con o sin BOM', () => {
  const text = 'Crédito,Días de atraso,Cliente\nA1,0,Muñoz';
  assert.equal(decodeLoanTapeCsv(new TextEncoder().encode(text)), text);
  assert.equal(decodeLoanTapeCsv(new TextEncoder().encode('\ufeff' + text)), text);
});

test('CSV Windows-1252 se decodifica sin perder las letras españolas', () => {
  assert.equal(decodeLoanTapeCsv(new Uint8Array([68, 237, 97, 115])), 'Días');
});

test('CSV UTF-16 con BOM se reconoce en ambos órdenes de bytes', () => {
  assert.equal(decodeLoanTapeCsv(new Uint8Array([255, 254, 68, 0, 237, 0, 97, 0, 115, 0])), 'Días');
  assert.equal(decodeLoanTapeCsv(new Uint8Array([254, 255, 0, 68, 0, 237, 0, 97, 0, 115])), 'Días');
});
