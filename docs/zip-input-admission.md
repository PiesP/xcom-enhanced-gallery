# ZIP input admission

ZIP planning records the input that a worker can actually use. A cached owned
Blob takes precedence over a provider. A provider with `supports(media)` is
selected only when that pure capability check succeeds; a provider without the
hook remains available to every media type for compatibility. The gallery's
image cache supports photos only, so video and GIF ZIP entries use their direct
URLs. Planning preserves selected order and source-derived filenames without
starting a fetch or creating a Blob.

The ZIP worker infers `owned-blob`, `blob-provider`, or `direct-url` from its
actual `blob` and `getBlob` fields. The optional `inputKind` label is diagnostic
and cannot reduce the worker's memory charge. For Blob inputs the worker
reserves CRC scratch before calling the provider or reading the cached Blob.
A provider also needs capacity for its response. Standard Blobs from the
current realm with unmodified read, slice and size operations use the admitted
scratch as stored bytes when the input fits one 1 MiB checksum range. Larger
standard Blobs share their source lease with the writer. Custom and foreign
Blobs require a separate full-read
reservation. Their returned bytes supply both the checksum and the member.
Direct URL entries retain the fetched buffer. Every entry reserves filename, header and directory overhead
and capacity for its share of the final ZIP Blob. The worker checks known
sizes before invoking the provider or transport. For bounded diagnostics,
`onEntryAdmission` exposes the entry index, inferred input kind, admitted
response cap and optional known size.

Unknown-size providers and direct responses take the full worker reservation
and are serialized so their whole responses cannot overlap. A provider that
**resolves** to `null` or `undefined` reports a cache miss and permits a direct
URL fetch within the same entry cap. A provider **rejection** retains its
error, including denied or rate-limited HTTP responses, resource limits and
cancellation; it does not start a second URL request. Cancellation stops queued
work and waits for active worker cleanup before ZIP storage is released. These
reservations account for application-owned binary bytes and overlapping copies,
not total browser heap or process memory; see [download binary ownership](download-memory.md).

## Failed-entry recovery decision

A partial ZIP remains the user's first output. Rebuilding the original archive
would require retaining every successful input under the shared live-byte budget
or fetching those entries again, so recovery uses an explicit supplementary ZIP
containing only failed entries. Each additional attempt uses a distinct
`-missing` ZIP filename. The ZIP result reports each failed entry's error.
The retry snapshot keeps each eligible entry's original selection index and
media identity. For verified sources it also keeps the preferred save URL and
assigned ZIP filename. Retry never takes media or filenames from a newer gallery.
A resolved provider miss may use the same verified URL. A rejected provider
request does not trigger an alternate URL within an attempt.

The snapshot belongs to the open gallery and the visible partial-result action.
Dismissal requests cancellation of an active recovery and revokes its result
publication, without cancelling an unrelated ordinary download. A new download,
gallery replacement, close, or cancellation also revokes the snapshot. A recovery
is one explicit user action, not a loop. Each attempt uses the
existing entry/archive/page budgets, reports its own included and omitted
counts, and retains only still-failed descriptors for another explicit action.
No successful media bytes are retained by the snapshot. If an explicit recovery
fails before saving, the producer's `saveAttempted: false` proof, zero successful
entries and complete matching failed-entry identities preserve the original
missing descriptors for another explicit attempt. Names, order, source/owner
identity and attempt numbering survive repeated provider or resource refusals.
After a partial save, the gallery can retry an unverified DOM original if the
failed entry has an empty URL, the snapshot has a valid original URL to probe,
and the ZIP result lists a filename for every saved entry. On explicit retry,
the gallery checks the original and its format again before assigning a final
name. It reserves the names already saved. An ineligible original does not
block other eligible entries.

This does not offer recovery for an initially all-failed selection. Missing or
ambiguous proof revokes recovery: an unconfirmed save could duplicate an unknown
native handoff. Browser acceptance must verify the saved
ZIP members and bytes independently; an adapter handoff alone is insufficient.

## Optional follow-ups

For a partial result, keep the saved archive and review the included/omitted
counts. The explicit missing-items action prepares a separate ZIP for eligible
failed entries. An original must pass verification before it can enter the
supplementary ZIP. Wait for active saves before retrying or reloading. If the
page allowance remains exhausted with no active save, reload and select fewer
items. Closing and reopening the gallery does not release userscript-owned
downloads. The failure list is session-local, not persistent.

A streamed file sink is also deferred. The current extension path hands a
finished Blob URL to the native downloads API and releases its owner only
after a proven terminal download state. The userscript anchor has no terminal
observer and retains its Blob URL until page teardown. A direct file writer
would require a separate output and cleanup contract for each of those paths,
including picker cancellation, write failure and page/worker teardown. The
web `showSaveFilePicker()` API requires a secure context and transient user
activation and has
[limited browser availability](https://developer.mozilla.org/en-US/docs/Web/API/Window/showSaveFilePicker);
`createWritable()` is tied to a permitted file handle and its own
[write/close lifecycle](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemFileHandle/createWritable).
Firefox and userscript support therefore need explicit runtime evidence
before a file sink can replace the current save behavior.

An optional sink would open the picker directly from the user's save action,
suggest the planned ZIP filename, and leave existing-file and overwrite consent
to that interaction. A canceled picker would end the operation without a native
save fallback. It would await each write for backpressure, retain each input
lease until its corresponding write settles, and emit the central directory
and end record before closing. The writable stream's successful close is the
commit boundary; writes alone do not prove that the target file changed. Abort,
write/close failure and teardown would require owned stream cleanup and an
explicit partial-output result, without deleting an unrelated user file.

Adoption requires a measured workload that repeatedly exceeds the retained
archive allowance, verified picker access in each intended execution context,
and a tested writer/output-ownership contract with cancellation and close
failures. Small bounded fixtures establish the current admission correction;
they do not demonstrate a need for this separate output architecture. Retain
the stored-entry writer and serialized unknown-size admission until such
evidence justifies another approved change.
