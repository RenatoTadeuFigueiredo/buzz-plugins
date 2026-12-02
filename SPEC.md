# Open Buzz plugin index: phase 1 spec

The index lists Buzz plugins that anyone can fetch from a public Git repository. A plugin's source stays in its author's repository. The index is a static `index.json` that GitHub Actions builds from `sources.txt`; nothing about who installs a plugin is collected.

Toolchain: Node 24 and pnpm. The indexer runs as plain TypeScript with `node --experimental-strip-types` and are tested with `node --test`. Keep dependencies to a minimum; `yaml` is fine.

## Layout

```
SPEC.md
sources.txt           listed sources, one per line: <repository> <ref> [path]
denylist.txt          listing keys never shown, one per line
cleared.txt           <key> <commit> pairs a maintainer has cleared
verified.txt          <key> <commit> pairs a maintainer has reviewed
fixtures/index.json   a sample index.json
indexer/              crawl, publicity check, audit, listing metadata, build index.json, source checks
.github/              publish and check workflows, and the list-a-plugin issue form
template/             a minimal plugin for authors to copy
```

## Listing key

`<host>/<owner>/<repo>` plus `/<path>` when the plugin isn't at the repository root, for example `github.com/block/buzz-app/examples/plugins/counter`. In v1 the host is always `github.com`. The key is the listing's identity and its page route. `slug` is a URL-safe form of the key: lowercase, `/` becomes `--`, every other character outside `[a-z0-9-]` becomes `-`, and it's capped at 120 characters.

## Publicly available

A source counts as publicly available only when all of these succeed **without credentials**: no token, no cookies, no `gh` auth, `GIT_TERMINAL_PROMPT=0`, an empty `credential.helper`, and `GIT_CONFIG_GLOBAL=/dev/null`.
1. `GET https://api.github.com/repos/<owner>/<repo>` with no Authorization header returns 200 and `"private": false`. If it's rate-limited, retry later and never fall back to an authenticated request.
2. `git ls-remote https://github.com/<owner>/<repo>.git <ref>` resolves the ref to a 40-hex commit.
3. `https://raw.githubusercontent.com/<owner>/<repo>/<commit>/<path>/manifest.json` and `.../plugin.js` both return 200. The manifest has to parse, and its `id` must match `^[a-z][a-z0-9.-]{0,79}$`.

If any step fails, the source isn't listed and the reason is recorded in the crawl report, which is never published.

## Sources

`sources.txt` is the whole list. Adding a plugin means adding one line to it, by pull request, or by opening the **List a plugin** issue form for a maintainer to add. Keys in `denylist.txt` are skipped by the crawl and rejected by the source check (keys compare case-insensitively).

### Source check

`indexer/check-sources.ts` compares a proposed `sources.txt` (or the **Source line** field of a list-plugin issue) with the one on `main` and checks only the lines that are new or changed. Each must parse, must not repeat a key that stays listed, must not be denylisted, and must pass the same credential-free publicity check, manifest check and `buzz-listing.yaml` validation as the crawl. It writes a Markdown table with one row per line and exits non-zero if any line fails.

The **Check sources** workflow runs it on pull requests that touch `sources.txt` and on issues labelled `list-plugin`, and comments with the table. It uses `pull_request_target` so it can comment on pull requests from forks, and it only ever runs the code on the default branch: the pull request's `sources.txt` and the issue body are read as data.

### Local check

`indexer/check-plugin.ts <folder>` checks a plugin folder on disk before it is pushed, with no network access. It applies the crawl's manifest, `plugin.js` size and `buzz-listing.yaml` rules and the audit's tier and flags, and it also requires `"apiVersion": 1`. It fails when a built file differs from the last commit or is gitignored, or when the branch has commits its upstream lacks. Each finding is `ok`, `note`, `review` (listed, but a maintainer has to clear it) or `fail`; it exits non-zero only on `fail`. It cannot tell whether the repository is public, which the source check does.

## Author metadata (optional)

An author can add `buzz-listing.yaml` next to `manifest.json`. Unknown fields are errors.

```yaml
tagline: One line on what it does        # 1-100 chars
description: |                           # Markdown, at most 4000 chars
  ...
category: productivity                   # communication | agents | agent-tools | developer-tools-and-integrations | people-and-communities | productivity
tags: [notes]                            # up to 8, 1-32 chars each
demo:
  video: demo/demo.mp4                   # repo-relative path at the same commit, or an https URL
  poster: demo/poster.png
  screenshots:
    - { src: demo/1.png, caption: The notes page }
setup:                                   # up to 5
  - { title: ..., detail: ..., command: ... }
links: { docs: https://..., support: https://... }
```

