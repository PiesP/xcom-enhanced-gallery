# Changelog

All notable changes to **X.com Enhanced Gallery** are documented in this file.

The format follows the principles of
[Keep a Changelog](https://keepachangelog.com/en/1.0.0/) and the project
roughly adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.5.1] - 2026-12-28

### Fixed

- **Animated GIFs on X** — Open a playing or paused GIF on the first click, even while its loading thumbnail is visible. The visible playback button still controls playback on X.
- **Quoted videos** — Open the original video from a quoted post even when X shows an analytics or quotes link beside the parent post.
- **Signed-out browsing** — Open public media using the guest session provided by X. This fixes HTTP 403 errors when opening videos from direct and quoted posts.

## [2.5.0] - 2026-12-27

### Added

- **Image panning** — Drag oversized originals and clipped Fit Width images with the mouse to inspect areas outside the viewport.

### Fixed

- **Credited videos on X** — Open the original video when hovering adds a second link to its post. The gallery checks the selected video against the original attachment and leaves playback in X when it cannot identify a post to query.
- **Player controls** — Keep native fullscreen controls and nearby quote links usable. Recognize video posters served as WebP without a filename extension.
- **ZIP downloads** — Recover stalled reads, preserve verified originals for retries and restore ZIP saves in Firefox and Chromium extensions.
- **Toolbar and post text** — Keep tooltips clear of wrapped buttons and preserve readable URLs in mixed-direction text.

- **Missing ZIP entries** — Keep the retry option when a WebP preview resolves to an original JPEG or PNG and the supplementary ZIP fails before saving.
- **ZIP results** — Show supplementary archive guidance after handoff and retain original-source warnings when a ZIP save fails.
- **Photo clicks in nested posts** — Leave a preview to X when the gallery cannot identify the post to request. When a post appears more than once, keep recovered photos, captions and original-image requests within the selected article.

### Changed

- Reduce unnecessary layout work during scrolling and toolbar animations, and speed up checksum calculation for large ZIP archives.
- Build extension gallery templates with native DOM methods and validate the packaged Firefox scripts before publication.

## [2.4.0] - 2026-11-11

### Fixed

- **Attachment filenames and ZIP recovery** — Keep verified media-owner and attachment identities through filtering, sorting, quote contexts, and retries. Reserve case-insensitive, extensionless ZIP stems so different files cannot receive colliding names.
- **Saved-name feedback** — Report confirmed filenames after native extension downloads, including Firefox's numeric conflict names, without repeating a completed save.
- **Gallery entry and image originals** — Admit eligible media clicks before host listeners stop propagation. When an extensionless WebP display lacks its original, use a verified JPEG or PNG original of the same attachment while preserving its filename identity.
- **Userscript cancellation** — Use the supported abortable legacy manager download route and retain uncertain outcomes without starting duplicate saves.
- **Gallery presentation** — Preserve pending-image space and update the native dialog, anchored tooltips, scrolling, and animation completion behavior.
- **Language saves** — Keep a pending language choice until the effective stored value confirms it; retain visible retry intent after a failed or unreadable save.

### Changed

- **Current-browser baseline** — Raise the userscript floors to Chrome/Edge 157, Firefox 159, and Safari 27.2; raise the temporary Firefox extension minimum to 159. Android remains outside the desktop support scope. These are declarations, not complete browser or platform acceptance results.

### Known limitations

- Numeric attachment ordinals require reliable source-position data; a genuinely unknown partial-DOM position uses a `source-16hex` fallback. Browser or extension filename arbitration can change a requested native name, and userscript managers do not universally expose the final basename.
- Concurrent, already-owned Blob inputs preserve the association between ZIP names and bytes but do not promise the archive's physical member enumeration order.

### Upgrade and rollback

- An existing userscript with a version-pinned `@downloadURL` needs one manual update from the public Latest asset; a correct Latest header does not prove automatic update discovery. Unpacked Chromium and temporary Firefox extensions require manual replacement. Keep the existing browser profile to retain local settings.
- To return to v2.3.10, reinstall its original release files and reload the extension or userscript manager. Its older browser baseline and behavior return with that version; make a settings backup before replacing an installation.

## [2.3.10] - 2026-11-03

### Fixed

- **Expanded post text** — Keep the displayed text, token links and source URL aligned with the selected media while the panel stays open. Preserve focus on the source link and show that link for posts without text.
- **Language saves** — Keep failed selections active with visible unsaved feedback and an explicit retry for the latest choice.
- **Schema preservation** — Preserve settings records with unsupported schema identities and keep affected edits in the session until a compatible format is available.

- **Gallery commands** — Target the displayed item after manual scrolling for toolbar, Home/End and page navigation, including commands that return to the last requested index. Keyboard video controls follow the displayed video.
- **Keyboard controls** — Let focused buttons and nested panels retain native Space, Enter and Escape behavior while gallery Left/Right navigation still works after a toolbar button receives focus.

### Changed

- **Firefox extension support** — Raise the extension minimum from Firefox 128 to 140 and use Firefox's built-in consent for functional data access. The Android consent API floor is 142; Android acceptance remains unverified and the product remains desktop-only. The userscript retains its separate compatibility range.
- **Request context** — Send origin-only referrers for media and metadata requests, avoiding post paths and query strings.
- **Upgrade qualification** — Add the published v2.3.9 → v2.3.10 userscript and Chromium-extension transition to the optional source-bound Windows validation inputs.

## [2.3.9] - 2026-10-28

### Fixed

- **Recovery controls** — Start missing-item ZIP recovery and settings save retry only from browser-dispatched button input. Both controls remain available to pointer and keyboard users.
- **Settings storage recovery** — Retain pending field edits when the storage baseline is unreadable, retry only those edits after a successful read, and restore stored preferences after a no-edit retry without overwriting unrelated fields.
- **Missing-item ZIP retries** — Keep the explicit recovery action when all missing entries fail before saving starts. Repeated provider or memory-limit failures preserve the original missing filenames and order; a later attempt saves only those files. A saved partial ZIP still offers recovery for eligible missing entries when another original is unverified. Uncertain native save handoffs remain non-retryable.
- **Partial ZIP recovery** — Keep the original archive and offer a separate ZIP for eligible failed entries, preserving their assigned names and order without fetching successful entries again. Recovery is unavailable after an uncertain native download handoff or once the gallery changes or closes; supplementary saves use the existing resource limits.
- **Video volume persistence** — Ignore delayed volume events from closed or replaced gallery players so they cannot overwrite a newer player's preferences. Keep pending choices made before close.
- **Deep quote ownership** — Find the enclosing quote link above deeply wrapped playing videos before treating the article permalink as the media owner. Keep exact-source selection and the quoted owner's attribution.
- **Quoted video selection** — Keep exact click-time video identity through deeper overlays within a uniquely owned player, while rejecting ambiguous players and preserving the media owner's attribution.
- **Quote navigation** — Keep clicks on text, links and padding beside a compact photo in X's native navigation instead of intercepting them as media clicks.
- **Quoted photo ownership** — Keep separate owners and the clicked position when quoted posts reuse the same photo source. Preserve each owner's attribution and download filename.
- **Quoted photo recovery** — Use only verified owner text when recovering a compact quote photo from the page after an API failure, so the enclosing post's caption is not borrowed.

### Changed

- **Settings downgrade** — Older builds ignore the newer per-field setting keys. Returning to 2.3.9 restores those edits while the keys remain; reverting the source or version does not migrate them into the legacy record.
- **Installed acceptance** — Exercise compact nested quote photos, same-source owners, exact single and ZIP bytes, native post links, and close/reopen restoration in source-bound fixtures. Observe the inner compact photo on public pages; keep API-denied recovery and broader live-page behavior unverified.
- **Upgrade qualification** — Accept the published v2.3.8 userscript and Chrome extension as exact-hash inputs for an optional v2.3.9 installed upgrade check. Preserve the historical v2.3.7→v2.3.8 upgrade and separate v2.3.8 same-version attribution inputs.

## [2.3.8] - 2026-10-21

### Fixed

- **Long-post media extraction** — Remove media links with a single token scan so long posts and quoted text no longer trigger repeated full-text rescans.
- **API metadata admission** — Limit metadata responses to 2 MiB before application JSON parsing and report an over-limit response without consuming provider outage or retry budgets. This is an application response limit, not a browser-process memory ceiling.
- **Redirect handling** — Reject redirects in the extension Fetch metadata path and check the observed final URL before using userscript-manager metadata or Blob fallback responses. Native downloads retain browser or manager redirect ownership; earlier manager redirect hops remain outside the application's visibility.

### Changed

- **Release tooling** — Refresh the optional public-to-candidate Windows upgrade input for the published v2.3.7 baseline and the v2.3.8 candidate.

## [2.3.7] - 2026-10-15

### Fixed

- **Userscript updates** — Use the Latest userscript asset in both production `@downloadURL` headers so later metadata checks can fetch the current release. Existing installations with a version-pinned download URL need one manual update from the public Latest asset or a reviewed manager URL migration; Check for Updates alone cannot replace their pinned source.

## [2.3.6] - 2026-10-15

### Fixed

- **Video clicks** — Respect the native-only mode for unmarked video elements and route eligible SVG icons consistently with their button's text and padding.
- **Video click settings** — Expose the saved click policy in the gallery settings while preserving its existing default.
- **Video volume persistence** — Save an immediate native volume adjustment after applying stored preferences, without treating unchanged programmatic assignments as user input.
- **Playback lifecycle** — Suppress late host playback only while the gallery modal owns the page, release it on recovery or close, and keep the separate fresh-start player policy explicit.
- **Media recovery** — Add localized native-player guidance after failed video extraction and discard extraction results after close or navigation.

