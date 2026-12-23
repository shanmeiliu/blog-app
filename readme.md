

# Personal Markdown Blog

A lightweight **TypeScript + HTML + CSS personal blog** that uses **Markdown files** for content, supports **search**, **clickable tags**, and **post routing**, without using any front-end framework.

## Static article pages and SEO

The build generates a real HTML page for each manifest entry, such as
`posts/post30.html`. Stable filenames keep URLs unchanged when a title changes.
Article content, the homepage's article links, titles, descriptions, canonical
URLs, Open Graph/Twitter metadata and BlogPosting JSON-LD are present in the
initial HTML. Search and tag filters still run in the browser. Existing
`#post=post30.md` links redirect in the browser with `location.replace` to the
same article; this is a compatibility redirect, not a server-side HTTP 301.

From this repository directory, using Node 24+:

```bash
npm ci --ignore-scripts
npm test
npm run build
python3 -m http.server 8765 --bind 127.0.0.1
```

Open `http://127.0.0.1:8765/` or
`http://127.0.0.1:8765/posts/post30.html`. Local preview intentionally retains
the public canonical URLs. `site.config.json` records the verified public
GitHub Pages base, including `/blog-app/`; update it and rebuild if hosting moves.

The current GitHub Pages configuration serves `main` from the repository root.
When publishing an approved change, include generated `index.html`, `posts/`,
`assets/marked.js`, its license and `sitemap.xml` together with the source/assets they use.
No Actions workflow or hosting setting was changed for this implementation.
Do not edit generated article pages by hand; edit Markdown/manifest data and
rebuild. Remove obsolete generated pages deliberately if a post is removed.

`manifest.ts` and shipped `manifest.js` must stay in sync. The existing parent
project's metadata generator may use an LLM; this static build does not call an
API, regenerate metadata or change article Markdown. Its input is `manifest.js`.
Build before previewing source changes, so the dedicated HTML pages exist.

Pinned development dependencies are Marked 18.4.1 (no transitives) and Playwright
1.65.2 with playwright-core 1.65.2. All three were over 14 days old when checked;
the registry timestamps/integrities are in `dependency-review.json`.
`npm audit` reported no known vulnerabilities at that check; this is not a
guarantee of safety. Install scripts are disabled. No new browser was downloaded.
The site serves Marked locally from the pinned package; existing Mermaid and
Panzoom CDN scripts are unchanged. Markdown is trusted repository-authored
content, not sanitized third-party input.

For the opt-in disposable Chromium navigation check, using an existing compatible
Playwright browser installation:

```bash
PLAYWRIGHT_BROWSERS_PATH=/path/to/playwright-browsers npm run test:browser
```

The browser check serves a local `/blog-app/` subpath and checks all article
pages with JavaScript disabled, legacy routes, search, tags, reload, Back/Forward
and relative image/data paths. CDN diagram libraries are stubbed, so this check
does not establish Mermaid rendering or live deployment/indexing. Existing
Google Search rankings are not measured. Full local results are in
[the validation record](docs/seo-validation.md). See Google's
[JavaScript SEO guidance](https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics)
for why crawlable URLs and initial HTML matter.

The sitemap is generated at `sitemap.xml` with the homepage and article URLs.
Submit the public URL in Search Console after deployment if desired. No
submission or account/configuration changes are made here. Project-level
`robots.txt` is not generated: robots rules belong at the host origin's root,
which this GitHub Pages project does not control.



## 🗂 Project Structure

```

/index.html          → Main HTML page
/index.ts            → TypeScript code for rendering posts, search, and tag filtering
/index.css           → Styles for the blog
/manifest.ts         → Array of blog post metadata
/blogposts/          → Markdown files for posts (e.g., post1.md, post2.md)
/thumbs/             → Thumbnails for posts (matching markdown filenames)
/images/             → Images referenced in markdown posts
.env
```

## ✨ Features

- **Markdown-based posts**: All blog content is written in `.md` files.  
- **Search**: Filter posts by keywords as you type.  
- **Clickable tags**: Filter posts by clicking tags. Handles multi-word tags.  
- **Post routing**: Dedicated HTML pages with compatibility redirects for old hash links.
- **Thumbnails**: Default thumbnail if no image provided.  
- **Pure TypeScript + HTML + CSS**: No framework required.

## 📝 Adding a New Post

1. Add a new Markdown file in `/blogposts/`, e.g., `post3.md`.
2. Add a thumbnail in `/thumbs/` named `post3.png`.
3. Update `manifest.ts`:

```ts
{
  title: "My New Post",
  author: "Your Name",
  date: new Date(2026, 2, 28),
  filename: "post3.md",
  tags: ["tag1", "tag2"],
  searchWords: ["keywords", "for", "search"]
}
```


---

## 🛠️ Manifest Generation (`generateManifest.ts`)

This project includes a script to automatically generate `manifest.ts` from markdown blog posts in the `/posts` directory.

### 🚀 Features

#### 📄 Automatic Manifest Generation

* Scans all `.md` files in `/posts`
* Extracts metadata (title, filename, etc.)
* Generates a complete `manifest.ts` file used by the blog

---

#### 🤖 AI-Powered Metadata (Tags & Search)

