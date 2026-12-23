import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { build, postPath, renderMarkdown } from "../scripts/build.mjs";

const post = {
  title: "A <title> & more",
  author: "Writer",
  excerpt: 'A useful "description" & example.',
  filename: "post1.md",
  tags: ["rust"],
  date: "2026-12-01T12:00:00Z",
  modifiedDate: "2026-12-02T12:00:00Z",
  readingTime: "1 min read",
};
async function fixture(t) {
  const root = await mkdtemp("/tmp/blog-build-");
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "thumbs"));
  await mkdir(join(root, "blogposts"));
  await writeFile(join(root, "thumbs/fallback.png"), "fixture");
  await writeFile(
    join(root, "site.config.json"),
    JSON.stringify({ url: "https://example.com/subpath/", name: "Notes" }),
  );
  await writeFile(
    join(root, "manifest.js"),
    `export const posts = ${JSON.stringify([post])};`,
  );
  await writeFile(
    join(root, "blogposts/post1.md"),
    `# ${post.title}\n\nAn article body with **content**.\n\n[Data](./data/probe.json)`,
  );
  await writeFile(
    join(root, "index.html"),
    '<html><head><title>Old title</title><meta name="description" content="Old"></head><body><nav class="site-nav"><a href="./">Home</a></nav><main id="content"></main><script src="https://cdn.jsdelivr.net/npm/marked/marked.min.js"></script></body></html>',
  );
  return root;
}

test("static pages contain article HTML, escaped metadata and subpath-aware canonical links", async (t) => {
  const root = await fixture(t);
  assert.deepEqual(await build(root), { articles: 1, sitemapUrls: 2 });
  const html = await readFile(join(root, "posts/post1.html"), "utf8");
  assert.match(html, /An article body with <strong>content<\/strong>/);
  assert.match(html, /<title>A &lt;title&gt; &amp; more<\/title>/);
  assert.equal((html.match(/<h1>/g) || []).length, 1);
  assert.match(
    html,
    /rel="canonical" href="https:\/\/example.com\/subpath\/posts\/post1.html"/,
  );
  assert.match(html, /href="\.\.\/data\/probe.json"/);
  assert.match(html, /src="\.\.\/index\.js\?v=reading-settings-7"/);
  assert.match(html, /name="twitter:card"/);
  const json = JSON.parse(
    html.match(/type="application\/ld\+json">([^]*?)<\/script>/)[1],
  );
  assert.equal(json.headline, post.title);
  assert.equal(json.image, "https://example.com/subpath/thumbs/fallback.png");
  assert.equal(json.mainEntityOfPage, json.url);
  const home = await readFile(join(root, "index.html"), "utf8");
  assert.match(home, /<h3><a href="\.\/posts\/post1.html">/);
  assert.match(home, /src="\.\/assets\/marked.js"/);
  const sitemap = await readFile(join(root, "sitemap.xml"), "utf8");
  assert.equal((sitemap.match(/<loc>/g) || []).length, 2);
  assert.match(sitemap, /<lastmod>2026-12-02<\/lastmod>/);
  assert.ok(!sitemap.includes("#post="));
});

test("rebuilding does not duplicate SEO tags or change stable URLs", async (t) => {
  const root = await fixture(t);
  await build(root);
  const first = await readFile(join(root, "index.html"), "utf8");
  await build(root);
  assert.equal(await readFile(join(root, "index.html"), "utf8"), first);
});

test("duplicate posts and invalid configuration fail before touching output", async (t) => {
  const root = await fixture(t);
  const original = await readFile(join(root, "index.html"), "utf8");
  await writeFile(
    join(root, "manifest.js"),
    `export const posts = ${JSON.stringify([post, post])};`,
  );
  await assert.rejects(build(root), /Duplicate permalink/);
  assert.equal(await readFile(join(root, "index.html"), "utf8"), original);
  await writeFile(
    join(root, "site.config.json"),
    JSON.stringify({ url: "https://example.com/subpath", name: "Notes" }),
  );
  await assert.rejects(build(root), /HTTPS directory URL/);
});

test("only stable post filenames can become output paths", () => {
  assert.equal(postPath("post30.md"), "posts/post30.html");
  for (const filename of [
    "../escape.md",
    "post1/../../index.md",
    "index.html",
    "post0.md",
  ])
    assert.throws(() => postPath(filename), /Invalid post filename/);
});

test("article collections retain heading hierarchy beneath the page title", () => {
  const html = renderMarkdown(
    "# Collection\n\n# Part one\n\n## Detail\n\n# Part two",
    "Collection",
  );
  assert.ok(!html.includes("<h1"));
  assert.match(html, /<h2 id="part-one">/);
  assert.match(html, /<h3 id="detail">/);
  assert.match(html, /<h2 id="part-two">/);
});

test("Markdown retains code, tables, anchors, diagrams and relative assets", () => {
  const html = renderMarkdown(
    '# Title\n\n## Heading\n\n[Jump](#heading) [Post](post2.md#part) [Data](./data/probe.json)\n\n![Image](../images/diagram.png)\n\n```mermaid\na --> b\n```\n\n```js\nconsole.log("<safe>")\n```\n\n| A | B |\n| --- | --- |\n| 1 | 2 |',
    "Title",
  );
  assert.match(html, /id="heading"/);
  assert.match(html, /href="#heading"/);
  assert.match(html, /href="post2.html#part"/);
  assert.match(html, /href="\.\.\/data\/probe.json"/);
  assert.match(html, /<pre class="mermaid">a --&gt; b/);
  assert.match(html, /&lt;safe&gt;/);
  assert.match(html, /<table>/);
});
