// Opt-in Chromium navigation test. Uses a disposable profile and local HTTP.
// CDN diagram libraries are stubbed: this tests routing/SEO, not Mermaid itself.
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { posts } from "../manifest.js";
import { build } from "../scripts/build.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
await build(root);
const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://localhost");
    if (!url.pathname.startsWith("/blog-app/")) {
      response.writeHead(404).end();
      return;
    }
    const path = resolve(
      root,
      decodeURIComponent(url.pathname.slice("/blog-app/".length)) ||
        "index.html",
    );
    if (!path.startsWith(root + sep)) {
      response.writeHead(403).end();
      return;
    }
    const type =
      {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".png": "image/png",
        ".json": "application/json",
        ".xml": "application/xml",
      }[extname(path)] || "application/octet-stream";
    const data = await readFile(path);
    response.writeHead(200, { "Content-Type": type }).end(data);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const base = `http://127.0.0.1:${server.address().port}/blog-app/`;
let browser;
try {
  browser = await chromium.launch({ channel: "chromium", headless: true });
  const noJS = await browser.newContext({ javaScriptEnabled: false });
  const crawl = await noJS.newPage();
  await crawl.goto(base);
  assert.equal(await crawl.locator(".post-card h3 a").count(), posts.length);
  for (const post of posts) {
    const path = `posts/${post.filename.replace(/\.md$/, ".html")}`;
    const response = await crawl.goto(base + path);
    assert.equal(response.status(), 200);
    assert.equal(await crawl.title(), post.title);
    assert.equal(
      await crawl.locator(".post-view h1").first().innerText(),
      post.title,
    );
    assert.equal(await crawl.locator(".post-view h1").count(), 1);
    assert.ok(
      (await crawl.locator(".post-view").innerText()).length >
        post.title.length + 20,
    );
    assert.equal(
      await crawl.locator('link[rel="canonical"]').getAttribute("href"),
      `https://shanmeiliu.github.io/blog-app/${path}`,
    );
    assert.equal(
      await crawl.locator('meta[name="description"]').getAttribute("content"),
      post.excerpt,
    );
    assert.equal(
      await crawl.locator('meta[property="og:url"]').getAttribute("content"),
      `https://shanmeiliu.github.io/blog-app/${path}`,
    );
    assert.equal(
      await crawl.locator('meta[property="og:title"]').getAttribute("content"),
      post.title,
    );
    const data = JSON.parse(
      await crawl.locator('script[type="application/ld+json"]').textContent(),
    );
    assert.equal(data.headline, post.title);
  }
  await noJS.close();
  const context = await browser.newContext();
  await context.route("https://**", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: "globalThis.mermaid={initialize(){},async run(){}};",
    }),
  );
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base);
  await page.locator("#search").fill("codex cli");
  await page.waitForFunction(
    () => document.querySelectorAll(".post-card").length === 1,
  );
  const newPage = context.waitForEvent("page");
  await page.locator(".post-card h3 a").click({ modifiers: ["ControlOrMeta"] });
  const linked = await newPage;
  await linked.waitForURL("**/posts/post30.html");
  assert.equal(page.url(), base, "modified link clicks keep the listing open");
  await linked.close();
  await page.locator(".post-card h3 a").click();
  await page.waitForURL("**/posts/post30.html");
  assert.match(await page.title(), /Codex Browser Bridge/);
  assert.match(
    await page
      .locator(
        '.post-view a[href="../data/browser-bridge-runtime-2026-12-20.json"]',
      )
      .innerText(),
    /benchmark/,
  );
  assert.equal(
    (
      await page.request.get(
        base + "data/browser-bridge-runtime-2026-12-20.json",
      )
    ).status(),
    200,
  );
  await page.reload();
  assert.equal(await page.locator(".post-view h1").count(), 1);
  if (process.env.BLOG_PREVIEW_SCREENSHOT)
    await page.screenshot({ path: process.env.BLOG_PREVIEW_SCREENSHOT });
  await page.locator(".back-btn").click();
  await page.waitForURL(base);
  await page.goBack();
  await page.waitForURL("**/posts/post30.html");
  await page.goForward();
  await page.waitForURL(base);
  await page.goto(base + "#post=post30.md");
  await page.waitForURL("**/posts/post30.html");
  await page.locator(".back-btn").click();
  await page.waitForURL(base);
  await page.goto(base + "#tag=rust");
  await page.waitForFunction(() => document.querySelector("#clearTagFilter"));
  assert.ok((await page.locator(".post-card h3 a").count()) > 0);
  await page.goto(base + "posts/post6.html");
  const image = page.locator(".post-view img").first();
  const response = await page.request.get(
    await image.getAttribute("src").then((p) => new URL(p, page.url()).href),
  );
  assert.equal(
    response.status(),
    200,
    "existing article images survive the path change",
  );
  assert.deepEqual(errors, []);

  // A first visit can download the wolf slowly: the scene must wait for it.
  const slowContext = await browser.newContext();
  let releaseWolf;
  let wolfRequested;
  const blockedWolf = new Promise((resolve) => { releaseWolf = resolve; });
  const wolfStarted = new Promise((resolve) => { wolfRequested = resolve; });
  await slowContext.route("**/images/wolf-farewell.png", async (route) => {
    wolfRequested();
    await blockedWolf;
    await route.continue();
  });
  const slowPage = await slowContext.newPage();
  await slowPage.goto(base);
  await slowPage.getByLabel("Options").click();
  await slowPage.getByRole("button", { name: "Kill the cat" }).click();
  await wolfStarted;
  assert.match(await slowPage.getByRole("status").innerText(), /getting the scene ready/i);
  assert.equal(await slowPage.locator(".cat-scene, .cat-crying-head").count(), 0);
  releaseWolf();
  await slowPage.locator(".cat-crying-head").waitFor();
  await slowPage.locator(".cat-scene-farewell").waitFor();
  await slowContext.close();

  // A failed download should preserve the choice without showing a partial scene.
  const failedContext = await browser.newContext();
  await failedContext.route("**/images/wolf-angel.png", (route) => route.abort());
  const failedPage = await failedContext.newPage();
  await failedPage.goto(base);
  await failedPage.evaluate(() => localStorage.setItem("blog-cat-disabled", "true"));
  await failedPage.reload();
  await failedPage.getByLabel("Options").click();
  await failedPage.getByRole("button", { name: "Bring the cat back" }).click();
  await failedPage.getByText("The scene could not load. Your choice is saved.").waitFor();
  assert.equal(await failedPage.locator(".cat-scene").count(), 0);
  assert.equal(await failedPage.evaluate(() => localStorage.getItem("blog-cat-disabled")), "false");
  await failedContext.close();
  console.log(
    JSON.stringify({
      staticArticles: posts.length,
      javascriptDisabled: true,
      search: true,
      legacyHashRedirect: true,
      tagLinks: true,
      reloadAndHistory: true,
      relativeImagesAndData: true,
      sceneWaitsForImages: true,
      sceneLoadFailure: true,
      cdnLibraries: "stubbed; diagram rendering not covered",
    }),
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