- **Video admission** — Measure advance loading from the gallery scrollport height, isolate pooled observers by their actual root, and retire callbacks when roots or media change.
- **Playback recovery** — Keep delayed same-item recovery aligned with current visibility and native control intent, preserving later pause, mute and volume choices while allowing a legitimate return-to-view resume.
- **API response validation** — Count missing result envelopes, rejected wrappers and foreign or conflicting root tweet IDs as failed physical requests. Preserve healthy accounting for supported unavailable results and valid local click mismatches.
- **Extension single downloads** — Hand validated original images and MP4 files directly to the browser download manager, and reconcile uncertain worker responses against the original tab and download ID. Keep generated and supplied Blobs on their bounded ownership path without starting a replacement after an ambiguous native result.
- **Video loading** — Attach sources when active or near the gallery viewport, retain admitted buffers across selection changes, and recover supported decode failures using only typed variants of the same attachment. Preserve the original save source.
- **API requests** — Reuse bounded successful metadata briefly while selecting the clicked attachment independently. Keep failures uncached, invalidate reuse on navigation and teardown, and preserve denied, unreadable, rate-limited and server-guided retry outcomes.
- **ZIP admission** — Reserve the input path actually used by each entry. Route uncached video and GIF data directly, retain supplied and cached Blob ownership, and propagate provider failures without a second whole-file fetch.
- **Original images** — Normalize ordinary CDN photo URLs consistently across API and DOM extraction, including query-format URLs. Preserve the observed DOM display while single saves, ZIP entries, filenames and cache keys use the verified original. Refuse unverified original sources without silently saving a smaller image, and preserve both source and memory-limit causes in mixed ZIP failures.
- **Video source identity** — Retain bounded, typed best-first MP4 variants with only valid bitrate and path-derived dimensions. Recognize positively selected HLS-only API media as a healthy unsupported-source result without substituting a poster, another attachment or a DOM source.

### Changed

- **Installed acceptance** — Compare distinct small display images with exact original single-save and ZIP entry bytes for API and DOM recovery in installed Edge fixtures. Keep the public-page and userscript fixture contracts intact.
- **Media pipeline acceptance** — Exercise native HTTPS fixture transfers, cancellation after worker replacement, bounded API reuse and failure cases, and far-video admission with playback recovery in the installed profile. Record file bytes and transport observations separately from application-owned memory accounting.

## [2.3.5] - 2026-10-09

### Fixed

- **API recovery** — Keep explicit unavailable or deleted tweet responses out of API outage accounting so later posts remain immediately extractable. Preserve bounded visibility wrappers, tweet ownership checks, provider-error precedence, cancellation, and the existing circuit cooldown.
- **Quoted video** — Recover a quoted video's owner from a direct API quote relationship and unique click-time media identity when its permalink is missing or separate header and credit links leave ownership unresolved. Keep nested quotes, ambiguous sources, and conflicting owners from substituting another attachment, and retain each item's originating post, author, text, and download metadata.
- **Video controls** — Honor the `allow-all` click setting for a native button in a bounded, identifiable video preview or player without X's player markers.
- **Current download** — Keep a fully visible selected video active when neighboring media also fits in the gallery. After scrolling changes the displayed item, keep its post text and source link aligned with the download target.
- **Userscript filenames** — Pass the requested filename through the documented `name` option for both modern and legacy userscript-manager download APIs.
- **Trusted controls** — Require trusted keyboard and click input before privileged gallery actions. Preserve normal navigation, focus restoration, downloads, and private cancellation binding.
- **Download ownership** — Share one page-level allowance across retained media, response copies, ZIP work, and Blob handoffs. Reject resource limits without retrying through an unbounded fallback. Memory-limit partial ZIP notifications report included and omitted counts; other partial ZIP notifications report the failed-item count.

### Changed

- **Distribution notices** — Include the project and third-party license notices in the userscript and both extension archives.
- **Userscript recovery** — Keep saved Blob ownership until the page is genuinely reloaded or closed. Reopening the gallery does not return this allowance. Wait for active saves to finish before reloading, and retry fewer files after an allowance rejection; this policy does not measure browser heap or process memory.
- **Maintenance admission** — Require an explicit maintainer decision before executable dependency updates can be admitted, while preserving exact source checks and immutable workflow references.
- **Installed acceptance** — Add a separate production-userscript profile for real Tampermonkey installation and bounded repeated-download fixtures. Keep browser completion, saved-byte verification, and post-cancellation observation separate from application ownership accounting.

## [2.3.4] - 2026-10-07

### Fixed

- **DOM source identity** — Reject replacement media concealed by a retained background or poster. Recover unchanged videos with a single trusted child source while rejecting unresolved sources.
- **DOM recovery** — Preserve mixed image/video order and recover accessible media from a trusted status-linked tile without collecting neighboring posts. Tile recovery is disclosed as partial; bulk downloads include only the collected gallery items, not an unverified complete post.
- **Clicked media** — Preserve click-time identity across delayed requests and DOM replacement. Fail explicitly when image selection lacks sufficient evidence instead of opening an arbitrary first item.
- **API recovery** — Allow recovery after the existing cooldown despite skipped clicks, and keep cancellation, missing media, and selection failures out of API outage accounting. Preserve `DOMException`-based `AbortError` cancellation across API transports.
- **Gallery toolbar** — Show the current item and collected total, the effective fit mode, and the collected-item ZIP count while keeping current-item download available. Keep fit controls accessible in narrow and zoomed layouts with existing fit settings intact.

## [2.3.3] - 2026-10-04

### Fixed

- **Video selection** — Open the clicked video when playback URLs are hidden behind blob URLs, including quoted media and reply cards without a status link.
- **Media ownership** — Keep article fallback results tied to the clicked post and reject unrelated or ambiguous media owners.
- **Download recovery** — Restore cancellation intent after extension service-worker restarts and abort userscript downloads consistently.
- **Release provenance** — Record the actual Node.js runtime version in release metadata.

### Changed

- **Verification** — Execute Deep Verification scripts as native TypeScript and require fresh deep verification on reruns or after failed cache candidates.

## [2.3.2] - 2026-09-22

### Added

- **Durable extension download tracking** — Persisted request-to-download ownership and cancellation intent across MV3 service-worker restarts.

### Changed

- **Gallery recovery** — Added a modeless, themed recovery surface with visible retry, reset, and close actions while preserving host keyboard input and scroll.
- **Toolbar feedback** — Grouped controls semantically, retained the selected fit state, and announced download preparation, browser handoff, and failures.

### Fixed

- **Extension download cancellation** — Canceled timed-out browser downloads, retained cancellation requests made before a download ID was assigned or ownership was confirmed, and expired stale early requests.
- **Gallery continuity** — Preserved host scroll and the selected item through focus restoration and viewport changes, and added a public-post article fallback for media discovery.

## [2.3.1] - 2026-08-23

### Changed

- Brought browser runtime, validation, and release-infrastructure updates through the latest development cycle.

### Fixed

- Addressed post-2.3.0 regressions and reliability issues across userscript and extension execution paths.

## [2.3.0] - 2026-08-06

### Added

- **Demand-driven media cache** — Added a bounded download cache that starts image requests only when a download needs them, deduplicates repeated URLs, and cancels active work during teardown.
- **Deterministic gallery focus** — Added explicit focus-candidate selection and scroll coordination for stable keyboard and pointer navigation as media loads or reorders.
- **Extension readiness handshake** — Buffered the first eligible interaction until the MV3 content runtime is ready without intercepting unrelated clicks.

### Changed

- **Gallery resource lifecycle** — Replaced eager prefetch management with demand-driven loading and tightened observer, media service, ZIP writer, and gallery cleanup ownership.
- **Interface foundation** — Adopted the shared Quiet Instruments design tokens and expanded responsive, touch, focus, and accessibility contracts.
- **Verification** — Expanded browser harnesses, extension smoke tests, lifecycle tests, hostile-input regressions, and security-sensitive Twitter API mutation coverage.
- **Shared runtime** — Updated browser-core and consolidated shared async, URL, error, settings, and event behavior.

### Fixed

- **Quoted media selection** — Matched clicked quoted videos by poster and visual order so the correct media opens and downloads when blob playback URLs hide the source URL.
- **Scroll and dismissal behavior** — Preserved the user's scroll position after media load, restored backdrop dismissal, and stabilized focus after gallery updates.
- **Download cancellation** — Released listeners, workers, Blob providers, and pending downloads consistently across success, cancellation, timeout, and partial ZIP failures.
- **Trusted API context** — Kept Twitter API requests on supported hosts and verified authorization, CSRF, browser-context, cancellation, and error-response boundaries.
- **Extension and settings reliability** — Hardened background authorization, content startup ordering, settings migration, and stale interaction handling.

## [2.2.1] - 2026-07-29

### Fixed

- **Download lifecycle** — Propagated cancellation and notification failures, connected userscript abort signals, distinguished timeouts from cancellation, and prevented orphaned downloads.
- **SPA and prefetch lifecycle** — Observed History API navigation, removed abort-listener leaks, and closed idle-prefetch race conditions.
- **Settings integrity** — Normalized untrusted persisted values and hardened settings commits against invalid or stale data.
- **Extension reliability** — Registered the Firefox background worker and surfaced background, notification, and MV3 HTTP request failures consistently.
- **Security boundaries** — Hardened extension request handling, download validation, and runtime data boundaries found during security review.
- **Accessibility** — Improved keyboard and modal behavior, toolbar touch targets and contrast, link identification, tooltip positioning, and automated WCAG coverage.

