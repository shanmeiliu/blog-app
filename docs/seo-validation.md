# Static article URL validation

Verified locally on December 23, 2026 UTC, on Apple M3/macOS with Node 24.14.1.
Implementation is local and unpublished; no GitHub Pages settings, workflow,
account settings or Search Console registration were changed.

## Output

- Thirty article HTML files, with stable `posts/postN.html` permalinks.
- Homepage article links/content present without JavaScript.
- Article content, unique title/description, canonical, Open Graph/Twitter
  metadata and BlogPosting JSON-LD present in the initial response.
- Thirty-one sitemap URLs: homepage plus all manifest articles.
- Existing Markdown, manifests, images, thumbnails and benchmark data preserved.
  Marked's browser bundle and MIT license are served locally.

The public base was verified read-only through GitHub's repository/Pages API:
`https://shanmeiliu.github.io/blog-app/`, served from `main`, repository root.
Local preview uses those public canonicals intentionally. Stable numeric post
paths avoid breaking published URLs when titles change. The old fragment route
redirect is browser-side `location.replace`, not an HTTP 301.

## Checks

- `npm test`: six tests passed, covering rendered HTML, escaping, metadata,
  relative links, duplicate/path/config rejection, idempotent builds, code/tables,
  diagram markup, heading IDs and hierarchy under a single article title.
- `npm run build`: generated 30 articles and 31 sitemap entries.
- TypeScript type check passed; normalized JavaScript emitted from `index.ts`
  matched the shipped `index.js` after removing comments/formatting differences.
- Opt-in Playwright Chromium suite passed in a disposable context. It served a
  local `/blog-app/` mount to exercise project-subpath hosting, checked all 30
  articles with JavaScript disabled, then tested live search, normal and modified
  link clicks, old fragment links, tag filtering, reload, browser Back/Forward,
  existing image paths and the Browser Bridge benchmark JSON link.
- A screenshot of the Browser Bridge article was visually inspected.
- Three locked dependency versions passed the fourteen-day release-age check;
  `npm audit` reported zero known vulnerabilities. See `dependency-review.json`.
  Install scripts were disabled; the existing Chromium installation was reused.

The first fixture checks caught non-normalized relative URLs; these were
normalized before final validation. Source review also caught a TypeScript/JS
event-handler mismatch, corrected before the final browser check. A missing
package-license filename was corrected before copying results to the repository.
One Chromium launch was blocked by the local sandbox; the final disposable test
passed with execution approval outside that sandbox.

## Limits

Mermaid/Panzoom CDN responses are stubbed in the navigation test; it verifies
diagram markup survives, not third-party diagram rendering. Existing production
CDN scripts are retained. The build accepts trusted repository-authored Markdown
and is not a sanitizer for public submissions.

The introductory post still references a missing sample `img1.png`, which
predates this work. No placeholder image was invented. Missing thumbnail images
use the existing fallback. Removal of a post requires deliberate cleanup of its
old generated HTML page.

No deployment, search indexing, rich-result eligibility or ranking improvement
was verified. Publish source and generated files together only after approval,
then inspect the live canonical/article responses and submit the sitemap if
desired. No project-level robots.txt is added because robots rules apply at the
host origin root, not the GitHub Pages project subpath.
