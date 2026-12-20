# Release verification coverage notes

Use this procedure to describe what a particular release was checked against.
The generated installation, changelog and build notes come from
[`prepareRelease()`](../scripts/release/prepare.ts). They do not infer browser,
site, upgrade or store acceptance from a successful build.

1. Draft `docs/releases/v<version>-verification.md` for the version being
   prepared. Supply the evidence date, release/source identity and artifact
   identity or linked artifact report. Start a new draft for every version;
   review any reused evidence against its original source and the current delta.
2. Separate executed checks, justified reuse and unverified coverage. Link the
   source/artifact-specific reports and independent follow-ups. Distinguish
   controlled fixtures from public-site checks, declared browser minimums from
   tested versions, and manual replacement from automatic update discovery.
   Keep private evidence paths and detailed infrastructure diagnostics in their
   technical tracking.
3. Review the draft with the generated `release-bundle/RELEASE_NOTES.md` before
   publication. Validate links and ensure each claim has a dated basis. After
   the maintained workflow publishes its generated notes, append the approved
   coverage text using the next step. This is prose supplied by the release
   owner; `release:prepare` does not add the draft to its output automatically.
4. For an already published release, preserve its existing body and append the
   approved text as a dated documentation addendum. Record the original body,
   tag object/target and asset IDs, sizes and digests before editing. Update only
   the release body; leave the version, tag and all artifact bytes unchanged.
5. Read back the public release description and links. Verify that the original
   text remains an exact prefix, the approved addendum is present, and the tag
   and asset identities remain unchanged. Preserve the edit receipt separately
   from the original workflow notes. An at-publication comparison with the CI
   notes remains historical after a later prose edit.

Use this outline for a new version; replace every placeholder with that
version's evidence before publication:

```markdown
## Verification coverage and known limits

Documentation addendum — YYYY-MM-DD

Release/source/artifact: <version, source SHA and artifact identity/report>.

- Executed: <behavior, environment and source-bound report links>.
- Reused: <original identity, scope and reason the current delta permits reuse>.
- Unverified: <remaining browser/site/platform/update limits and follow-ups>.
```

[v2.3.10's dated note](./releases/v2.3.10-verification.md) records that release's
scope. It is an example of the procedure, not evidence for a later version.

## Next release checks

Before tagging, the release owner must review the outstanding checks from
[#540](https://github.com/PiesP/xcom-enhanced-gallery/issues/540) and record
each result in the coverage draft. This review is manual. Keep the browser,
distribution, source, artifact and evidence date with each result.

### Extension update and recovery

Hold public extension publication until the supported signed update and
recovery routes have been exercised for each target browser. Upgrade from the
published version to a strictly higher version. Test rollback where supported
or recovery with a later corrective build. Same-version unpacked replacement
and a local version bump cannot demonstrate either route.

- After update, cold restart and recovery, check receiver readiness and the
  running Worker's version and protocol against the delivered files. Record
  startup errors even when a retry succeeds.
- Follow in-flight downloads across the transition. Check native IDs, pending
  cancellation, physical files and absence of duplicate saves. Verify that a
  stale or reused ID cannot cancel another owner's download.
- In Firefox, check natural background retirement before ID binding separately
  from a prepared Windows browser parent restart. Verify document, owner and
  URL where applicable, retained Stop intent and an intact peer file. Report
  unknown status until settlement. Controlled post-bind recovery covers only
  that case.

### Field coverage

Keep unavailable checks explicitly unverified. Resume only with authorized
access and qualifying inputs. Do not repeat unchanged denied requests or
restart the interrupted storage experiment. Assess each claim separately.

- On known 20- and 40-item collections and genuine large originals, verify the
  direct post and quote boundaries, attachment IDs, original quality, capacity
  and physical single and ZIP outputs. Compare filenames, order, CRCs and
  member bytes with independent originals. Retry only missing items after a
  partial save. Keep ambiguous handoffs distinct from confirmed failures.
- Check opening, teardown, remount, navigation, settings, focus, zoom and
  recovery in installed extensions and actual userscript managers. Record
  page, MAIN, isolated and manager behavior separately.
- For [Community Notes](https://github.com/PiesP/xcom-enhanced-gallery/issues/632),
  compare the reported thread, canonical post and return navigation for click
  handling, native actions, selected owner and index. The cause remains unknown.
  For [inline video](https://github.com/PiesP/xcom-enhanced-gallery/issues/566),
  first confirm the native control works with the extension disabled. Compare
  direct and quoted videos while paused and playing in all three modes,
  including fullscreen and adjacent controls.

Reopen the affected issue on a reproducible failure. Retain the original
observations and link the new evidence without exposing private session data.