### Changed

- **Release and build tooling** — Consolidated project scripts and shared extension build configuration, and migrated release artifact preparation to TypeScript.
- **Verification** — Expanded unit coverage, cross-browser extension smoke tests, and end-to-end download and accessibility checks.

## [2.2.0] - 2026-07-23

### Added

- **VideoClickMode** — Unified video click handling with configurable modes (open gallery, play/pause, both) and precise control detection via composedPath.
- **MV3 Firefox extension** — Firefox-compatible extension build with manifest v3 support.
- **Platform abstraction hardening** — New download, notification, and HTTP request adapters with proper lifecycle management.
- **Tooltip system** — Contextual tooltips for toolbar and gallery controls.

### Fixed

- **Gallery close-on-outside-click** — Restored close behavior when clicking outside the gallery overlay.
- **Effect root leak** — Wired GalleryRenderer lifecycle to GalleryApp cleanup to prevent Solid.js effect root leaks.
- **MV3 downloads** — Hardened download relay between content script and background service worker; fixed blob URL lifetime issues.
- **Persistent storage** — Fixed `get()` returning `defaultValue` instead of actual stored string values for plain entries.
- **Theme service leak** — Fixed event listener leak on re-initialization.
- **Error boundary** — Added retry count limit to prevent infinite loops.
- **SPA cleanup** — Proper lifecycle cleanup on client-side navigation.
- **CSS z-index scaling** — Replaced absurd z-index values (2.1B+) with reasonable scale.
- **i18n completeness** — Added missing translation keys across all locales; switched from position-based arrays to keyed object literals.
- **Security** — Confirmed no innerHTML, eval, or new Function usage; URL safety validation is properly implemented.

### Changed

- **Media click detection** — Overhauled with composedPath-based video control detection, preciseVideoControlDetection option, and blockVideoControlClick setting.
- **Selector SSOT** — Unified INTERNAL_SELECTORS and GALLERY_ELEMENT_SELECTORS as single source of truth.
- **i18n structure** — Switched from position-based arrays to keyed object literals for safer translations.
- **Deprecated GPU hacks** — Removed outdated translateZ(0) and backface-visibility CSS hacks.
- **Code cleanup** — Removed ~370 lines of unnecessary code across 29 files; centralized gallery element selectors.
- **CI structure** — Pinned all GitHub Actions to commit SHAs; split fast and deep verification workflows.
- **Dependencies** — Updated @biomejs/biome to ^2.5.5; bumped Volta Node engine to 26.3.0; updated knip, vite, solid-js.

### Performance

- **requestIdleCallback** — Used rIC with timeout for non-critical operations; dedup key memoization; optimized queue index access.
- **Shared IntersectionObserver pool** — Reduced redundant observer instances across gallery views.
- **Batch updates** — Wrapped reactive state updates with batch() to minimize re-renders.
- **Memo optimization** — Converted createMemo wrappers to direct getter calls.
- **Service initialization** — Parallelized service startup to reduce application boot time.

## [2.1.2] - 2026-05-29

### Fixed

- **guardDispose**: Removed singleton pattern to ensure proper instance isolation — each consumer now owns an independent guard instance.
- **Stale references**: Resolved stale `globals.ts` import reference that caused runtime errors after module restructuring.
- **CSS variable resolution**: Removed CSS variable shorthand map that triggered cross-boundary runtime bugs in shadow DOM contexts.
- **Error boundary**: Fixed retry logic to prevent infinite retry loops in edge case scenarios.
- **LRU cache**: Fixed stale closure issue where evicted entries could be incorrectly referenced.
- **Timer types**: Resolved timer type inconsistencies in service cleanup routines.
- **URL validation**: Fixed validation edge case for certain Twitter CDN URL patterns.
- **Cookie handling**: Fixed cookie read/write type mismatches in authentication flow.

### Performance

- **IntersectionObserver**: Introduced a shared IntersectionObserver pool to reduce redundant observer instances across gallery views.
- **Batch updates**: Wrapped reactive state updates with `batch()` to minimize unnecessary re-renders.
- **Memo optimization**: Converted `createMemo` wrappers to direct getter calls in 16 locations, eliminating unnecessary signal indirection.
- **Service initialization**: Parallelized service initialization to reduce application startup time.
- **Prefetch cache**: Reduced prefetch cache size and improved the eviction strategy for memory efficiency.

### Changed

- **Build config**: Merged `tsconfig.build.json` into `tsconfig.json`, removed redundant `isolatedModules` option (implied by `verbatimModuleSyntax`), and updated `check:src` script to use `tsc --noEmit`.
- **Vite config**: Inlined single-consumer helpers, reduced redundancy in grant/connect reassignment, simplified feature flag parsing and return types, and added consistent JSDoc to build functions.
- **Tooling**: Removed the `tooling/` directory entirely; all tooling configuration is now consolidated into `vite.config.ts`.
- **File consolidation**: Merged duplicate type and service files to reduce module complexity and improve maintainability.
- **Button unification**: Centralized `unifiedButton` component to eliminate duplicate implementations.
- **Path resolution**: Extracted `resolveNestedPath` utility for consistent nested path resolution.
- **Code style**: Applied dot notation consistently, introduced `CSS_REM_BASE` constant, and added JSDoc where missing.
- **Dependencies**: Removed `only-allow`; updated Node.js requirement from v24 to v26, pnpm to 11.2.2; updated `vite` to 8.0.14, `solid-js` to 1.9.13, `@types/node` to 25.9.1, and `knip` to 6.14.1.

## [2.1.1] - 2026-05-18

### Fixed

- **Persistent storage**: Fixed `get()` returning `defaultValue` instead of the actual stored string value when `JSON.parse` fails on plain string entries.
- **HTTP request service**: Fixed potential null reference in abort handlers by using non-null assertion on signal parameter.
- **Theme service**: Fixed event listener leak on re-initialization by returning early when `mediaQueryListener` already exists.
- **Settings timestamps**: Replaced `performance.now()` with `Date.now()` in `SettingsService` and `SettingsRepository` for persistent timestamps that survive across sessions.
- **Error boundary**: Added retry count limit (3) to prevent infinite retry loops when child component throws on every render.
- **Twitter response parser**: Replaced `Object.assign` mutation of readonly-typed objects with explicit property assignment via `Record` cast.

### Changed

- **Code cleanup**: Removed ~370 lines of unnecessary code across 29 files — eliminated redundant try-catch wrappers, dead code, over-engineered patterns, and outdated browser fallbacks.
- **CSS**: Removed outdated GPU acceleration hacks (`translateZ(0)`, `backface-visibility: hidden`); replaced absurd z-index values (2147483600+) with reasonable scale (9999-10004).
- **Security audit**: Confirmed no `innerHTML`, `eval`, or `new Function` usage; URL safety validation is properly implemented.

## [2.1.0] - 2026-05-18

This version was prepared internally but was superseded before a public GitHub
release was published.

### Changed

- **Dependency cleanup**: Removed unnecessary pnpm overrides (`rollup`, `minimatch`, `semver`) — Vite 8 manages these internally.
- **GalleryApp**: Renamed `closeGallery()` method to `close()` to avoid collision with `gallery.signals.closeGallery()` function; simplified `openGallery()` pauseContext handling.
- **ToolbarView**: Removed `MaybeAccessor` wrapping from props — all values are now passed directly as primitives, eliminating unnecessary `resolve()`/`resolveOptional()` indirection.
- **Type cleanup**: Removed unused `FocusHandlers` interface and `ToolbarHandlers.focus` field; tightened `FIT_MODE_CLASSES` type from `Record<ImageFitMode, string | undefined>` to `Record<ImageFitMode, string>`; simplified `FitModeProp` to `ImageFitMode | Accessor<ImageFitMode>`.

### Removed

- Deleted `pnpm.overrides` for `rollup`, `minimatch`, and `semver` (no longer needed with Vite 8).
- Removed `AmbientVideoPauseRequest` type import from `GalleryApp` (replaced with inline `{ reason?: string }`).

## [2.0.0] - 2026-05-18

### Added

- **Security hardening**: Strengthened input validation across core services; fixed timestamp semantics to prevent edge-case parsing errors.
- **Security (CI/CD)**: Pinned all GitHub Actions to full commit SHAs; added `onlyBuiltDependencies` to prevent phantom deps; hardened pnpm-workspace configuration.
- **Performance**: Replaced `structuredClone` with manual shallow copy in `getAllSettings` for faster settings retrieval.

### Changed

