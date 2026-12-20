# Final Firefox ZIP validation

The release workflow packages `release-bundle/release/xcom-enhanced-gallery-firefox.zip`, then runs `vp run release:firefox-validate` on those exact bytes before uploading the bundle. The validator uses pinned `addons-linter` 10.18.0 with JSON output and inspects the ZIP's `content.js` with Acorn. The protected publication job checks the ZIP hash, source SHA, extension version, command, linter version and result, and warning disposition against the retained report before creating a release. The public release still contains exactly the established six assets.

The accepted warning is `UNSAFE_VAR_ASSIGNMENT` for `content.js`'s `innerHTML` assignment in Solid's `template()` factory. In the reviewed v2.3.10 ZIP (`e60ebc1f7582236ed760ab717ff35bb7aada5649e9dd6bac4e87dece75786239`), the assignment is at line 9791, column 4. The factory's `html` parameter reaches the `template` element sink, and every direct call supplies a string literal or a template literal without expressions. The structural check rejects aliasing, escaping references, dynamic inputs, additional `innerHTML`/`outerHTML` assignments, and direct calls to `insertAdjacentHTML`, `createContextualFragment`, `setHTMLUnsafe`, `parseHTMLUnsafe`, `parseFromString`, `write` or `writeln`. A line number, factory name, or call count is never sufficient to accept the warning. This is a disposition for that compiler output shape, not a general proof that all HTML flows are safe.

Solid 1.9.21 can emit `template.innerHTML = policy ? policy.createHTML(html) : html`. The checker requires the factory and a single uninitialized `var policy;` to be direct siblings in the no-argument bundle IIFE. The only references to that binding must be the condition and the receiver of the non-optional `createHTML(html)` call. A simple same-name parameter of an unrelated sibling function belongs to that function's scope. The checker rejects additional references to the IIFE binding, shadowing in the factory, direct eval and `with` in the IIFE. Both HTML expressions must refer to the factory's first parameter. This ensures the policy is undefined and only the literal-backed HTML parameter reaches the sink. The validation report identifies which assignment was accepted, and the handoff checks its matching disposition.

The required `pr-gate/build` job runs the same ZIP validator after `build:all:ci` on build-relevant changes. It verifies the checkout against the event SHA, reads the version from `package.json`, and uses the same extension packager in runner scratch space. Release preparation still runs independently and the release workflow retains its existing evidence and publication checks.

The build artifact retains `release-bundle/validation/addons-linter.json` and `release-bundle/validation/firefox-final-zip.json`; the workflow also uploads these as a short-lived validation artifact when available. The latter records the command, linter version, ZIP hash, source SHA, extension version, static call count, and warning disposition. On a failed linter run, the raw JSON is retained when the linter emits it, and publication stops.

When Solid, the compiler, bundler, linter, or extension source changes, inspect the final ZIP and both reports. The legacy route rejects errors and notices and accepts the single reviewed warning. The native route requires a clean linter result. Review every new linter finding, the factory binding, its direct calls, and all HTML-writing paths. Update the narrow structural check and this disposition only after establishing the new data flow and adding negative coverage. Do not suppress the linter rule or accept a warning solely because its location resembles v2.3.10.

This local validation is separate from Mozilla Add-ons review, signing, and any live-site or installed-browser acceptance. Mozilla's [addons-linter](https://github.com/mozilla/addons-linter) documents the ZIP CLI and JSON report; its [extension security guidance](https://extensionworkshop.com/documentation/develop/build-a-secure-extension/) explains the broader trust boundary.

### Native static template distributions

The Solid compiler plugin replaces the imported template factory and literal input
before bundling. It parses in the HTML fragment context and emits native DOM
descriptors. Unexpected helper arguments, elements and attributes require review.
The runtime builds the prototype in the inert template document and returns a
deep clone or an imported node according to the compiler flag.

The final Firefox ZIP has a second admission path for these distributions. It
verifies both emitted helper bodies, their binding and every direct literal
descriptor in the final IIFE. The sorted corpus digest covers duplicate calls
and import flags. A new corpus requires a browser parser comparison on the
actual stock and candidate inputs before updating its digest. Product tests
check component placement. The native AST scan rejects the enumerated unsafe
HTML API names in member accesses and destructuring, including literal computed
keys, and direct calls that select the `srcdoc` attribute by a literal key in
the DOM or compiled Solid attribute helpers. The browser's sanitizing APIs,
including `setHTML` and `Document.parseHTML`, are outside this unsafe API list.
Dynamic keys, unrecognized attribute helpers and reflective writes require
separate source review.
The manifest and executable-member checks bind the inspected background and
content scripts. The pinned linter must report zero errors, warnings and notices.
The protected handoff checks the build report against the ZIP, source and raw
linter output. The reviewed legacy one-warning path remains available for its own
factory shape.
