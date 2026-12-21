// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { cpus, release, totalmem } from 'node:os';
import { crc32 } from 'node:zlib';
import { chromium, type Page } from 'playwright';
import { verifyStoredZip } from '../windows/download-memory.ts';
import { memoryProfile } from './memory.ts';
import { analyze, pauses, schedule, type Pair, type Sample, type Observation } from './analysis.ts';
import { git, hash, bundle } from './subject.ts';
import { archive, cases, members, scroll, type Arm, type CaseId } from './workloads.ts';

type Bundle = Awaited<ReturnType<typeof bundle>>;

async function prepare(page: Page, id: CaseId, bundles: Partial<Record<Arm, Bundle>>) {
  const spec = cases[id];
  const errors:string[]=[];
  page.on('console',msg=>console.log('PAGE',msg.text().slice(0,180)));
  page.on('crash',()=>console.log('CRASH'));
  console.log('prepare',id);
  page.on('pageerror', (error) => errors.push(error.message));
  const url = 'https://gallery.invalid/';
  await page.route('**/*', (route) =>
    route.request().url() === url
      ? route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><html><body></body></html>',
          headers: {
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'require-corp',
          },
        })
      : route.abort()
  );
  await page.goto(url);
  assert(await page.evaluate(() => crossOriginIsolated));
  for (const [arm, subject] of Object.entries(bundles)) {
    await page.addScriptTag({
      content:
        subject.code +
        ';window.gallerySubjects??={};window.gallerySubjects.' +
        arm +
        '=GallerySubject;',
    });
  }
  const expected =
    'size' in spec
      ? members(spec).map((m) => ({ filename: m.filename, bytes: Buffer.from(m.bytes.buffer) }))
      : [];
  const input = hash(JSON.stringify([spec, ...expected.map((m) => [m.filename, hash(m.bytes)])]));
  const crc = expected.map((m) => crc32(m.bytes));
  if ('size' in spec) {
    await page.evaluate(
      'window.members=(' +
        members.toString() +
        ')(' +
        JSON.stringify(spec) +
        ').map(m=>({...m,blob:new Blob([m.bytes])}));void 0'
    );
  }
  return { input, crc, expected, errors };
}
const [baseline, candidate, replicaId, output] = process.argv.slice(2);
assert(baseline && candidate && output);
const replica = Number(replicaId);
assert(replica === 1 || replica === 2);
const head = git('rev-parse', 'HEAD');
const core = git('rev-parse', 'HEAD:packages/core');
assert.equal(git('-C', 'packages/core', 'rev-parse', 'HEAD'), core);
const subjects = {
  zip: { a: await bundle(baseline, 'zip'), b: await bundle(candidate, 'zip') },
  scroll: { a: await bundle(baseline, 'scroll'), b: await bundle(candidate, 'scroll') },
};

const results=[];
for(const kind of ['fresh','file','slice','array']){
 const browser=await chromium.launch();
 let count=0;
 try{
  const page=await browser.newPage({serviceWorkers:'block'});
  const {expected}=await prepare(page,'zip-video',{a:subjects.zip.a,b:subjects.zip.b});
  if(kind==='file'){
    const paths=expected.map((m,i)=>{const path=output+'.'+i;writeFileSync(path,m.bytes);return path});
    await page.evaluate(()=>{const input=document.createElement('input');input.type='file';input.multiple=true;document.body.append(input);});
    await page.locator('input').setInputFiles(paths);
    await page.evaluate(()=>{const files=document.querySelector('input').files;window.members.forEach((m,i)=>m.blob=files[i].slice());});
  }
  if(kind==='slice')await page.evaluate(()=>{for(const m of window.members)Object.defineProperty(m.blob,'stream',{value:undefined});});
  console.log('begin',kind);
  for(let k=0;k<40;k++){
    if(kind==='fresh')await page.evaluate(()=>{for(const m of window.members)m.blob=new Blob([m.bytes]);});
    const arm=(k+replica)%2?'a':'b';
    let timer;
    const result=await Promise.race([page.evaluate(archive,{arm,id:kind==='array'?'zip-many':'zip-video',delay:0,save:false}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('stalled')),8000);})]).finally(()=>clearTimeout(timer));
    assert.equal(result.hash,'f64845e0025749158cbdbc56f367c9d6e2045a40c6b5d3322aa56902679433c2');
    count++;
  }
  results.push({kind,count});
 }catch(e){console.log('failed',kind,count,String(e));results.push({kind,count,error:String(e)});}
 finally{await browser.close();}
 console.log('end',kind,count);
}
writeFileSync(output,JSON.stringify(results));
