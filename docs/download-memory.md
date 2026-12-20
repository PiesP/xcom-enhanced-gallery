# Download binary ownership

The page realm shares one 512 MiB admission ledger across single downloads,
ZIP workers, demand-driven media cache entries and outstanding Blob handoffs.
The canonical limit and ownership primitives are in
[`live-byte-budget.ts`](../src/shared/services/download/live-byte-budget.ts).
Destroying or reinitializing a gallery service does not reset that ledger.

The ledger conservatively reserves application-owned binary storage and
overlapping copies. It does not measure browser heap or process RSS. Browser
transport buffers, allocator overhead, garbage collection and OS-managed
download storage cannot be measured or controlled by this ledger.
A response chunk rejected on arrival is not accepted into retained storage.

| Stage | Admission and ownership |
| --- | --- |
| HTTP binary response | Reserve twice the admitted response cap before dispatch, for accepted chunks plus the output snapshot/consolidation. Clamp the response cap to currently available capacity. Keep the transport owner through actual transport settlement, even if the caller aborts earlier. |
| Bounded response reader | Check declared length before consumption and actual accumulated bytes on every chunk. Blob responses use accepted chunks directly; array buffers still reserve their distinct contiguous output. |
| Media cache | One fetch and backing allocation per entry. Cache and borrowers hold independent reference-counted leases. Eviction drops the cache owner, while active borrowers and late transports remain charged. |
| ZIP entry | Admit filename/header/directory scratch, body storage and future final-Blob copy capacity before fetching or copying. Unknown responses use serialized worker admission. Committed entry data stays charged after the worker finishes. |
| ZIP finalization | Directory/EOCD and Blob-copy capacity were reserved before reading entries. `createBlob()` transfers ownership and clears writer/part arrays. `dispose()` drops an untransferred result. Source part/scratch leases are released after the snapshot and array clear. Only the final Blob size remains charged through its URL lifetime. |
| Content-owned MV3 Blob URL | The adapter owns the URL and release callback independently of the caller Promise. Release after native `complete`/`interrupted` or a proven never-started outcome, plus the cleanup delay. Exact-URL status queries recover the relationship after a worker restart. Empty, failed or mismatched searches remain unknown. |
| Firefox MV3 ZIP | The background document owns the URL. The adapter holds the page reservation until native termination or a known never-started outcome, then releases it without a URL cleanup delay. If the request reply is lost, the originating document, tab, frame and origin must match to recover verified completion through the exact native ID and URL. Older reservations without a document identity remain available for passive native reconciliation; a page receives an unknown status. |
| MV3 direct single | A validated media URL is handed once to the browser downloads API. The page does not fetch or reserve a whole binary response. The worker waits for `complete` or `interrupted`; an allocated ID alone is not success. A bounded request record keeps the originating tab, URL digest, native ID, cancellation intent and a short terminal result, without storing the media URL or request headers. |
| Userscript anchor | An anchor click has no native completion observer. Its Blob URL and owner remain until genuine page teardown; synthetic lifecycle events and entering the back/forward cache do not release them. This preserves the existing filename behavior. |

Firefox counts live ZIP archive sizes across tabs against a shared 512 MiB
admission budget and a limit of 200 unresolved operations. Persisted byte reservations survive a background restart.
An unresolved native lookup retains its charge, including after a background
or browser restart. A time limit, empty search or changed session cannot prove
a dispatched native call never started. A terminal native result releases the
charge. The background refuses a fresh save from the same document until its prior
operation settles. Older reservations with unknown document identity cover
the same tab, frame and origin. If native evidence is permanently unavailable the reservation
can stay charged.

The background issues a single-use, document-bound start ID before the page
sends its ZIP. Unused IDs expire after one minute or a background restart and
the background accepts up to 200 outstanding IDs. A consumed ID cannot start
another download. A new explicit save obtains a new ID. Completion or settled
receipts may be recovered for ten minutes, up to 200 receipts. Missing or
evicted receipts report unknown. Older pages can still query retained
operations. Refresh an older page before starting a new ZIP.

This budget counts admitted archive bytes. It does not measure
process memory or cover temporary copies made while delivering Blob messages.

