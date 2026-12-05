# How the CCC app ships

One flow, every time.

1. Edit the files in this folder.
2. Bump the version: bash tools/bump-version.sh YYYYMMDD-N (rewrites both ?v= tags in index.html and runs the checks).
3. Check: bash tools/check.sh must pass (JS syntax, version tags agree).
4. Push the changed files to jdmagraner/ccc-app on main. Commit message format: what changed (vYYYYMMDD-N).
5. CI: the Validate app workflow runs the same checks on the commit. A red X means do not announce the release.
6. Verify live: bash tools/verify-live.sh YYYYMMDD-N polls the real site until it serves the new version. Only after it prints LIVE do we tell David to pull down to refresh.
