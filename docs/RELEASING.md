# Release process

Only `main` is long-lived. A published version is an immutable `vX.Y.Z`
tag on a tested commit of `main`. The number in a checkout can describe
an unpublished candidate. See the [maintainer guide](VERSIONING_zh.md).

## Branches

Small, reversible fixes can go directly to a clean, up-to-date main after
local checks. Use a short branch and a pull request for changes to the SDK,
ABI, saves, release tooling or other high-impact changes. A sole maintainer
can review the diff and merge after CI passes. Keep polling and Native in
one branch. Delete merged branches after confirming the remote contains
the change. Never rewrite shared history to linearize an existing branch.

The current `rebuild` branch is a one-time integration for ABI 2. Preserve
its history when merging. Retire its explicit CI push trigger afterwards.
Use the last release tag to reproduce old bugs. Backport only when an actual
consumer needs the fix. Older release lines have no automatic publishing path.

## 1. Choose and apply the version

Until 1.0, increment patch for compatible fixes and minor for features or
incompatible changes. Document migrations. Start a candidate once per
release cycle. Keep ABI, output schema and Defold versions independent.

Run `npm ci` first. The following example previews the next patch without
modifying files. To apply the intended version, run `npm run version:set -- X.Y.Z`.
The command never creates commits or tags.

```bash
npm run version:check
npm run version:preview -- 0.5.1
```

The current version comes from `support-matrix.json`. Review the diff,
including README, user guides, example dependency and generated references.
Update candidate wording and acceptance evidence separately. Keep historical
reports unchanged. After editing manual sources, regenerate the references
with `node scripts/generate_skill_references.mjs`.

| File | Field |
|---|---|
| `support-matrix.json` | `toolVersion` |
| `package-lock.json`, `game.project`, `package.json` | `version` |
| `minigame/sdk.lua` | `M.VERSION` |
| `.claude-plugin/plugin.json` | `version` |
| `skills/defold-minigame/SKILL.md` | `metadata.version`, and the sentence that names the version |

During acceptance, install from the local npm tarball and a library ZIP of the same source. Only after validation use the matching immutable tag for the library and the exact npm version for the CLI. Regenerate API docs, figures and skill references. Check the website and the sample project's library URL.

Keep bridgeAbi in sync with sdk.lua, runtime/js/transport.js and host.js. Version the runtime schema and output ownership manifest independently. Complete [the cross-stage checklist](ACCEPTANCE_zh.md) before release. Archive both full packages and run scripts/verify_rollback.mjs against the extracted 0.4.0 baseline.

## 2. Validate the exact release source

```bash
npm ci
npm run check   # or ./scripts/test.sh
```

This runs the test suite, checks that `docs/API.md`, `docs/API_zh.md`, `docs/images/`, and `skills/defold-minigame/references/` match their sources, and builds and checks the website.

After changing `support-matrix.json`, the Lua module's doc comments, or a
figure, regenerate the files that are derived from them:

```bash
node scripts/generate_api_docs.mjs
node scripts/generate_diagrams.mjs
```

Verify Defold library consumption with Git, tar, the matching Bob, and its JDK.

```bash
npm run verify:defold -- --bob <bob.jar> --java <java> --ref HEAD
```

The check uses the selected commit's source ZIP and a clean copy of the example project. Bob resolves the SDK from the ZIP over loopback, then builds and bundles the consumer project. The check requires the compiled SDK modules and pump to be present. Pass the exact candidate commit when collecting release evidence.

Then, for every Defold version the release claims in `support-matrix.json`:

```bash
node scripts/verify_engine.mjs --version <version> --sha1 <engine sha1>
```

Set a validation level to `verified` only for a check that was run on that
version for this release:

| Level | How it is earned |
|---|---|
| `staticContract`, `wasmFeatureScan` | `scripts/verify_engine.mjs` passes |
| `devtool.<platform>` | a bundle built by that Defold version runs in that platform's developer tool: WeChat DevTools, Douyin DevTools, `ttmg dev` |
| `realDevice.<platform>` | the export runs on an iOS and an Android phone in that platform's app |

