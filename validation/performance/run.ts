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
  const input = hash(
    JSON.stringify([
      spec,
      id === 'zip-video' || id === 'zip-large' ? 'native-default' : 'generated',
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
const browser=await chromium.launch();
const rows=[];
try {
 const page=await browser.newPage();
 await prepare(page,'zip-video',{a:subjects.zip.a,b:subjects.zip.b});
 for(const arm of replica===1?['a','b']:['b','a']){
  for(const mode of ['idle','abort','cleanup']){
   const row=await page.evaluate(async({arm,mode})=>{
    globalThis.wasmCalls=0;const {BorrowedZipBlob,StreamingZipWriter}=window.gallerySubjects[arm];
    const writer=new StreamingZipWriter(68626805);
    const bodies=window.members.map(m=>BorrowedZipBlob.from(m.blob));
    const add=(i,signal)=>writer.reserveEntry(window.members[i].filename,window.members[i].bytes.length).commit(bodies[i],{signal});
    const stats={native:0,opened:0,cancel:0,slices:0};
    const proto=BorrowedZipBlob.prototype;
    const open=proto.openByteReader,read=proto.read;
    const abort=new AbortController();
    const blocked=Promise.withResolvers();
    let stream;
    proto.openByteReader=async function(){
      stats.opened++;
      if(stats.opened!==3){
       const r=await open.call(this);
       if(r)stats.native++;
       return r;
      }
      stream=new ReadableStream({type:'bytes',pull(){blocked.resolve();},async cancel(){
        stats.cancel++;
        if(mode==='cleanup')abort.abort();
        await new Promise(r=>setTimeout(r,20));
      }});
      return stream.getReader({mode:'byob'});
    };
    proto.read=async function(a,b){
      if(stream?.locked||b-a>1048576)throw Error('premature or unbounded read');
      stats.slices++;return read.call(this,a,b);
    };
    try{
     await add(0);await add(1);
     const task=add(2,abort.signal);
     await blocked.promise;
     const start=performance.now();
     let forced=false,aborted=false;
     const deadline=setTimeout(()=>{forced=true;abort.abort()},6000);
     if(mode==='abort')abort.abort();
     try{await task;}catch(e){if(e.name!=='AbortError')throw e;aborted=true;}
     clearTimeout(deadline);
     const elapsed=performance.now()-start;
     if(stream.locked)throw Error('leaked lock');
     if(aborted)await add(2);
     const zip=new Blob(writer.finalize());
     const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await zip.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
     return {wasm:globalThis.wasmCalls,arm,mode,forced,aborted,elapsed,stats,hash,bytes:zip.size};
    }finally{proto.read=read;proto.openByteReader=open;writer.dispose();}
   },{arm,mode});
   console.log('RESULT',JSON.stringify(row));
   assert.equal(row.hash,'f64845e0025749158cbdbc56f367c9d6e2045a40c6b5d3322aa56902679433c2');
   assert.equal(row.bytes,68626805);
   assert.equal(row.stats.cancel,1);
   assert.equal(row.forced,false);assert.equal(row.wasm,arm==='b'?65:0);
   assert.equal(row.aborted,mode!=='idle');
   assert.equal(row.stats.native,row.aborted?3:2);
   assert.equal(row.stats.slices,row.aborted?0:22);
   rows.push(row);
  }
 }
 writeFileSync(output,JSON.stringify({head,baseline,candidate,replica,boot:hash(readFileSync('/proc/sys/kernel/random/boot_id')),a:subjects.zip.a.sha256,b:subjects.zip.b.sha256,rows}));
}finally{await browser.close();}