- **Architecture overhaul (Phase 1–5)**: Completed 5-phase refactoring across 163 commits — consolidated service layer, eliminated barrel imports, removed contract/interface files, unified type system, and simplified DI container.
- **Service layer**: Merged `CoreService` + `SERVICE_KEYS` Service Locator pattern into module-level `service-registry.ts`; all 9 singletons now use consistent `_initialized` flag + module-level `let _instance` pattern.
- **Type system**: Removed duplicate types (`FitMode`/`ImageFitMode`, `ThemeOption`/`ThemeSetting`, `ViewMode`); consolidated `DEFAULT_SETTINGS` into single SSOT; unified `MediaExtractionResult.metadata` into single `ExtractionMetadata` type.
- **Event system**: Replaced `ownedListenerContexts` Map with unified `listeners` Map in `EventManager`; removed deprecated `listener-manager.ts`.
- **Download system**: Consolidated download pipeline from 8 files to 5; removed unused Command pattern; inlined `download-ui-state.ts` into `VerticalGalleryView`.
- **Settings**: Unified `registerSettingsManager` into `registerSettings`; consolidated `applyGalleryStateUpdate` into `applyGallerySessionUpdate`; removed deprecated 1.0.0 migration.
- **CSS pipeline**: Replaced custom CSS parser with `lightningcss` (588→340 lines); replaced custom `tsconfig-aliases` with Vite 8 built-in `tsconfigPaths`.
- **Tooling cleanup**: Removed 4 tools (`check-tsdoc`, `dist-cleanup`, `license-assets`, `css-inline` custom parser); simplified 2 others; `tooling/` reduced ~44% (~2,500→~1,400 lines).
- **Build config**: Removed duplicate build scripts (`build:fast` kept, `verify:fast`/`quality:ci` removed); removed `prebuild` hook (build runs quality inline); removed duplicate `import.meta.env.*` define.
- **Code modernization**: Converted module-level `let` variables to Solid.js signals; replaced `AbortSignal.any()` for signal combining; removed unnecessary async from sync methods; modernized component code style across 20+ files.
- **Import structure**: Replaced all relative imports with `@shared/...` path aliases; removed unused path aliases (`@/*`, `@styles/*`, `@types/*`); removed barrel re-export files for SSOT compliance.
- **Dependency updates**: Updated `@types/node` to 25.6.2; updated quality group dependencies.

### Fixed

- **Critical bugs**: Fixed `performance.now` fallback; fixed video toggle and volume comparison logic; fixed emitter error logging.
- **EventManager**: Fixed `cleanup()` failing to remove listeners (memory leak).
- **PrefetchManager**: Fixed race condition in `prefetchSingle()`.
- **MediaService**: Fixed `cleanupOnce` flag not resetting on `initialize()`; added `onCleanup` to `itemsCache`.
- **TypeScript strict mode**: Resolved all strict mode errors including `exactOptionalPropertyTypes` violations.
- **Type safety**: Improved type safety in `getValueSync`, `PersistentStorage`, `HttpRequestService`, and core services; removed `Object.assign` for exact optional property types.
- **Navigation**: Unified `navigateToItem` signature; removed duplicate `GalleryNavigationTrigger`.
- **Regex**: Fixed `hasValidUrlPrefix` regex in `media-dimensions`.
- **CSS**: Restored missing `font-family` token reference in `isolated-gallery.css`.
- **Build**: Resolved build errors and bundle test failures from circular dependencies and missing modules.

### Removed

- Deleted `src/shared/types/app.types.ts` (barrel re-export, replaced by `app-config.types.ts`).
- Deleted `src/constants/service-keys.ts` (DI key constants).
- Deleted `src/shared/services/service-manager.ts` (CoreService).
- Deleted `src/shared/services/lifecycle.ts` (createLifecycle).
- Deleted `src/shared/utils/types/singleton.ts` (createSingleton).
- Deleted `src/shared/container/app-container.ts` (IGalleryApp).
- Deleted `src/shared/interfaces/` (gallery.interfaces, handler.interfaces).
- Deleted `src/shared/services/*.contract.ts` (3 files).
- Deleted `src/shared/types/core/` (base-service, core-types).
- Deleted `src/bootstrap/types.ts`.
- Deleted `src/constants/types.ts` (dead code).
- Deleted `src/shared/i18n/translation-catalog.ts`, `src/shared/i18n/translation-utils.ts` (dead code).
- Deleted `src/shared/utils/events/core/listener-manager.ts` (deprecated).
- Deleted `src/shared/services/signal-utils.ts` (dead code).
- Removed `BulkDownloadResult` unused import; removed `createSuccessResult` dead export.
- Removed `FALLBACK_BEARER_TOKEN` duplicate (now uses `TWITTER_API_CONFIG.GUEST_AUTHORIZATION` SSOT).
- Removed incomplete `planZipPersistStrategy` stub from `download-plan.ts`.
- Removed `async-without-await` from 3 methods; removed SSR guard; removed 6 dead exports.
- Removed `ViewMode` type and all references.
- Removed `settings-migration` 1.0.0 migration (no longer needed).

## [1.9.3] - 2026-05-06

### Fixed

- **Extension regex**: Fixed `cleanFilename` where a non-capturing group in `CLEAN_FILENAME_EXTENSION_REGEX` caused extensions to always be empty during filename middle-truncation.
- **Video keyboard handler**: Fixed `handleContainerKeyDown` dead code where `role='group'` on video items caused early return, making Enter/Space keyboard activation non-functional for video items.

### Changed

- **Config cleanup**: Removed duplicate build scripts (`build:fast`, `verify:fast`, `quality:ci`); removed `prebuild` hook (build now runs quality inline); removed duplicate `import.meta.env.*` define in vite config.
- **Import structure**: Removed barrel re-export (`app.types.ts` → dedicated `app-config.types.ts`); moved `AppSettings` type family from features to shared to fix layer dependency direction; replaced dynamic `import()` with static `import type` in `container.ts`; removed unused path aliases (`@/*`, `@styles/*`, `@types/*`).
- **Dead code removal**: Removed unused `timeout()` function (70 lines) from `delay.ts`; removed dead CSS custom properties (`--toolbar-button-accent`, `--toolbar-button-focus-border`) from `Toolbar.module.css`.
- **Error utilities**: Consolidated `createUserCancelledAbortError` with `createAbortError` to eliminate duplicate logic; removed redundant manual listener cleanup in `error-handler.ts` (AbortController handles it).
- **CSS design tokens**: Added 7 missing design tokens (`--xeg-size-button-sm`, `--xeg-size-button-lg`, `--xeg-spacing-5xl`, `--xeg-gpu-hack`, `--xeg-backface-visibility`, `--xeg-scrollbar-border-radius`, `--xeg-font-family-ui`); replaced hardcoded `font-weight`, `line-height`, `letter-spacing` values with semantic tokens; removed duplicate `.xeg-surface` definition and undefined `.xeg-glass-surface` reference.
- **Hook cleanup**: Removed unused `onScroll` parameter from `useGalleryScroll`; unified triple `onClose ?? (() => {})` fallback into a single constant; removed duplicate `onTriggerChange` call in navigation.
- **Complexity reduction**: Replaced manual `combineSignals` implementation (60 lines) with native `AbortSignal.any()`; removed `message.includes('aborted')` legacy heuristic from `isAbortError`; removed try/catch wrappers from DOM observer methods; simplified `globalThis` type checking in idle scheduler.
- **Performance**: Added `requestAnimationFrame` throttling to `FocusCoordinator.selectBestCandidate` to prevent layout thrashing; extracted inline callbacks from `<For>` loop in `VerticalGalleryView`.

### Removed

- Deleted `src/shared/types/app.types.ts` (barrel re-export, replaced by `app-config.types.ts`).
- Deleted `src/shared/async/delay.ts` `timeout()` function (completely unused, 70 lines).

## [1.9.2] - 2026-05-04

### Fixed

- **GalleryApp**: Fixed retry on init failure, premature `isInitialized` flag, and cleanup in `main.ts`.
- **GalleryRenderer**: Fixed `stateUnsubscribe` missing in cleanup causing memory leak; fixed disposal preventing viewer restart.
- **GlobalErrorHandler**: Added missing initialization in bootstrap pipeline.
- **SettingsService**: Removed type casting in `get()`, removed fire-and-forget save in `destroy()`, improved type safety.
- **SingleDownloadResult**: Removed duplicate interface declaration.
- **Quality**: Resolved type errors and lint warnings from quality check.

### Changed

- **File Consolidation**: Merged `shared/container/` into single `container.ts`; merged `constants/default-settings` + storage into `constants/settings.ts`; merged `bootstrap/events` and `bootstrap/dev-namespace` into `main.ts`; merged i18n layers removing `TranslationCatalog` and `translation-utils`; flattened `shared/external/vendors` to single file; merged `app-error-reporter.types` into `app-error-reporter.ts`; consolidated download pipeline from 8 files to 5.
- **Download System**: Removed unused Command pattern, inlined into `single-download.ts`; inlined `download-ui-state.ts` into `VerticalGalleryView`; simplified `download.signals.ts` removing unused task tracking.
- **Dead Code Removal**: Removed `constants/types.ts` and `VIEW_MODES`; removed 1.8.2 deadcode from `settings-migration`; pruned legacy CSS attributes and JSDoc.
- **Event Safety**: Improved `safeEventPreventAll` to delegate to `safeEventPrevent`.
- **Styling**: Inlined `shared/constants/theme.ts` into `dom/theme.ts`.

### Removed

- Deleted `src/shared/container/` (merged to single file)
- Deleted `src/constants/default-settings.ts` (merged into `settings.ts`)
- Deleted `src/shared/external/vendors/` (flattened to single file)
- Deleted `src/bootstrap/events.ts`, `src/bootstrap/dev-namespace.ts` (inlined into `main.ts`)
- Deleted `src/constants/types.ts` (dead code)
- Deleted `src/shared/i18n/translation-catalog.ts`, `src/shared/i18n/translation-utils.ts` (dead code)
- Deleted `src/shared/utils/events/core/listener-manager.ts` (deprecated)

## [1.9.1] - 2026-05-03

### Changed

- **CoreService DI**: Removed Service Locator pattern (`CoreService` + `SERVICE_KEYS`), replaced with module-level `service-registry.ts` for 3 runtime-registered deps.
- **Lifecycle/Singleton**: Inlined `createLifecycle` and `createSingleton` utilities into all 9 service classes, using plain `_initialized` flag and `let _instance` module pattern.
- **Contract Files**: Removed 9 contract/interface files (`theme-service.contract.ts`, `settings-service.contract.ts`, `persistent-storage.contract.ts`, `app-container.ts`, `handler.interfaces.ts`, `gallery.interfaces.ts`, `base-service.types.ts`, `core-types.ts`, `bootstrap/types.ts`), inlined types into implementation files.
- **Service Initialization**: All singletons (`MediaService`, `ThemeService`, `LanguageService`, `SettingsService`, `EventManager`, `DownloadOrchestrator`, `PersistentStorage`, `HttpRequestService`, `GlobalErrorHandler`) now use consistent `_initialized` flag pattern.