Every `verified` developer-tool level needs an entry under `hostRuns` with the
date, the tool and its version, the Defold version and engine SHA1, what was
run, and the result, in English and in Chinese. A run on phones also lists
their systems under `devices`, and a `realDevice` level is `verified` exactly
when a recorded run names both `iOS` and `Android`.
`test/support_matrix.test.mjs` fails when a claim has no record or a record
has no claim. A platform's
`devtoolCompile` is `verified` once any run in its tool is recorded, and its
`supportTier` moves from `experimental` only after `devtoolCompile` and
`realDevice` are both verified.

### Running in WeChat DevTools

Build the root example with the Bob version being validated. Capture startup and a second launch in the same project.

```bash
node bin/defold-minigame.mjs build --project . --bob <bob.jar> --java <java> \
  --platform wechat --appid <app id> --settings example/api/wechat_startup.settings --all-packages \
  --package-config example/api/packages.json --output <project>
node scripts/devtools_probe.mjs inject --project <project> --label apitest --storage apitest.autorun=1 --lifecycle \
  --capture 1200 --capture 4200 --capture 8200 --finish 9600
# open <project> in WeChat DevTools and wait for the run to finish, then:
node scripts/devtools_probe.mjs collect --verify-example --label apitest --out <evidence folder> \
  --storage "<DevTools profile>/WeappSimulator/WeappFileSystem/<user>/<app id>/usr"
node scripts/devtools_probe.mjs remove --project <project>
```

Use a distinct label and an empty evidence folder per launch. Wait for the finished marker. Keep the first run and the restart separate. Leave existing or edited scripts intact.

Confirm engine_running, a visible frame, GO and GUI delivery, and increasing KV and SAVE counters. Record account status separately. Run the ZIP checks in the same [example](../example/api/README.md). Keep incomplete captures as failures.

- A project path the tool has not seen opens in tourist mode, where
  subpackages do not load. Use a real App ID and a path the tool knows.
- Export into a project that is closed in the tool, or compile again
  afterwards. A project that is open while its files change can start on a mix
  of old and new files; the loader then stops with an archive size mismatch.
- The simulator runs at about one frame per second while the tool's window is
  in the background. Give a run more time, or keep the window in front.
- The probe is silent by default. `--audible` lets the sound through.
- `bob.jar` needs the JDK named in the Defold manual: OpenJDK 25 for 1.14.
- Declaring a package alone does not test activation. Verify entry and release in the content sample.

### Running in Douyin DevTools

The same app, exported with `--platform douyin` and the same options, with the
probe injected the same way. Import the folder in Douyin DevTools as a mini
game. Collect the same startup and delivery observations as on WeChat. Keep a screenshot and a redacted log.

Douyin DevTools ships a command-line tool, `douyinide`, that does this without
the window:

```bash
douyinide open-project-window --path <project> --type microgame
douyinide get-project-windows-info                         # the window id
douyinide miniapp-get-console-messages --window-id <id>
douyinide miniapp-image-screenshot --window-id <id> --file-name <png>
douyinide miniapp-tap --window-id <id> --x <x> --y <y>     # a tap reaches a button
douyinide miniapp-swipe --window-id <id> --start-x <x> --start-y <y> --move <x>,<y> --end-x <x> --end-y <y>
```

Things to know:

- The tool rewrites `project.config.json` when it opens the project. Later
  exports into the folder keep that file; see the usage guide.
- After an export into an open project, clear the compile cache
  (`douyinide debug-clear-cache --type compile-cache`) and compile again
  (`douyinide simulator-compile`).
- The console lists a repeated message once. A test that is run a second time
  with the same result adds no line; look at the screen instead.
- `miniapp-tap` presses and releases within one frame. That is the case the
  adapter holds the release for, so send at least one such tap per release.

### Running through ttmg dev

TikTok has no simulator: `ttmg dev` compiles the export, serves a page with a
QR code, and the game runs in the TikTok app on the phone that scans it. One
run is therefore the developer-tool level and a device at once.