Firefox 161.0 and 161.0.1 allocate increasing download IDs in the browser
parent. Removing an item drops its mapping. A new parent rebuilds the map,
so recovery checks the original background Blob URL against the current
native item before accepting a terminal notification or attempting cancellation.
An ambiguous URL lookup holds the reservation. The lookup and `downloads.cancel(id)`
are separate calls. Within the live parent, the ID identifies the same download
or becomes invalid when erased. A parent restart ends the calling context.
[Mozilla tracks cross-session ID persistence](https://bugzilla.mozilla.org/show_bug.cgi?id=1247794).

`OwnedBlob` input promises and providers must reserve storage before starting
their producer. A cached input keeps its own lease. For a standard Blob from
the current realm with the original read, slice and size operations, the ZIP
worker reserves up to 1 MiB of scratch per active checksum. When the entire
source fits, a single read supplies both the stored typed member and the CRC.
The worker transfers its scratch reservation to that member. For larger
sources the archive borrows the source lease and the worker fills and reuses a
bounded buffer from one native byte stream. When the source has no supported native byte reader, the worker
reads bounded native slices. Once a stream read begins, a read failure,
unexpected byte count or cancellation prevents that entry from being added.
The archive retains the selected member until finalization or disposal. A custom or
foreign Blob can expose different bytes through its read method. The worker
reserves room for the complete read and uses those bytes for both the CRC
and the archive member. Sharing an existing lease charges the backing storage
once.

Download caching and ZIP planning use the preferred save URL from the
[media source policy](media-sources.md), rather than the observed display URL.
An unverified original photo fails before provider dispatch or entry admission;
it never falls back to the displayed thumbnail. Mixed original-source and
resource-limit failures retain both causes in the user guidance.

Per-response, entry and serialized-archive limits are additional ceilings.
The effective admitted size can be lower when another operation or cache owns
part of the page budget. The ledger deliberately rejects admission instead of
waiting indefinitely for memory retained by the same archive. Resource-limit
errors do not retry or start an alternate whole-body download. A resource-limit
partial ZIP reports the exact successful/failed counts and retains the resource-limit
code; an archive with no accepted files is a failure.

For page-owned extension Blob downloads, terminal observation schedules URL cleanup.
The reservation remains charged until the release callback runs. A repeat
of the same ordered Chromium ZIP selection during this delay waits for its prior
release before admitting entries. Cancelling the wait leaves cleanup intact.
A different selection can proceed against the remaining budget. While the
original Chromium ZIP download is unresolved, a duplicate selection is
rejected before new entries are admitted. A direct single never
acquired that reservation. An unknown Blob handoff, a userscript
anchor, or an opaque transport that never reports a terminal callback retains
its reservation conservatively for the page lifetime.

Direct single downloads reconcile a lost worker reply by the original request
ID, owner tab, URL digest and assigned browser ID. A matching native `complete`
is success; `interrupted` is failure. A confirmed active transfer keeps the
gallery operation pending and cancellable while the adapter checks the same
request, up to the five-minute download timeout. A response with no confirmed
active state remains unknown after the initial bounded checks. If the active
transfer becomes unobservable before a terminal result, the timeout requests
cancellation of the original ID, reports unknown and retains a bounded
cancellation handoff; it cannot prove that a
retry is safe. A restart before the ID was persisted cannot recover ownership
from a URL search, even if one matching URL appears in browser history. The same URL
could belong to another request or tab. While the originating worker is still
awaiting a native ID, the pending record is protected from TTL pruning; a new
worker has no such live allocation and eventually expires the unassigned record.
No automatic Blob replacement is enabled:
there is currently no demonstrated compatibility error category that proves a
replacement is safe. Browser-managed redirects and safety prompts remain under
browser control; the initial media URL validation does not prove the final URL.
The [browser downloads API](https://developer.chrome.com/docs/extensions/reference/api/downloads)
defines a persistent ID, an initial `url`, a separate `finalUrl`, and lifecycle
states. Worker memory can disappear between events, so the relationship lives in
extension storage as described by the
[service-worker lifecycle guidance](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle).

| Direct attempt outcome | Reported result | Replacement |
| --- | --- | --- |
| Invalid media URL or sender; user cancellation | Reject or cancel the original request | None |
| Browser rejects before assigning an ID | Known never started | None until a specific compatibility route is demonstrated |
| Assigned ID reaches `complete` | Success for that browser download | None |
| Assigned ID reaches `interrupted` | Failure, with cancellation distinguished from browser interruption | None |
| Lost reply with confirmed active transfer | Keep pending until terminal state, cancellation or timeout; retain the same request identity | None |
| Failed search or restart before ID persistence | Unknown after bounded checks or timeout; retain request identity and bounded cancellation handoff | None |
| Supplied or generated Blob, including ZIP output | Existing bounded Blob URL ownership | Not a direct URL attempt |

If admission fails, wait for active downloads to finish. If none are active and
the limit remains, reload the page to release conservative page-lifetime holds,
then retry fewer files. Reloading while a native download still reads a
page-owned Blob URL can interrupt it. The ledger does not infer terminal status
from elapsed time.

The allowance is shared by the whole page, not granted separately to each file.
Closing and reopening the gallery does not release userscript anchor ownership.
Wait for the browser to finish active saves before reloading or closing the page.

Regression tests use small injected `LiveByteBudget` instances and the production
reader, writer, HTTP service and download adapters. Installed Edge acceptance
must separately verify routed fixture rejection, direct single and ZIP file bytes
and subsequent recovery; it cannot establish browser heap/RSS measurements.
