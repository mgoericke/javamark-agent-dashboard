# Releasing

Bump the version in a pull request (`npm version <x.y.z> --no-git-tag-version`) and merge
it. The *Release* workflow then creates the tag and GitHub release and publishes the same
code to npm. A merge without a version bump releases nothing.

npm publishing uses [trusted publishing](https://docs.npmjs.com/trusted-publishers): npm
accepts the package because it comes from this repository's `release.yml`. There is no npm
token in the repository.

## One-time setup

npm only accepts a trusted publisher for a package that already exists, so the first
version is published by hand. Until then the workflow skips npm and says so.

1. Create an account on [npmjs.com](https://www.npmjs.com/signup) and turn on two-factor
   authentication.
2. Publish the first version from its tag:

   ```bash
   git fetch --tags && git switch --detach v0.13.1
   npm login
   npm publish --dry-run   # lists the files, publishes nothing
   npm publish --access public
   git switch main
   ```

3. **Shortly before merging the next version bump**, open the package on npmjs.com →
   *Settings* → *Trusted Publisher* → *GitHub Actions*: user `mgoericke`, repository
   `javamark-agent-dashboard`, workflow `release.yml`, no environment, and allow
   `npm publish`. npm drops this setting if no release goes through within 2 days.
4. After that release, choose *Require two-factor authentication and disallow tokens*
   under *Publishing access*.

## If the npm step fails

The tag and GitHub release are already there. Fix the cause (usually the trusted publisher
settings), then start *Release* by hand (*Actions* → *Release* → *Run workflow*). It
publishes the tagged code of the current version, or does nothing if npm already has it.

A published version can't be replaced. To fix one, release the next patch version.

## Check the package locally

`node scripts/check-package.mjs` packs the dashboard, installs it into an empty temporary
folder and starts it. The *Check* workflow runs it on every pull request.
