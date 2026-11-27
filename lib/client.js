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
    const inject = ["slots", "documentPreviews"];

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

    const liveBlobs = [];
    function blobURL(bytes, mime) {
      if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return toDataURL(bytes, mime);
      const u = URL.createObjectURL(new Blob([bytes], { type: mime }));
      liveBlobs.push(u);
      return u;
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
      try { for (const u of liveBlobs) URL.revokeObjectURL(u); } catch { /* ignore */ }
      liveBlobs.length = 0;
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

    const BASE_CSS = `
      :root { color-scheme: light dark; }
      html { font-size: var(--fs, 17px); }
      body { margin: 0; padding: 18px 20px 32px; font-family: "Droid Sans Fallback", "Noto Sans SC", serif;
             line-height: 1.85; color: var(--fg, #222); background: var(--bg, #fff); word-wrap: break-word; }
      body, p, li { text-align: justify; }
      p { margin: 0.7em 0; text-indent: 2em; }
      h1, h2, h3, h4 { line-height: 1.35; text-indent: 0; }
      h1 { font-size: 1.5em; text-align: center; margin: 0.8em 0 0.9em; }
      h2 { font-size: 1.2em; margin: 1.2em 0 0.6em; }
      img, svg, image { max-width: 100%; height: auto; }
      pre { overflow-x: auto; }
      a { color: inherit; }
    `;

    function viewerDoc(bodyHtml, fontSize, dark) {
      return "<!DOCTYPE html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'>" +
        "<style>" + BASE_CSS + "html { --fs: " + fontSize + "px; } body { color: " + (dark ? "#e8e8e8" : "#222") + "; background: " + (dark ? "#1d1d1f" : "#fff") + "; }</style>" +
        "</head><body>" + bodyHtml + "</body></html>";
    }

    /* ---------------------------------------------------------------- *
     * UI
     * ---------------------------------------------------------------- */

    const S = {
      bar: { display: "flex", alignItems: "center", gap: "8px", padding: "8px 12px",
        borderBottom: "1px solid rgba(128,128,128,.25)", fontSize: "13px", flex: "0 0 auto" },
      btn: { border: "1px solid rgba(128,128,128,.4)", background: "transparent", borderRadius: "6px",
        padding: "3px 9px", cursor: "pointer", color: "inherit", font: "inherit" },
      select: { border: "1px solid rgba(128,128,128,.4)", borderRadius: "6px", background: "transparent",
        color: "inherit", padding: "3px 6px", maxWidth: "46vw", font: "inherit" },
      frame: { flex: "1 1 auto", width: "100%", border: "0", background: "#fff" },
      root: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0 },
      tip: { padding: "24px", fontSize: "13px", opacity: 0.75, lineHeight: 1.7 },
    };

    function EpubBody(props) {
      const content = props && props.content;
      const [book, setBook] = useState(null);
      const [error, setError] = useState("");
      const [idx, setIdx] = useState(0);
      const [fontSize, setFontSize] = useState(17);

      useEffect(() => {
        let alive = true;
        async function run() {
          try {
            if (!content || content.kind !== "bytes") { setError("等待文件内容…"); return; }
            const data = content.data instanceof Uint8Array ? content.data : new Uint8Array(content.data);
            const parsed = await parseEpub(data);
            if (!alive) return;
            if (!parsed.chapters.length) { setError("这本 EPUB 里没有可读的章节"); return; }
            setBook(parsed);
            setError("");
          } catch (e) {
            if (alive) setError(String((e && e.message) || e));
          }
        }
        run();
        return () => { alive = false; };
      }, [content]);

      const chapter = book && book.chapters[idx];
      const doc = useMemo(() => {
        if (!book || !chapter) return "";
        try { return viewerDoc(inlineChapter(chapter, book.files), fontSize, false); }
        catch (e) { return "<p style='padding:20px'>渲染失败：" + String((e && e.message) || e) + "</p>"; }
      }, [book, chapter, fontSize]);

      if (error) return h("div", { style: S.tip }, "无法打开这本 EPUB：" + error);
      if (!book) return h("div", { style: S.tip }, "正在解析 EPUB…");

      return h("div", { style: S.root },
        h("div", { style: S.bar },
          h("button", { style: S.btn, onClick: () => setIdx(Math.max(0, idx - 1)), disabled: idx === 0, title: "上一章" }, "‹"),
          h("select", {
            style: S.select,
            value: idx,
            onChange: (e) => setIdx(Number(e.target.value)),
            title: book.title + (book.author ? " · " + book.author : ""),
          }, book.chapters.map((c, i) => h("option", { key: i, value: i }, (i + 1) + ". " + c.title))),
          h("button", { style: S.btn, onClick: () => setIdx(Math.min(book.chapters.length - 1, idx + 1)), disabled: idx >= book.chapters.length - 1, title: "下一章" }, "›"),
          h("span", { style: { flex: "1 1 auto" } }),
          h("button", { style: S.btn, onClick: () => setFontSize((v) => Math.max(13, v - 1)), title: "缩小字号" }, "A−"),
          h("button", { style: S.btn, onClick: () => setFontSize((v) => Math.min(26, v + 1)), title: "放大字号" }, "A+")
        ),
        h("iframe", { key: idx + "-" + fontSize, style: S.frame, sandbox: "allow-same-origin", srcDoc: doc, title: "EPUB" })
      );
    }

    function apply(ctx) {
      ctx.effect(() => ctx.documentPreviews.register({
        id: ID,
        extensions: ["epub"],
        priority: "extension",
        title: () => "EPUB",
        loading: "bytes-complete",
      }), "dsh-epub-preview: definition");
      ctx.effect(() => ctx.slots.register({ name: "sidebar.right.tab.document", key: ID }, EpubBody), "dsh-epub-preview: body");
    }

    exports.apply = apply;
    exports.inject = inject;
    if (globalThis.__DSH_EPUB_TEST__) exports.__test__ = { parseEpub, unzip, inlineChapter };
    return module.exports;
  },
});
