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
const report={sources:[subjects.zip.a.sources,subjects.zip.b.sources],head,core,baseline,candidate,replica,run:process.env.GITHUB_RUN_ID,boot:hash(readFileSync('/proc/sys/kernel/random/boot_id')),a:subjects.zip.a.sha256,b:subjects.zip.b.sha256,chromium:browser.version(),cpu:cpus()[0].model,cases:[],memory:[]};
try{
 for(const id of ['zip-many','zip-large','crc','crc-full','zip-video']){
  const page=await browser.newPage({serviceWorkers:'block',acceptDownloads:true});
  const {input,expected,errors,crc}=await prepare(page,id,{a:subjects.zip.a,twin:subjects.zip.a,b:subjects.zip.b});
  const rows=[];
  const expectedHash={"zip-many": "56f849326cf181252cd66cfb05fcf0221082a85e5b069aa419390720edeb4f46", "zip-large": "d8f64d74c9ccc193ffdb0318c73891d8a96075e1c9f68c161463cd9ba6e52a11", "crc": "4e7de914e44554123ef24a7ca48f5b435165f1c0f6abc80a4c96466308985a22", "crc-full": "46942e0416dadf499e921935ee9343be4f2814b559653f99f6e442206972c5e0", "zip-video": "f64845e0025749158cbdbc56f367c9d6e2045a40c6b5d3322aa56902679433c2"}[id];
  const sample=async (arm,control,i)=>{
    const result=await runArchive(page,{arm,id,delay:0,save:false});
    if(id.startsWith('crc'))assert.deepEqual(result.checksums,crc);
    if(!result.timeout)assert.equal(result.hash,expectedHash);
    if(result.timeout||result.slices)console.log('EVENT',id,arm,i,result);
    rows.push({arm,control,i,...result});
  };
  for(const a of ['a','twin','b'])await sample(a,'warm',0);
  for(let i=0;i<32;i++){
    for(const ctrl of i%2===0?['aa','ab']:['ab']){
     const right=ctrl==='aa'?'twin':'b';
     for(const arm of (i+replica+(ctrl==='aa'?i/2:0))%2?['a',right]:[right,'a'])await sample(arm,ctrl,i);
    }
    if(i%4===0)await page.waitForTimeout(300);
  }
  assert.deepEqual(errors,[]);report.cases.push({id,input,rows});await page.close();
 }
 for(const arm of replica===1?['a','b']:['b','a']){
   report.memory.push(await memoryProfile(async page=>(await prepare(page,'zip-video',{[arm]:subjects.zip[arm]})).errors,arm,'f64845e0025749158cbdbc56f367c9d6e2045a40c6b5d3322aa56902679433c2'));
 }
 writeFileSync(output,JSON.stringify(report));
}finally{await browser.close();}
