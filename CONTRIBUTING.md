# Feedback and development

## Contribution policy

A single maintainer develops and reviews changes with AI assistance.
Report bugs and request features through GitHub Issues. Describe what
happened, what you expected and why it matters. External pull requests
and patches are not accepted. The maintainer decides what to implement
and release. Authorized automation may open internal pull requests.
Report vulnerabilities privately under the repository's security policy.
Reports do not guarantee implementation, individual support, or a timeline.
This policy does not restrict rights granted by the applicable license.

Please write issues in English. Internal code, comments and commit messages
also use English. Keep the Korean and Japanese READMEs aligned with `README.md`.

## Report an issue

Use the [issue forms](https://github.com/PiesP/xcom-enhanced-gallery/issues/new/choose) and include:

- Distribution: userscript, Chromium extension, or Firefox extension
- Release version, browser, OS, and userscript manager when applicable
- Exact reproduction steps and expected versus actual behavior
- Relevant console errors with private data removed

Do not report vulnerability details publicly. Follow the
[security policy](./.github/SECURITY.md).

## Development setup

The following instructions cover local builds and internal maintenance.

Install the [Vite+ global CLI](https://viteplus.dev/guide/env) before the first
dependency install. `.node-version` pins the development Node runtime;
`packageManager` in `package.json` pins pnpm. The `engines` range describes
supported runtimes and does not replace the exact development pin.

```bash
git clone --recurse-submodules https://github.com/PiesP/xcom-enhanced-gallery.git
cd xcom-enhanced-gallery
git submodule sync --recursive
git submodule update --init --recursive
vp env current
vp install --frozen-lockfile -- --no-runtime
```

The install retains the frozen pnpm lockfile, release-age window, provenance,
strict peer and build-script policies in `pnpm-workspace.yaml`. `--no-runtime`
prevents pnpm from selecting a second Node installation. The dependency-free
`preinstall` check requires `packages/core/package.json` to exist before
dependencies are installed.

`packages/core` is a pinned Git submodule. Restore the recorded revision with
`git submodule update --init --recursive`; do not pull inside the detached
submodule. Shared changes belong in the `PiesP/browser-core` repository and must
be integrated here as a reviewed gitlink update.

## Command catalog

Run package commands from the repository root with `.node-version`-pinned Node
and Vite+ after restoring the recorded `packages/core` gitlink. The
dependency-free `preinstall` check can run before dependencies exist.
`packages/core` provides product runtime code; automation helpers are
consumer-owned or separately pinned.
The table gives each command family, execution stage, side effects, and checks.

Workflows run the [pinned browser-core Node trust bootstrap](https://github.com/PiesP/browser-core/blob/381b4ca733494cf069212cd0d16458389a83c623/automation/README.md#consumer-contract)
as their first step before checkout or other JavaScript Actions. It qualifies the
Ubuntu 24.04 runner and pinned Semgrep Alpine 3.23 container OS CA stores for
runner-owned Node; unsupported OS versions fail before later steps. Runner setup
before job steps and tools with separate TLS stores have separate trust boundaries.

### Compare public post media with FxEmbed

The [comparison tool](scripts/check/fxembed.ts) checks whether X and
[FxTwitter v2](https://docs.fxembed.com/api/twitter/operations/2statusid/)
describe the same attachments. The shipped gallery never calls FxEmbed.

1. Reproduce the click and identify the requested post. For a quote, the
   requested post and the owner of the clicked media can differ.
2. Find the gallery's `TweetResultByRestId` request in the network capture.
   Check `variables.tweetId` and the `data.tweetResult.result` response
   against the [gallery API contract](docs/twitter-api-contract.md). X's
   own operation can have the same name and a different response shape.
   A cache hit may produce no new request.
3. Save only the JSON response body as `x.json` outside Git. For offline
   comparison, use a saved FxTwitter v2 response for the **same root ID**
   as `fx.json`. Keep both files private. Never attach HAR files, headers,
   cookies, copied cURL commands or raw responses to a bug report.

Run one of these commands from the repository root with the pinned Node runtime.

```bash
node scripts/check/fxembed.ts --offline /private/fx.json /private/x.json
node scripts/check/fxembed.ts --public-id 123456789 /private/x.json
```

Replace the example paths with local files. Prefer offline mode when both
responses are available. It makes no network requests. For a live lookup,
replace `123456789` with the root ID only after confirming the post is public
and you have permission to share its ID. The tool checks the supplied ID
against the X response before sending one GET to `api.fxtwitter.com`.
The service sees the post ID and your IP. The tool keeps the X response and
credentials local. Missing protection flags cannot prove public visibility. Never use
this to retry a protected, deleted or access-denied post. The request rejects
redirects and has a 10-second timeout and a 4 MiB response limit. The tool
does not fetch media files or save the live response.

The JSON report counts X photos, videos, MP4 variants and HLS playlists. It
compares the post and direct quote separately, using raw attachment order,
media IDs, types, dimensions, preview paths, variant paths and MP4 bitrates.
It checks the Fx video URL against the highest-bitrate X MP4. CDN queries
are ignored. A path match does not establish download bytes, playback,
rendered order or click routing.

| Exit | Interpretation | Next check |
| --- | --- | --- |
| 0 | Compared fields match | For an unresolved click, check the [video surface](docs/video-click-policy.md) and the selected attachment in the browser. |
| 1 | The JSON `differences` list identifies mismatches | Check `post.owner` and `quote.owner` first. `post[1].formats` refers to the second attachment of the root post, regardless of gallery order. |
| 2 | The tool could not compare the inputs | Read the error on stderr. Check the response shape and availability before attributing a failure to either provider. |

The diagnostic accepts a narrower set of responses than the gallery. For
example, an X `errors` field, nested quotes, GIFs, HLS-only video or missing
dimensions can stop comparison. Keep those outcomes separate from mismatches.
Run the offline regression suite with `vp test run test/unit/tooling/fxembed.test.ts`.

### Package commands

| Public command or family | Purpose; owner and execution stage | Inputs, outputs, side effects; verification |
| --- | --- | --- |
| `vp install` (`preinstall`) | Before dependencies, Node built-ins in `scripts/check/bootstrap.ts` check the `packages/core` manifest. | Reads the submodule path; no writes by the check; missing core prints recovery steps and fails. `test/unit/tooling/command-adapters.test.ts`, `vp run check`; frozen install is a separate package-manager operation. |
| `vp run build`, `build:fast`, `build:dev`, `build:ci` | Vite userscript builds; `build:dev` selects development mode. Ordinary `build` has the `prebuild` quality/version gate (`check:prebuild` runs versions then quality); `:ci` is the explicit gate-free build step. | Reads `src`, Vite configs, core; writes `dist/`. Production writes the public `.user.js` and `.meta.js`; development writes the retained `.dev.user.js` without writing production metadata. Check `vp run verify` and the relevant userscript Playwright lane. |
| `vp run build:extension`, `build:extension:firefox`, their `:ci` variants | Vite background/content builds plus `scripts/check/extension-build.ts`; ordinary names call the shared `check:prebuild` task before their `:ci` builds. | Writes `dist-extension*`; checker verifies classic content script and assets and fails on a bad bundle. `vp run verify`, `test/unit/extension`, `test:e2e:extension`, and Firefox runtime lane as applicable. |
| `vp run build:all`, `build:all:ci`, `build:e2e` | Chain userscript and both extension targets; `build:e2e` first calls `clean` then produces development and extension fixtures. `build:all:ci` runs the three CI builds through `scripts/release/build-all.ts` after checking versions; the ordinary build calls the shared `check:prebuild` task first. | Mutates generated `dist*`; `build:all:ci` checks source/core, lockfile and tool identity before and after its target builds, including a digest of tracked changes and untracked source when dirty. It writes ignored `reports/production-footprint.json` with the invocation ID, file hashes/bytes, and labeled module-size estimates; dirty builds remain valid for development but cannot prepare a release. A failed new build leaves its previous report inactive. The report counts only production userscript/metadata and each extension's packaged files; gzip level 9 is a comparison metric. A retained development userscript may coexist in `dist/`. `build:e2e` removes generated outputs first. Validate with `verify`, artifact tests, and affected browser lanes; `:ci` is not a replacement for quality when invoked alone. |
| `vp run clean` | `scripts/build/clean.ts` removes generated build directories. | Destructive only for the declared generated outputs; test CLI/import boundary in `test/unit/tooling/node-script-boundaries.test.ts`. |
| `vp run check:versions`, `sync:versions` | `scripts/release/version.ts` checks or synchronizes package/extension versions. | `check` reads and fails on mismatch; `sync` writes manifests. `test/unit/tooling/release-runtime.test.ts` plus version check. |
| `vp run package:extension`, `package:all`, `release:prepare` | `scripts/release/package-extension.ts` archives built Chrome/Firefox extensions; `package:all` builds first. `scripts/release/prepare.ts` checks production artifact metadata, built extension versions, the changelog and the recorded build footprint before preparing a release bundle. | `release:prepare` reads `RELEASE_VERSION`, optional `RELEASE_SHA`, package metadata and existing `dist*`; it requires a clean-source `build:all:ci` report matching the current source, toolchain and file hashes, then replaces `release-bundle/`, creates ZIPs/checksums/source-runtime metadata, and records final archive hashes/bytes in internal `release-bundle/footprint.json`. The public asset allowlist remains the production userscript, production metadata, two extension ZIPs, `checksums.txt` and `metadata.json`; retained development files are internal deploy/build outputs. Run `build:all:ci` first from eligible clean source. These commands do not publish a release. |
| `vp run check`, `typecheck` | Native Vite+ formatting, lint and type checking through the nearest canonical tsconfig. Browser source and Browser Mode, Node tooling/scripts/Firefox, mixed unit/Playwright, and Windows NodeNext+DOM each retain their own type context. | Read-only; `vp run quality` uses this single checker before policy tests. `vp check --no-fmt --no-lint` isolates type diagnostics. |
| `vp run fmt`, `fmt:check`, `lint` | Vite+ Oxfmt and Oxlint, including static/type import-cycle analysis. | Read-only; `lint` denies native warnings. `fmt:fix`, `lint:fix`, `quality:fix` write fixes for review. |
| `vp run quality`, `verify`, `verify:full` | `quality` runs one integrated Vite+ check, the focused policy suite, and native type/import boundary probes. `verify` adds production userscript/metadata and both extension targets; `verify:full` adds coverage, a retained development userscript build, and all E2E browser lanes. Its internal coverage command omits only the boundary suite already run by `quality`. | Build/test outputs and browser profiles are generated; `verify:full` leaves production and development userscripts together with production metadata. `verify` alone does not prove E2E. Read exact command outcomes and artifacts; no VM/publication inference. |
| `vp run test`, `test:watch`, `test:cov`, `test:policy`, `test:ci` | Vite+ Node and Chromium Browser Mode unit projects, plus serial repository probes; `test:policy` selects the separate Node policy project for `scripts/ci/repository-authority.test.ts` and `scripts/release/verify-source.test.ts`. | `test` and `test:cov` run Node, Browser Mode and repository probes; `test:watch` explicitly starts persistent watch mode. Coverage keeps the complete runtime source scope and existing thresholds. CI and release unit jobs install matching Chromium before coverage. `test:ci` runs policy and real compiler/import boundary probes; run the latter alone with `vp test run test/unit/tooling/node-ambient-types.test.ts`. The focused policy and boundary suites are not the complete unit suite. |
| `vp run test:e2e`, `test:e2e:headed`, `test:e2e:extension`, `test:e2e:extension:firefox`, `test:e2e:native`, `test:e2e:all` | Playwright configs under `test/e2e/`; Vite+ Node projects run the installed Firefox/Selenium suite and the Windows helper regressions on their explicit commands. | Requires built artifacts and browser binaries for installed-browser cases; may create browser profiles/downloads. `test:e2e:all` chains the lanes; distinguish fixture browser evidence from authenticated Windows/live-site evidence. |

### Quality ownership

`fmt` runs read-only `vp fmt --check` and `lint` runs `vp lint . --deny-warnings`.
Vite+ is the sole routine formatter and linter. The former Biome-only CSS,
HTML and Solid checks are retired with the scope described below.
`quality:fix` runs reviewed formatter/linter fixes. Public scripts delegate
ordered steps to Vite+ tasks in `vite.config.ts`; `run.cache = false` keeps
checks, builds, and receipts fresh. CI and ordinary prebuild invoke `quality`
without task-result caching.

| Check | Local owner | Hosted owner |
| --- | --- | --- |
| Vite+ format/lint and every runtime type project | `quality` (also ordinary prebuild and `verify`) | CI/release quality |
| Focused Node policy project | `test:ci`; retained within `quality` | CI quality when selected, otherwise CI unit for an explicitly unit-only decision; release quality |
| Runtime/import boundary probes | `test:ci`; retained within `quality` and `verify` | CI/release unit coverage when selected; CI quality when unit is explicitly unselected |
| Complete unit suite and unchanged coverage thresholds | `test` / `test:cov`; `verify:full` uses internal `test:cov:after-policy` after `quality` | CI/release unit |
| Production distributions / browser fixtures | `build:all:ci` / browser lane commands | CI/release build and E2E |
| Security scans | Separate workflows | Existing security owners |

CI quality uses the internal `quality:coverage-owned` command when unit is
selected or classification fails; this runs the Node policy project and
leaves the boundary suite to unit coverage. If unit is explicitly unselected,
CI quality runs standalone `quality`, which includes the boundary suite. CI
unit runs its explicit `test:policy` step only when classification succeeded,
unit is selected and quality is explicitly false. README, workflow or
captured-host HTML changes can take this route. Documentation-only changes
that select neither job retain the explicit no-op checks. A failed owner keeps
its required check unsuccessful. Release quality uses `quality:coverage-owned`
because release unit runs full coverage. Standalone `test:ci`, `test`,
`test:cov`, `quality`, and `verify` retain their full boundary protection;
`verify:full` runs it once in `verify` and excludes only that suite from its
internal coverage invocation. Ordinary prebuild and deep/security contracts
remain intact.

Distinguish scheduled reuse, explicit no-op routing and actual executed checks in receipts.

The CI E2E job uses the digest-pinned official Playwright Ubuntu 24.04 image
for Chromium, Firefox, WebKit and their system dependencies. Update its image
and version check together when changing the installed `@playwright/test`
version. The job builds the browser bundles and runs `test:e2e:all`.
Its job-local Selenium cache supports the installed Firefox extension lane.
The native helper tests use the checksum-pinned PowerShell release on the job path.
The release workflow installs browser dependencies on its runner before
executing the same suite.

Before adding an implementation, inspect related existing responsibilities.
Consolidate duplication when behavior, ownership, lifecycle, and reasons to
change align; tests establish that preserved behavior still works.

### Workflow and subprocess entrypoints

| Surface | Contract; stage and side effects | Verification / status |
| --- | --- | --- |
| `.github/workflows/ci.yaml`, `security.yaml` changed-path jobs | After Node setup without dependencies, the pinned browser-core `automation/actions/classify-changes` action runs the `gallery` profile. For PRs and merge groups it uses `scripts/ci/classify-changes.ts` from the trusted base or selects every gate if that source is unavailable. Push, schedule, and manual runs use the checked-out classifier. The action validates the routing outputs before publishing them. | `test/unit/tooling/workflow-change-classifier-git.test.ts` exercises the Git diff and CLI. `test/unit/tooling/workflow-change-policy.test.ts` checks the caller and the downstream gates. The provider tests cover trusted-source selection, output validation, and process failures. |
| `.github/workflows/security.yaml` pinned tools and OSV | The pinned browser-core `automation/actions/prepare-scanner-pins` supplies the private helper for image resolution and freshness checks. Both jobs pass a private copy of `scripts/ci/pinned-tools.json` from the reviewed metadata checkout. The separately pinned `automation/actions/prepare-osv` supplies the private `consumer` OSV helper. | `test/unit/config/pinned-tools-cli.test.ts`, `test/unit/config/osv-workflow-composition.test.ts`, and provider OSV fixtures. `docs/osv-workflow.md` records trust order and live-container limits. |
| `.github/workflows/security.yaml` required decisions | After the Node trust primer and cancellation guard, each unprivileged job calls the same repository-owned Node 24 Action at a reviewed full SHA. The OSV decision checks event-selected scanner results. The security summary checks the aggregate OSV decision, CodeQL, Semgrep, routing outputs and scanner digests. | `test/unit/config/security-workflow-decision.test.ts` binds both callers to the reviewed SHA and three Action file hashes, then executes the pinned launcher. `test/unit/config/workflow-decision-action.test.ts` checks the implementation in the current checkout. See `docs/osv-workflow.md` for pin advancement and rollback. |
| `.github/workflows/release.yaml` | `scripts/release/verify-source.ts` checks protected tagged source before fan-out; `prepare.ts` creates local release files and `verify-publication.ts` checks the public write decision in the locked publish job. Runner `run:` blocks still select checkout, append short outputs, and launch artifacts/actions. | `scripts/release/verify-source.test.ts`, `test/unit/tooling/{release-runtime,release-publication}.test.ts`, and exact-source artifact inspection. Preparation does not publish. |
| `.github/dependabot.yaml`, `update-browser-core.yaml` | Dependabot opens npm and GitHub Actions update PRs for maintainer review; repository workflows do not approve or merge dependency updates. `scripts/ci/update-browser-core.ts` verifies remote SHA/impact and owns gitlink PR preparation/publication. Workflow shell supplies event inputs and bounded output/checkout glue. | `test/unit/config/dependency-review-policy.test.ts`, `test/unit/config/browser-core-automation.test.ts`, `scripts/ci/repository-authority.test.ts`; privileged results require exact-SHA hosted evidence. |
| `.githooks/pre-commit`, `.githooks/pre-push` | Small Git-invoked Bash guards before any Node setup: reject detached/default-branch commit and direct default-branch push; no network or write by the hooks. | `test/unit/tooling/git-hooks.test.ts`. Retained minimal pre-runtime Git transport exception; revisit if the hook execution contract guarantees pinned Node before invocation without weakening the branch guard. |
| Test subprocess callers | `test/unit/tooling/{command-adapters,workflow-change-classifier-git,node-script-boundaries,release-runtime,git-hooks}.test.ts` and `test/firefox/firefox-extension-runtime.test.ts` invoke CLI, Git, Node, or browser helpers with fixtures. `scripts/ci/repository-authority.test.ts` exercises privileged command policy; provider tests own OSV parser/scanner behavior. | Run the focused suite and native NodeNext checks after an entrypoint change; fixtures do not prove live browser or publication behavior. |

### Windows bundle and retained languages

The Windows profile uses `profile.ts`; `validation/windows/profile.json` declares installation `install-profile.ts`, shared `install-preparation.ts`, `live-page.ts`, and built extension/userscript assets. The extension orchestrator and userscript runner import installation preparation from the shared module. The controller ships portable Windows Node and `playwright-core`, then imports the declared entries with `run({ browser, root, output })`. The pinned Node runtime directly strips erasable TypeScript in imported helpers and fixtures; no project transpilation/loader or duplicate generated source is declared.

The Windows profile entries, installation flows, and scenario modules are maintained directly as TypeScript under [issue #329](https://github.com/PiesP/xcom-enhanced-gallery/issues/329). `validation/windows/README.md` describes bundle inputs and targeted native Node syntax checks; the Node boundary suite checks maintained Windows modules, followed by the Windows-focused unit tests. A syntax check is not VM acceptance.

Workflow shell blocks still prepare private runner files, switch between reviewed checkouts, invoke tools, and reject cancelled security decisions. Git invokes the Bash hooks before pinned Node setup.
The external `zip`, Git, browser, and vendor installer are tools, not handwritten project languages.

Run `vp run build:e2e` before direct browser lanes so generated fixtures are
current. Use the narrowest relevant check while working, `vp run verify` before
an internal pull request, and `vp run verify:full` for publication-level or browser
behavior changes. A local build or fixture run does not establish Windows,
live-site, hosted-CI, or public-release evidence.

## Project constraints

### Product composition and request errors

Follow the [shared composition policy](https://github.com/PiesP/.github/blob/master/MAINTENANCE_POLICY.md#composition-and-behavioral-contracts)
for product internals. Construct owned services at the page/session boundary;
borrowers receive the operation capabilities they need, not owner-only disposal
authority. `TwitterAPIRequestError` and `TweetMetadataRequestError` directly
extend native `Error` as narrow request-boundary exceptions. The latter retains
the original request error and its physical-flight token by composition; the
[Tweet media API contract](docs/twitter-api-contract.md) owns classification,
cache and failure-accounting details.

Other direct native `Error` subclasses remain local boundary signals for HTTP
status/body reads and deferred retries, bounded response/ZIP/download resources,
unavailable original-media sources, and extension download lifecycle/storage
failures. Their owning HTTP, download and extension modules retain classification,
native cause/identity and recovery decisions; these errors do not serve as
implementation bases. The request errors above are the changed examples, not an
exhaustive list of permitted native errors. This exception does not authorize
repository-defined error inheritance or a portfolio-wide error representation
rewrite.

For [composition issue #39](https://github.com/PiesP/.github/issues/39), the
page lifecycle owns `MediaService`. It owns the demand-driven `DownloadMediaCache`
and one `OwnedMediaExtractionSession` per initialization; `destroy()` retires
both once, and later initialization creates a new session. Gallery receives
`GalleryMediaActions` for extraction, downloads, and cancellation of in-flight
download requests, without metadata invalidation or service disposal. The
orchestrator receives a context-reader function, an operation-only DOM extractor,
and one owned API metadata session from
`src/shared/services/media-extraction/default-collaborators.ts`.
That API session owns `TweetMetadataReuse` and its bounded cache and shared
physical-request flights; the orchestrator owns its circuit state and disposes
only its API session. One cancelled waiter leaves other waiters active; the final
waiter or session disposal aborts the owned flight. Keep platform adapter
selection lazy, retain the single-IIFE build, and do not copy inputs merely to
match an interface style.

### Managed-file checks

Oxfmt owns maintained TS/TSX, JS/MJS, CSS, JSON and HTML formatting using
two-space indentation, 100-column width, LF, single JavaScript quotes,
semicolons, ES5 trailing commas and parenthesized arrow parameters. Oxlint
owns JS/TS lint. `test/unit/tooling/toolchain-policy.test.ts` checks
representative real-tool failures. The quality classifier includes
these maintained file families and executable dot-directory helpers.

| Maintained family | Format and lint owner | Type or runtime validation |
| --- | --- | --- |
| `src` TS/TSX/CSS | Oxfmt; Oxlint for TS/TSX | `vp run check`; unit and browser suites |
| Tests and fixtures JS/TS/TSX/HTML | Oxfmt; Oxlint for JS/TS/TSX | Test, Playwright and Node projects |
| `scripts`, `tooling`, root TS/JSON configs | Oxfmt; Oxlint for JS/TS | Node-specific TypeScript projects and command tests |
| Windows validation TS and profile JSON, executable `.github/actions` helpers, extension manifests | Oxfmt; Oxlint for TS/JS/MJS | Windows TypeScript check, native Node syntax check, Windows profile, version and built-package checks |
| YAML/workflow shell, Markdown, TOML, PowerShell and Git hooks | Existing workflow/command checks; no general prose/TOML/PowerShell linter is claimed | Relevant CI and Windows runtime lanes |

VCS ignores exclude dependencies and generated outputs. Both formatter and
linter exclude the detached `packages/core` gitlink and exact-byte captured
HTML in `test/fixtures/authenticated-x-layouts/*.html`; the formatter also
excludes `pnpm-lock.yaml` and Markdown/YAML. Installed-page HTML fixtures
reproduce X markup; their specific native-host accessibility exceptions stay
local. TypeScript alone is not formatting or lint coverage, and fixture checks
are not Windows runtime acceptance.

- Keep the userscript as a single-file IIFE without runtime code splitting.
- Preserve behavior across the userscript and extension platform adapters.
- Access browser and userscript capabilities through established adapters; do
  not call `GM_*` directly from feature code.
- Use strict TypeScript, type-only imports, and alias-based leaf imports across
  folders. Same-folder relative imports are allowed.
- Use the existing `@platform/index` public adapter boundary and the shared
  provider's public entries. Use leaf imports elsewhere; do not add convenience
  barrels that hide ownership or cycles. Keep browser bundles free of runtime
  dynamic imports, `eval`, unsafe `innerHTML`, string timers and silently
  swallowed errors. Direct Node runtime/test imports remain separate contracts.
- Use CSS Modules and the existing `--xeg-*` tokens for themed or repeated
  values. Avoid unnecessary `!important` rules.
- Keep settings migrations, platform cleanup, and download cancellation
  behavior explicit.
- Follow the [settings persistence contract](./docs/settings-persistence.md)
  when changing settings storage, retries, or migration.

### Runtime and import boundaries

`tsconfig.base.json` shares runtime-neutral strict/no-emit options only. The
root `tsconfig.json` owns Vite configs and tooling with Node types. The nearest
`src/tsconfig.json` owns the seven browser aliases and checks browser source
with DOM libraries, bundler resolution and `types: []`. `tsconfig.node.json`
provides NodeNext, real Node types, erasable syntax and explicit relative `.ts`
imports to `scripts/`, `test/firefox/` and `validation/windows/`; the Windows
project adds DOM libraries for installed-page fixtures. Each incremental
project has its own build-info file.

Vitest and Playwright execute in Node while their fixtures and serialized
`page.evaluate` callbacks use browser APIs; `test/unit/` and `test/e2e/` each
have a discoverable Node+DOM project. `test/browser/` owns Chromium Browser
Mode tests with DOM and no Node ambient types. `test/tsconfig.json` owns shared
test setup and fixtures. These nearest configs make native Vite+ type checking
and `resolve.tsconfigPaths` select the intended project; no synchronized alias
map is maintained.
Short relative imports remain valid within a cohesive module. Ordered CSS and
other side-effect imports retain their cascade/order contracts.

Browser source also has an error-level `noRestrictedImports` boundary for
`node:*` and the pinned runtime's public bare builtin specifiers. It covers value
imports, type-only imports/re-exports and dynamic imports. The installed
`noNodejsModules` rule ignores type-only imports, so it cannot own this complete
boundary alone. The builtin coverage test requires deliberate review when Node
adds a public bare specifier. No browser `process` convenience ambient remains.
`node-ambient-types.test.ts` runs the native Vite+ checker on valid and invalid
inputs across the maintained type contexts, asserting exit status and expected
diagnostics. Its Oxlint probes reject Node imports and verify that restored
valid imports pass. `import-aliases.test.ts` resolves all seven alias families
with Vite and executes a public-platform import under Vitest.

The repository-wide toolchain-policy and node-ambient-types probe suites listed
in `vitest.config.ts` run in a serial Vitest project after the ordinary parallel
Node and Browser Mode projects. They temporarily create source files that another repository-wide
tool could otherwise observe; project ordering and one-file-at-a-time execution
remain required. Setup, aliases and coverage retain their existing thresholds.

Oxlint `import/no-cycle` enforces static and type-only import cycles at error
severity. Type edges are included (`ignoreTypes: false`), linked-core/external
resolution is retained (`ignoreExternal: false`), and the depth is unbounded.
`vp lint .` covers recursive `src` TS/TSX, including root and deep userscript
and extension modules. Top-level `extension/` assets, tooling and tests are not
part of the former product source-cycle contract. Real-tool controls exercise
root/deep, alias, type-only and TSX/re-export cycles and acyclic restoration.
Arbitrary pure or mixed dynamic-import cycles are no longer globally rejected;
real initialization and loading behavior remains test-owned.

Mandatory Knip full/production graph audits have been retired. Native unused
binding/import checks, TypeScript projects and builds still run, but they cannot
prove that every file, export or dependency is reachable. Review orphan roots,
exports and dependencies when changing them. An occasional explicitly requested,
versioned audit may be used without adding a permanent second pipeline. The
former full graph included app, extension, Node tooling, Windows and Action roots;
its production mode excluded direct Node tooling. Both modes passed at the
migration baseline. The previous same-file-export and test-only tag exceptions
were specific to Knip and no longer define an automated gate.

### Rule policy and source conventions

`vite.config.ts` owns Oxfmt and Oxlint. `vp lint . --deny-warnings` is the only
routine lint command. The former 16 Biome restrictions have these dispositions:

| Former Biome rule | Current disposition |
| --- | --- |
| `noUnknownMediaFeatureName` | Retired CSS diagnostic; Oxfmt and build still process CSS. |
| `noUnknownPseudoElement` | Retired CSS diagnostic; browser styles need rendered checks. |
| `noSolidDestructuredProps` | Retired Solid-specific diagnostic; keep reactive-props behavior tests and direct prop access conventions. |
| `noUnusedTemplateLiteral` | Retired restriction on non-interpolated templates; native unused bindings still apply. |
| `noAssignInExpressions` | Retired broad restriction; native `no-cond-assign` still rejects assignment in conditions. |
| `noImplicitAnyLet` | Retired evolving-any restriction; TypeScript `noImplicitAny` is narrower here. |
| `noConfusingVoidType` | Retired style warning; `typescript/no-invalid-void-type` also rejects legitimate test `deferred<void>` uses. |
| `noUselessSwitchCase` | Native `unicorn/no-useless-switch-case` error. |
| `noAccumulatingSpread` | Native `oxc/no-accumulating-spread` error. |
| `useSolidForComponent` | Retired Solid list style warning; fixed option lists retain their lifecycle tests. |
| `noStaticElementInteractions` | Retired JSX/HTML diagnostic; keyboard and native-control behavior remains test-owned. |
| `useKeyWithClickEvents` | Retired JSX/HTML diagnostic; keyboard behavior remains test-owned. |
| `useMediaCaption` | Retired JSX/HTML diagnostic for host media fixtures; media and controls remain browser-tested. |
| `noSvgWithoutTitle` | Retired JSX/HTML diagnostic; icon labels remain a product accessibility contract. |
| `useAriaPropsSupportedByRole` | Retired JSX/HTML diagnostic; rendered semantics remain a product contract. |
| `useSemanticElements` | Retired JSX/HTML diagnostic; native controls and keyboard behavior remain product contracts. |

The selected Oxlint JSX accessibility plugin is not a drop-in owner for Solid
and HTML fixtures. A separate Solid ESLint stack would add a TypeScript peer
mismatch. The accepted reduced static scope does not relax accessibility behavior.
`test/unit/tooling/toolchain-policy.test.ts` runs native negative controls for
adopted rules. The existing `src/**` Node-import boundary, native explicit-any,
unused-binding, correctness and test rules remain active. Oxfmt's ignore patterns
are in `vite.config.ts`. Native `vp check` owns formatting, lint and type
diagnostics across browser, tooling, unit, E2E and Node contexts. Supply-chain
and prebuild scripts retain their lifecycle order.

The Vite alias reports the selected Vite+ version and records the bundled Vite
version in its package metadata. Strict peer validation stays enabled.
`pnpm-workspace.yaml` permits only that exact alias
for the reviewed Vitest, mocker, Solid plugin and vitefu versions, whose declared
Vite ranges include the bundled implementation. Recheck callers, their original ranges and both
versions together on updates; never widen this to `allowAny`. Validate a fresh
dependency resolution as well as the frozen install, since a migration lockfile
can otherwise hide peer metadata conflicts.

Name functions for their returned result and important side effects. Give public
contracts clear types without annotating every small internal callback. Choose
interfaces/types, functions/classes/factories and local mutation for their
responsibility; prefer readonly shared inputs without forced deep cloning.
Omit redundant `public` in new/touched code and keep explicit `private` or
`protected`. New lifecycle fields use descriptive camelCase resource names with
`Controller`, `Id` or `Promise` where applicable; preserve existing names unless
the touched lifecycle needs clarification.

A Promise has a result/failure owner: await it, return it to a responsible caller,
or handle rejection intentionally. `void task()` alone does not handle errors.
Keep cancellation, user-visible failure, queue continuity and best-effort cleanup
distinct. Comments explain current invariants and reasons; retain safety/license
notices and remove obsolete suppressions or historical phase descriptions when
touching their contracts. Keep native semantics, CSS Modules, scoped tokens and
reduced motion; no arbitrary CSS property ordering or all-values-must-be-tokens
rule is imposed.

## Browser validation

The [hosted gallery comparison](validation/performance/README.md) measures ZIP,
CRC32 and scroll focus in isolated Chromium fixtures. Run it manually for
performance comparisons. Its advisory report has no release authority.

The [gallery interaction contract](docs/gallery-interaction.md) distinguishes
explicit navigation, observed scroll focus, displayed-item commands and native
keyboard ownership. Use its linked source and tests when changing those paths.

For user-visible changes, verify the affected distribution on X.com and check:

1. Gallery open and close behavior
2. Image and video navigation
3. Single and bulk downloads
4. Settings persistence
5. Console errors and cleanup after X.com navigation

Extension changes should also validate content-script injection and the
generated Chrome and Firefox artifacts. Explain any browser lane that could not
be run.

## Dependency updates

The repository intentionally follows current stable tools after a 24-hour
cooling window. Keep pnpm trust, build-script, and transitive-source controls
enabled. `package.json`, `pnpm-workspace.yaml`, the lockfile, and pinned workflow
references are authoritative.

Vite+ owns the Vite, Vitest, coverage, and core-tool versions. Dependabot keeps
`vite-plus` update PRs visible while omitting ordinary component-version PRs for
`vite`, `vitest`, `@vitest/*`, and `@voidzero-dev/vite-plus-core`. Security updates
and alerts remain visible. For a Vite+ update, select an exact stable release
published at least 24 hours earlier and set `VERSION` to that release. The
workspace catalog pins the Vite+ CLI and its managed Vite package separately.
Read the loaded Vite version and verify its peer compatibility. Review Vitest,
coverage and Browser Mode alongside the managed package, then perform a fresh
strict lockfile resolution and audit its complete graph before invoking the
migrator. Follow the
[project upgrade guide](https://viteplus.dev/guide/upgrade-project): run
`pnpm dlx --package="vite-plus@$VERSION" vp help migrate`, then
`pnpm dlx --package="vite-plus@$VERSION" vp migrate --no-interactive --no-agent --no-editor --no-hooks`.
The migrator can install dependencies. Review its changes before accepting them;
quarantine generated broad peer allowances or release-age exemptions, restore
the strict dependency policy, and resolve the graph again. Recheck the bundled
Vite version against each original peer range, then complete a clean frozen
`vp install --frozen-lockfile -- --no-runtime` and `vp run verify:full` before merging.
Upgrading a global `vp` installation does not update this project's package graph.

Every dependency update requires explicit maintainer review, including Action,
executable npm, patch/minor, major and security updates. No auto-eligible
category remains; missing, mixed or unsupported metadata cannot grant admission.

Review the exact dependency/Action diff and its upstream source, release notes,
security advisory and changed executable/install behavior. Verify the selected
version or immutable Action SHA, frozen-lock installation and applicable CI at
the current PR head, then use the ordinary protected merge path. Re-review if
that head changes; never bypass protection or cooling/trust controls. Security
updates follow the same admission boundary with higher review priority.
Dependabot opens the update PR and requests PiesP's review; the ordinary CI and
security checks run on that PR before its protected merge.

The GitHub Actions updater watches workflow provider pins;
CodeQL, Vite+ setup, and other Actions have independent groups. The
repository-owned `workflow-decision` Action pin advances through manual
protected review because it decides required security checks. For each upstream Action
SHA update, verify the full commit against the official upstream release and
wait at least 24 hours from that release. Review the changed executable behavior,
then update independent allowed-SHA assertions in
`test/unit/tooling/toolchain-action.test.ts` and affected workflow tests in the
same PR. Never derive a trusted expected SHA from the workflow or action under
test. Preserve the release workflow's verified tagged runtime, numeric provider
override for historical tags, frozen install, disabled cache and no-publish boundary; a
major action upgrade needs an explicit compatibility review. Run the focused
toolchain and dependency-policy tests, `vp run verify`, and exact-head CI before
merging. Resolve a stale fixture for its specific update without closing all
independent Actions updates. Automation-only pin maintenance does not change the
`packages/core` runtime gitlink.

The browser-core updater computes impact and previews publication in a read-only
job. A separate writer checks out trusted current source, installs no project
dependencies, reprepares the update and requires the classified base/target to
match before publishing only the gitlink PR. Its pinned runtime setup and
publication code still require maintainer trust. Release build/test jobs remain
read-only; existing protected-source, integrity and locked publication checks
remain required. Manual review, pins, checksums and attestations do not prove
that an upstream compiler, Action or resulting build is free of malicious code.

## Release publication

Chrome Web Store preparation has a separate
[submission reference](./docs/chrome-web-store.md) with reusable English listing,
permission and reviewer text. Keep its declarations aligned with
[the privacy policy](./PRIVACY.md) and the actual submitted ZIP. GitHub releases
do not submit to the store or prove approval/public availability. Verify a
public store listing before documenting store installation or updates; do not
assume settings migrate from an unpacked copy to a store-installed copy.

The ordinary release workflow publishes existing protected-source stable tags
in increasing semantic-version order. Validation can run in parallel, but all
tags share a publication lock. After acquiring it, the workflow rechecks the tag,
source manifest, bundle metadata, public release history and Latest selection
before writing. Historical targets and unavailable or conflicting state stop
publication; this workflow has no archive or rollback mode.

The final Firefox check installs the release linter from its own workspace importer
using the shared frozen lock. Normal application installs exclude this importer.
The reviewed release-tool manifest supplies the expected linter version for both
validation and publication. After final packaging, the workflow runs
`vp run release:firefox-validate` on
the exact Firefox ZIP and checks its report again at publication. Follow the
[Firefox artifact validation reference](./docs/firefox-artifact-validation.md)
for the static-template warning disposition, retained evidence and re-review
procedure when compiler or dependency output changes.

Provenance first verifies that the tagged source declares every command the
current release jobs invoke (`quality:coverage-owned`, `test:cov`, `build:e2e`,
`test:e2e:all`, `build:all:ci`, `release:prepare` and `release:firefox-validate`).
The provenance check reports missing commands and stops before checkout jobs
run. Compatible tags retain their own pinned Node runtime and scripts.
Defer replaying an immutable historical tag that selects an unremediated runtime
until that runtime's trust behavior or an environment-specific mitigation is qualified. The current manifest pin
does not change existing tags.

New releases explicitly become Latest. A complete same-version retry verifies
the published source metadata and skips publication, preserving existing assets
and Latest. Incomplete releases, drafts and archive retries require maintainer
review; the workflow does not overwrite assets or move tags to repair them.

Prepare a dated, release-specific account of executed, reused and unverified
checks using the [verification coverage procedure](./docs/release-verification.md).
Review its source/artifact links alongside the generated notes from
`scripts/release/prepare.ts`. Coverage claims require fresh author input for
each version; the preparation script does not infer or inherit them.

## Internal pull requests

Keep changes focused and describe what changed, why it changed, and how it was
validated. Update README or CHANGELOG content when user-visible behavior or
release notes change. The required `pr-gate/build` check validates a packaged
Firefox ZIP from the routed production build and the checked-out source.
See the [Firefox artifact validation reference](./docs/firefox-artifact-validation.md).

Maintainer-controlled changes remain subject to the
[project license](./LICENSE).