```bash
node bin/defold-minigame.mjs build --project . --bob <bob.jar> --java <java> \
  --platform tiktok --appid <client key> --assets example/api/assets \
  --subpackage extras=example/api/extras --output <project>
cd <project> && ttmg dev --client-key <client key>
```

Run the app on iOS and Android. Capture both screens, host versions and device details. Check host audio after tapping, small storage saves, sharing capabilities and restoration. Keep the engine mixer off by default.

### Running on WeChat and Douyin phones

Preview a clean uninstrumented export on both systems. Compare delivery, saves, input and audio against [the acceptance checklist](ACCEPTANCE_zh.md). Record each result separately.

## 3. Certify a new Defold version

1. Run `scripts/verify_engine.mjs --version <new>`. If it reports a contract
   mismatch, Defold changed its HTML5 loader: read the diff of `dmloader.js`
   between the two tags before touching anything.
2. Copy the new `dmloader.js` template to `test/fixtures/defold-<version>/`
   and add the release to `DEFOLD_RELEASES` in `test/helpers/bundle_fixture.mjs`.
   Enable its contract explicitly and add host cases before changing the active version.
3. Add the entry the script printed to `support-matrix.json`.

## 4. Tag and publish

After CI and the relevant device checks pass on the same commit, run the
read-only preflight from a clean checkout. It checks local references, so
refresh them first. Stop if the output names a different commit.

```bash
git fetch origin main --tags
npm run release:check
```

When ready to publish, replace `X.Y.Z` with the approved version. Push just
that annotated tag. Never move an existing tag to retry a release.

```bash
git tag -a vX.Y.Z -m "Release vX.Y.Z"
git push origin refs/tags/vX.Y.Z
```

Pushing a `v*` tag triggers [`.github/workflows/release.yml`](../.github/workflows/release.yml), which:

1. Checks the new tag against the package version and `origin/main` history, then runs `npm ci`, `REQUIRE_LUA=1 ./scripts/test.sh` and `npm run verify:consumer`. Both publication jobs check out the verified commit.
2. Creates the GitHub Release using the built-in `GITHUB_TOKEN` if the release does not already exist. It uses the reviewed notes in `docs/releases/vX.Y.Z.md` when present, otherwise GitHub generates the notes.
3. Publishes `@firefly-games/defold2mini` to npm **only once configured** (skipped cleanly until then).

For a partial failure, first check which destination succeeded. Retry only
failed jobs for that tag. Manual dispatch from `main` accepts an existing
release tag with the verification script in its tree. A successful workflow
with npm disabled does not imply a published npm package.

### Enabling npm publishing (`@firefly-games/defold2mini`)

1. Register an account on [npmjs.com](https://www.npmjs.com/) and create the `firefly-games` organization (or scope matching `@firefly-games/defold2mini`).
2. Either configure **Trusted Publishing** (OIDC) on npmjs.com pointing at `firefly-games/defold2mini` / workflow `release.yml` and set repository variable `ENABLE_NPM_PUBLISH=true`, **or** add an automation token as repository secret `NPM_TOKEN`.
3. Once published, users can run `npx --yes @firefly-games/defold2mini@<version> export ...` (the CLI binary name remains `defold-minigame`).

Tag the commit CI passed on. GitHub builds the source archive of a tag by
itself, and that archive is what a Defold project depends on, so there is no
package to build. The release notes say what was verified where and what is
known not to work, as `support-matrix.json` records it.

Pushing to `main` deploys the website through `.github/workflows/deploy-pages.yml`
once GitHub Pages is enabled for the repository (Settings > Pages > Source:
GitHub Actions). Until then a push only builds and checks the site; running the
workflow by hand publishes regardless. The workflow runs `npm ci` and `./scripts/test.sh` (which delegates to `scripts/check.mjs`)
first, because the home page says the automated tests pass. After the tag is public, export one game from a fresh
clone of the tag and open it in a developer tool, and build a Defold project
that takes the Lua module from the tag's archive.
