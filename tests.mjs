import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import worker from './worker.mjs';
const sqlite = new DatabaseSync(':memory:');
sqlite.exec(readFileSync(new URL('./schema.sql', import.meta.url),'utf8'));
const DB = {
  prepare(sql) {
    const stmt = sqlite.prepare(sql);
    return { bind(...values) {
      const params = sql.includes('?1') ? [Object.fromEntries(values.map((v,i)=>['?'+(i+1),v]))] : values;
      return { first:()=>stmt.get(...params),run:()=>({meta:stmt.run(...params)}) };
    }};
  },
  batch(items) { sqlite.exec("BEGIN"); try {const r=items.map(i=>i.run()); sqlite.exec('COMMIT');return r;} catch(e){sqlite.exec("ROLLBACK");throw e;} }
};
const token = crypto.randomUUID();
const digest = Buffer.from(await crypto.subtle.digest("SHA-256",Buffer.from(token))).toString("hex");
sqlite.prepare("INSERT INTO access_keys VALUES (?)").run(digest);
const host='https://mapapos.test';
async function api(id,body,expected=200,extra={}) {
  const response=await worker.fetch(new Request(host+'/api/stores'+(id?'/'+id:''),{
    method:body?'PUT':'GET',headers:{Authorization:'Bearer '+token,Origin:host,'X-Mapa':'1',...extra},
    body:body && (typeof body==='string'?body:JSON.stringify(body))
  }),{DB});
  const data=await response.text();
  assert.equal(response.status,expected,data.slice(0,200));
  return response.headers.get('Content-Type').includes('json')?JSON.parse(data):data;
}
await api('10',null,401,{Authorization:''});
await api('10',null,401,{Authorization:'Bearer '+crypto.randomUUID()});
assert.equal(Object.keys(await api('')).length,48);
await api('999',null,404);
await api('10',{},403,{Origin:'https://other.test'});
const data={icons:{midField:'perfil',iconSize:'md',fontSize:'md'}, floors:[{id:'floor-1',name:'Piso 1',background:null,posList:[],elementList:[]}]};
const initial={revision:null,data};
const first=await api('10',initial);
await api('10',initial,409);
const other=await api('9',initial);
const key=crypto.randomUUID(), path='/plans/'+key+'/';
data.floors[0].background={key,parts:2};
const image='data:image/png;base64,'+'a'.repeat(1199978);
await api('10'+path+'0',image);
await api('10'+path+'0',image);
await api('10'+path+'0',image+'x',400);
await api('10'+path+'0','data:image/png;base64,abc',409);
await api('10',{...first,data},409);
await api('10'+path+'1','abc=');
const saved=await api('10',{...first,data});
assert.equal(await api('10'+path+'0'),image);
await api('9'+path+'0',null,404);
await api('9',{...other,data},409);
assert.equal((await api('9')).data.floors[0].background,null);
assert.deepEqual((await api('10')).data,data);
assert.equal((await api('10?revision')).revision,saved.revision);
data.floors[0].posList.push({id:'p1',brand:'NCR',tipo:'CPOS',estado:'HABILITADO',perfil:'Cajero',number:'1',factura:false,xPct:0,yPct:1});
const latest=await api('10',{...saved,data});
await api('10',{...saved,data},409);
assert.deepEqual((await api('10')).data,data);
sqlite.exec("UPDATE plans SET created=0");
data.floors[0].background=null;
await api('10',{...latest,data});
await api('10'+path+'0',null,404);
console.log('OK: catálogo, aislamiento, validación, concurrencia, fragmentos y limpieza');
