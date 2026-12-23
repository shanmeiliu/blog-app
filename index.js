import { posts } from "./manifest.js";
const content = document.getElementById("content");
const searchInput = document.getElementById("search");
const searchModeSelect = document.getElementById("searchMode");
const advancedFilter = document.getElementById("advancedFilter");
const tagSearchInput = document.getElementById("tagSearch");
const selectedTagsEl = document.getElementById("selectedTags");
const tagLettersEl = document.getElementById("tagLetters");
const tagBrowserEl = document.getElementById("tagBrowser");
const logicOrBtn = document.getElementById("logicOr");
const logicAndBtn = document.getElementById("logicAnd");
let searchMode = "default";
let selectedTags = [];
let advancedLogic = "OR";
let activeTagLetter = "A";
let tagSearchQuery = "";
let debounceTimer;
let mermaidInitialized = false;
let activeSearchQuery = "";
const normalizedPosts = normalizePosts(posts);
window.addEventListener("DOMContentLoaded", init);
function normalizePosts(posts) {
    return posts.map((p) => ({
        ...p,
        date: new Date(p.date),
        modifiedDate: new Date(p.modifiedDate),
    }));
}
function init() {
    if (document.body.dataset.post) {
        void renderMermaidDiagrams().then(() => {
            initDiagramZoomControls();
            initCodeCopyButtons();
        });
        return;
    }
    console.log("Posts loaded:", normalizedPosts);
    handleRoute();
    window.addEventListener("hashchange", handleRoute);
    searchInput.addEventListener("input", () => {
        clearTimeout(debounceTimer);
        debounceTimer = window.setTimeout(() => {
            activeSearchQuery = searchInput.value.trim().toLowerCase();
            window.location.hash = "";
            renderPostList(filterPosts(normalizedPosts));
        }, 300);
    });
    searchModeSelect.addEventListener("change", () => {
        searchMode = searchModeSelect.value;
        selectedTags = [];
        tagSearchQuery = "";
        tagSearchInput.value = "";
        activeSearchQuery = "";
        searchInput.value = "";
        if (searchMode === "advanced") {
            searchInput.style.display = "none";
            advancedFilter.classList.remove("hidden");
            renderAdvancedFilter();
            applyAdvancedFilter();
        }
        else {
            advancedFilter.classList.add("hidden");
            searchInput.style.display = "block";
            renderPostList(filterPosts(normalizedPosts));
        }
    });
    logicOrBtn.addEventListener("click", () => {
        advancedLogic = "OR";
        logicOrBtn.classList.add("active");
        logicAndBtn.classList.remove("active");
        applyAdvancedFilter();
    });
    logicAndBtn.addEventListener("click", () => {
        advancedLogic = "AND";
        logicAndBtn.classList.add("active");
        logicOrBtn.classList.remove("active");
        applyAdvancedFilter();
    });
    tagSearchInput.addEventListener("input", () => {
        tagSearchQuery = tagSearchInput.value.trim();
        renderAdvancedFilter();
    });
    tagLettersEl.addEventListener("click", (e) => {
        const button = e.target.closest(".tag-letter");
        if (!button)
            return;
        activeTagLetter = button.dataset.letter || "A";
        tagSearchQuery = "";
        tagSearchInput.value = "";
        renderAdvancedFilter();
    });
    tagBrowserEl.addEventListener("click", (e) => {
        const button = e.target.closest(".filter-tag");
        if (!button)
            return;
        const tag = button.dataset.filterTag;
        if (!tag)
            return;
        selectedTags = selectedTags.includes(tag)
            ? selectedTags.filter((t) => t !== tag)
            : [...selectedTags, tag];
        applyAdvancedFilter();
    });
    selectedTagsEl.addEventListener("click", (e) => {
        const button = e.target.closest(".selected-tag");
        if (!button)
            return;
        const tag = button.dataset.removeTag;
        if (!tag)
            return;
        selectedTags = selectedTags.filter((t) => t !== tag);
        applyAdvancedFilter();
    });
    content.addEventListener("click", (e) => {
        const tagEl = e.target.closest(".tag");
        if (!tagEl)
            return;
        e.preventDefault();
        e.stopPropagation();
        const tag = tagEl.dataset.tag;
        if (!tag)
            return;
        // Reset advanced filter state when using the old tag filter
        searchMode = "default";
        searchModeSelect.value = "default";
        selectedTags = [];
        tagSearchQuery = "";
        tagSearchInput.value = "";
        advancedFilter.classList.add("hidden");
        searchInput.style.display = "block";
        activeSearchQuery = "";
        searchInput.value = "";
        window.location.hash = `tag=${encodeURIComponent(tag.trim())}`;
    });
}
function filterPosts(list) {
    const query = activeSearchQuery;
    if (!query) {
        return sortByDate(list);
    }
    return sortByDate(list.filter((p) => p.title.toLowerCase().includes(query) ||
        p.author.toLowerCase().includes(query) ||
        p.excerpt.toLowerCase().includes(query) ||
        p.tags.some((tag) => tag.toLowerCase().includes(query)) ||
        p.searchWords.some((word) => word.toLowerCase().includes(query))));
}
function sortByDate(list) {
    return [...list].sort((a, b) => b.date.getTime() - a.date.getTime());
}
function getAllTags() {
    return Array.from(new Set(normalizedPosts.flatMap((post) => post.tags))).sort((a, b) => a.localeCompare(b));
}
function filterPostsByAdvancedTags(list) {
    if (selectedTags.length === 0)
        return sortByDate(list);
    return sortByDate(list.filter((post) => {
        const postTags = post.tags.map((tag) => tag.toLowerCase());
        if (advancedLogic === "AND") {
            return selectedTags.every((tag) => postTags.includes(tag.toLowerCase()));
        }
        return selectedTags.some((tag) => postTags.includes(tag.toLowerCase()));
    }));
}
function renderAdvancedFilter() {
    const allTags = getAllTags();
    selectedTagsEl.innerHTML = selectedTags
        .map((tag) => `
        <button class="selected-tag" data-remove-tag="${escapeHtml(tag)}">
          ${escapeHtml(tag)} ×
        </button>
      `)
        .join("");
    const letters = Array.from(new Set(allTags.map((tag) => tag[0]?.toUpperCase()).filter(Boolean)));
    tagLettersEl.innerHTML = letters
        .map((letter) => `
        <button class="tag-letter ${letter === activeTagLetter ? "active" : ""}" data-letter="${letter}">
          ${letter}
        </button>
      `)
        .join("");
    const visibleTags = allTags.filter((tag) => {
        const matchesLetter = tag.toUpperCase().startsWith(activeTagLetter);
        const matchesSearch = tag
            .toLowerCase()
            .includes(tagSearchQuery.toLowerCase());
        return tagSearchQuery ? matchesSearch : matchesLetter;
    });
    tagBrowserEl.innerHTML = visibleTags
        .map((tag) => `
        <button class="filter-tag ${selectedTags.includes(tag) ? "active" : ""}" data-filter-tag="${escapeHtml(tag)}">
          ${escapeHtml(tag)}
        </button>
      `)
        .join("");
}
function applyAdvancedFilter() {
    window.location.hash = "";
    renderPostList(filterPostsByAdvancedTags(normalizedPosts));
    renderAdvancedFilter();
}
function highlightMatch(text) {
    if (!activeSearchQuery)
        return escapeHtml(text);
    const escapedText = escapeHtml(text);
    const escapedQuery = activeSearchQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(${escapedQuery})`, "gi");
    return escapedText.replace(regex, "<mark>$1</mark>");
}
function renderPostList(list) {
    // searchInput.style.display = "block";
    searchInput.style.display = searchMode === "default" ? "block" : "none";
    advancedFilter.classList.toggle("hidden", searchMode !== "advanced");
    const isTagPage = window.location.hash.startsWith("#tag=");
    const tagName = isTagPage
        ? decodeURIComponent(window.location.hash.replace("#tag=", ""))
        : "";
    const filterLabel = isTagPage
        ? `<button class="clear-filter" id="clearTagFilter">Clear tag: #${escapeHtml(tagName)}</button>`
        : "";
    content.innerHTML = `
    ${filterLabel}

    <div class="result-count">
      ${list.length} post${list.length === 1 ? "" : "s"} found
    </div>

    <div class="post-list">
      ${list.map(renderPostCard).join("")}
    </div>
  `;
    list.forEach((post) => {
        const el = document.getElementById(post.filename);
        el?.addEventListener("click", (e) => {
            const target = e.target;
            if (target.closest(".tag, a")) {
                return;
            }
            openPost(post);
        });
    });
    document.getElementById("clearTagFilter")?.addEventListener("click", () => {
        history.pushState("", document.title, window.location.pathname + window.location.search);
        activeSearchQuery = "";
        searchInput.value = "";
        handleRoute();
    });
    const images = content.querySelectorAll(".post-card img");
    images.forEach((el) => {
        const img = el;
        img.onerror = () => {
            img.onerror = null;
            img.src = "thumbs/fallback.png";
        };
    });
}
function renderPostCard(post) {
    const isActiveTag = (tag) => {
        const hash = window.location.hash;
        if (!hash.startsWith("#tag="))
            return false;
        const activeTag = decodeURIComponent(hash.replace("#tag=", ""));
        return activeTag.toLowerCase() === tag.toLowerCase();
    };
    return `
    <article class="post-card" id="${escapeHtml(post.filename)}">
      <img 
        src="./thumbs/${escapeHtml(post.filename.replace(".md", ".png"))}" 
        alt="${escapeHtml(post.title)} thumbnail"
      />

      <div>
        <h3><a href="./posts/${escapeHtml(post.filename.replace(/\.md$/, ".html"))}">${highlightMatch(post.title)}</a></h3>

        <div class="post-meta">
          ${highlightMatch(post.author)} • ${post.date.toDateString()} • ${escapeHtml(post.readingTime)}
        </div>

        <p class="post-excerpt">
          ${highlightMatch(post.excerpt)}
        </p>

        <div class="tags">
          ${post.tags
        .map((tag) => `
                <span 
                  class="tag ${isActiveTag(tag) ? "active-tag" : ""}" 
                  data-tag="${escapeHtml(tag)}"
                >
                  ${highlightMatch(tag)}
                </span>
              `)
        .join("")}
        </div>
      </div>
    </article>
  `;
}
function openPost(post) {
    window.location.assign(`./posts/${encodeURIComponent(post.filename.replace(/\.md$/, ".html"))}`);
}
function handleRoute() {
    const hash = window.location.hash;
    if (hash.startsWith("#post=")) {
        const filename = decodeURIComponent(hash.replace("#post=", ""));
        const post = normalizedPosts.find((p) => p.filename === filename);
        if (post) {
            window.location.replace(`./posts/${encodeURIComponent(post.filename.replace(/\.md$/, ".html"))}`);
            return;
        }
    }
    if (hash.startsWith("#tag=")) {
        const tag = decodeURIComponent(hash.replace("#tag=", "")).trim();
        const filtered = normalizedPosts.filter((post) => post.tags.some((t) => t.trim().toLowerCase() === tag.toLowerCase()));
        searchInput.style.display = "block";
        searchInput.value = "";
        activeSearchQuery = "";
        renderPostList(sortByDate(filtered));
        return;
    }
    renderPostList(filterPosts(normalizedPosts));
}
async function renderPost(post) {
    searchInput.style.display = "none";
    const markdown = await fetch(`./blogposts/${post.filename}`).then((res) => res.text());
    const html = parseMarkdown(stripDuplicateTitle(markdown, post.title));
    content.innerHTML = `
    <button class="back-btn" id="backBtn">← Back to Home</button>

    <article class="post-view">
      <h1>${escapeHtml(post.title)}</h1>

      <div class="post-meta">
        ${escapeHtml(post.author)} • ${post.date.toDateString()} • ${escapeHtml(post.readingTime)}
      </div>

      ${html}
    </article>
  `;
    document.getElementById("backBtn").addEventListener("click", () => {
        history.pushState("", document.title, window.location.pathname + window.location.search);
        activeSearchQuery = "";
        searchInput.value = "";
        handleRoute();
    });
    await renderMermaidDiagrams();
    initDiagramZoomControls();
    initCodeCopyButtons();
}
function parseMarkdown(md) {
    const markedLib = window.marked;
    const renderer = new markedLib.Renderer();
    renderer.image = (token) => {
        let src = token.href;
        const alt = token.text || "";
        const title = token.title || "";
        if (typeof src !== "string") {
            console.error("Invalid image src:", token);
            return "";
        }
        if (!src.startsWith("http")) {
            src = `./images/${src}`;
        }
        return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" title="${escapeHtml(title)}" />`;
    };
    renderer.code = (token) => {
        const lang = (token.lang || "").trim().toLowerCase();
        const code = token.text || "";
        if (lang === "mermaid") {
            return `
        <pre class="mermaid">
${escapeHtml(code)}
        </pre>
      `;
        }
        const className = lang ? ` class="language-${escapeHtml(lang)}"` : "";
        return `
  <div class="code-block-wrapper">
    <button class="copy-code-btn" type="button">Copy</button>
    <pre><code${className}>${escapeHtml(code)}</code></pre>
  </div>
`;
    };
    markedLib.setOptions({
        breaks: true,
        gfm: true,
    });
    return markedLib.parse(md, { renderer });
}
async function renderMermaidDiagrams() {
    const mermaidBlocks = content.querySelectorAll("pre.mermaid");
    if (!mermaidBlocks.length)
        return;
    if (!mermaidInitialized) {
        window.mermaid.initialize({
            startOnLoad: false,
            theme: "default",
            securityLevel: "loose",
        });
        mermaidInitialized = true;
    }
    try {
        await window.mermaid.run({
            nodes: mermaidBlocks,
        });
    }
    catch (error) {
        console.error("Failed to render Mermaid diagram(s):", error);
    }
}
function initDiagramZoomControls() {
    const diagrams = content.querySelectorAll(".mermaid svg");
    diagrams.forEach((svg) => {
        const wrapper = document.createElement("div");
        wrapper.className = "diagram-zoom-wrapper";
        const toolbar = document.createElement("div");
        toolbar.className = "diagram-zoom-toolbar";
        toolbar.innerHTML = `
  <button type="button" title="Zoom out" data-action="zoom-out">−</button>
  <span class="diagram-zoom-level">100%</span>
  <button type="button" title="Zoom in" data-action="zoom-in">+</button>
  <button type="button" title="Reset view" data-action="reset">↺</button>
`;
        svg.parentElement?.insertBefore(wrapper, svg);
        wrapper.appendChild(toolbar);
        wrapper.appendChild(svg);
        const panzoom = Panzoom(svg, {
            maxScale: 6,
            minScale: 0.2,
            step: 0.2,
            contain: "none",
            canvas: true,
        });
        panzoom.zoom(0.6);
        const zoomLevel = toolbar.querySelector(".diagram-zoom-level");
        const updateZoomLevel = () => {
            const scale = panzoom.getScale();
            zoomLevel.textContent = `${Math.round(scale * 100)}%`;
        };
        wrapper.addEventListener("wheel", (event) => {
            event.preventDefault();
            panzoom.zoomWithWheel(event);
            updateZoomLevel();
        });
        wrapper.addEventListener("panzoomchange", updateZoomLevel);
        wrapper.addEventListener("dblclick", () => {
            panzoom.reset();
            updateZoomLevel();
        });
        toolbar.querySelector('[data-action="zoom-in"]')?.addEventListener("click", () => {
            panzoom.zoomIn();
            updateZoomLevel();
        });
        toolbar.querySelector('[data-action="zoom-out"]')?.addEventListener("click", () => {
            panzoom.zoomOut();
            updateZoomLevel();
        });
        toolbar.querySelector('[data-action="reset"]')?.addEventListener("click", () => {
            panzoom.reset();
            updateZoomLevel();
        });
        updateZoomLevel();
    });
}
function stripDuplicateTitle(markdown, title) {
    const lines = markdown.split("\n");
    const firstMeaningfulLineIndex = lines.findIndex((line) => line.trim());
    if (firstMeaningfulLineIndex === -1)
        return markdown;
    const firstLine = lines[firstMeaningfulLineIndex].trim();
    const normalizedTitle = title.trim().toLowerCase();
    if (firstLine.startsWith("# ") &&
        firstLine.replace(/^#\s+/, "").trim().toLowerCase() === normalizedTitle) {
        lines.splice(firstMeaningfulLineIndex, 1);
    }
    return lines.join("\n").trimStart();
}
function initCodeCopyButtons() {
    const buttons = content.querySelectorAll(".copy-code-btn");
    buttons.forEach((button) => {
        button.addEventListener("click", async () => {
            const wrapper = button.closest(".code-block-wrapper");
            const code = wrapper?.querySelector("code")?.textContent || "";
            if (!code)
                return;
            await navigator.clipboard.writeText(code);
            button.textContent = "Copied!";
            window.setTimeout(() => {
                button.textContent = "Copy";
            }, 1200);
        });
    });
}
function escapeHtml(value) {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

let catEnabled = true;
try { catEnabled = localStorage.getItem('blog-cat-disabled') !== 'true'; } catch { /* Use the default when storage is unavailable. */ }
// A brief, decorative visitor on pointer devices.
function initCursorCat() {
    if (!catEnabled) return;
    if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const cat = document.createElement("div");
    cat.className = "cursor-cat";
    cat.setAttribute("aria-hidden", "true");
    cat.innerHTML = '<span class="cursor-cat-ear left"></span><span class="cursor-cat-ear right"></span><span class="cursor-cat-face"><span class="cursor-cat-eye left"></span><span class="cursor-cat-eye right"></span><span class="cursor-cat-nose"></span></span>';
    document.body.appendChild(cat);
      const visit = (event) => {
        if (!cat.isConnected) { window.removeEventListener('pointermove', visit); return; }
        if (event.pointerType !== "mouse") return;
        cat.style.transform = `translate3d(${event.clientX + 18}px, ${event.clientY + 18}px, 0)`;
        if (!cat.classList.contains("is-visible")) {
            cat.classList.add("is-visible");
                  window.setTimeout(() => { cat.remove(); window.removeEventListener("pointermove", visit); }, 15000);
        }
    };
    window.addEventListener("pointermove", visit, { passive: true });
}
initCursorCat();
"use strict";
// Reading preferences stay on this device and apply to every blog page.
function initReadingSettings() {
    const root = document.documentElement;
    const defaults = { theme: 'cool', size: 100, contrast: false };
    let settings = { ...defaults };
    try {
        const saved = JSON.parse(localStorage.getItem('blog-reading-settings') || '{}');
        if (['cool', 'warm', 'night'].includes(saved.theme))
            settings.theme = saved.theme;
        if (typeof saved.size === 'number' && Number.isFinite(saved.size))
            settings.size = Math.min(135, Math.max(90, saved.size));
        if (typeof saved.contrast === 'boolean')
            settings.contrast = saved.contrast;
    }
    catch { /* The default theme works even when storage is unavailable. */ }
    const panel = document.createElement('details');
    panel.className = 'reading-settings';
    panel.innerHTML = `<summary aria-label="Options"> <span aria-hidden="true">Aa</span> <span>Options</span></summary>
    <div class="reading-panel">
      <div class="reading-panel-heading"><strong>Make it yours.</strong><span>Display &amp; extras</span></div>
      <fieldset class="reading-themes"><legend>Background</legend>
        <label><input type="radio" name="reading-theme" value="cool"><span class="theme-swatch swatch-cool"></span><span>Cool</span></label>
        <label><input type="radio" name="reading-theme" value="warm"><span class="theme-swatch swatch-warm"></span><span>Warm</span></label>
        <label><input type="radio" name="reading-theme" value="night"><span class="theme-swatch swatch-night"></span><span>Night</span></label>
      </fieldset>
      <label class="reading-range-label" for="reading-size"><span>Text size</span><output for="reading-size"></output></label>
      <input id="reading-size" type="range" min="90" max="135" step="5" aria-label="Text size">
      <label class="reading-contrast"><span>Higher contrast</span><input type="checkbox" id="reading-contrast"></label>
      <button type="button" class="reading-reset">Reset to default</button>
      <div class="cat-setting"><button type="button" class="cat-toggle"></button></div>
    </div>`;
    document.body.appendChild(panel);
    const size = panel.querySelector('#reading-size');
    const output = panel.querySelector('output');
    const contrast = panel.querySelector('#reading-contrast');
    const apply = (save = true) => {
        root.dataset.readingTheme = settings.theme;
        root.dataset.readingContrast = settings.contrast ? 'high' : 'normal';
        root.style.setProperty('--reading-scale', String(settings.size / 100));
        size.value = String(settings.size);
        output.value = `${settings.size}%`;
        contrast.checked = settings.contrast;
        const selected = panel.querySelector(`input[name="reading-theme"][value="${settings.theme}"]`);
        if (selected)
            selected.checked = true;
        if (save) {
            try {
                localStorage.setItem('blog-reading-settings', JSON.stringify(settings));
            }
            catch { /* Settings still work for this page. */ }
        }
    };
    panel.querySelectorAll('input[name="reading-theme"]').forEach(input => input.addEventListener('change', () => { settings.theme = input.value; apply(); }));
    size.addEventListener('input', () => { settings.size = Number(size.value); apply(); });
    contrast.addEventListener('change', () => { settings.contrast = contrast.checked; apply(); });
    panel.querySelector('.reading-reset').addEventListener('click', () => { settings = { ...defaults }; apply(); });
    const catToggle = panel.querySelector('.cat-toggle');
    let catSceneTimer = 0;
    let catSceneRequest = 0;
    const loadSceneImage = (name) => new Promise((resolve, reject) => {
        const image = new Image();
        const timeout = window.setTimeout(() => { image.onload = null; image.onerror = null; reject(new Error('Image timed out')); }, 12000);
        image.onload = () => {
            const decoded = typeof image.decode === 'function' ? image.decode() : Promise.resolve();
            decoded.then(() => { window.clearTimeout(timeout); resolve(); }, error => { window.clearTimeout(timeout); reject(error); });
        };
        image.onerror = () => { window.clearTimeout(timeout); reject(new Error('Image failed to load')); };
        image.src = new URL(`./images/${name}`, import.meta.url).href;
    });
    const updateCatButton = () => { catToggle.textContent = catEnabled ? 'Kill the cat' : 'Bring the cat back'; };
    catToggle.addEventListener('click', async () => {
        const request = ++catSceneRequest;
        catEnabled = !catEnabled;
        try { localStorage.setItem('blog-cat-disabled', String(!catEnabled)); } catch { /* The choice still applies on this page. */ }
        document.querySelector('.cursor-cat')?.remove();
        updateCatButton();
        panel.open = false;
        panel.querySelector('summary').focus();
        document.querySelector('.cat-scene')?.remove();
        document.querySelector('.cat-crying-head')?.remove();
        document.querySelector('.cat-scene-status')?.remove();
        window.clearTimeout(catSceneTimer);
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            if (catEnabled) initCursorCat();
            return;
        }
        const status = document.createElement('div');
        status.className = 'cat-scene-status';
        status.setAttribute('role', 'status');
        status.textContent = 'Getting the scene ready…';
        document.body.appendChild(status);
        const assets = catEnabled
            ? ['wolf-angel.png', 'cat-lying.png', 'cat-crying-full.png', 'cat-happy-full.png']
            : ['orange-cursor-cat.png', 'wolf-farewell.png', 'cat-crying-full.png', 'cat-turn-side.png', 'cat-turn-back.png', 'cat-lying.png'];
        try {
            await Promise.all(assets.map(loadSceneImage));
        } catch {
            if (request !== catSceneRequest) return;
            status.textContent = 'The scene could not load. Your choice is saved.';
            catSceneTimer = window.setTimeout(() => status.remove(), 4000);
            if (catEnabled) initCursorCat();
            return;
        }
        if (request !== catSceneRequest) return;
        status.remove();
        const scene = document.createElement('div');
        scene.className = `cat-scene ${catEnabled ? 'cat-scene-revive' : 'cat-scene-farewell'}`;
        scene.setAttribute('aria-hidden', 'true');
        scene.innerHTML = '<span class="scene-wolf"></span><span class="scene-bang">BANG!</span><span class="scene-puddle"></span><span class="scene-cat"></span><span class="scene-touch">✦</span><span class="scene-heart">♥</span>';
        const showScene = () => {
            document.querySelector('.cat-crying-head')?.remove();
            document.body.appendChild(scene);
            catSceneTimer = window.setTimeout(() => { if (!scene.isConnected) return; scene.remove(); if (catEnabled) initCursorCat(); }, 4600);
        };
        if (catEnabled) showScene();
        else {
            const cryingHead = document.createElement('div');
            cryingHead.className = 'cat-crying-head';
            cryingHead.setAttribute('aria-hidden', 'true');
            document.body.appendChild(cryingHead);
            catSceneTimer = window.setTimeout(showScene, 1500);
        }
    });
    updateCatButton();
    panel.addEventListener('keydown', event => { if (event.key === 'Escape') {
        panel.open = false;
        panel.querySelector('summary').focus();
    } });
    apply(false);
}
initReadingSettings();
