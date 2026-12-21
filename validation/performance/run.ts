import {archive} from './workloads.ts';
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 PiesP

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { cpus, release, totalmem } from 'node:os';
import { crc32 } from 'node:zlib';
import { chromium, type Page } from 'playwright';
import { verifyStoredZip } from '../windows/download-memory.ts';
import { memoryProfile, runArchive } from './memory.ts';
import { analyze, pauses, schedule, type Pair, type Sample, type Observation } from './analysis.ts';
import { git, hash, bundle } from './subject.ts';
import { cases, members, scroll, type Arm, type CaseId } from './workloads.ts';

type Bundle = Awaited<ReturnType<typeof bundle>>;

async function prepare(page: Page, id: CaseId, bundles: Partial<Record<Arm, Bundle>>) {
  const spec = cases[id];
  const errors: string[] = [];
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
  const boundedSlices = false;
  const input = hash(
    JSON.stringify([
      spec,
      boundedSlices ? 'native-bounded-slices' : 'generated',
      ...expected.map((m) => [m.filename, hash(m.bytes)]),
    ])
  );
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
  if (boundedSlices) {
    // Select the existing bounded slice path before any reads, on both
    // arms. Leave Blob.prototype and all native byte operations intact.
    await page.evaluate(() => {
      for (const { blob } of window.members) {
        Object.defineProperty(blob, 'stream', { value: undefined });
      }
    });
  }
  return { input, crc, expected, errors };
}
async function measure(page: Page, id: CaseId, a: Bundle, b: Bundle) {
  const spec = cases[id];
  const { input, crc, expected, errors } = await prepare(page, id, { a, twin: a, b });
  const observe = async (arm: Arm, pause: number, diagnose = false): Promise<Sample> => {
    if ('offset' in spec) {
      const result = await page.evaluate(scroll, { arm, ...spec, delay: pause, diagnose });
      const expectedFocus = Array.from(
        { length: 24 },
        (_, i) => Math.min(i + 1, 23 - i) + (spec.offset ? 1 : 0)
      );
      assert.deepEqual(result.selection, expectedFocus, 'Incorrect focus order');
      return { ...result, sha256: hash(JSON.stringify(result.selection)) };
    }
    const save = diagnose && id.startsWith('zip-');
    const [download, result] = await Promise.all([
      save ? page.waitForEvent('download') : null,
      runArchive(page, { arm, id, delay: pause, save }),
    ]);
    if (id.startsWith('crc')) {
      assert.deepEqual(result.checksums, crc, 'Unexpected CRC32');
    }
    if (download) {
      const bytes = readFileSync(await download.path());
      assert.equal(hash(bytes), result.hash, 'Download differs from Blob');
      verifyStoredZip(bytes, expected);
      await download.delete();
      await page.evaluate((url) => URL.revokeObjectURL(url), result.url);
    }
    return {
      ms: result.ms,
      delayMs: result.delayMs,
      sha256: result.hash,
      bytes: result.bytes,
      checksums: result.checksums,
    };
  };
  const warmup = {
    a: await observe('a', 0, true),
    twin: await observe('twin', 0, true),
    b: await observe('b', 0, true),
  };
  assert.equal(warmup.a.sha256, warmup.b.sha256, 'Warmup output mismatch');
  assert.equal(warmup.a.sha256, warmup.twin.sha256, 'A/A output mismatch');
  const pairs: Pair[] = [];
  for (const pair of schedule(replica)) {
    const left = () => observe('a', 0);
    const right = () => observe(pair.control === 'ab' ? 'b' : 'twin', pauses[pair.control]);
    const [first, second] =
      pair.order === 'ab' ? [await left(), await right()] : [await right(), await left()];
    pairs.push({
      ...pair,
      a: pair.order === 'ab' ? first : second,
      b: pair.order === 'ab' ? second : first,
    });
  }
  assert.deepEqual(errors, []);
  const metrics = analyze(pairs, replica, warmup.a);
  console.log(id, metrics);
  return { id, input, a: a.sha256, b: b.sha256, warmup, pairs, metrics };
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
const kinds=['stock','partial','first','old'];
for(const kind of (replica===1?kinds:kinds.reverse())){
 const browser=await chromium.launch();
 let count=0;
 const times=[];
 try{
  const page=await browser.newPage();
  await prepare(page,'zip-video',{a:kind==='old'?subjects.zip.b:subjects.zip.a});
  await page.evaluate(kind=>{
   const original=ReadableStreamBYOBReader.prototype.read;
   let last,offset=0,member=0;
   window.stat={calls:0,short:0};
   ReadableStreamBYOBReader.prototype.read=async function(view,options){
    if(this!==last){last=this;offset=0;member++}
    const n=view.byteLength;
    window.stat.calls++;
    const min=kind==='partial'||kind==='first'&&!offset?1:kind==='64k'?Math.min(65536,n):options?.min;
    window.active={member,offset,n,min,reader:this};
    const result=await original.call(this,view,min?{min}:undefined);
    window.active=null;
    if(!result.done){offset+=result.value.byteLength;if(result.value.byteLength<n)window.stat.short++;}
    return result;
   };
  },kind);
  for(;count<100;count++){
   await page.evaluate(()=>{for(const m of window.members)m.blob=new Blob([m.bytes]);});
   let t;
   const result=await Promise.race([page.evaluate(archive,{id:'zip-video',arm:'a',delay:0,save:false}),new Promise((_,reject)=>{t=setTimeout(()=>reject(Error('no progress')),4500)})]).finally(()=>clearTimeout(t));
   assert.equal(result.hash,'f64845e0025749158cbdbc56f367c9d6e2045a40c6b5d3322aa56902679433c2');
   times.push(result.ms);
  }
  results.push({kind,count,times,stat:await page.evaluate(()=>window.stat)});
 }catch(e){
  const page=browser.contexts()[0].pages()[0];
  const info=await page.evaluate(async()=>{
    if(!window.active)return {stat:window.stat};
    const {reader,...read}=window.active;
    const cancelled=await Promise.race([reader.cancel().then(()=>true,()=>false),new Promise(r=>setTimeout(()=>r(false),1000))]);
    return {stat:window.stat,read,cancelled};
  });
  results.push({kind,count,times,info,error:String(e)});
 }finally{await browser.close();}
 const {times:_,...item}=results.at(-1);
 console.log('PROBE',JSON.stringify(item));
}
writeFileSync(output,JSON.stringify(results));