Fallbacks: the tagline is the manifest `description`, cut to 100 characters. The category is `manifest.discovery.category`, or `productivity` if it's missing. Tags come from `manifest.discovery.tags`. The description is the first 4000 characters of the README at the plugin's path. A plugin in a subfolder never borrows the repository's root README, which usually describes something else. Repo-relative media becomes `https://raw.githubusercontent.com/<owner>/<repo>/<commit>/<path>/<file>`.

## Audit

Each crawled commit gets an audit:
- `tier`:
  - `high` if the manifest's `host` declares any `processes`, `commands`, `files`, `mcp` or `agentHooks`;
  - otherwise `medium` if it declares any `networkOrigins`;
  - otherwise `low`.
- `flags`, a list of `{code, detail}` from a static scan of `plugin.js`:
  - `dynamic-code`: `eval(`, `new Function(`, or a string passed to `setTimeout`/`setInterval`;
  - `obfuscated`: a line over 5000 characters with more than 30% `\x`/`\u` escapes, or a base64 blob over 20 KB;
  - `undeclared-origin`: an `https://` URL literal whose origin isn't in `networkOrigins`. Ignore schema and namespace URLs such as `http://www.w3.org/`;
  - `size`: `plugin.js` over 3 MiB.
- `accessChanged`: true when the declared access differs from the previous index's pin for the same key.

A listing whose tier is `high`, or that has any flag, gets `audit.cleared: false` unless its key appears in `cleared.txt` with that commit (a maintainer clearing it). `verified.txt` doesn't clear a listing. Uncleared listings stay in the index; the marketplace says nobody has cleared that version.

## Verified

`verified.txt` holds `<key> <commit>` pairs, in the same form as `cleared.txt`. A listing gets `verified: true` only when the commit the crawl resolved is paired with its key there (keys and commits compare case-insensitively). A source that moves to a new commit is `verified: false` again until that commit is added. Lines for other commits are ignored and stay as history.

A verified listing carries only what its commit pins: `demo` media whose URL is on `raw.githubusercontent.com` at that commit, and `links.repository`. Other media and `links.docs`/`links.support` are dropped from the entry, since they can change after the review. Its `audit` is the same as it would be unverified.

`verified` is about a review and `official` is about the owner; neither implies the other. [`VERIFICATION.md`](./VERIFICATION.md) is the review process.

## index.json (schemaVersion 1)

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-11-05T23:00:00Z",
  "mediaPolicy": "raw.githubusercontent.com at the pinned commit, or https URLs the author lists",
  "plugins": [
    {
      "key": "github.com/nickhenggeler/buzz-projects-plugin",
      "slug": "github-com--nickhenggeler--buzz-projects-plugin",
      "id": "<manifest id>",
      "name": "<manifest name>",
      "tagline": "...",
      "description": "...markdown...",
      "category": "productivity",
      "tags": ["projects"],
      "author": { "github": "nickhenggeler" },
      "official": false,
      "verified": false,
      "source": { "repository": "https://github.com/nickhenggeler/buzz-projects-plugin", "ref": "main", "commit": "<40-hex>", "path": "" },
      "host": { "networkOrigins": [], "processes": [], "commands": [], "files": false, "mcp": false, "agentHooks": false },
      "audit": { "tier": "low", "flags": [], "accessChanged": false, "cleared": true, "checkedAt": "..." },
      "demo": { "video": { "url": "...", "type": "video/mp4" }, "poster": { "url": "...", "type": "image/png" }, "screenshots": [] },
      "setup": [],
      "links": { "repository": "https://github.com/nickhenggeler/buzz-projects-plugin" },
      "stars": 0,
      "updatedAt": "<commit date>"
    }
  ]
}
```

`official` is true when the owner is `block`. `verified` was added without a schema version change, so readers treat a listing without it as unverified. `host` is copied from the manifest's `host` and normalized: process and command entries become display strings such as `my-cli sync`. `source.path` is `""` for the repository root and never starts or ends with `/`.

Plugins are sorted by key. Consumers sort and filter for themselves.

## Publishing

The **Publish index** workflow runs every three hours, on pushes to `main` that change `sources.txt`, `denylist.txt`, `cleared.txt`, `verified.txt` or `indexer/`, and on demand. It:

1. Reads the current `index.json` from the `index` branch as the previous index, so `accessChanged` compares against what was last published.
2. Runs the crawl and validates the result against the schema. If every source failed because GitHub was rate limiting or unreachable, it stops without publishing, so a GitHub outage never blanks the index.
3. Commits `index.json` and `crawl-report.json` to the `index` branch, an orphan branch that holds nothing else. Runs where only `generatedAt` and `audit.checkedAt` changed commit nothing.

The published index is `https://raw.githubusercontent.com/<owner>/<repo>/index/index.json`. The workflow uses only the job's `GITHUB_TOKEN`, to push the `index` branch; the crawl itself never sends credentials.