### Removed

- Deleted `src/constants/service-keys.ts` (DI key constants)
- Deleted `src/shared/services/service-manager.ts` (CoreService)
- Deleted `src/shared/services/lifecycle.ts` (createLifecycle)
- Deleted `src/shared/utils/types/singleton.ts` (createSingleton)
- Deleted `src/shared/container/app-container.ts` (IGalleryApp)
- Deleted `src/shared/interfaces/` (gallery.interfaces, handler.interfaces)
- Deleted `src/shared/services/*.contract.ts` (3 files)
- Deleted `src/shared/types/core/` (base-service, core-types)
- Deleted `src/bootstrap/types.ts`

## [1.9.0] - 2026-05-01

### Changed

- **Signal System**: Replaced `SafeSignal` wrapper with SolidJS native `createSignal` across all state modules (gallery, download, navigation, ui).
- **Event System**: Unified `addListener` into `addEventListener` with context via options object.
- **Persistent Storage**: Simplified API from 6 methods to 5 (`set`, `get`, `getString`, `getSync`, `has`, `remove`), removing redundant `setJson`/`setString`/`getJson`/`getJsonSync`/`getStringSync` wrappers.
- **Notification Service**: Removed `NotificationService` class, replaced with direct `getUserscriptSafe().notification()` calls.
- **Theme Service**: Removed unused `subscribe` pattern from `bindSettingsService`.
- **Settings Types**: Removed `TokenSettings` interface and related fields (token refresh logic was never implemented).
- **View Mode**: Unified `ViewMode` type to `'vertical'` only (horizontal/grid were unimplemented).
- **Bootstrap**: Removed 3 empty bootstrap stages (`environment`, `critical-systems`, `dev-tools`).
- **DI Contracts**: Removed unused container interfaces (`ILogger`, `IMediaService`, `IThemeService`, `IVideoService`, `ISettingsService`, `AppContainer`).
- **Constants**: Removed 5 reserved service keys, 3 unused brand types, and simplified version resolution.
- **Migration Pipeline**: Added `1.8.2` migration step to remove `tokens` field from stored settings.

### Fixed

- **Gallery Initialization**: Fixed critical runtime error caused by broken SolidJS reactivity after signal refactor.
- **Type Consistency**: Fixed `NavigationTrigger`/`NavigationSource` type mismatches in navigation functions.
- **Translation Catalog**: Fixed `ensureLanguage()` to return `true` (all bundles are pre-loaded).

### Removed

- Deleted `src/bootstrap/environment.ts`, `src/bootstrap/critical-systems.ts`, `src/bootstrap/dev-tools.ts` (empty implementations).
- Deleted `src/shared/services/notification-service.ts` (inlined into callers).
- Deleted `src/shared/dom/window-load.ts`, `src/shared/services/styles/style-utils.ts` (unused).

## [1.8.1] - 2026-04-30

### Fixed

- **Race Condition**: Fixed potential race condition in `startApplication()` by checking `startPromise` before `started` flag.
- **Service Cleanup Order**: Reversed `CoreService.cleanup()` to destroy services in reverse registration order, respecting service dependencies.
- **Cleanup Error Handling**: Added explicit comment in `main.ts` clarifying that individual cleanup failures are intentionally swallowed.

### Changed

- **GM API Caching**: Cached `isGMAPIAvailable()` result in `gallery-init.ts` to avoid repeated API checks during a session.
- **Logger Optimization**: Captured `__DEV__` once at module load in `logger.ts` to avoid repeated checks per log call.
- **Biome Config**: Updated schema reference to `2.4.13`.

## [1.8.0] - 2026-04-17

### Changed

- **Bootstrap & Lifecycle**: Removed the unused MVU dev runtime layer, collapsed `main.ts` into a single startup/cleanup path, and switched base service initialization to direct singleton lifecycles.
- **Tooling & Build UX**: Merged the production slim variants back into the canonical sources, added bundle-size reporting to the build banner, and silenced knip config-hint noise in the default script.
- **Architecture Cleanup**: Removed unused barrels, legacy service-registration indirection, and stale alias/comment markers across shared tooling.

### Fixed

- **Tests & Runtime Consistency**: Updated the affected unit suites and storage expectations to match the simplified runtime.

## [1.7.5] - 2026-04-16

### Changed

- **Bootstrap & Gallery Lifecycle**: Collapsed gallery startup into a single lifecycle path, moved persisted theme restoration into `ThemeService.initialize()`, and kept `GalleryRenderer` as a signal-driven view while `GalleryApp` owns the active gallery session flow.
- **Selectors & State Contracts**: Added canonical selector groups for tweet/media detection, routed extraction and ambient-video checks through shared fallback helpers, and committed gallery open/close state through one atomic session update path.

### Fixed

- **Failure Boundaries**: Removed duplicate caller-side notification and ambient-video fallback handling, consolidated persistent-storage parse/write helpers, and now re-throw gallery initialization failures after reporting them.
- **Tests**: Replaced hoisted Vitest mock patterns in the affected unit suites so current warnings do not become future hard errors.

## [1.7.4] - 2026-04-15

### Changed

- **Dependencies & Tooling**: Refreshed the build/quality dependency set and aligned CI automation updates since `v1.7.3` to keep the release pipeline and local tooling compatible with current Node/Vite/Biome expectations.
- **Service Access**: Simplified shared service accessors so singleton-backed services resolve directly from their canonical singleton source instead of falling back through `CoreService`.
- **Theme Lifecycle**: Rebuilt `ThemeService` around a single initialization path by removing constructor-time async restoration, moving scope observation into `initialize()`, and keeping cleanup explicit.

### Fixed

- **Automation & Security**: Collected post-`v1.7.3` maintenance fixes for workflow compatibility, dependency pinning, and security-related package updates into this release line.
- **Userscript Error Handling**: Stopped silently swallowing required GM storage/download/request failures in shared userscript and persistent-storage paths while keeping notifications best-effort.
## [1.7.3] - 2026-02-21

### Added

- **CI/Automation**: Added lockfile validation checks and improved Dependabot maintenance workflows (auto-rebase strategy and stale PR cleanup).

### Changed

- **Dependencies**: Updated development dependencies across the quality/tooling stack, including `@types/node` updates and Biome alignment to `2.4.2`.
- **CI Workflows**: Improved workflow resiliency with enhanced status checks and error-handling paths.

### Fixed

- **Workflows**: Guarded the Dependabot auto-merge job to run only with pull_request context, preventing check_suite failures.
- **Link Preview Navigation**: Refined media click activation for `card.wrapper` thumbnails so external/card-preview links keep native navigation, while internal tweet status media links remain gallery-processable.
- **URL Safety**: Exported `UrlSafetyPolicy` and `startsWithBlockedProtocolHint` to stabilize URL safety module boundaries.
- **Environment Typings**: Added missing properties to process global typings for stricter environment compatibility.
- **Retry Fetch**: Improved fetch retry logic and error messaging for better retry diagnostics.
- **Styles**: Corrected the gallery light background token reference to prevent unresolved variable fallback behavior.
- **Lockfile**: Updated `babel-plugin-jsx-dom-expressions` to `0.40.5` for lockfile consistency.

## [1.7.2] - 2026-02-07

### Added

- **Card Media Support**: Added support for Twitter/X.com card images (`pbs.twimg.com/card_img`) that appear in article previews and other card formats. Card images can now be opened in the gallery and downloaded.
- **DOM Fallback Extraction**: Implemented secondary media extraction strategy that reads media directly from the DOM when Twitter API doesn't return card images. This provides robust fallback handling for media types not included in API responses.
- **Performance Timing Utilities**: Added shared high-resolution timing functions (`getTimestamp()`, `getElapsedTime()`) for consistent performance measurement across extractors.

### Fixed

- **Index Calculation Bug**: Fixed critical bug in DOM fallback extractor where clicking an image would open the next image instead of the clicked one. Implemented element-to-index mapping pattern to maintain correct indices after filtering.
- **Card Wrapper Blocking**: Enhanced media click detection to distinguish between media cards (containing card images) and link preview cards (containing external navigation links). Media cards now correctly trigger gallery opening while link previews preserve native navigation.

### Changed

- **Code Consistency**: Refactored media extractors for consistency with existing codebase patterns:
  - Extracted duplicate `getTimestamp()` implementation into shared utility module.
  - Unified error handling using `getErrorMessage()` utility.
  - Used `TWEET_ARTICLE_SELECTOR` constant instead of hardcoded selectors.
  - Standardized performance timing calculations across extractors.
- **Extraction Strategy**: Modified media extraction service to implement 2-stage extraction flow: primary API extraction with automatic DOM fallback when API returns no media items.

### Technical Details

- Created `src/shared/services/media-extraction/extractors/dom-fallback-extractor.ts` (228 lines) - Complete DOM-based media extractor.
- Created `src/shared/services/media-extraction/utils/performance-timing.ts` (53 lines) - Shared performance timing utilities.
- Modified `src/shared/utils/url/validator.ts` - Added `/card_img/` path validation for Twitter CDN URLs.
- Modified `src/shared/utils/media/media-click-detector.ts` - Added `isMediaCard()` function for intelligent card type detection.
- Modified `src/shared/services/media-extraction/media-extraction-service.ts` - Implemented fallback mechanism.
- Refactored `src/shared/services/media-extraction/extractors/twitter-api-extractor.ts` - Used shared utilities.

