import test from 'node:test';
import assert from 'node:assert/strict';
import { readDunPdf } from '../src/services/dunDocument';

test('PDF DUN: rechaza lectura parcial de documentos extensos y libera el lector sin llamar a IA', async () => {
  const previous=(globalThis as any).window;
  let pages=61, longText=false, destroyed=0;
  const pdf={get numPages(){return pages;},getPage:async()=>({getTextContent:async()=>({items:[{str:longText?'credito '.repeat(16000):''}]}),cleanup:()=>{}}),destroy:async()=>{destroyed++;}};
  (globalThis as any).window={pdfjsLib:{getDocument:()=>({promise:Promise.resolve(pdf)})}};
  const settings:any={provider:'gemini',apiKey:''};
  const file=new File(['pdf'],'DUN.pdf',{type:'application/pdf'});
  try {
    await assert.rejects(readDunPdf(file,settings),/60 páginas/);
    pages=21;
    await assert.rejects(readDunPdf(file,settings),/páginas escaneadas/);
    pages=1;longText=true;
    await assert.rejects(readDunPdf(file,settings),/no se truncó/);
    assert.equal(destroyed,3);
  } finally { (globalThis as any).window=previous; }
});
