import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../src/db';
import { supabase } from '../src/lib/supabase';

test('lectura estricta: error de fuentes no se convierte en un historial vacío, sin cambiar el comportamiento legado', async () => {
  const original=supabase.from;
  let fail=true;
  (supabase as any).from=()=>{const query:any={select:()=>query,eq:()=>query,maybeSingle:async()=>({data:null,error:fail?{message:'timeout de prueba'}:null})};return query;};
  try {
    await assert.rejects(db.getClientSetting('cliente','dun',[],{strict:true}),/timeout de prueba/);
    assert.deepEqual(await db.getClientSetting('cliente','dun',[]),[]);
    fail=false;
    assert.deepEqual(await db.getClientSetting('cliente','dun',[],{strict:true}),[]);
  } finally { supabase.from=original; }
});

test('lectura estricta conserva datos actuales y compatibilidad con una fuente legado válida', async () => {
  const original=supabase.from;
  let legacy=false,corrupt=false;
  (supabase as any).from=(table:string)=>{const query:any={select:()=>query,eq:()=>query,maybeSingle:async()=>table==='client_settings'?{data:legacy?null:{value:[{id:'actual'}]},error:null}:{data:{value:corrupt?'no es JSON':JSON.stringify([{id:'legado'}])},error:null}};return query;};
  try {
    assert.deepEqual(await db.getClientSetting('cliente','dun',[],{strict:true}),[{id:'actual'}]);
    legacy=true;
    assert.deepEqual(await db.getClientSetting('cliente','dun',[],{strict:true}),[{id:'legado'}]);
    corrupt=true;
    await assert.rejects(db.getClientSetting('cliente','dun',[],{strict:true}),/formato válido/);
  } finally { supabase.from=original; }
});
