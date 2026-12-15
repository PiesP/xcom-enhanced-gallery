# Seekable STORE ownership experiment

[Gallery #606](https://github.com/PiesP/xcom-enhanced-gallery/issues/606)
tracks this experiment. The shipping download entry points continue to use
their existing ZIP and native adapters.

The plan binds member identity, UTF-8 name, registered order, and byte limits
before acquisition. The writer admits one source and one payload slab view at
a time. A provider read and sink write must settle before the writer reuses
the slab. The writer updates CRC during delivery, backpatches the STORE header,
and writes the bounded, ordered central directory. The sink is private until
its entire extent seals.

A write acknowledgment relinquishes the view. A source release relinquishes
the read owner. Seal transfers the scratch owner and a consumer acknowledgment
is the actual terminal result. When cancellation arrives during I/O, that
operation still owns its resource until settlement. A completion acknowledged
after cancellation remains a completion. Retry waits for discard or artifact
release. A consumer rejection leaves terminal status unknown. The coordinator
retains the exact artifact and refuses retry. Reconciliation can release it
after an independent adapter verifies that artifact's actual terminal event.
Keep the coordinator alive while ownership remains unresolved. A failed
release retains the owner and keeps the coordinator closed.
Acquisition adapters settle their own resources before rejecting an open.
If source cleanup fails during acquisition, the adapter reports unresolved
ownership and the coordinator rejects retries.

The experimental response source holds the reader and the original archive
signal through EOF, abort or release. Its request callback supplies a fresh
admitted response. It owns no URL or redirect policy. The source gives the
writer at most the requested slab length and retains any unread portion of
the current response chunk until the next read. This bounds archive writes.
Native Fetch chunk allocation and browser resource usage need separate evidence.
Cancellation after headers still closes the owned reader. A failed underlying
cancel remains a release failure for the archive coordinator.

The Node tests use the current ZIP writer as a byte comparator and exercise
physical positional writes to a private file. Gates cover plan order, invalid
sizes or names, late provider handoff, blocked read and payload write,
partial write with failed discard, seal/cancel races, and deferred consumption
and release. They do not exercise provider policies, browser read/transfer
behavior, OPFS, native completion or physical browser reclamation. Those
require actual adapters and the existing owner acceptance gates.

```sh
vp test run --project node test/unit/shared/external/zip/seekable-store.test.ts test/unit/shared/external/zip/owned-response-source.test.ts
```
