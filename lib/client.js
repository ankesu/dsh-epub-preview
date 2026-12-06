/**
 * Browser half of dsh-epub-preview.
 *
 * Registers one document-preview implementation for `.epub` files. The owner
 * (`@deepseek-ai/dsh-client-ui-sidebar-documentpreview`) delivers the complete
 * file bytes because an EPUB is a ZIP archive.
 *
 * The parser is self-contained: a minimal ZIP central-directory reader plus
 * `DecompressionStream('deflate-raw')`, an OPF/NAV/NCX reader, and a chapter
 * renderer that inlines images as data URLs inside a sandboxed iframe.
 */
window.__ModuleLoader__.load({
  id: "dsh-epub-preview",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const React = require("react");
    const ID = "dsh-epub-preview";
    const inject = ["slots", "documentPreviews", "sidebarRightTabs", "sidebarRight", "shortcuts", "conversation", "sessions"];

    const h = React.createElement;
    const useState = React.useState;
    const useEffect = React.useEffect;
    const useMemo = React.useMemo;

    const td = new TextDecoder("utf-8");
    const te = new TextEncoder();

    /* ---------------------------------------------------------------- *
     * ZIP reader (central directory only)
     * ---------------------------------------------------------------- */

    function findEOCD(bytes) {
      const len = bytes.length;
      const min = Math.max(0, len - 65557);
      for (let i = len - 22; i >= min; i--) {
        if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) return i;
      }
      return -1;
    }

    async function inflateRaw(comp) {
      if (typeof DecompressionStream !== "function") throw new Error("当前浏览器不支持 DecompressionStream");
      const stream = new Blob([comp]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }

    async function unzip(bytes) {
      const eocd = findEOCD(bytes);
      if (eocd < 0) throw new Error("不是有效的 EPUB（找不到 ZIP 目录）");
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const count = dv.getUint16(eocd + 10, true);
      const cdOffset = dv.getUint32(eocd + 16, true);
      const files = new Map();
      let p = cdOffset;
      for (let n = 0; n < count; n++) {
        if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("ZIP 目录损坏");
        const method = dv.getUint16(p + 10, true);
        const compSize = dv.getUint32(p + 20, true);
        const nameLen = dv.getUint16(p + 28, true);
        const extraLen = dv.getUint16(p + 30, true);
        const commentLen = dv.getUint16(p + 32, true);
        const localOffset = dv.getUint32(p + 42, true);
        const name = td.decode(bytes.subarray(p + 46, p + 46 + nameLen));
        const dataStart = localOffset + 30 + dv.getUint16(localOffset + 26, true) + dv.getUint16(localOffset + 28, true);
        const comp = bytes.subarray(dataStart, dataStart + compSize);
        files.set(name, { method, comp });
        p += 46 + nameLen + extraLen + commentLen;
      }
      for (const [name, entry] of files) {
        if (name.endsWith("/")) continue;
        entry.data = entry.method === 0 ? entry.comp : await inflateRaw(entry.comp);
      }
      return files;
    }

    /* ---------------------------------------------------------------- *
     * Path helpers
     * ---------------------------------------------------------------- */

    function dirname(p) {
      const i = p.lastIndexOf("/");
      return i < 0 ? "" : p.slice(0, i);
    }

    function resolvePath(baseDir, href) {
      let clean = String(href || "").split("#")[0].split("?")[0];
      try { clean = decodeURIComponent(clean); } catch { /* keep raw */ }
      const parts = (baseDir ? baseDir.split("/") : []).filter(Boolean);
      for (const seg of clean.split("/")) {
        if (!seg || seg === ".") continue;
        if (seg === "..") { if (parts.length) parts.pop(); } else parts.push(seg);
      }
      return parts.join("/");
    }

    function mimeOf(name) {
      const ext = (name.split(".").pop() || "").toLowerCase();
      return {
        jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif",
        webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp", tiff: "image/tiff",
        css: "text/css", otf: "font/otf", ttf: "font/ttf", woff: "font/woff", woff2: "font/woff2",
      }[ext] || "application/octet-stream";
    }

    function toDataURL(bytes, mime) {
      let bin = "";
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      return "data:" + mime + ";base64," + btoa(bin);
    }

    function textOf(files, path) {
      const f = files.get(path);
      return f && f.data ? td.decode(f.data) : null;
    }

    /* ---------------------------------------------------------------- *
     * EPUB model
     * ---------------------------------------------------------------- */

    function matchAttr(tag, name) {
      const m = tag.match(new RegExp(name + "\\s*=\\s*[\"']([^\"']*)[\"']", "i"));
      return m ? m[1] : null;
    }

    function parseOPF(opfText, opfDir, files) {
      const titleM = opfText.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i);
      const title = titleM ? titleM[1].replace(/<[^>]+>/g, "").trim() : "EPUB";
      const creatorM = opfText.match(/<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/i);
      const author = creatorM ? creatorM[1].replace(/<[^>]+>/g, "").trim() : "";

      const manifest = new Map();
      const itemRe = /<item\b[^>]*>/gi;
      let m;
      while ((m = itemRe.exec(opfText))) {
        const tag = m[0];
        const id = matchAttr(tag, "id");
        const href = matchAttr(tag, "href");
        if (!id || !href) continue;
        manifest.set(id, {
          id,
          href,
          path: resolvePath(opfDir, href),
          type: matchAttr(tag, "media-type") || "",
          props: matchAttr(tag, "properties") || "",
        });
      }

      const spine = [];
      const spineRe = /<itemref\b[^>]*>/gi;
      while ((m = spineRe.exec(opfText))) {
        const idref = matchAttr(m[0], "idref");
        if (idref && manifest.has(idref)) spine.push(manifest.get(idref));
      }
      if (!spine.length) {
        for (const item of manifest.values()) if (/xhtml|html/.test(item.type)) spine.push(item);
      }

      let navPath = null;
      for (const item of manifest.values()) if (/\bnav\b/.test(item.props)) navPath = item.path;
      let ncxPath = null;
      for (const item of manifest.values()) if (/dtbncx/.test(item.type)) ncxPath = item.path;

      return { title, author, spine, manifest, navPath, ncxPath, files };
    }

    function parseNav(files, navPath) {
      const map = new Map();
      const text = textOf(files, navPath);
      if (!text) return map;
      const base = dirname(navPath);
      const re = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      let m;
      while ((m = re.exec(text))) {
        const label = m[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
        if (!label) continue;
        const path = resolvePath(base, m[1]);
        if (!map.has(path)) map.set(path, label);
      }
      return map;
    }

    function parseNCX(files, ncxPath) {
      const map = new Map();
      const text = textOf(files, ncxPath);
      if (!text) return map;
      const base = dirname(ncxPath);
      const navPointRe = /<navPoint\b[\s\S]*?<\/navPoint>/gi;
      let m;
      while ((m = navPointRe.exec(text))) {
        const block = m[0];
        const labelM = block.match(/<text[^>]*>([\s\S]*?)<\/text>/i);
        const srcM = block.match(/<content\b[^>]*src\s*=\s*["']([^"']+)["']/i);
        if (!labelM || !srcM) continue;
        const path = resolvePath(base, srcM[1]);
        const label = labelM[1].replace(/<[^>]+>/g, "").trim();
        if (label && !map.has(path)) map.set(path, label);
      }
      return map;
    }

    async function parseEpub(bytes) {
      const files = await unzip(bytes);
      const container = textOf(files, "META-INF/container.xml");
      if (!container) throw new Error("EPUB 缺少 META-INF/container.xml");
      const rootM = container.match(/rootfile[^>]*full-path\s*=\s*["']([^"']+)["']/i);
      if (!rootM) throw new Error("EPUB 缺少 OPF 路径");
      const opfPath = resolvePath("", rootM[1]);
      const opfText = textOf(files, opfPath);
      if (!opfText) throw new Error("EPUB 的 OPF 无法读取");
      const model = parseOPF(opfText, dirname(opfPath), files);
      const titles = parseNav(files, model.navPath) ;
      if (!titles.size) {
        const ncx = parseNCX(files, model.ncxPath);
        for (const [k, v] of ncx) titles.set(k, v);
      }
      const chapters = [];
      for (const item of model.spine) {
        if (!/xhtml|html/.test(item.type) && !/\.x?html?$/.test(item.path)) continue;
        const raw = textOf(files, item.path);
        if (!raw) continue;
        const fallback = (raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || raw.match(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/i));
        const label = titles.get(item.path) || (fallback ? fallback[1].replace(/<[^>]+>/g, "").trim() : "");
        chapters.push({ path: item.path, title: label || "第 " + (chapters.length + 1) + " 节", raw, dir: dirname(item.path) });
      }
      return { title: model.title, author: model.author, chapters, files };
    }

    /* ---------------------------------------------------------------- *
     * Chapter → standalone HTML
     * ---------------------------------------------------------------- */

    function inlineChapter(chapter, files) {
      let html = chapter.raw;
      html = html.replace(/<script\b[\s\S]*?<\/script>/gi, "");
      html = html.replace(/<link\b[^>]*rel\s*=\s*["']stylesheet["'][^>]*>/gi, (tag) => {
        const href = matchAttr(tag, "href");
        if (!href) return "";
        const css = textOf(files, resolvePath(chapter.dir, href));
        return css ? "<style>" + css.replace(/<\/style/gi, "<\\/style") + "</style>" : "";
      });
      html = html.replace(/<img\b[^>]*>/gi, (tag) => {
        const src = matchAttr(tag, "src");
        if (!src || /^data:|^https?:|^blob:/i.test(src)) return tag;
        const file = files.get(resolvePath(chapter.dir, src));
        if (!file || !file.data) return tag;
        return tag.replace(/src\s*=\s*["'][^"']*["']/i, 'src="' + toDataURL(file.data, mimeOf(src)) + '"');
      });
      html = html.replace(/<audio\b[^>]*>/gi, (tag) => {
        const src = matchAttr(tag, "src");
        if (!src || /^data:|^https?:/i.test(src)) return tag;
        const file = files.get(resolvePath(chapter.dir, src));
        if (!file || !file.data) return tag;
        return tag.replace(/src\s*=\s*["'][^"']*["']/i, 'src="' + toDataURL(file.data, "audio/mpeg") + '"');
      });
      html = html.replace(/<source\b[^>]*>/gi, (tag) => {
        const src = matchAttr(tag, "src");
        if (!src || /^data:|^https?:/i.test(src)) return tag;
        const file = files.get(resolvePath(chapter.dir, src));
        if (!file || !file.data) return tag;
        return tag.replace(/src\s*=\s*["'][^"']*["']/i, 'src="' + toDataURL(file.data, mimeOf(src)) + '"');
      });
      html = html.replace(/<image\b[^>]*>/gi, (tag) => {
        const href = matchAttr(tag, "xlink:href") || matchAttr(tag, "href");
        if (!href || /^data:|^https?:/i.test(href)) return tag;
        const file = files.get(resolvePath(chapter.dir, href));
        if (!file || !file.data) return tag;
        return tag.replace(/(xlink:href|href)\s*=\s*["'][^"']*["']/i, 'href="' + toDataURL(file.data, mimeOf(href)) + '"');
      });
      const bodyM = html.match(/<body\b[^>]*>([\s\S]*)<\/body>/i);
      return bodyM ? bodyM[1] : html;
    }

    /* ---------------------------------------------------------------- *
     * Two-page reader UI (sidebar)
     * ---------------------------------------------------------------- */

    const useRef = React.useRef;
    const useCallback = React.useCallback;

    const THEMES = {
      white: { bg: "#ffffff", fg: "#1f2328", chrome: "#ffffff", line: "rgba(128,128,128,.25)", sel: "#ffe58a", accent: "#2f6f4f" },
      kraft: { bg: "#f6ecd9", fg: "#3a2f24", chrome: "#efe4d2", line: "#d9c7ab", sel: "#ffd97a", accent: "#8a5a2b" },
      green: { bg: "#eaf4e4", fg: "#22321f", chrome: "#e8f2e8", line: "#c8dcc0", sel: "#d8f0a8", accent: "#3f6b39" },
    };

    const FONTS = {
      serif: 'Georgia, "Noto Serif SC", "Songti SC", "SimSun", serif',
      sans: '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif',
      kai: '"KaiTi", "STKaiti", "Noto Serif SC", serif',
    };

    function docCss(theme, fs, lh, family) {
      const t = THEMES[theme] || THEMES.white;
      const ff = FONTS[family] || FONTS.serif;
      return "html,body{height:100%;margin:0;padding:0;overflow:hidden;background:" + t.bg + ";}" +
        "#ew-view{height:100%;box-sizing:border-box;font-family:" + ff + ";font-size:" + fs + "px;line-height:" + lh + ";color:" + t.fg + ";}" +
        "#ew-view::-webkit-scrollbar{display:none}" +
        "img{max-width:100%;height:auto;cursor:zoom-in}" +
        "a{color:" + t.accent + ";text-decoration:none}" +
        "p{margin:0 0 .9em}" +
        "h1,h2,h3,h4{line-height:1.35;color:" + t.fg + "}" +
        "::selection{background:" + t.sel + "}" +
        "mark.ew-hl{background:" + t.sel + ";color:inherit;border-radius:2px;cursor:pointer}" +
        "mark.ew-hl[data-color=green]{background:#b7eb8f}" +
        "mark.ew-hl[data-color=blue]{background:#bae0ff}" +
        "mark.ew-hl[data-color=pink]{background:#ffc9de}";
    }

    function readerDoc(chapter, files, fs, theme, lh, family) {
      const body = inlineChapter(chapter, files);
      return "<!DOCTYPE html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'>" +
        "<style id='ew-doc-style'>" + docCss(theme, fs, lh, family) + "</style>" +
        "</head><body><div id='ew-view'>" + body + "</div></body></html>";
    }

    const S = {
      root: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0, position: "relative" },
      bar: { display: "flex", alignItems: "center", gap: "6px", padding: "6px 10px", borderBottom: "1px solid var(--ew-line)", fontSize: "12px", flexWrap: "wrap" },
      btn: { border: "1px solid var(--ew-line)", background: "transparent", borderRadius: "7px", padding: "2px 8px", cursor: "pointer", color: "inherit", font: "inherit", lineHeight: "1.6" },
      btnOn: { border: "1px solid var(--ew-accent)", background: "var(--ew-accent)", color: "#fff", borderRadius: "7px", padding: "2px 8px", cursor: "pointer", font: "inherit" },
      select: { border: "1px solid var(--ew-line)", borderRadius: "7px", background: "transparent", color: "inherit", padding: "2px 4px", maxWidth: "40vw", font: "inherit" },
      stage: { position: "relative", flex: "1 1 auto", minHeight: 0, overflow: "hidden", background: "var(--ew-bg)", padding: "14px 16px" },
      frame: { width: "100%", height: "100%", border: 0, display: "block", background: "var(--ew-bg)" },
      foot: { borderTop: "1px solid var(--ew-line)", padding: "5px 10px 7px", flex: "0 0 auto" },
      prog: { height: "3px", borderRadius: "2px", background: "rgba(128,128,128,.22)", overflow: "hidden" },
      status: { display: "flex", justifyContent: "space-between", gap: "8px", fontSize: "11px", opacity: .7, marginTop: "4px" },
      sel: { position: "absolute", display: "flex", gap: "3px", background: "#222", borderRadius: "9px", padding: "3px", zIndex: 20, boxShadow: "0 6px 18px rgba(0,0,0,.3)" },
      selBtn: { border: 0, background: "transparent", color: "#fff", fontSize: "12px", padding: "3px 7px", borderRadius: "6px", cursor: "pointer" },
      tip: { position: "absolute", maxWidth: "300px", background: "#1f2937", color: "#fff", fontSize: "12px", lineHeight: "1.6", padding: "7px 9px", borderRadius: "9px", zIndex: 21, pointerEvents: "none", whiteSpace: "pre-wrap", boxShadow: "0 8px 24px rgba(0,0,0,.28)" },
      drawer: { position: "absolute", top: 0, right: 0, height: "100%", width: "min(320px, 86%)", background: "var(--ew-chrome)", borderLeft: "1px solid var(--ew-line)", zIndex: 22, display: "flex", flexDirection: "column", boxShadow: "-8px 0 24px rgba(0,0,0,.12)" },
      drawerHead: { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 12px", borderBottom: "1px solid var(--ew-line)", fontSize: "13px" },
      drawerBody: { flex: "1 1 auto", overflow: "auto", padding: "8px 10px" },
      tocRow: { display: "block", width: "100%", textAlign: "left", border: 0, background: "transparent", color: "inherit", padding: "6px 8px", borderRadius: "6px", cursor: "pointer", fontSize: "12px" },
      note: { border: "1px solid var(--ew-line)", borderRadius: "9px", padding: "7px 8px", margin: "6px 0", fontSize: "12px", cursor: "pointer", background: "rgba(255,255,255,.35)" },
      editor: { position: "absolute", zIndex: 23, width: "250px", background: "var(--ew-chrome)", border: "1px solid var(--ew-line)", borderRadius: "11px", boxShadow: "0 10px 30px rgba(0,0,0,.22)", padding: "9px" },
      ta: { width: "100%", height: "70px", resize: "vertical", font: "inherit", fontSize: "12px", padding: "5px", border: "1px solid var(--ew-line)", borderRadius: "7px", background: "var(--ew-bg)", color: "inherit", boxSizing: "border-box" },
      lb: { position: "absolute", inset: 0, background: "rgba(0,0,0,.85)", zIndex: 24, display: "flex", alignItems: "center", justifyContent: "center", cursor: "zoom-out" },
    };

    function Reader(props) {
      const content = props && props.content;
      const [source, setSource] = useState(null);
      const [shelf, setShelf] = useState(null);
      const [shelfQ, setShelfQ] = useState("");
      const [book, setBook] = useState(null);
      const [error, setError] = useState("");
      const [idx, setIdx] = useState(0);
      const [page, setPage] = useState(0);
      const [pages, setPages] = useState(1);
      const [fs, setFs] = useState(function () { const v = Number(localStorage.getItem("ew.fs")); return v >= 13 && v <= 30 ? v : 18; });
      const [theme, setTheme] = useState(function () { const v = localStorage.getItem("ew.theme"); return THEMES[v] ? v : "white"; });
      const [cols, setCols] = useState(function () {
        const v = Number(localStorage.getItem("ew.cols"));
        if (v === 1 || v === 2 || v === 3) return v;
        return localStorage.getItem("ew.spread") === "0" ? 1 : 2;
      });
      const [mode, setMode] = useState(function () { return localStorage.getItem("ew.mode") === "scroll" ? "scroll" : "page"; });
      const [lh, setLh] = useState(function () { const v = Number(localStorage.getItem("ew.lh")); return v >= 1.3 && v <= 2.4 ? v : 1.8; });
      const [family, setFamily] = useState(function () { return localStorage.getItem("ew.family") || "serif"; });
      const [gap, setGap] = useState(function () { const v = Number(localStorage.getItem("ew.gap")); return v >= 24 && v <= 120 ? v : 56; });
      const [settingsOpen, setSettingsOpen] = useState(false);
      const [ctxOn, setCtxOn] = useState(function () { return localStorage.getItem("ew.ctx") === "1"; });
      const settingsGap = gap;
      const [tocOpen, setTocOpen] = useState(false);
      const [notesOpen, setNotesOpen] = useState(false);
      const [highlights, setHighlights] = useState([]);
      const [bookmarks, setBookmarks] = useState([]);
      const [bmOpen, setBmOpen] = useState(false);
      const [sel, setSel] = useState(null);
      const [tip, setTip] = useState(null);
      const [editor, setEditor] = useState(null);
      const [lightbox, setLightbox] = useState(null);
      const [flash, setFlash] = useState("");

      const frameRef = useRef(null);
      const pageRef = useRef(0);
      const pagesRef = useRef(1);
      const pendingRef = useRef(null);
      const hlRef = useRef([]);
      const bmRef = useRef([]);
      const wheelLock = useRef(0);
      const saveTimer = useRef(null);

      const t = THEMES[theme] || THEMES.white;
      const key = useMemo(function () {
        return book ? "k" + (book.title || "") + "|" + (book.author || "") + "|" + book.chapters.length : "";
      }, [book]);

      useEffect(function () {
        if (content && content.kind === "bytes") setSource(content);
      }, [content]);

      useEffect(function () {
        let alive = true;
        async function run() {
          try {
            if (!source || source.kind !== "bytes") { setError("等待文件内容…"); return; }
            const data = source.data instanceof Uint8Array ? source.data : new Uint8Array(source.data);
            const parsed = await parseEpub(data);
            if (!alive) return;
            if (!parsed.chapters.length) { setError("这本 EPUB 里没有可读的章节"); return; }
            setBook(parsed); setError("");
          } catch (e) {
            if (alive) setError(String((e && e.message) || e));
          }
        }
        run();
        return function () { alive = false; };
      }, [source]);

      // load saved highlights once per book
      useEffect(function () {
        if (!book || !key) return;
        let alive = true;
        let local = [];
        try { local = JSON.parse(localStorage.getItem("ew.hl." + key) || "[]"); } catch (e) {}
        if (Array.isArray(local)) { hlRef.current = local; setHighlights(local); }
        let localBm = [];
        try { localBm = JSON.parse(localStorage.getItem("ew.bm." + key) || "[]"); } catch (e) {}
        if (Array.isArray(localBm)) { bmRef.current = localBm; setBookmarks(localBm); }
        fetch("/epub-workbench/api/kv?k=" + encodeURIComponent(key)).then(function (r) { return r.ok ? r.json() : null; }).then(function (remote) {
          if (!alive || !remote) return;
          if (Array.isArray(remote.highlights) && (!local.length || (remote.updatedAt || "") > (local.__updatedAt || ""))) {
            hlRef.current = remote.highlights; setHighlights(remote.highlights);
            try { localStorage.setItem("ew.hl." + key, JSON.stringify(remote.highlights)); } catch (e) {}
          }
          if (Array.isArray(remote.bookmarks) && (!localBm.length || (remote.updatedAt || "") > (localBm.__updatedAt || ""))) {
            bmRef.current = remote.bookmarks; setBookmarks(remote.bookmarks);
            try { localStorage.setItem("ew.bm." + key, JSON.stringify(remote.bookmarks)); } catch (e) {}
          }
        }).catch(function () {});
        return function () { alive = false; };
      }, [book, key]);

      const saveState = useCallback(function () {
        clearTimeout(saveTimer.current);
        saveTimer.current = setTimeout(function () {
          if (!key) return;
          const data = hlRef.current;
          const bms = bmRef.current;
          try { localStorage.setItem("ew.hl." + key, JSON.stringify(data)); localStorage.setItem("ew.bm." + key, JSON.stringify(bms)); } catch (e) {}
          fetch("/epub-workbench/api/kv?k=" + encodeURIComponent(key), {
            method: "PUT", headers: { "content-type": "application/json" },
            body: JSON.stringify({ highlights: data, bookmarks: bms, updatedAt: new Date().toISOString() }),
          }).catch(function () {});
        }, 600);
      }, [key]);

      const chapter = book ? book.chapters[idx] : null;
      const doc = useMemo(function () {
        if (!book || !chapter) return "";
        try { return readerDoc(chapter, book.files, fs, theme, lh, family); } catch (e) { return "<p>渲染失败：" + String((e && e.message) || e) + "</p>"; }
      }, [book, chapter]);

      const textWalk = function (d, view) {
        return d.createTreeWalker(view, NodeFilter.SHOW_TEXT, { acceptNode: function (n) { return n.nodeValue && n.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP; } });
      };
      const offsetsOf = function (d, view, range) {
        const w = textWalk(d, view); let pos = 0, s = -1, e = -1;
        while (w.nextNode()) {
          const n = w.currentNode;
          if (n === range.startContainer) s = pos + range.startOffset;
          if (n === range.endContainer) e = pos + range.endOffset;
          pos += n.nodeValue.length;
        }
        return s >= 0 && e >= 0 ? [s, e] : null;
      };
      const rangeOf = function (d, view, start, end) {
        const w = textWalk(d, view); let pos = 0, sn = null, en = null, so = 0, eo = 0;
        while (w.nextNode()) {
          const n = w.currentNode, len = n.nodeValue.length;
          if (!sn && start <= pos + len) { sn = n; so = Math.max(0, start - pos); }
          if (!en && end <= pos + len) { en = n; eo = Math.max(0, end - pos); }
          pos += len;
        }
        if (!sn || !en) return null;
        const r = d.createRange(); r.setStart(sn, so); r.setEnd(en, eo); return r;
      };
      const wrap = function (d, view, start, end, id, color) {
        const r = rangeOf(d, view, start, end); if (!r) return;
        const nodes = []; const w = textWalk(d, view);
        while (w.nextNode()) { const n = w.currentNode; if (r.intersectsNode(n)) nodes.push(n); }
        for (const n of nodes) {
          const s = n === r.startContainer ? r.startOffset : 0;
          const e = n === r.endContainer ? r.endOffset : n.nodeValue.length;
          if (s >= e) continue;
          const mid = n.splitText(s);
          if (e - s < mid.nodeValue.length) mid.splitText(e - s);
          const m = d.createElement("mark"); m.className = "ew-hl"; m.dataset.hl = id; m.dataset.color = color || "yellow";
          mid.parentNode.insertBefore(m, mid); m.appendChild(mid);
        }
      };
      const applyHighlights = function (d, view, path) {
        for (const hl of hlRef.current.filter(function (x) { return x.chapter === path; }).sort(function (a, b) { return a.start - b.start; })) {
          wrap(d, view, hl.start, hl.end, hl.id, hl.color);
        }
      };

      const turnRef = useRef(null);
      const setupFrame = function () {
        const frame = frameRef.current; if (!frame) return;
        const d = frame.contentDocument, win = frame.contentWindow; if (!d) return;
        const view = d.getElementById("ew-view"); if (!view) return;
        const W = frame.clientWidth, H = frame.clientHeight;
        const gap = cols > 1 ? settingsGap : 0;
        if (mode === "page") {
          view.style.columnWidth = "auto";
          view.style.columnCount = String(cols);
          view.style.columnGap = gap + "px";
          view.style.columnFill = "auto";
          view.style.overflowX = "auto"; view.style.overflowY = "hidden"; view.style.height = "100%";
        } else {
          view.style.columnWidth = "auto"; view.style.columnCount = "auto"; view.style.columnGap = "0";
          view.style.overflowX = "hidden"; view.style.overflowY = "auto"; view.style.height = "100%";
        }
        const step = mode === "page" ? W + gap : W;
        const total = mode === "page" ? Math.max(1, Math.ceil(view.scrollWidth / Math.max(1, step))) : 1;
        pagesRef.current = total; setPages(total);
        let target = 0;
        if (pendingRef.current === "last") target = total - 1;
        else if (typeof pendingRef.current === "number") target = pendingRef.current;
        target = Math.min(Math.max(0, target), total - 1);
        pageRef.current = target; setPage(target);
        view.scrollLeft = target * step;
        if (mode === "page") applyHighlights(d, view, book.chapters[idx].path);
        pendingRef.current = null;

        win.addEventListener("wheel", function (e) {
          if (mode !== "page") return;
          e.preventDefault();
          const now = Date.now(); if (now - wheelLock.current < 140) return; wheelLock.current = now;
          turnRef.current && turnRef.current((e.deltaY || e.deltaX) > 0 ? 1 : -1);
        }, { passive: false });
        win.addEventListener("keydown", function (e) {
          if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") { e.preventDefault(); turnRef.current && turnRef.current(1); }
          if (e.key === "ArrowLeft" || e.key === "PageUp") { e.preventDefault(); turnRef.current && turnRef.current(-1); }
        });

        d.addEventListener("mouseup", function () {
          const s = win.getSelection(); if (!s || s.isCollapsed) { setSel(null); return; }
          const range = s.getRangeAt(0).cloneRange();
          const rect = range.getBoundingClientRect();
          const fr = frame.getBoundingClientRect();
          const host = frame.parentElement.getBoundingClientRect();
          setSel({ x: Math.max(4, rect.left + 4), y: Math.max(4, rect.top + fr.top - host.top - 38), range: range });
        });
        d.addEventListener("mouseover", function (e) {
          const m = e.target && e.target.closest ? e.target.closest("mark.ew-hl") : null;
          if (!m) { setTip(null); return; }
          const hl = hlRef.current.find(function (x) { return x.id === m.dataset.hl; });
          if (!hl || !hl.note) { setTip(null); return; }
          const fr = frame.getBoundingClientRect(), r = m.getBoundingClientRect(), host = frame.parentElement.getBoundingClientRect();
          setTip({ x: Math.max(4, r.left), y: Math.max(4, r.bottom + fr.top - host.top + 6), text: hl.note });
        });
        d.addEventListener("click", function (e) {
          const img = e.target && e.target.closest ? e.target.closest("img") : null;
          if (img) { setLightbox(img.src); return; }
          const a = e.target && e.target.closest ? e.target.closest("a") : null;
          if (a) {
            const href = a.getAttribute("href") || "";
            if (/^https?:/i.test(href)) { e.preventDefault(); window.open(href, "_blank", "noopener"); return; }
            if (href && !href.startsWith("#")) {
              const p = resolvePath(chapter.dir, href);
              const ni = book.chapters.findIndex(function (c) { return c.path === p; });
              if (ni >= 0) { e.preventDefault(); pendingRef.current = 0; setIdx(ni); }
            }
            return;
          }
          const m = e.target && e.target.closest ? e.target.closest("mark.ew-hl") : null;
          if (m) { const hl = hlRef.current.find(function (x) { return x.id === m.dataset.hl; }); if (hl) openEditor(hl, m, frame); }
        });
        if (mode === "scroll") {
          view.addEventListener("scroll", function () {
            const p = view.scrollTop / Math.max(1, view.scrollHeight - view.clientHeight);
            setPages(1); setPage(0);
          }, { passive: true });
        }
      };

      useEffect(function () {
        // reset scroll refs on chapter change
        pageRef.current = 0; setPage(0);
      }, [idx]);

      const pageStep = function () {
        const frame = frameRef.current; if (!frame) return 1;
        return mode === "page" && cols > 1 ? frame.clientWidth + settingsGap : frame.clientWidth;
      };
      const scrollToPage = function (p) {
        const frame = frameRef.current; if (!frame) return;
        const view = frame.contentDocument && frame.contentDocument.getElementById("ew-view"); if (!view) return;
        view.scrollLeft = p * pageStep();
        pageRef.current = p; setPage(p);
      };
      const turn = function (dir) {
        if (!book) return;
        if (mode === "scroll") {
          const frame = frameRef.current; const view = frame && frame.contentDocument && frame.contentDocument.getElementById("ew-view");
          if (view) view.scrollBy({ top: dir * frame.clientHeight * 0.85 });
          return;
        }
        const total = pagesRef.current;
        if (pageRef.current + dir >= 0 && pageRef.current + dir < total) { scrollToPage(pageRef.current + dir); return; }
        if (dir > 0 && idx < book.chapters.length - 1) { pendingRef.current = 0; setIdx(idx + 1); }
        else if (dir < 0 && idx > 0) { pendingRef.current = "last"; setIdx(idx - 1); }
      };
      turnRef.current = turn;



      const repaginateRef = useRef(null);
      repaginateRef.current = function (preserve) {
        const frame = frameRef.current; if (!frame) return;
        const d = frame.contentDocument; if (!d) return;
        const view = d.getElementById("ew-view"); if (!view) return;
        const W = frame.clientWidth;
        if (!W) return;
        const ratio = preserve ? view.scrollLeft / Math.max(1, view.scrollWidth) : 0;
        const gap = cols > 1 ? settingsGap : 0;
        if (mode === "page") {
          view.style.columnWidth = "auto";
          view.style.columnCount = String(cols);
          view.style.columnGap = gap + "px";
          view.style.columnFill = "auto";
          view.style.overflowX = "auto";
          view.style.overflowY = "hidden";
          view.style.height = "100%";
          requestAnimationFrame(function () {
            const step = W + gap;
            const total = Math.max(1, Math.ceil(view.scrollWidth / Math.max(1, step)));
            pagesRef.current = total; setPages(total);
            let p = preserve ? Math.round(ratio * total) : pageRef.current;
            p = Math.min(Math.max(0, p), total - 1);
            pageRef.current = p; setPage(p);
            view.scrollLeft = p * step;
          });
        } else {
          view.style.columnWidth = "auto";
          view.style.columnGap = "0";
          view.style.overflowX = "hidden";
          view.style.overflowY = "auto";
          view.style.height = "100%";
        }
      };

      useEffect(function () {
        const frame = frameRef.current; if (!frame) return;
        let timer = null;
        const ro = new ResizeObserver(function () {
          clearTimeout(timer);
          timer = setTimeout(function () { if (repaginateRef.current) repaginateRef.current(true); }, 160);
        });
        ro.observe(frame);
        if (frame.parentElement) ro.observe(frame.parentElement);
        return function () { clearTimeout(timer); ro.disconnect(); };
      }, []);

      useEffect(function () {
        const frame = frameRef.current; if (!frame) return;
        const d = frame.contentDocument; if (!d) return;
        const st = d.getElementById("ew-doc-style");
        if (st) st.textContent = docCss(theme, fs, lh, family);
        if (repaginateRef.current) repaginateRef.current(true);
      }, [fs, lh, family, theme]);

      useEffect(function () {
        if (repaginateRef.current) repaginateRef.current(true);
      }, [cols]);

      const addBookmark = function () {
        if (!book || !chapter) return;
        const bm = { id: "b" + Date.now().toString(36), chapter: chapter.path, idx: idx, page: pageRef.current, title: chapter.title || "", created: new Date().toISOString() };
        bmRef.current = bmRef.current.concat([bm]); setBookmarks(bmRef.current); saveState();
        setFlash("已加书签：" + (chapter.title || "本章") + " · 第 " + (bm.page + 1) + " 页");
        setTimeout(function () { setFlash(""); }, 2200);
      };
      const removeBookmark = function (id) {
        bmRef.current = bmRef.current.filter(function (b) { return b.id !== id; });
        setBookmarks(bmRef.current); saveState();
      };
      const jumpBookmark = function (bm) {
        const target = book.chapters.findIndex(function (c) { return c.path === bm.chapter; });
        setBmOpen(false);
        pendingRef.current = typeof bm.page === "number" ? bm.page : 0;
        if (target >= 0 && target !== idx) setIdx(target);
        else if (target === idx) { scrollToPage(bm.page || 0); }
      };

      const askWithSelection = function () {
        try {
          if (!sel || !book) { setFlash("没有选中文本"); setTimeout(function () { setFlash(""); }, 2200); return; }
          setFlash("正在插入…");
          const frame = frameRef.current; const d = frame && frame.contentDocument;
          const view = d && d.getElementById("ew-view");
          const selText = (sel.range && sel.range.toString() || "").trim();
          if (!selText) { setFlash("选区为空"); setTimeout(function () { setFlash(""); }, 2200); return; }
          let before = "", after = "";
          try {
            const off = d && view ? offsetsOf(d, view, sel.range) : null;
            const full = view ? (view.textContent || "") : "";
            if (off) {
              before = full.slice(Math.max(0, off[0] - 240), off[0]).replace(/\s+/g, " ");
              after = full.slice(off[1], off[1] + 240).replace(/\s+/g, " ");
            }
          } catch (e) {}
          const title = (book && book.title) || "";
          const ch = book && book.chapters && book.chapters[idx] ? (book.chapters[idx].title || "") : "";
          const head = "【书摘】《" + title + "》" + (ch ? " · " + ch : "") + "\n\n「" + selText + "」";
          const contextText = ctxOn ? "\n\n【上下文】\n……" + before + "〖" + selText + "〗" + after + "……" : "";
          const question = "\n\n请解释「" + selText + "」在原文语境中的含义，简短即可。";
          const packageText = head + contextText + question;
          const label = selText.length > 20 ? selText.slice(0, 20) + "…" : selText;
          const summary = { label: label, title: "《" + title + "》", detail: selText.length + " 字", body: "" };
          const explicitSid = (props && (props.sessionId || (props.session && (props.session.sessionId || props.session.id)))) || null;
          console.log("[ew] ask", { explicitSid: explicitSid, chars: selText.length, hasInsert: typeof ewInsertQuote });
          let insertedInto = null;
          if (explicitSid && ewInsertQuote) { if (ewInsertQuote(explicitSid, packageText, summary)) insertedInto = explicitSid; }
          if (!insertedInto && ewInsertAny) insertedInto = ewInsertAny(packageText, summary);
          console.log("[ew] insert result ->", insertedInto);
          if (!insertedInto) { try { navigator.clipboard.writeText(packageText); } catch (e) {} setFlash("输入框拒绝插入，已复制到剪贴板"); }
          else setFlash("已插入对话框");
          setSel(null);
          try { const w = frame.contentWindow.getSelection(); if (w) w.removeAllRanges(); } catch (e) {}
          setTimeout(function () { setFlash(""); }, 2600);
        } catch (err) {
          console.error("[ew] ask failed", err);
          setFlash("插入异常：" + ((err && err.message) || err));
          setTimeout(function () { setFlash(""); }, 5000);
        }
      };

      const addHighlight = function (color, withNote) {
        if (!sel || !book) return;
        const frame = frameRef.current; const d = frame.contentDocument; const view = d.getElementById("ew-view");
        const off = offsetsOf(d, view, sel.range); if (!off) return;
        const id = "h" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        wrap(d, view, off[0], off[1], id, color);
        const hl = { id: id, chapter: chapter.path, start: off[0], end: off[1], text: sel.range.toString().slice(0, 300), color: color, note: "", created: new Date().toISOString() };
        hlRef.current = hlRef.current.concat([hl]); setHighlights(hlRef.current); saveState();
        setSel(null);
        const s = frame.contentWindow.getSelection(); s && s.removeAllRanges();
        if (withNote) openEditor(hl, null, frame);
      };
      const openEditor = function (hl, mark, frame) {
        let x = 20, y = 20;
        if (mark) { const r = mark.getBoundingClientRect(); const host = frame.parentElement.getBoundingClientRect(); const fr = frame.getBoundingClientRect(); x = Math.max(4, r.left); y = Math.max(4, r.bottom + fr.top - host.top + 6); }
        setEditor({ hl: hl, x: x, y: y, text: hl.note || "" });
      };
      const saveEditor = function () {
        if (!editor) return;
        editor.hl.note = editor.text;
        hlRef.current = hlRef.current.map(function (x) { return x.id === editor.hl.id ? editor.hl : x; });
        setHighlights(hlRef.current); saveState(); setEditor(null);
      };
      const deleteEditor = function () {
        if (!editor) return;
        const id = editor.hl.id;
        const frame = frameRef.current; const d = frame.contentDocument;
        (d.querySelectorAll('mark.ew-hl[data-hl="' + id + '"]') || []).forEach(function (m) { m.replaceWith.apply(m, Array.from(m.childNodes)); });
        hlRef.current = hlRef.current.filter(function (x) { return x.id !== id; });
        setHighlights(hlRef.current); saveState(); setEditor(null);
      };
      const jumpTo = function (hl) {
        const ni = book.chapters.findIndex(function (c) { return c.path === hl.chapter; });
        if (ni < 0) return;
        setNotesOpen(false);
        if (ni === idx) {
          const frame = frameRef.current; const d = frame.contentDocument; const view = d.getElementById("ew-view");
          const m = d.querySelector('mark.ew-hl[data-hl="' + hl.id + '"]');
          if (m) { const x = view.scrollLeft + m.getBoundingClientRect().left - 30; view.scrollLeft = Math.max(0, x); pageRef.current = Math.round(view.scrollLeft / frame.clientWidth); setPage(pageRef.current); }
        } else { pendingRef.current = 0; setIdx(ni); }
      };

      const openShelf = function () {
        setShelf([]);
        fetch("/epub-workbench/api/books").then(function (r) { return r.json(); }).then(function (d) { setShelf(d.books || []); }).catch(function () { setShelf([]); });
      };
      const openFromShelf = function (b) {
        recordRecent(b);
        fetch("/epub-workbench/api/book/" + b.id + "/file").then(function (r) { if (!r.ok) throw new Error("load failed"); return r.arrayBuffer(); }).then(function (buf) {
          hlRef.current = []; setHighlights([]); setIdx(0); setPage(0); setShelf(null);
          setSource({ kind: "bytes", data: new Uint8Array(buf) });
        }).catch(function () {});
      };

      const pct = book ? Math.min(100, Math.round(((idx + (mode === "page" && pages > 1 ? (page + 1) / pages : 0)) / book.chapters.length) * 100)) : 0;
      const go = function (delta) { if (!book) return; const n = Math.min(book.chapters.length - 1, Math.max(0, idx + delta)); pendingRef.current = 0; setIdx(n); };

      if (error) return h("div", { style: { padding: "24px", fontSize: "13px", opacity: .8 } }, "无法打开这本 EPUB：" + error);
      if (!book) return h("div", { style: { padding: "24px", fontSize: "13px", opacity: .8 } }, "正在解析 EPUB…");

      return h("div", { style: Object.assign({}, S.root, { "--ew-bg": t.bg, "--ew-fg": t.fg, "--ew-chrome": t.chrome, "--ew-line": t.line, "--ew-accent": t.accent }), "data-ew-reader": "1" },
        h("div", { style: S.bar },
          h("button", { style: S.btn, onClick: function () { go(-1); }, disabled: idx === 0, title: "上一章" }, "‹"),
          h("select", { style: S.select, value: idx, onChange: function (e) { pendingRef.current = 0; setIdx(Number(e.target.value)); }, title: "目录" },
            book.chapters.map(function (c, i) { return h("option", { key: i, value: i }, (i + 1) + ". " + c.title); })),
          h("button", { style: S.btn, onClick: function () { go(1); }, disabled: idx >= book.chapters.length - 1, title: "下一章" }, "›"),
          h("button", { style: shelf !== null ? S.btnOn : S.btn, onClick: function () { if (shelf !== null) { setShelf(null); } else { openShelf(); setTocOpen(false); setNotesOpen(false); } }, title: "从书库换书" }, "书架"),
          h("button", { style: tocOpen ? S.btnOn : S.btn, onClick: function () { setTocOpen(!tocOpen); setNotesOpen(false); }, title: "目录面板" }, "目录"),
          h("button", { style: notesOpen ? S.btnOn : S.btn, onClick: function () { setNotesOpen(!notesOpen); setTocOpen(false); }, title: "笔记" }, "笔记(" + highlights.length + ")"),
          h("button", { style: bmOpen ? S.btnOn : S.btn, onClick: function () { setBmOpen(!bmOpen); setTocOpen(false); setNotesOpen(false); }, title: "书签" }, "书签(" + bookmarks.length + ")"),
          h("button", { style: settingsOpen ? S.btnOn : S.btn, onClick: function () { setSettingsOpen(!settingsOpen); setTocOpen(false); setNotesOpen(false); }, title: "阅读设置" }, "设置"),
          h("span", { style: { flex: "1 1 auto" } }),
          h("select", { style: S.select, value: theme, onChange: function (e) { setTheme(e.target.value); localStorage.setItem("ew.theme", e.target.value); }, title: "主题" },
            h("option", { value: "white" }, "白底"), h("option", { value: "kraft" }, "牛皮纸"), h("option", { value: "green" }, "护眼绿")),
          h("button", { style: S.btn, onClick: function () { const v = Math.max(13, fs - 1); setFs(v); localStorage.setItem("ew.fs", String(v)); }, title: "缩小字号" }, "A−"),
          h("button", { style: S.btn, onClick: function () { const v = Math.min(30, fs + 1); setFs(v); localStorage.setItem("ew.fs", String(v)); }, title: "放大字号" }, "A+"),
          h("button", { style: cols > 1 ? S.btnOn : S.btn, onClick: function () { const v = cols === 3 ? 1 : cols + 1; setCols(v); localStorage.setItem("ew.cols", String(v)); }, title: "栏数：单栏 / 双栏 / 三栏" }, cols + " 栏"),
          h("button", { style: S.btn, onClick: function () { turn(-1); }, title: "上一页（也可用鼠标上侧键 / Alt+←）" }, "◀"),
          h("button", { style: S.btn, onClick: function () { turn(1); }, title: "下一页（也可用鼠标下侧键 / Alt+→）" }, "▶"),
          h("button", { style: mode === "page" ? S.btnOn : S.btn, onClick: function () { const v = mode === "page" ? "scroll" : "page"; setMode(v); localStorage.setItem("ew.mode", v); }, title: "整页翻/滚动" }, mode === "page" ? "整页" : "滚动")
        ),
        h("div", { style: S.stage },
          h("iframe", {
            ref: frameRef, key: idx + "|" + mode,
            style: S.frame, sandbox: "allow-same-origin", srcDoc: doc, title: "EPUB",
            onLoad: setupFrame,
          }),
          flash ? h("div", { style: { position: "absolute", left: "50%", top: "10px", transform: "translateX(-50%)", zIndex: 40, background: "#1f2937", color: "#fff", fontSize: "12px", padding: "7px 14px", borderRadius: "9px", boxShadow: "0 6px 18px rgba(0,0,0,.3)", whiteSpace: "nowrap" } }, flash) : null,
          sel ? h("div", { style: Object.assign({}, S.sel, { left: sel.x, top: sel.y }) },
            h("button", { style: S.selBtn, onClick: askWithSelection, title: "把选中段落和上下文插进对话框" }, "问一问"),
            h("button", { style: S.selBtn, onClick: function () { addHighlight("yellow", false); } }, "高亮"),
            h("button", { style: S.selBtn, onClick: function () { addHighlight("green", false); } }, "绿"),
            h("button", { style: S.selBtn, onClick: function () { addHighlight("blue", false); } }, "蓝"),
            h("button", { style: S.selBtn, onClick: function () { addHighlight("yellow", true); } }, "笔记"),
            h("button", { style: S.selBtn, onClick: function () { try { navigator.clipboard.writeText(sel.range.toString()); } catch (e) {} setSel(null); } }, "复制")
          ) : null,
          tip ? h("div", { style: Object.assign({}, S.tip, { left: tip.x, top: tip.y }) }, tip.text) : null,
          tocOpen ? h("div", { style: S.drawer },
            h("div", { style: S.drawerHead }, h("b", null, "目录"), h("button", { style: S.btn, onClick: function () { setTocOpen(false); } }, "✕")),
            h("div", { style: S.drawerBody }, book.chapters.map(function (c, i) {
              return h("button", { key: i, style: Object.assign({}, S.tocRow, i === idx ? { background: t.accent, color: "#fff" } : null), onClick: function () { pendingRef.current = 0; setIdx(i); setTocOpen(false); } }, (i + 1) + ". " + c.title);
            }))
          ) : null,
          notesOpen ? h("div", { style: S.drawer },
            h("div", { style: S.drawerHead }, h("b", null, "笔记"), h("button", { style: S.btn, onClick: function () { setNotesOpen(false); } }, "✕")),
            h("div", { style: S.drawerBody }, highlights.length === 0
              ? h("p", { style: { fontSize: "12px", opacity: .7 } }, "还没有高亮或笔记。选中一段文字就能加。")
              : highlights.slice().reverse().map(function (hl) {
                  return h("div", { key: hl.id, style: S.note, onClick: function () { jumpTo(hl); } },
                    h("div", null, hl.note || "（仅高亮）"),
                    h("div", { style: { opacity: .6, marginTop: "3px" } }, (hl.text || "").slice(0, 70)));
                }))
          ) : null,
          shelf !== null ? h("div", { style: Object.assign({}, S.drawer, { width: "min(560px, 96%)" }) },
            h("div", { style: S.drawerHead }, h("b", null, "书架"), h("button", { style: S.btn, onClick: function () { setShelf(null); } }, "✕")),
            h("div", { style: S.drawerBody },
              h("input", { placeholder: "搜书名 / 作者…", value: shelfQ, onChange: function (e) { setShelfQ(e.target.value); },
                style: { width: "100%", boxSizing: "border-box", padding: "5px 8px", marginBottom: "8px", border: "1px solid var(--ew-line)", borderRadius: "7px", background: "var(--ew-bg)", color: "inherit", fontSize: "12px" } }),
              shelf.length === 0 ? h("p", { style: { fontSize: "12px", opacity: .7 } }, "正在翻书库…") :
              h("div", { style: { display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "7px" } },
                shelf.filter(function (b) { const q = shelfQ.trim().toLowerCase(); return !q || (b.title + " " + (b.author || "")).toLowerCase().includes(q); }).slice(0, 120).map(function (b) {
                  return h("div", { key: b.id, style: { cursor: "pointer", border: "1px solid var(--ew-line)", borderRadius: "8px", overflow: "hidden", background: "rgba(255,255,255,.4)" }, onClick: function () { openFromShelf(b); } },
                    b.cover ? h("img", { src: b.cover, loading: "lazy", style: { width: "100%", aspectRatio: "2 / 3", objectFit: "cover", display: "block", background: "rgba(0,0,0,.06)" } }) : h("div", { style: { width: "100%", aspectRatio: "2 / 3", background: "rgba(0,0,0,.06)" } }),
                    h("div", { style: { padding: "4px 5px 5px", fontSize: "10.5px", lineHeight: "1.32", overflow: "hidden" } },
                      h("div", { style: { display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" } }, b.title),
                      h("div", { style: { opacity: .62, marginTop: "2px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } }, b.author || "")));
                }))
            )
          ) : null,
          bmOpen ? h("div", { style: S.drawer },
            h("div", { style: S.drawerHead }, h("b", null, "书签"), h("button", { style: S.btn, onClick: function () { setBmOpen(false); } }, "✕")),
            h("div", { style: S.drawerBody },
              h("button", { style: Object.assign({}, S.btn, { width: "100%", marginBottom: "8px" }), onClick: addBookmark }, "＋ 收藏当前页"),
              bookmarks.length === 0 ? h("p", { style: { fontSize: "12px", opacity: .7 } }, "还没有书签。翻到想记住的地方点上面。") :
              bookmarks.map(function (bm) {
                return h("div", { key: bm.id, style: S.note },
                  h("div", { style: { display: "flex", justifyContent: "space-between", gap: "6px" } },
                    h("span", { onClick: function () { jumpBookmark(bm); }, style: { cursor: "pointer", flex: "1 1 auto", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, (bm.title || "本章") + " · 第 " + ((bm.page || 0) + 1) + " 页"),
                    h("span", { onClick: function () { removeBookmark(bm.id); }, style: { cursor: "pointer", opacity: .5 } }, "✕")),
                  h("div", { style: { opacity: .55, marginTop: "2px", fontSize: "11px" } }, new Date(bm.created).toLocaleDateString()));
              }))
          ) : null,
          settingsOpen ? h("div", { style: S.drawer },
            h("div", { style: S.drawerHead }, h("b", null, "阅读设置"), h("button", { style: S.btn, onClick: function () { setSettingsOpen(false); } }, "✕")),
            h("div", { style: S.drawerBody },
              h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", padding: "6px 2px", fontSize: "12px" } },
                h("span", null, "行距"), h("b", null, lh.toFixed(2)), h("input", { type: "range", min: 1.3, max: 2.4, step: 0.05, value: lh, style: { width: "55%" },
                  onChange: function (e) { const v = Number(e.target.value); setLh(v); localStorage.setItem("ew.lh", String(v)); } })),
              h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", padding: "6px 2px", fontSize: "12px" } },
                h("span", null, "字号"), h("b", null, fs + "px"), h("input", { type: "range", min: 14, max: 28, step: 1, value: fs, style: { width: "55%" },
                  onChange: function (e) { const v = Number(e.target.value); setFs(v); localStorage.setItem("ew.fs", String(v)); } })),
              h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", padding: "6px 2px", fontSize: "12px" } },
                h("span", null, "字体"),
                h("select", { value: family, onChange: function (e) { setFamily(e.target.value); localStorage.setItem("ew.family", e.target.value); },
                  style: { flex: "1 1 auto", maxWidth: "62%", padding: "4px 6px", border: "1px solid var(--ew-line)", borderRadius: "7px", background: "transparent", color: "inherit", fontSize: "12px" } },
                  h("option", { value: "serif" }, "宋体 / 衬线"),
                  h("option", { value: "sans" }, "黑体 / 无衬线"),
                  h("option", { value: "kai" }, "楷体"))),
              h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", padding: "6px 2px", fontSize: "12px" } },
                h("span", null, "栏数"),
                h("select", { value: cols, onChange: function (e) { const v = Number(e.target.value); setCols(v); localStorage.setItem("ew.cols", String(v)); },
                  style: { flex: "1 1 auto", maxWidth: "62%", padding: "4px 6px", border: "1px solid var(--ew-line)", borderRadius: "7px", background: "transparent", color: "inherit", fontSize: "12px" } },
                  h("option", { value: 1 }, "单栏"), h("option", { value: 2 }, "双栏"), h("option", { value: 3 }, "三栏"))),
              h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", padding: "6px 2px", fontSize: "12px" } },
                h("span", null, "栏间距"), h("b", null, gap + "px"), h("input", { type: "range", min: 24, max: 120, step: 2, value: gap, style: { width: "55%" },
                  onChange: function (e) { const v = Number(e.target.value); setGap(v); localStorage.setItem("ew.gap", String(v)); } })),
              h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", padding: "6px 2px", fontSize: "12px" } },
                h("span", null, "问一问时附带上下文"),
                h("input", { type: "checkbox", checked: ctxOn, onChange: function (e) { const v = e.target.checked; setCtxOn(v); localStorage.setItem("ew.ctx", v ? "1" : "0"); } })),
              h("div", { style: { fontSize: "11px", opacity: .6, marginTop: "8px", lineHeight: "1.8" } }, "快捷键：← → 翻页 · T 目录 · N 笔记 · Esc 关闭"))
          ) : null,
          editor ? h("div", { style: Object.assign({}, S.editor, { left: editor.x, top: editor.y }) },
            h("div", { style: { fontSize: "12px", opacity: .7, marginBottom: "5px" } }, "笔记"),
            h("textarea", { style: S.ta, value: editor.text, onChange: function (e) { setEditor(Object.assign({}, editor, { text: e.target.value })); }, autoFocus: true }),
            h("div", { style: { display: "flex", gap: "5px", justifyContent: "flex-end", marginTop: "7px" } },
              h("button", { style: S.btn, onClick: deleteEditor }, "删除"),
              h("button", { style: S.btn, onClick: function () { setEditor(null); } }, "取消"),
              h("button", { style: Object.assign({}, S.btn, { background: t.accent, color: "#fff", borderColor: t.accent }), onClick: saveEditor }, "保存"))
          ) : null,
          lightbox ? h("div", { style: S.lb, onClick: function () { setLightbox(null); } }, h("img", { src: lightbox, style: { maxWidth: "96%", maxHeight: "96%" } })) : null
        ),
        h("div", { style: S.foot },
          h("div", { style: S.prog }, h("i", { style: { display: "block", height: "100%", width: pct + "%", background: t.accent, transition: "width .2s" } })),
          h("div", { style: S.status },
            h("span", null, flash || ((chapter ? chapter.title : "") + (mode === "page" ? " · 第 " + (page + 1) + "/" + pages + " 页" : ""))),
            h("span", null, "全书 " + pct + "%"))
        )
      );
    }


    /* ---------------------------------------------------------------- *
     * Bookshelf tab (right sidebar guide entry)
     * ---------------------------------------------------------------- */

    let ewSessionId = null;
    let ewInsertQuote = null;
    let ewInsertAny = null;

    const TAB_ID = "dsh-epub-workbench";
    const TAB_KIND = "bookshelf";

    function ShelfIcon(props) {
      const size = (props && props.size) || 22;
      return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinejoin: "round" },
        h("path", { d: "M4 5.2h4v13.6H4zM10 4h4v14.8h-4z" }),
        h("path", { d: "M16.2 6.4l2.9.8-2.7 12.4-2.9-.7z" }));
    }

    function getRecent() {
      try { const v = JSON.parse(localStorage.getItem("ew.recent") || "[]"); return Array.isArray(v) ? v : []; } catch (e) { return []; }
    }
    function recordRecent(b) {
      try {
        const list = getRecent().filter(function (x) { return x.id !== b.id; });
        list.unshift({ id: b.id, title: b.title, author: b.author || "", cover: b.cover || "", at: Date.now() });
        localStorage.setItem("ew.recent", JSON.stringify(list.slice(0, 12)));
      } catch (e) {}
    }

    function BookshelfTab() {
      const [books, setBooks] = useState(null);
      const [q, setQ] = useState("");
      const [cat, setCat] = useState("");
      const [sel, setSel] = useState(null);
      const [recent, setRecent] = useState(getRecent());

      useEffect(function () {
        fetch("/epub-workbench/api/books").then(function (r) { return r.json(); }).then(function (d) { setBooks(d.books || []); }).catch(function () { setBooks([]); });
        setRecent(getRecent());
      }, []);

      const openBook = function (b) {
        recordRecent(b); setRecent(getRecent());
        fetch("/epub-workbench/api/book/" + b.id + "/file").then(function (r) { if (!r.ok) throw new Error("load"); return r.arrayBuffer(); })
          .then(function (buf) { setSel({ title: b.title, data: new Uint8Array(buf) }); }).catch(function () {});
      };

      if (sel) {
        return h("div", { style: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0 } },
          h("div", { style: { display: "flex", alignItems: "center", gap: "8px", padding: "6px 10px", borderBottom: "1px solid rgba(128,128,128,.25)", fontSize: "12px", flex: "0 0 auto" } },
            h("button", { style: S.btn, onClick: function () { setSel(null); setRecent(getRecent()); } }, "← 书架"),
            h("span", { style: { flex: "1 1 auto", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, sel.title)),
          h("div", { style: { flex: "1 1 auto", minHeight: 0 } }, h(Reader, { content: { kind: "bytes", data: sel.data } })));
      }

      const all = books || [];
      const cats = [];
      for (const b of all) for (const t of (b.tags || [])) if (cats.indexOf(t) < 0) cats.push(t);
      cats.sort();
      const kw = q.trim().toLowerCase();
      const list = all.filter(function (b) {
        if (cat && (b.tags || []).indexOf(cat) < 0) return false;
        if (!kw) return true;
        return (b.title + " " + (b.author || "")).toLowerCase().includes(kw);
      });

      const coverImg = function (b, w) {
        return b.cover ? h("img", { src: b.cover, loading: "lazy", style: { width: "100%", maxWidth: "100%", aspectRatio: "2 / 3", objectFit: "cover", display: "block", background: "rgba(0,0,0,.06)" } })
          : h("div", { style: { width: "100%", aspectRatio: "2 / 3", background: "rgba(0,0,0,.06)" } });
      };

      const gridItems = list.slice(0, 150).map(function (b) {
        return h("div", { key: b.id, style: { cursor: "pointer", border: "1px solid rgba(128,128,128,.25)", borderRadius: "9px", overflow: "hidden" }, onClick: function () { openBook(b); } },
          coverImg(b),
          h("div", { style: { padding: "4px 5px 6px", fontSize: "10.5px", lineHeight: "1.32" } },
            h("div", { style: { display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" } }, b.title),
            h("div", { style: { opacity: .62, marginTop: "2px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } }, b.author || "")));
      });

      const recentBlock = (recent.length && !kw && !cat)
        ? h("div", { style: { marginBottom: "10px" } },
            h("div", { style: { fontSize: "11px", opacity: .65, margin: "0 2px 5px" } }, "最近打开"),
            h("div", { style: { display: "flex", gap: "7px", overflowX: "auto", paddingBottom: "4px" } },
              recent.map(function (b) {
                return h("div", { key: "r" + b.id, style: { flex: "0 0 76px", width: "76px", minWidth: "76px", maxWidth: "76px", overflow: "hidden", cursor: "pointer" }, onClick: function () { openBook(b); } },
                  h("div", { style: { border: "1px solid rgba(128,128,128,.25)", borderRadius: "7px", overflow: "hidden" } }, coverImg(b)),
                  h("div", { style: { fontSize: "10px", marginTop: "3px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", opacity: .8 } }, b.title));
              })))
        : null;

      const header = h("div", { style: { display: "flex", gap: "8px", padding: "8px 10px", borderBottom: "1px solid rgba(128,128,128,.25)", flex: "0 0 auto", alignItems: "center" } },
        h("select", { value: cat, onChange: function (e) { setCat(e.target.value); },
          style: { padding: "6px 8px", border: "1px solid rgba(128,128,128,.4)", borderRadius: "8px", background: "transparent", color: "inherit", fontSize: "12px", maxWidth: "180px" } },
          h("option", { value: "" }, "全部分类"),
          cats.map(function (c) { return h("option", { key: c, value: c }, c); })),
        h("input", { placeholder: "搜书名 / 作者…", value: q, onChange: function (e) { setQ(e.target.value); },
          style: { flex: "1 1 auto", minWidth: 0, padding: "6px 9px", border: "1px solid rgba(128,128,128,.4)", borderRadius: "8px", background: "transparent", color: "inherit", fontSize: "12px" } }),
        h("span", { style: { fontSize: "11px", opacity: .6, whiteSpace: "nowrap" } }, list.length + " 本"));

      const body = h("div", { style: { flex: "1 1 auto", minHeight: 0, overflow: "auto", padding: "9px" } },
        recentBlock,
        books === null ? h("p", { style: { fontSize: "12px", opacity: .7 } }, "正在翻书库…")
          : list.length === 0 ? h("p", { style: { fontSize: "12px", opacity: .7 } }, "没有匹配的书。")
          : h("div", { style: { display: "grid", gridTemplateColumns: "repeat(6, minmax(0, 1fr))", gap: "10px" } }, gridItems));

      return h("div", { style: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0 } }, header, body);
    }

    function apply(ctx) {
      try {
        if (typeof document !== "undefined" && !document.getElementById("ew-quote-icon-css")) {
          const st = document.createElement("style");
          st.id = "ew-quote-icon-css";
          st.textContent = "[data-composer-quote] [class*='quoteMark']{display:none !important;}[data-composer-quote] button[class*='remove']{padding:0 2px !important;}[data-composer-quote] > button[class*='remove']::after{content:'📚';margin-left:4px;font-size:13px;line-height:1;}";
          document.head.appendChild(st);
        }
      } catch (e) {}
      try {
        ewSessionId = function () { try { return ctx.sessions.list.getSnapshot().ids[0] || null; } catch (e) { return null; } };
        ewInsertQuote = function (sessionId, text, summary) {
          try { return ctx.conversation.input.shell(sessionId).insertQuote(text, summary); }
          catch (e) { console.error("[ew] insertQuote failed", e); return false; }
        };
        ewInsertAny = function (text, summary) {
          let ids = [];
          try { ids = ctx.sessions.list.getSnapshot().ids || []; } catch (e) { return null; }
          for (const id of ids.slice(0, 10)) {
            try { if (ctx.conversation.input.shell(id).insertQuote(text, summary)) return id; } catch (e) {}
          }
          return null;
        };
      } catch (e) {}
      ctx.effect(function () {
        return ctx.documentPreviews.register({
          id: ID,
          extensions: ["epub"],
          priority: "extension",
          title: function () { return "EPUB"; },
          loading: "bytes-complete",
        });
      }, "dsh-epub-preview: definition");
      ctx.effect(function () {
        return ctx.slots.register({ name: "sidebar.right.tab.document", key: ID,
          inject: function (sessionId) {
            return {
              sessionId: sessionId,
              quote: function (text, summary) {
                try { return ctx.conversation.input.shell(sessionId).insertQuote(text, summary); }
                catch (e) { return false; }
              },
            };
          } }, Reader);
      }, "dsh-epub-preview: body");


      ctx.effect(function () {
        return ctx.sidebarRightTabs.register({
          id: TAB_ID, kind: TAB_KIND, priority: "builtin",
          title: function () { return "书架"; },
          guide: [{ id: "shelf", commandId: "epub.bookshelf", order: 30,
            title: function () { return "书架"; },
            description: function () { return "从 Calibre 挑一本书来读"; },
            icon: ShelfIcon }],
        });
      }, "dsh-epub-preview: shelf type");

      ctx.effect(function () {
        return ctx.slots.inject("sidebar.right.pane.tab", function () {
          return ctx.slots.register({ name: "sidebar.right.pane.tab", key: TAB_ID }, BookshelfTab);
        });
      }, "dsh-epub-preview: shelf body");

      ctx.inject(["shortcuts"], function (ctx2) {
        ctx2.effect(function () {
          return ctx2.shortcuts.register({
            id: "epub.bookshelf",
            label: function () { return "书架"; },
            aliases: ["bookshelf", "library", "书架"],
            defaults: {
              "desktop:macos": { code: "KeyB", modifiers: ["primary", "alt"] },
              "desktop:windows": { code: "KeyB", modifiers: ["primary", "alt"] },
              "desktop:linux": { code: "KeyB", modifiers: ["primary", "alt"] },
              "web:macos": { code: "KeyB", modifiers: ["primary", "alt"] },
              "web:windows": { code: "KeyB", modifiers: ["primary", "alt"] },
            },
            regions: ["page", "editable", "terminal"],
            modals: [],
            resolve: function (args) {
              const target = ctx2.sidebarRight.commandTarget(args.target);
              if (target === undefined) return { status: "blocked", reason: "请先打开一个会话" };
              return { status: "handled", run: function () { ctx2.sidebarRight.openTabFromTarget(TAB_KIND, target); } };
            },
          });
        }, "dsh-epub-preview: shelf shortcut");
      });
    }

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});
