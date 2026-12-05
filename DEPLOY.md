# How the CCC app ships

One flow, every time. No hand-waving about whether a version is live.

1. **Edit** the files in this folder.
2. **Bump the version**: `bash tools/bump-version.sh YYYYMMDD-N`
   (rewrites both `?v=` tags in index.html and runs the checks).
3. **Check**: `bash tools/check.sh` must pass (JS syntax, version tags agree),
   and `node tests/run-tests.mjs` must pass (one regression test per bug
   that already bit us; CI runs both on every commit). Live data checks
   are separate and read-only: `node tests/smoke.mjs`.
4. **Push** the changed files to `jdmagraner/ccc-app` on `main`
   (GitHub connector `push-files`, or the GitHub web upload as fallback).
   Commit message format: `<what changed> (vYYYYMMDD-N)`.
5. **CI**: the `Validate app` workflow runs the same checks on the commit.
   A red X means do not announce the release; fix and push again.
6. **Verify live**: `bash tools/verify-live.sh YYYYMMDD-N` polls the real
   site until it serves the new version and prints the confirmed time.
   Only after this prints LIVE do we tell David to pull down to refresh.

Versions live in exactly one place per release: the two `?v=` tags in
index.html, always identical. If they disagree, the preflight fails on
purpose.