## [1.7.1] - 2026-01-20

### Fixed

- **Gallery**: Corrected clicked media index matching by expanding URL resolution to include background images and API metadata variants.
- **Scrolling**: Added debounced scroll correction when the active media finishes loading to reduce post-load drift.
- **Layout**: Strengthened intrinsic aspect-ratio reservations to reduce layout shifts during media load.

## [1.7.0] - 2026-01-07

### Features

- **Gallery**: Added composed hooks for vertical gallery functionality, including video visibility management with IntersectionObserver, focus tracking, and item scroll navigation.
- **UI Components**: Added comprehensive type definitions for ErrorBoundary, LucideIcon, SettingsControls, Toolbar, and ToolbarView components.
- **Vite Plugin**: Enhanced userscript header plugin with auto-detection features and improved version resolution logic.
- **Build Configuration**: Implemented userscript metadata generation and analysis utilities for better build introspection.
- **Logging**: Implemented slim logger for production builds to reduce bundle size.
- **Type System**: Added comprehensive type definitions for settings migration, error handling, environment detection, event operations, and media utilities.

### Changed

- **Toolbar**: Renamed Toolbar types file for consistency with project conventions.
- **Styling**: Updated color variables for semantic consistency across the application.
- **Logging**: Aligned development and production logging exports, added scoped logger helpers, and preserved error-level output for production builds.
- **Cookies**: Removed the cookie service barrel export and updated consumers to follow the path-alias-only import policy.
- **Configuration**: Updated Vite configuration for better path aliasing and build optimization.

### Fixed

- **UI**: Corrected import paths for ErrorBoundary, LucideIcon, SettingsControls, and Toolbar components.

### Refactored

- **Animation Tokens**: Removed deprecated animation tokens file and cleaned up unused imports.
- **Imports**: Updated all component type imports to follow path-alias-only import policy.

### Build

- **Tooling**: Cleaned up unused animation imports in globals and pruned unused custom properties.

### Tests

- **Logging**: Added unit coverage for logger prefixing, scoped logging, and error routing.

## [1.6.0] - 2025-12-30

### Features

