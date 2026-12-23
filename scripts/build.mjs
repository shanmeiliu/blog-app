import { Marked } from "marked";
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const escapeHtml = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;",
      })[c],
  );

export function postPath(filename) {
  if (!/^post[1-9]\d*\.md$/.test(filename))
    throw new Error(`Invalid post filename: ${filename}`);
  return `posts/${filename.replace(/\.md$/, ".html")}`;
}

function date(value) {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime()))
    throw new Error("Invalid publication date");
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function relativeLink(href) {
  if (/^(?:#|\/|https?:|mailto:|tel:)/i.test(href)) return href;
  if (/^[a-z][\w+.-]*:/i.test(href)) return "#";
  const post = /^(?:\.\/)?(?:blogposts\/)?(post[1-9]\d*)\.md([?#].*)?$/.exec(
    href,
  );
  if (post) return `${post[1]}.html${post[2] || ""}`;
  return `../${href.replace(/^\.\//, "")}`;
}

export function renderMarkdown(markdown, title) {
  const lines = markdown.split("\n");
  const first = lines.findIndex((line) => line.trim());
  if (
    first >= 0 &&
    lines[first].replace(/^#\s+/, "").trim().toLowerCase() ===
      title.trim().toLowerCase()
  )
    lines.splice(first, 1);
  const headings = new Map();
  let headingOffset = 0;
  const renderer = {
    code({ text, lang }) {
      // Keep copied code whitespace intact without whitespace-only HTML lines.
      const code = escapeHtml(text).replace(/^[ \t]+$/gm, (line) =>
        line.replaceAll(" ", "&#32;").replaceAll("\t", "&#9;"),
      );
      if (lang?.trim().toLowerCase() === "mermaid")
        return `<pre class="mermaid">${code}</pre>\n`;
      return `<div class="code-block-wrapper"><button class="copy-code-btn" type="button">Copy</button><pre><code${lang ? ` class="language-${escapeHtml(lang.split(/\s/)[0])}"` : ""}>${code}</code></pre></div>\n`;
    },
    heading({ tokens, depth }) {
      depth = Math.min(6, depth + headingOffset);
      const html = this.parser.parseInline(tokens);
      const stem =
        html
          .replace(/<[^>]*>/g, "")
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\s-]/gu, "")
          .trim()
          .replace(/\s+/g, "-") || "section";
      const count = headings.get(stem) || 0;
      headings.set(stem, count + 1);
      return `<h${depth} id="${escapeHtml(stem + (count ? `-${count}` : ""))}">${html}</h${depth}>\n`;
    },
  };
  const parser = new Marked({
    gfm: true,
    breaks: true,
    renderer,
    walkTokens(token) {
      if (token.type === "link") token.href = relativeLink(token.href);
      if (token.type === "image" && !/^(?:https?:|\/)/i.test(token.href)) {
        const image = token.href.replace(/^(?:\.\.?\/)+/, "");
        token.href = image.startsWith("images/")
          ? `../${image}`
          : `../images/${image}`;
      }
    },
  });
  // Repository-authored Markdown is trusted content, matching the existing blog.
  // Marked is a renderer, not a sanitizer for third-party submissions.
  const body = lines.join("\n");
  parser.walkTokens(parser.lexer(body), (token) => {
    if (token.type === "heading" && token.depth === 1) headingOffset = 1;
  });
  return parser.parse(body);
}

function metadata({ title, description, url, image, siteName, post }) {
  const fields = {
    "og:type": post ? "article" : "website",
    "og:title": title,
    "og:description": description,
    "og:url": url,
    "og:site_name": siteName,
    "og:image": image,
    ...(post
      ? {
          "article:published_time": new Date(post.date).toISOString(),
          "article:modified_time": new Date(post.modifiedDate).toISOString(),
        }
      : {}),
  };
  const structured = post
    ? {
        "@context": "https://schema.org",
        "@type": "BlogPosting",
        headline: post.title,
        description,
        url,
        mainEntityOfPage: url,
        author: { "@type": "Person", name: post.author },
        datePublished: new Date(post.date).toISOString(),
        dateModified: new Date(post.modifiedDate).toISOString(),
        image,
      }
    : null;
  return `<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<!-- BEGIN GENERATED SEO -->
<link rel="canonical" href="${escapeHtml(url)}">
${Object.entries(fields)
  .map(
    ([key, value]) => `<meta property="${key}" content="${escapeHtml(value)}">`,
  )
  .join("\n")}
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeHtml(title)}">
<meta name="twitter:description" content="${escapeHtml(description)}">
<meta name="twitter:image" content="${escapeHtml(image)}">
${structured ? `<script type="application/ld+json">${JSON.stringify(structured).replace(/</g, "\\u003c")}</script>` : ""}
<!-- END GENERATED SEO -->`;
}

export async function build(root) {
  const site = JSON.parse(
    await readFile(join(root, "site.config.json"), "utf8"),
  );
  if (typeof site.name !== "string" || !site.name.trim())
    throw new Error("Site name is required");
  const base = new URL(site.url);
  if (
    base.protocol !== "https:" ||
    base.search ||
    base.hash ||
    base.username ||
    base.password ||
    !base.pathname.endsWith("/")
  )
    throw new Error(
      "Site URL must be an HTTPS directory URL without query, fragment or credentials",
    );
  const source = await readFile(join(root, "manifest.js"), "utf8");
  const { posts } = await import(
    `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
  );
  const names = new Set();
  const template = await readFile(join(root, "index.html"), "utf8");
  const thumbs = new Set(await readdir(join(root, "thumbs")));
  const nav = template.match(/<nav class="site-nav"[\s\S]*?<\/nav>/)?.[0];
  if (!nav || !/<main id="content">[\s\S]*?<\/main>/.test(template))
    throw new Error("Missing blog template navigation or content");
  const assets = [
    ...template.matchAll(/<script src="([^"]+)"[^>]*><\/script>/g),
  ]
    .map((m) => m[1])
    .filter((src) => !src.includes("marked"));
  const output = new Map();
  const prepared = [];
  for (const post of posts) {
    const path = postPath(post.filename);
    if (names.has(path)) throw new Error(`Duplicate permalink: ${path}`);
    names.add(path);
    for (const key of ["title", "author", "excerpt"])
      if (typeof post[key] !== "string" || !post[key].trim())
        throw new Error(`Missing ${key}: ${post.filename}`);
    date(post.date);
    date(post.modifiedDate);
    if (new Date(post.modifiedDate) < new Date(post.date))
      throw new Error(`Modification precedes publication: ${path}`);
    const thumb = post.filename.replace(/\.md$/, ".png");
    const imagePath = `thumbs/${thumbs.has(thumb) ? thumb : "fallback.png"}`;
    const url = new URL(path, base).href;
    const markdown = await readFile(
      join(root, "blogposts", post.filename),
      "utf8",
    );
    prepared.push({ ...post, path, imagePath });
    output.set(
      path,
      `<!doctype html>
<!-- Generated by scripts/build.mjs; edit Markdown/metadata, then rebuild. -->
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
${metadata({ title: post.title, description: post.excerpt, url, image: new URL(imagePath, base).href, siteName: site.name, post })}
<link rel="stylesheet" href="../index.css?v=reading-settings-11"></head>
<body data-post="${escapeHtml(post.filename)}"><div id="app"><header id="header">${nav.replace('href="./"', 'href="../"')}</header>
<main id="content"><a class="back-btn" href="../">← Back to Home</a>
<article class="post-view"><h1>${escapeHtml(post.title)}</h1><div class="post-meta">${escapeHtml(post.author)} • <time datetime="${date(post.date)}">${date(post.date)}</time> • ${escapeHtml(post.readingTime)}</div>
${renderMarkdown(markdown, post.title)}</article></main></div>
${assets.map((src) => `<script src="${escapeHtml(src)}"></script>`).join("\n")}
<script type="module" src="../index.js?v=reading-settings-6"></script></body></html>\n`,
    );
  }
  prepared.sort((a, b) => new Date(b.date) - new Date(a.date));
  const cards = prepared
    .map(
      (post) =>
        `<article class="post-card" id="${escapeHtml(post.filename)}"><a href="./${post.path}" tabindex="-1" aria-hidden="true"><img src="./${post.imagePath}" alt="" loading="lazy"></a><div><h3><a href="./${post.path}">${escapeHtml(post.title)}</a></h3><div class="post-meta">${escapeHtml(post.author)} • ${date(post.date)} • ${escapeHtml(post.readingTime)}</div><p class="post-excerpt">${escapeHtml(post.excerpt)}</p><div class="tags">${post.tags.map((tag) => `<a class="tag" href="#tag=${encodeURIComponent(tag)}" data-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</a>`).join("")}</div></div></article>`,
    )
    .join("\n");
  let home = template
    .replace(
      /<!-- BEGIN GENERATED SEO -->[\s\S]*?<!-- END GENERATED SEO -->\s*/g,
      "",
    )
    .replace(/<title>[\s\S]*?<\/title>\s*/g, "")
    .replace(/<meta name="description"[^>]*>\s*/g, "");
  home = home
    .replace(
      "</head>",
      `${metadata({ title: site.name, description: "Notes on AI systems, local inference, RAG, and the engineering behind them.", url: base.href, image: new URL("thumbs/fallback.png", base).href, siteName: site.name })}\n</head>`,
    )
    .replace(
      /<main id="content">[\s\S]*?<\/main>/,
      `<main id="content"><div class="result-count">${posts.length} posts found</div><div class="post-list">${cards}</div></main>`,
    )
    .replace(
      "https://cdn.jsdelivr.net/npm/marked/marked.min.js",
      "./assets/marked.js",
    );
  output.set("index.html", home);
  const urls = [
    { url: base.href },
    ...prepared.map((p) => ({
      url: new URL(p.path, base).href,
      modified: date(p.modifiedDate),
    })),
  ];
  output.set(
    "sitemap.xml",
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(({ url, modified }) => `<url><loc>${escapeHtml(url)}</loc>${modified ? `<lastmod>${modified}</lastmod>` : ""}</url>`).join("\n")}\n</urlset>\n`,
  );
  const markedPath = fileURLToPath(
    new URL("marked.umd.js", import.meta.resolve("marked")),
  );
  output.set("assets/marked.js", await readFile(markedPath, "utf8"));
  output.set(
    "assets/marked.LICENSE.md",
    await readFile(resolve(dirname(markedPath), "../LICENSE"), "utf8"),
  );
  // All inputs are validated/rendered before any existing output is replaced.
  for (const [path, contents] of output) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), contents);
  }
  return { articles: posts.length, sitemapUrls: urls.length };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  console.log(
    JSON.stringify(
      await build(resolve(dirname(fileURLToPath(import.meta.url)), "..")),
    ),
  );
}
