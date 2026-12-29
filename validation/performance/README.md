# Hosted gallery comparison

Use **Actions → Gallery performance → Run workflow** on a reviewed branch.
Enter full commit SHAs reachable from that checkout. A defaults to
`fb657f0e9f0a90b314b6cb0da3c3c9357257d41b` before the Blob-backed ZIP
and focus changes. B defaults to the selected ref. The initial candidate
is `51150699f8af317a971f59b235cfc2bdce5aea44`. Changes to this harness
in same-repository PRs also run the workflow. No publishing or write
permissions are required. Use a new run for independent confirmation.

Each of two Ubuntu x64 VMs runs every comparison serially in Chromium.
The checkout supplies the toolchain, harness and pinned browser-core.
Vite builds the selected writer, ZIP record helpers when imported, focus
coordinator, ranker, theme service and their dependencies in memory from Git objects. The test
bundle exposes the writer's private calculateCRC32 only for measurement.
If a revision contains `src/shared/external/zip/crc32.wasm`, its exact
bytes are hashed and embedded like the Chromium content build. The writer
uses JS32 if compilation fails. A binary hash alone cannot prove execution.
Firefox, userscripts and background scripts omit this module. Rebuild it
with the pinned rustc command in `crc32.rs` and compare bytes after changes.
Use compatible revisions with those entry points. Reports bind the actual
sources, bundles, fixture identities and results. No X requests, user files,
live extension installation or userscript manager are involved.

## Workloads

- **theme-feed** runs 160 replacements of 64 synthetic article subtrees in the
  same attached container with a microtask checkpoint after each update. The
  theme service is active with the gallery closed. Verify dark and light
  transitions on a mounted scope and the final row count. Exclude setup,
  theme switches and disposal. This measures DOM updates and observer delivery
  without a real feed, layout or paint.
- **theme-sustained** uses 1,280 batches of the same 64 rows. The longer
  interval measures cumulative work after a short comparison exceeded the
  A/A noise limit. Report the two workloads independently.

- **zip-many** adds 512 byte arrays of 8192 bytes plus 0–30 tail bytes.
- **zip-large** starts from three 8 MiB Blobs with different lengths. A
  writer without BorrowedZipBlob first materializes each input, while a
  supporting writer receives a native borrowed Blob. This compares both
  input handling and archive generation. Both ZIP intervals include CRC,
  finalization and Blob construction. They exclude download and validation.
  Each warmup ZIP is downloaded and independently checked for names,
  entry order, bytes, CRC, offsets and central records. All timed Blob
  SHA-256 digests must match the checked archive.
- **crc** checks 24 distinct generated arrays just under 1 MiB apiece
  against Node zlib. Sizes stay below the scheduler yield boundary so
  timing reflects checksum work on byte arrays, excluding Blob reads.
- **scroll-visible** and **scroll-partial** move a real overflow container
  through 24 positions in both directions among 40 tiles. Each native
  scroll event requests two coordinated updates. Verify one expected focus
  selection per position. Measure wall time through the final callback,
  P95 callback spacing excluding the first interval, and median total work
  between a preceding animation-frame marker and focus publication. Only
  warmups instrument item rectangle reads. Work and read counts are
  diagnostic. Frame cadence can hide a reduction in geometry work.
  These controlled jumps do not measure physical display or input lag.

## Protocol and interpretation

Each workload warms A, a separate copy of A, and B. Seven blocks rotate
A/A, A/B, and A versus the A copy delayed by 5 or 300 ms. Alternate order
within pairs and reverse the starting order on the second VM. Delay is
inside the timed interval, before ZIP or CRC work or halfway through the
scroll sequence. A 5 ms wait can fit within an existing frame interval.
No samples are filtered and performance is never a required merge check.

The raw evidence keeps the original millisecond samples. After validation,
the analyzer rounds each elapsed time and measured delay to the nearest
nanosecond before subtraction. It computes the median, MAD and decision bounds
in that unit and converts the results to milliseconds for reporting. A tie at
the required gain or loss threshold is inconclusive.

Let d be A minus B elapsed time. The summary reports median(d) divided by
median(A). The A/A noise estimate is the absolute median difference plus
twice its median absolute deviation (MAD). Above max(1 ms, 15% of A) the
case is uncalibrated. A delay is detected if its median injection and
observed effect agree within 25% of the requested delay, the injection is
within the same tolerance of the target and the observed effect less twice
MAD exceeds A/A noise. Missing the long delay invalidates calibration.
Missing the short delay raises the minimum reportable change to at least
5 ms. A direction requires the paired change less twice MAD to exceed
both noise and 5% of A, with the same verdict on both VMs. These are
screening rules, not a confidence interval. Calibration failures take
precedence over identical bundles. All observations, including controls,
are available as two JSON artifacts for 14 days. Read the summary before
claiming improvement. A green job only confirms a complete comparison.

## Large CRC and ZIP controls

The original CRC workload stays below the cooperative yield boundary.
`crc-full` consumes 65 complete 1 MiB arrays and a final partial array,
each with its own checksum, so it exercises full stripes without scheduling
between stripes. `zip-video` uses three generated Blobs totaling the same
68,626,483 bytes. It measures input handling, CRC, cooperative yields,
headers, ordered directory and final Blob creation. The timer excludes
verification and saving. Neither case accesses X or a userscript manager.

Both large ZIP cases select bounded native Blob slices by shadowing
`stream` on the generated input instances before any timing or memory
measurements. This exercises the writer's existing slice path. The fixture
digest includes the path. Do not pool with earlier byte stream results.
Hosted Chromium stalled on the initial BYOB read on unchanged controls,
and file-backed inputs also timed out. These measurements do not qualify
BYOB throughput or reliability. A 20-second per-archive limit fails the
observation without retry or rerouting.

After timing, launch a separate Chromium browser per arm in opposite order
on the two runners. Force garbage collection outside each of three observed
conversions and record the Runtime heap and backing storage before and
after. Sample the sum of Linux process RSS at roughly 10 ms intervals up
to Blob creation. The process IDs must remain stable. The samples can miss
short peaks and count shared pages more than once. Do not equate these
measurements with peak physical memory or the ZIP admission budget.
