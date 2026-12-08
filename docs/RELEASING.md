# Releasing pi-freehand-ext

Releases run in GitHub Actions (`.github/workflows/release.yml`, the my-ci
ship paths). A release creates the tag and the GitHub release and attaches the
release tarball. Install a release with
`pi install git:github.com/Molin-L/pi-freehand-ext@<tag>`.

Publishing to npm is off by default. To turn it on, do manual steps 5 to 7
below, then set the repository variable `NPM_PUBLISH` to `1`. Releases then
also publish `pi-freehand-ext` to npm with
[trusted publishing](https://docs.npmjs.com/trusted-publishers) (OIDC, no
stored npm token). The npm statements in the flow below apply only then.

## Flow

1. **Feature PR → `pre-release/X.Y.Z`.** Every PR runs `ci.yml` (the `build`
   and `test` checks). `package.json` holds the train version `X.Y.Z`.
2. **Promote PR → `release/X.Y.Z`.** When the promote PR *merges*, the
   `production_release` job tags `X.Y.Z`, stamps the version, packs
   `release/pi-freehand-ext-X.Y.Z.tgz`, creates the GitHub release, uploads
   the tarball, and publishes it to npm under dist-tag **`latest`**. It then
   opens a back-merge PR into `main`.
3. **Dev release: push a tag `X.Y.Z-<suffix>`** (for example `0.1.0-rc.1`).
   The `check` job builds and tests inline, then `development_release`
   packs `pi-freehand-ext-X.Y.Z-<suffix>.tgz`, creates a GitHub prerelease,
   uploads the tarball, and publishes to npm under dist-tag **`next`**.

Rules the scripts enforce:

- The release version's `X.Y.Z` core must equal the `version` in the committed
  `package.json`; `ci/scripts/package.sh` fails on a mismatch. The exact
  version is stamped with `npm version <v> --no-git-tag-version
  --allow-same-version` for the pack only, and `package.json` /
  `package-lock.json` are restored from git afterwards.
- Publishing is idempotent: `ci/scripts/publish.sh` skips the npm publish when
  `npm view pi-freehand-ext@<version> version` already returns the version.
- Local runs never push, tag remotely or publish. To see the npm command
  without running it: `NPM_DRY_RUN=1 RELEASE_VERSION=0.1.0-rc.1
  ci/scripts/publish.sh`.

npm trusted publishing checks `repository.url` in `package.json`
(`git+https://github.com/Molin-L/pi-freehand-ext.git`) against the GitHub
repository the workflow runs in. Keep the two in step; a mismatch makes the
publish fail with E422.

## Manual steps

These are one-time steps for a maintainer. CI never attempts them.

1. **Create the first train.** Create `pre-release/0.1.0` from `main` on the
   remote.
2. **Branch protection.** Protect `main`, `pre-release/*` and `release/*`,
   requiring the `build` and `test` status checks.
3. **Repository settings.** Enable auto-merge, and under Actions → General
   enable "Allow GitHub Actions to create and approve pull requests" (the
   back-merge PR needs it).
4. **Environment.** Create the `development` environment that the
   `development_release` job uses.
5. **First publish, by hand (only for npm).** npm needs the package to exist before a trusted
   publisher can be added. From a clean checkout of the first release tag:

   ```sh
   git checkout 0.1.0          # the first release tag
   npm publish --access public
   ```

6. **Trusted publisher on npmjs.com.** In the `pi-freehand-ext` package
   settings, add a trusted publisher:
   - Publisher: GitHub Actions
   - Repository: this repository
   - Workflow filename: `release.yml`
   - Environment: leave empty, so both `production_release` and
     `development_release` match
7. **Lock down publishing access.** In the package settings, set publishing
   access to "Require two-factor authentication and disallow tokens".