- `feat(gallery): enhance image loading strategy and improve performance` ([d880c485](https://github.com/PiesP/xcom-enhanced-gallery/commit/d880c4857f50b07eb2d338859990246cd9da4b3e))

### Other Changes

- `chore(changelog): update build status and remove unused test script` ([5d4a47d8](https://github.com/PiesP/xcom-enhanced-gallery/commit/5d4a47d81334864c0cfe05d950e9ad6a0654d1db))

## [1.5.4] - 2025-12-28

### Added

- **Toolbar**: Added a tweet URL section to make it easier to view/copy the current tweet URL.

### Changed

- **Toolbar**: Improved tweet text panel styling and accessibility.

### Fixed

- **i18n**: Updated tweet text labels for English, Japanese, and Korean.

### Build

- **Supply Chain**: Updated `semver` override to `7.7.3` to satisfy pnpm trust-policy checks.
- **CSS**: Fixed unused custom property pruning to cascade through token dependencies.

### Docs

- **Changelog**: Backfilled the 1.5.3 release entry and aligned repository metadata.

## [1.5.3] - 2025-12-25

### Build

- **CI**: Aligned pnpm lockfile with package specifiers to restore `--frozen-lockfile` installs.
- **Supply Chain**: Pinned `semver` to `6.3.0` via pnpm overrides to satisfy pnpm trust-policy checks.

## [1.5.2] - 2025-12-25

### Fixed

- **Downloads**: Improved error handling and user notifications for failed download flows.
- **Keyboard Handling**: Refined keyboard event handling to better match gallery expectations and avoid inconsistent behavior.

### Changed

- **i18n**: Simplified translation surface and cleaned up language constants.

### Build

- **Tooling**: Updated Knip and adjusted pnpm/npm configuration for more consistent installs.

### Docs

- **README**: Clarified features and cleaned up outdated documentation sections.

## [1.5.1] - 2025-12-25

### Fixed

- **Article Cards**: Prevented article card thumbnails from incorrectly triggering gallery by removing overly broad selectors (`data-testid="article-cover-image"` and `aria-label*="Image"`) from media container detection.
- **Link Navigation**: Prevented gallery from triggering on non-media anchors (anything not matching `/status/`, `/photo/`, or `/video/`), preserving native navigation for articles and external links even when they contain images.
- **Native Media Viewer**: Prevented gallery from re-triggering inside X's native media viewer modal/lightbox (e.g., swipe-to-dismiss/photo viewer contexts).

## [1.5.0] - 2025-12-24

### Added

- **Production Optimization**: Implemented conservative JSDoc pruning for production builds to reduce bundle size.
- **Userscript Metadata**: Added auto-detection for `@connect` hosts in userscript header.
- **Testing Support**: Added `data-testid` prop to IconButton component for improved testing capabilities.
- **Media Extraction**: Implemented comprehensive media extraction from tweets in twitter-parser module.
- **Utilities**: Added `extractVisualIndexFromUrl` function for media dimension handling.

### Changed

- **Service Architecture Modernization**: Removed singleton service exports and streamlined core service registration and initialization for better maintainability.
- **Internal API Cleanup**: Unified and streamlined selector usage across selectors, services, and utilities.
- **DOM Utilities**: Consolidated and enhanced DOM query helper functions with improved efficiency.
- **Event Handling**: Implemented AbortSignal cleanup utilities for better resource management.
- **Bundle Size Optimization**:
  - Removed lazy loading from gallery and optimized media rendering.
  - Implemented conditional logging based on `__DEV__` flag.
  - Optimized error reporting for reduced bundle size.
  - Replaced UI_ICONS with string literals for icons.
  - Simplified reactive dimensions and event handling.
  - Removed deprecated error handling and related utilities.
- **Code Quality**: Simplified boolean expressions across dev-tools, events, utils, dom-facts, and gallery components.
- **Logging**: Added production logging module for bundle size optimization with conditional logging in development mode.
- **Styles**: Simplified style registration and reduced bundle size through refactoring.
- **Type System**: Changed exported interfaces to type aliases for consistency.
- **Build System**: Updated entry file resolution based on production mode and removed slim alias.

### Removed

- **Legacy Code Cleanup**: Removed legacy event bus, context management, navigation state machine implementation, and deprecated production entry points.
- **Unused Components**: Deleted unused shared hooks layer, removed unnecessary files from filename, styles, media utilities.
- **Service Layer**: Removed warmup functions for critical and non-critical services.
- **Dead Code**: Cleaned up unused exports, functions, and types across toolbar, settings, i18n, logger, cookie utilities, download, twitter-auth, notification service, and singletons.
- **Performance Code**: Removed unused event listener management functions and redundant state accessors.

### Fixed

- **URL Handling**: Replaced `isSafeAndValidMediaUrl` with `isValidMediaUrl` for improved validation.
- **Documentation**: Updated security and contributing documentation for clarity.

### Performance

- **GM API Bindings**: Implemented cached GM\_\* bindings for improved performance.
- **Gallery Optimization**: Optimized ambient video guard and cleaned up keyboard handling.
- **Promise Utilities**: Enhanced single settler interface for better async handling.
- **CSS Features**: Optimized CSS feature detection logic.
- **Listener Management**: Improved listener manager with prefixed ID generation.
- **Lazy Loading**: Enhanced lazy loading with retry mechanisms.
- **Type Safety**: Optimized type safety helper functions.

### Build

- **Dependencies**: Updated knip to version 5.76.1 and @typescript/native-preview to 7.0.0-dev.20251219.1.
- **Vite**: Downgraded to version 7.3.0 for compatibility.
- **TypeScript**: Removed deprecated include and exclude options from tsconfig.

## [1.4.0] - 2025-12-22

### Added

- **Download Prefetching**: Added media prefetching to improve download responsiveness and reduce redundant network requests.
- **Production Entry Point**: Added a production-only bootstrap entry for a leaner, safer bundle.
- **License Build Tooling**: Added license management build tooling and emitted license files in the repository.
- **Meta Generation & Dist Cleanup**: Added build tooling to generate a meta-only file and to clean up production artifacts.
- **Icons**: Migrated UI icons to Lucide and introduced `UI_ICONS` for consistent icon usage across components.

### Changed

- **Runtime Imports**: Removed runtime dynamic imports to keep the userscript a single static bundle and improve tree-shaking.
- **Services**: Consolidated core services around singleton lifecycle patterns and reduced production logging.
- **Internationalization**: Simplified language registry definitions and removed lazy-loading for deterministic startup.
- **Build Output**: Optimized CSS class name hashing and improved production cleanup passes.

### Fixed

- **HTTP Requests**: Hardened abort/timeout handling and simplified error normalization in the HTTP request service.
- **Tooling**: Improved test helper reset safety and resolved Node typings mismatches.

### Dependencies

- Updated `@types/node` to version 25.0.3.
- Updated `@biomejs/biome` and `@typescript/native-preview`.

## [1.3.0] - 2025-12-18

### Added

- **Command Runtime**: Implemented command runtime infrastructure with HTTP request and navigation commands.
- **Download Pipeline**: Added a functional download planning core, a single execution flow, and fallback timers with runtime timeout handling.
- **Config Discovery (Node)**: Added Node-only config discovery utilities and aligned browser-safe helpers.
- **Wheel Scroll Guard**: Added utilities for managing wheel event propagation to prevent unintended page/gallery scrolling.
- **Events**: Added handling and logging for `DomFactsFailed` event flows.

### Changed

- **Userscript API Adapter**: Improved GM\_\* API resolution, environment detection, and safer fallbacks across userscript managers.
- **Event Handling**: Migrated DOM event management patterns to `EventManager`-backed cleanup and context handling.
- **Error Handling**: Centralized error normalization and improved cancellation/timeout detection and messaging.
- **UI/Toolbar**: Updated toolbar button styling for an icon-only design and improved accessibility/filename cleaning in the vertical gallery.
- **Build System**: Enhanced version retrieval and introduced production bundle cleanup passes.
- **Tree-shaking**: Refined selector exports and component imports for better dead-code elimination.

### Fixed

- **Licensing**: Updated license URLs to use the `master` branch.
- **Tooling/CI**: Improved tsconfig alias resolution error handling and updated CI formatting checks.
- **Networking**: Hardened abort/timeout signal handling in HTTP requests and retry logic.

### Dependencies

- Updated `@types/node` to version 25.0.2.
- Updated `pnpm` to version 10.26.0.

## [1.2.2] - 2025-12-15

### Changed

- **Build System**: Simplified version resolution and removed beta channel support for cleaner release process.
- **Service Architecture**: Consolidated accessor utilities and improved service registration patterns.
- **Type Safety**: Enhanced type safety and validation across gallery, settings, and service components.
- **Code Quality**: Replaced logger calls with no-op functions to maintain control flow without side effects.
- **Event Handling**: Improved event handling consistency and error propagation in bootstrap stages.
- **Media Utilities**: Reorganized media utilities with improved import structure.

### Removed

- **Legacy Code**: Removed deprecated scope references, legacy patterns, and unused code across components and services.
- **Beta Channel**: Removed beta channel support from build configuration.

### CI/CD

- **CDN Cache**: Added jsDelivr CDN cache purge step in release workflow for faster update propagation.
- **Release Process**: Added verification for backed up files and included meta.js in release artifacts.

### Dependencies

- Updated `cross-env` to version 10.1.0.

## [1.2.1] - 2025-12-14

### Fixed

- **Gallery Open Race Condition**: Fixed a critical bug where clicking an image would not open the gallery on the first attempt. The issue was caused by signal update ordering within `batch()` operations - `isOpen` was being set before `mediaItems`, causing `GalleryRenderer` subscribers to see an empty media array and skip rendering.

### Changed

- **Signal Update Order Documentation**: Added explicit documentation and helper function (`applyGalleryStateUpdate`) to enforce correct signal update order. The `GALLERY_SIGNAL_UPDATE_ORDER` constant now clearly defines that `isOpen` must always be updated last to prevent race conditions with subscribers.

## [1.2.0] - 2025-12-14

### Added

- **Deploy Channel System**: Implemented multi-channel deployment architecture supporting Release, Beta, and Development builds.
  - Release channel: Stable production builds (`xcom-enhanced-gallery.user.js`)
  - Beta channel: Pre-release testing builds (`xcom-enhanced-gallery.beta.user.js`)
  - Development channel: Debug builds with full source maps (`xcom-enhanced-gallery.dev.user.js`)
- **Meta-Only File Generation**: Added `xcom-enhanced-gallery.meta.js` for optimized update checking.
- **Build Scripts**: Added new npm scripts for channel-specific builds:
  - `build:beta` / `build:beta:fast` for beta channel
  - `build:release` for explicit release channel
- **Userscript Metadata Enhancements**:
  - Added `@homepageURL` for project homepage link
  - Added `@icon` with Twitter favicon
  - Added `@compatible` tags for browser compatibility (Chrome 117+, Firefox 119+, Edge 117+, Safari 17+)
- **Version Naming**: Implemented semantic versioning with channel suffixes:
  - Release: `1.2.0`
  - Beta: `1.2.0-beta.{commit}`
  - Development: `1.2.0-dev.{commit}`
- **Quoted Tweet Parsing**: Added support for extracting media from quoted tweets.
- **Config Discovery**: Added `findConfigAny` function for flexible configuration file discovery.
- **Coverage Utilities**: Added `coverageSmoke` function for v8 coverage mapping verification.

### Changed

- **Build System**: Migrated back to pnpm/Vite from Deno for improved ecosystem compatibility.
- **Dependencies**: Updated to latest versions:
  - `@types/node` to 25.0.1
  - `vite` to 8.0.0-beta.2
  - `esbuild` to 0.27.1
  - Added `cross-env` for cross-platform environment variables
- **Video Playback**: Improved video playback state update logic with better error handling.
- **Logging**: Replaced console.log calls with structured logger for consistent logging.
- **Object Path Utilities**: Simplified validation in `resolveNestedPath` and `assignNestedPath`.
- **Text Formatting**: Improved URL trailing punctuation handling in `formatTweetText`.
- **API Error Handling**: Enhanced error handling for API extraction failures with metadata integration.
- **Build Output**: Updated `@updateURL` to point to meta-only file for faster version checks.

### Fixed

- **Configuration Discovery**: Fixed default base path handling in `findConfig` function.
- **gitignore**: Cleaned up and improved comments in `.gitignore` file.

### Documentation

- **Deploy Structure Guide**: Added comprehensive `docs/DEPLOY_STRUCTURE.md` documenting the deployment architecture.

## [1.1.0] - 2025-12-08

### Changed

- **Build System**: Migrated from npm/Node.js to Deno for build tooling and quality checks.
- **TypeScript Configuration**: Enhanced strictness settings and improved Deno compatibility.
- **License Aggregation**: Improved license handling with consolidated MIT license block in userscript header.
- **Documentation**: Updated all MD files to reflect current project state (build commands, output size, API references).

### Added

- **CSS Optimization**: Added CSS comment removal utility for production builds.
- **Toolbar**: Added scroll detection to properly ignore gallery scroll state.
- **CI/CD**: Implemented Deno environment setup action for GitHub workflows.

### Removed

- **Unused Tampermonkey APIs**: Removed unused type definitions and detection logic for:
  - `GM_registerMenuCommand` / `GM_unregisterMenuCommand`
  - `GM_openInTab`
  - `GM_setClipboard`
  - `GM_getResourceText` / `GM_getResourceURL`
  - `@resource` metadata field
- **Legacy Configuration**: Removed `package.json`, `vite.config.ts`, and npm-based tooling.

### Fixed

- **Userscript URLs**: Updated download/update URLs to use master branch for stability.

## [1.0.0] - 2025-12-07

### Breaking Changes

- **Service Architecture**: Removed all legacy class-based service wrappers (`CoreServiceRegistry`, deprecated `getSetting`/`setSetting`, etc.) in favor of functional APIs and ES Module singletons with typed accessors.
- **Event System**: Unified `DomEventManager` into `EventManager` with centralized management and automatic cleanup.
- **State Management**: Removed `solid-js/store` dependency and selector abstractions for simpler signal-based state.
- **Type System**: Consolidated result types and removed unused runtime helpers from type files.
- **Import Patterns**: Deprecated `export * from` pattern; all exports now explicit for better tree-shaking.
- **Component APIs**: Removed legacy `GalleryHOC` compatibility shim and `useGalleryInitialScroll` placeholder.

### Added

- **Error Handling**: Implemented Higher-Order Functions (HOF) with `Result<T>` pattern for functional error handling.
- **Utilities**: Added `LazyLoader` utility for dynamic imports and `cx()` for CSS module class composition.
- **Gallery Features**: Added video volume and muted state settings; ambient video pause functionality with scope resolution.
- **Download System**: Enhanced download capabilities with fallback methods and CSS feature detection.
- **Service Pattern**: Implemented `createSingleton` helper for ES Module singleton pattern across services.
- **Tooling**: Migrated to Biome for linting and formatting (replacing ESLint/Prettier).

### Changed

- **Service Access**: Migrated to typed service accessors backed by ES Module singletons (see `docs/SERVICE_PATTERN_GUIDE.md`).
- **Lifecycle Management**: Implemented composition-based lifecycle management across services.
- **State Management**: Simplified and modularized navigation and UI states; removed selector abstraction layer.
- **Async Utilities**: Modernized with `AbortSignal` support.
- **Toolbar**: Grouped callback props into `handlers` object; removed close button hover-specific styling.
- **Event Handling**: Unified event system with centralized management and automatic cleanup.
- **Bootstrap**: Data-driven pipeline with `shouldRun` predicates; omitted developer-tooling stage in production.
- **Icons**: Consolidated 18 hero icons into single factory module.
- **CSS**: Optimized design tokens, consolidated duplicate styles, shortened class names, removed `!important` usage.
- **Build Target**: Optimized for `esnext` (Chrome 117+, Edge 117+, Firefox 119+, Safari 17+).
- **Dependencies**: Updated Playwright to 1.57.0, Vitest to 4.0.15, TypeScript to 5.9, and other dependencies.

### Fixed

- **Bootstrap**: Restored missing `shouldRun` condition in `executeStage`.
- **Object Path**: Added prototype pollution protection in `assignNestedPath`.
- **Gallery**: Improved click detection to use data attributes; fixed viewport focus logic and synchronization.
- **Media**: Optimized media element detection and ancestor traversal logic.
- **ErrorBoundary**: Improved error handling and retry mechanism with remounting.
- **Scroll**: Removed scroll snap behavior and disabled flex item shrinking in original fit mode.

### Removed

- **Legacy Services**: Removed `FilenameService` class, deprecated service wrapper classes, and obsolete type guards.
- **Unused Modules**: Eliminated legacy `GalleryHOC`, `useGalleryInitialScroll`, standalone performance schedulers.
- **Dependencies**: Removed `solid-js/store`, unnecessary npm options, and unused dependencies.
- **Configuration**: Removed Prettier plugin/rules, `tsconfig.base.json`, unused Stryker configs, and outdated GitHub Actions.
- **Dev Tools**: Removed notification service and related download notifications.

### Documentation

- **Guides**: Added comprehensive local validation guide, mutation testing analysis, and service pattern guide.
- **Cleanup**: Removed outdated Phase annotations from constants and hooks; cleaned up documentation breadcrumbs.

### Performance

- **Bundle Optimization**: Optimized for tree-shaking with explicit exports and ES Module singletons.
- **CSS**: Reduced bundle size through variable optimization and duplicate style consolidation.
- **Icons**: Reduced SVG path precision and removed unused icons.
- **ZIP**: Optimized `StreamingZipWriter` for runtime performance.

### Testing

- **Coverage**: Added mutation coverage tests for high-survived-mutant files.
- **Component Tests**: Expanded `FocusCoordinator` coverage with focus-band and sticky-score scenarios.
- **Visual Tests**: Maintained comprehensive visual regression testing.

### Analysis

- **Build Status**: All tests passing (1314 unit tests) ✅
- **CSS Guidelines**: Zero `!important` usage maintained ✅
- **Code Cleanliness**: No orphaned modules or duplicate exposures ✅
- **Bundle Size**: ~275KB production build ✅

**Acceptance Criteria**

1. The four targeted files contain zero mentions of "Phase" or obsolete migration breadcrumbs.
2. The shared hooks barrel no longer publishes the "Deprecated/Removed Hooks" section.
3. The toolbar hook's file header is updated to a Phase-free description.
4. Repository builds successfully after the cleanup (implicitly exercising lint, typecheck, tests, bundle checks, and mutation tests via `pnpm build`).

**Test Plan**

1. `pnpm build` – execute the full verify-pipeline script (deps check, type check, lint, styles, security, clean, dev/prod builds, bundle-size gate, unit, component, visual, accessibility, E2E, and mutation tests).
2. Manual inspection of the four edited files to ensure the wording no longer references historical Phases.

## [0.5.0] - 2025-11-26

### Changed

- **Gallery auto-focus**: Adopted a multi-signal scoring model (viewport coverage, element visibility, focus-band overlap, and center-line hysteresis) so the gallery now consistently highlights the media a user is actually looking at after scroll stops. The new heuristics were informed by community Scrollspy implementations and MDN guidance on `IntersectionObserver` usage.
- **Tests**: Expanded `FocusCoordinator` coverage with focus-band and sticky-score scenarios while sharing helper utilities to keep the suite concise.
- **Refactor**: Modernized focus selection code for conciseness:
  - Extracted `clamp01` utility to shared module, eliminating duplication across `focus-coordinator` and `focus-score`.
  - Simplified calculation chains (viewport bounds, center proximity, hysteresis logic).
  - Reduced variable verbosity while preserving readability.
- **Prefetching**: Collapsed media prefetch scheduling down to `immediate` vs `idle`, inlining the idle helper and removing RAF/microtask pathways to shrink the bundle and surface-level API.
- **Performance utils**: Promoted the `schedulers` module from a stub into the canonical export surface for idle helpers so consumers import from `@shared/utils/performance` without orphan keep-alive files.
- **Services**: Removed the deprecated `getMediaServiceFromContainer` accessor and updated warmup helpers plus `GalleryApp` to rely on the strictly typed `getMediaService`, eliminating duplicate exposure of the same singleton.
- **Container**: Tightened the `registerGalleryRenderer` contract and co-located the `MediaService` accessor imports so dependency-cruiser only sees one exposure path for SERVICE_KEYS.
- **Media pipeline**: Dropped the unused `metadata.performance` payload and wrapped deduplication logging in a `__DEV__` guard so production builds exclude instrumentation-only code.
- **Styles**: Replaced outline-based focus rings in toolbar tweet links and shared utilities with flat background/border treatments, preventing stray outlines while preserving accessible focus cues.
- **Bootstrap**: Omitted the developer-tooling stage and dev-namespace wiring when building for production so diagnostics never execute or attach outside development.
- **Toolbar**: Removed the close button hover-specific styling that hid the icon so the exit affordance always remains visible.

### Removed

- Eliminated the legacy `GalleryHOC` compatibility shim and the `useGalleryInitialScroll` placeholder so no unused modules remain under `src/`. Dependency-cruiser no longer requires exceptions for these files, keeping the orphan check authoritative.
- Removed the standalone performance schedulers module (RAF/microtask helpers) and the associated tests now that idle scheduling is the only supported strategy.

## [0.4.16] - 2025-11-23

### Added

- **Feature**: Implemented "Instant Download" via media prefetching when gallery opens.
- **Optimization**: ZIP downloads now utilize prefetched memory cache (Blobs) to eliminate redundant network requests, significantly speeding up bulk downloads.

### Changed

- **Refactor**: Modernized `MediaService` and `DownloadService` architecture.
  - Integrated prefetch cache directly into download pipeline.
  - Removed legacy loading state management (`mediaLoadingStates`) and unused DOM helpers.
  - Consolidated error handling logic.
- **Cleanup**: Removed orphaned modules and simplified service interfaces.

## [0.4.15] - 2025-11-22

### Fixed

- **Critical**: Fixed `GM_xmlhttpRequest` detection in Tampermonkey/Greasemonkey environments (resolved "GM_xmlhttpRequest not available" error).
- **Critical**: Fixed Twitter API extraction failures by adding missing `Referer`/`Origin` headers and enforcing `responseType: 'json'`.
- Fixed TypeScript type definitions in `PersistentStorage` and `TwitterAPIClient`.

### Changed

- **Performance**: Removed performance measurement code (`logger.time`/`timeEnd`) from production builds to reduce bundle size and overhead.
- **Maintenance**: Removed orphaned modules (`zip-creator.ts`, `store-zip-writer.ts`) and unused scripts (`validate-build.ts`).
- **Refactor**: Improved code conciseness and removed unused internal logic.

## [0.4.14]

### Added

- Additional automated security and quality checks in GitHub Actions, including
  hardened code scanning and dependency scanning with SARIF uploads to the
  Security tab.
- New internal guards that block unsafe relative imports and invalid style
  import patterns, helping enforce the path-alias-only policy across the
  source tree.
- Automatic pausing of ambient X.com videos when the gallery opens so their
  audio does not compete with the overlay.
- More robust media extraction for quote tweets, long tweets (Notes), and
  video/image URLs while keeping filenames predictable and human-readable.

### Changed

- Reworked focus styles and toolbar visuals into a flatter, token-driven
  design: gradients, drop shadows, and ad-hoc `!important` rules were removed
  in favor of shared design tokens and CSS custom properties.
- Updated toolbar behavior so pointer navigation and keyboard navigation follow
  the same wrap-around rules when browsing multiple media items.
- Simplified core result types and service contracts, removing redundant
  aliases and type cycles while keeping public APIs stable.
- Refined username extraction and filename generation so downloads avoid
  `unknown` placeholders even when X.com markup changes.

### Fixed

- Resolved a regression where toolbar buttons that started disabled (for
  example, the **Previous** button on the first item) could remain stuck even
  after navigation.
- Fixed cases where toolbar navigation did not wrap around correctly at the
  beginning or end of a gallery, especially for pointer users.
- Hardened URL sanitization in the HTML sanitizer and media pipeline to reject
  malformed or encoded `javascript:`-style schemes and other unsafe protocols
  before they reach the DOM.
- Improved error reporting when style injection fails so diagnostics can be
  collected without depending on `console` output.

### Removed

- Deprecated high-contrast shims, unused configuration toggles, and legacy
  compression helpers that no longer had any runtime callers.
- Older toolbar wrapper components and related styling that became obsolete
  after the focus and toolbar refactors.
- A bespoke command-line security gate in favor of leaner, GitHub-native
  security features and centralized scanning inside GitHub Actions.

## [0.4.2]

### Added

- Extended filename handling so downloaded media follow a consistent naming
  pattern of `{username}_{tweetId}_{YYYYMMDD}_{index}.{ext}`.
- Improved gallery event initialization to support explicit gallery root
  scoping and reliable cleanup.

### Changed

- Adjusted scroll restoration logic around threshold comparisons to avoid
  jitter and handle boundary values correctly when returning to a tweet.

### Fixed

- Resolved the remaining failing tests from earlier phases and confirmed a
  100% pass rate for the main unit test suite.

### Quality

- Verified TypeScript, ESLint, and style checks all pass with strict settings
  and maintained existing production bundle size targets.

## [0.4.1]

### Added

- Parallel validation commands for local development to better use multicore
  CPUs during build validation and test runs.

### Changed

- Reduced local build validation time by reorganizing quality checks and
  aligning memory limits across scripts.
- Cleaned up deprecated infrastructure utilities that were superseded by newer
  testing and service harness patterns.

### Performance

- Improved build validation throughput and stability on typical development
  machines without changing the shipped userscript bundle size.

## [0.4.0]

### 🎉 Project Stabilization Milestone

- Upgraded the baseline Node.js version to 22 and refreshed the CI matrix to
  verify the project on modern runtimes.
- Tightened code quality by reducing unsafe type assertions, decomposing large
  utilities into smaller modules, and documenting development principles.
- Confirmed that TypeScript strict mode, ESLint, and GitHub code scanning all
  pass, marking the transition into long-term maintenance mode for the
  userscript.

### Security

- **Fix**: Enhanced XSS protection in `TweetTextPanel` by implementing double-sanitization of HTML content before rendering.