* Uses OpenAI API to generate:

  * `tags` (3–6 concise labels)
  * `searchWords` (keywords for search functionality)
* Ensures consistent and relevant metadata across posts

---

#### ⚡ Smart Caching with SHA256

* Computes a SHA256 hash of each post’s content
* Skips AI calls for unchanged posts
* Dramatically improves performance and reduces API cost

---

#### 🔁 Intelligent Retry Logic

* Detects invalid or fallback metadata (e.g. `["uncategorized"]`)
* Re-generates metadata even if the post content hasn’t changed
* Prevents permanent bad data from failed previous runs

---

#### 🗓️ Publish Date & Modified Date Tracking

* `date`: preserved as original publish date
* `modifiedDate`: updated only when post content changes
* Ensures accurate timeline tracking for posts

---

#### 🛡️ Robust Error Handling

* Handles OpenAI API errors gracefully
* Logs detailed error information (status, response, message)
* Falls back to safe defaults instead of breaking the build:

  * `tags: ["uncategorized"]`
  * `searchWords: []`

---

#### 🔒 Safe Parsing & Fault Tolerance

* Safely parses existing `manifest.ts`
* Handles missing or malformed fields without crashing
* Applies defaults for all fields:

  * `title`: `"Untitled Post"`
  * `author`: `"Kitten"` (configurable)
  * `tags`, `searchWords`: safe fallbacks

---

#### ⚙️ Environment Configurable

Choose a provider in `blog/.env` (commands run from the parent `nextjs` directory). Never commit this file. API billing is separate from most ChatGPT subscriptions; eligible plans may have API credits.

```env
LLM_PROVIDER=openai
OPENAI_API_KEY=your_openai_api_key
OPENAI_MODEL=gpt-4o-mini
DEFAULT_BLOG_AUTHOR=Kitten
```

For a private OpenAI-compatible endpoint:

```env
LLM_PROVIDER=private
PRIVATE_LLM_API_URL=https://your-server/v1/chat/completions
PRIVATE_LLM_MODEL=your-model
PRIVATE_LLM_API_KEY=your_private_key
```

The private key may be omitted for a local endpoint without authentication. With `LLM_PROVIDER` unset, the existing `OPENAI_API_URL`, `OPENAI_MODEL`, and `OPENAI_API_KEY` settings continue to work. The private provider accepts them as fallbacks. Explicit `openai` always calls OpenAI, regardless of the old custom URL; set `OPENAI_API_KEY` to an OpenAI key first. Both providers must support the Chat Completions format. Switching does not regenerate metadata for unchanged posts.

From `~/Documents/nextjs`, test the provider with `npx ts-node blog/scripts/testLLM.ts`. The test does not print your API key.

---

### ▶️ Usage
After Add Script to package.json
```
  "scripts": {
    "generate-manifest": "ts-node scripts/generateManifest.ts"
  }
```
you can then 

```bash
npm run generate-manifest
```

---

### 💡 Notes

* The script is deterministic: unchanged content will not trigger new API calls
* Designed to be resilient — failures will not block manifest generation
* Recommended over git hooks for better control and debugging



## Testing the LLM API with `testLLM.ts`

This project includes a small utility script called `testLLM.ts` to help verify that your LLM API configuration is working before you rely on it inside `generateManifest.ts`.

### Why this file is included

The manifest generator can call an LLM to automatically create metadata such as:

- `tags`
- `searchWords`

If the API key is missing, the endpoint is wrong, the model name is invalid, or the API response format is not what the script expects, the manifest generation step may fail or fall back to default metadata.

`testLLM.ts` is included so you can test your LLM connection in isolation first. This makes debugging much easier because you can confirm:

- your `.env` values are being loaded correctly
- your API key is valid
- your endpoint is reachable
- your selected model works
- the response shape looks correct
- the returned content can be parsed as expected

In short, this file is a simple smoke test for your LLM setup.

---

## What `testLLM.ts` is useful for

You can use `testLLM.ts` when:

- setting up the project for the first time
- changing to a different LLM provider
- changing the API URL
- changing the model name
- debugging API authentication issues
- checking whether the model is returning JSON or wrapped markdown
- confirming that your `.env` file is loaded correctly

This is especially useful before running:

```bash
npm run generate-manifest
```

### How to run `testLLM.ts`

#### Prerequisites

Make sure you have:

- Node.js (v18 or newer recommended)
- npm installed

Check with:

```bash
node -v
npm -v
````

---

### Install dependencies

From the project root:

```bash
npm install
```

If needed, ensure these packages are installed:

```bash
npm install axios dotenv
npm install -D typescript ts-node @types/node
```

---

#### Configure environment variables

Create a `.env` file in the project root:

```env
OPENAI_API_KEY=your_api_key_here
OPENAI_API_URL=https://api.openai.com/v1/chat/completions
OPENAI_MODEL=gpt-4o-mini
```

---

#### Run the script

From the project root:

```bash
npx ts-node scripts/testLLM.ts
```

If the file is located elsewhere, adjust the path accordingly.

---

#### Optional: npm script

Add this to `package.json`:

```json
{
  "scripts": {
    "test-llm": "ts-node scripts/testLLM.ts"
  }
}
```

Then run:

```bash
npm run test-llm
```


