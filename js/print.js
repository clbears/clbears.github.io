// Print-only layouts that need markup the screen page doesn't have.
// Styles live in css/print.css; everything built here is [hidden] on screen.
//
//   Album pages (photos/<album>/)  → #printBook, a photobook (wide photos
//                                    paired two to a page); and, while the
//                                    lightbox is open, a caption for a
//                                    single-photo print.
//   projects.html                  → #printPortfolio, one page per project
//                                    the filters are showing, or the ones
//                                    named in the address (see initPortfolio).
//   Project pages and log posts    → .print-links: anything paper can't hold
//                                    (links, videos, embedded PDFs) gets a
//                                    reference number and a QR code.
//
// QR codes come from js/vendor/qrcode.js (MIT, Kazuhiko Arase).
//
// Nothing print-related downloads for someone just browsing. Preparation
// (the QR library, and on projects.html the project details and photos)
// starts on a sign of printing: Cmd/Ctrl held down, or the pointer leaving
// through the top of the window towards the File menu. Cmd+P only waits —
// briefly, with a progress cursor — if that isn't finished yet.
(function () {
    "use strict";

    const pad = (n) => String(n).padStart(2, "0");

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text != null) node.textContent = text;
        return node;
    }

    function hiddenEl(tag, className, text) {
        const node = el(tag, className, text);
        node.hidden = true;
        node.setAttribute("aria-hidden", "true");
        return node;
    }

    // "https://example.com/a/b/" → "example.com/a/b", trimmed for a caption.
    function shortUrl(url) {
        const s = url.replace(/^https?:\/\//, "").replace(/\/$/, "");
        return s.length > 64 ? s.slice(0, 61) + "…" : s;
    }

    // The page's own address, without the ?/# that only matter on screen —
    // except a log post, whose ?p= is the post.
    function pageUrl() {
        const url = new URL(location.href);
        url.hash = "";
        if (!url.searchParams.has("p")) url.search = "";
        return url.href;
    }

    // ===================================
    // QR codes
    // ===================================
    let qrLoading = null;

    function loadQr() {
        if (window.qrcode) return Promise.resolve();
        if (!qrLoading) {
            qrLoading = new Promise((resolve) => {
                const script = document.createElement("script");
                script.src = "/js/vendor/qrcode.js";
                script.onload = script.onerror = resolve;
                document.head.appendChild(script);
            });
        }
        return qrLoading;
    }

    // An inline SVG, so there's nothing to load at print time.
    function qrNode(url) {
        const box = el("span", "print-qr");
        if (!window.qrcode) return box;
        try {
            const qr = window.qrcode(0, "L");
            qr.addData(url);
            qr.make();
            box.innerHTML = qr.createSvgTag({ cellSize: 1, margin: 0, scalable: true });
        } catch (err) {
            // A URL too long to encode just goes without a code.
        }
        return box;
    }

    // ===================================
    // Getting ready to print
    // ===================================
    // Extra work a page needs before it can print well: { prepare, ready }.
    const tasks = [];
    let preparing = null;

    const withTimeout = (promise, ms) => Promise.race([promise, new Promise((r) => setTimeout(r, ms))]);

    function prepareForPrint() {
        if (!preparing) {
            preparing = Promise.all([loadQr(), ...tasks.map((t) => t.prepare())])
                .catch(() => {})
                .then(() => { preparing = null; });
        }
        return preparing;
    }

    const readyToPrint = () => !!window.qrcode && tasks.every((t) => t.ready());

    function initPrintIntent() {
        let waiting = false;

        document.addEventListener("keydown", (event) => {
            if (event.key === "Meta" || event.key === "Control") {
                prepareForPrint();
                return;
            }
            if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "p") return;
            if (readyToPrint()) return; // let the browser print as usual
            event.preventDefault();
            if (waiting) return;
            waiting = true;
            document.documentElement.style.cursor = "progress";
            withTimeout(prepareForPrint(), 3000).then(() => {
                document.documentElement.style.cursor = "";
                waiting = false;
                window.print();
            });
        });

        // Heading for the browser's menus.
        document.addEventListener("mouseout", (event) => {
            if (!event.relatedTarget && event.clientY <= 0) prepareForPrint();
        });

    }

    // ===================================
    // Album pages
    // ===================================
    function initPhotobook() {
        // `gallery` is the top-level const each album page declares.
        if (typeof gallery === "undefined" || !document.querySelector(".gallery-shell")) return;

        // The book prints the grid's thumbnails (1200px — plenty for a small
        // photobook, and usually cached already), and only fetches them once
        // printing is on its way; see "Getting ready to print".
        const thumb = (file) => gallery.basePath + "thumbs/" + file;
        const total = gallery.images.length;
        const ratios = new Array(total).fill(0);
        const book = hiddenEl("div");
        book.id = "printBook";

        // Cover
        const cover = el("section", "book-cover");
        cover.appendChild(el("p", "book-kicker", "Photographs"));
        if (total) {
            const coverImg = el("img");
            coverImg.dataset.src = thumb(gallery.images[0]);
            coverImg.alt = "";
            cover.appendChild(coverImg);
        }
        cover.appendChild(el("h1", null, gallery.title));
        if (gallery.description) cover.appendChild(el("p", "book-description", gallery.description));
        cover.appendChild(el("p", "book-byline", `Christopher Lam · ${total} photographs`));

        // Pages — rebuilt once every photo's shape is known.
        const pages = el("div", "book-pages");

        function photo(i) {
            const figure = el("figure");
            if (ratios[i]) figure.style.setProperty("--ratio", ratios[i]);
            const img = el("img");
            img.dataset.src = thumb(gallery.images[i]);
            if (book.dataset.loaded) img.src = img.dataset.src;
            img.alt = `${gallery.title} photo ${i + 1}`;
            const folio = el("figcaption", "book-folio");
            folio.append(el("span", "book-folio-title", gallery.title), el("span", null, `${pad(i + 1)} / ${pad(total)}`));
            figure.append(img, folio);
            return figure;
        }

        // Two horizontals in a row share a page; everything else gets its own.
        function layout() {
            const wide = (i) => i < total && ratios[i] > 1.2;
            pages.replaceChildren();
            for (let i = 0; i < total; ) {
                const pair = wide(i) && wide(i + 1);
                const page = el("section", pair ? "book-page book-page--pair" : "book-page");
                page.appendChild(photo(i));
                if (pair) page.appendChild(photo(i + 1));
                pages.appendChild(page);
                i += pair ? 2 : 1;
            }
        }

        layout();
        Promise.all(gallery.images.map((file, i) => new Promise((resolve) => {
            const probe = new Image();
            probe.onload = () => { ratios[i] = probe.naturalWidth / probe.naturalHeight; resolve(); };
            probe.onerror = resolve;
            probe.src = thumb(file);
        }))).then(layout);

        // A small QR back to the album sits at the foot of the cover.
        const coverFoot = el("div", "book-cover-foot");
        const coverQr = el("div", "book-cover-qr");
        const coverFootText = el("div");
        coverFootText.append(el("p", "book-byline", shortUrl(pageUrl())), el("p", "motto", "Ad Astra per Aspera"));
        coverFoot.append(coverQr, coverFootText);
        cover.appendChild(coverFoot);

        book.append(cover, pages);
        document.body.appendChild(book);

        const bookImages = () => Array.from(book.querySelectorAll("img[data-src]"));
        const loadBook = () => {
            book.dataset.loaded = "true";
            bookImages().forEach((img) => { if (!img.getAttribute("src")) img.src = img.dataset.src; });
        };
        tasks.push({
            prepare: () => {
                loadBook();
                return withTimeout(Promise.all(bookImages().map((img) => img.decode().catch(() => {}))), 2500);
            },
            ready: () => !!book.dataset.loaded && bookImages().every((img) => img.complete),
        });
        // An unprepared print still asks for them; some may come out blank.
        window.addEventListener("beforeprint", loadBook);

        // Single-photo print: caption the open lightbox, and pick the sheet's
        // orientation from the photo's.
        const lightbox = document.getElementById("lightbox");
        const lightboxImg = lightbox && lightbox.querySelector("img");
        const caption = hiddenEl("div", "print-caption");
        const captionTitle = el("span", "print-caption-title");
        const captionNumber = el("span");
        caption.append(captionTitle, captionNumber);
        if (lightbox) lightbox.appendChild(caption);

        window.addEventListener("beforeprint", () => {
            coverQr.replaceChildren(qrNode(pageUrl()));

            if (!lightbox || !lightbox.classList.contains("active") || !lightboxImg.src) return;

            // The caption comes from the file name, so it's right even if the
            // photo hasn't finished loading; shape and orientation need it loaded.
            const file = decodeURIComponent(new URL(lightboxImg.src).pathname.split("/").pop());
            const index = gallery.images.indexOf(file);
            captionTitle.textContent = gallery.title;
            captionNumber.textContent = (index >= 0 ? `No. ${pad(index + 1)} of ${pad(total)} · ` : "") + "Christopher Lam";

            const w = lightboxImg.naturalWidth;
            const h = lightboxImg.naturalHeight;
            document.body.classList.toggle("print-landscape", w > h);
            if (w) lightbox.style.setProperty("--ratio", w / h);
            else lightbox.style.removeProperty("--ratio");
        });
    }

    // ===================================
    // Project pages and log posts: references + QR codes
    // ===================================
    function initPrintRefs() {
        const scope = document.getElementById("projectGrid") || document.getElementById("post");
        if (!scope) return;
        const isProject = scope.id === "projectGrid";
        const isLog = scope.classList.contains("project--log");
        const textLinks = isProject
            ? "#projectLabel a, #projectSummary a, #projectNotes a, #projectMeta a, #projectLogEntries a"
            : "a";

        // Rebuilt on every print: log entries and posts arrive by fetch.
        window.addEventListener("beforeprint", () => {
            scope.querySelectorAll(".print-ref").forEach((n) => n.remove());
            document.querySelectorAll(".print-links").forEach((n) => n.remove());

            const refs = [];
            const numbers = new Map();
            function ref(url, label, kind) {
                if (!numbers.has(url)) {
                    refs.push({ url, label, kind });
                    numbers.set(url, refs.length);
                }
                return hiddenEl("sup", "print-ref", String(numbers.get(url)));
            }

            scope.querySelectorAll(textLinks).forEach((a) => {
                const href = a.getAttribute("href");
                if (!href || /^(#|mailto:|tel:|javascript:)/i.test(href)) return;
                a.after(ref(a.href, a.textContent.trim() || "Link", "Link"));
            });

            scope.querySelectorAll("video").forEach((video) => {
                const source = video.querySelector("source");
                const src = video.currentSrc || video.src || (source && source.src);
                if (!src) return;
                const figure = video.closest("figure");
                const cap = figure && figure.querySelector("figcaption");
                const label = video.getAttribute("aria-label") || (cap && cap.textContent.trim()) || "Video";
                const sup = ref(src, label, "Video");
                if (cap) cap.appendChild(sup);
            });

            scope.querySelectorAll("iframe[src]").forEach((frame) => {
                const sup = ref(frame.src, frame.title || "Embedded document", "Document");
                const doc = frame.closest(".project-doc");
                const meta = doc && doc.querySelector(".doc-meta");
                if (meta) meta.appendChild(sup);
            });

            // A project page also points back to itself.
            if (isProject) {
                refs.push({
                    url: pageUrl(),
                    label: isLog ? "The full log online" : "This project online",
                    kind: "Page",
                });
            }

            if (!refs.length) return;

            const section = hiddenEl("section", "print-links");
            if (!isProject) section.appendChild(el("p", "print-links-label", "Links"));
            refs.forEach((r, i) => {
                const item = el("div", "print-link");
                const text = el("div", "print-link-text");
                const kind = r.kind === "Page" ? r.kind : `${i + 1} · ${r.kind}`;
                text.append(el("span", "print-link-kind", kind), el("span", "print-link-label", r.label), el("span", "print-link-url", shortUrl(r.url)));
                item.append(qrNode(r.url), text);
                section.appendChild(item);
            });

            // Placed where there's room on the first sheet: inside the hero's
            // figure (so picture and codes stay together), under the text if
            // there's no hero, or ahead of a log's entries.
            const hero = scope.querySelector("#projectHero");
            const info = scope.querySelector("#projectInfo");
            const entries = scope.querySelector("#projectLogEntries");
            if (hero) hero.appendChild(section);
            else if (info) info.appendChild(section);
            else if (entries) entries.prepend(section);
            else if (isProject) scope.appendChild(section);
            else scope.after(section);

            // Native video controls would print as a player bar over the poster.
            scope.querySelectorAll("video[controls]").forEach((video) => {
                video.removeAttribute("controls");
                video.dataset.printControls = "";
            });
        });

        window.addEventListener("afterprint", () => {
            scope.querySelectorAll("video[data-print-controls]").forEach((video) => {
                video.setAttribute("controls", "");
                delete video.dataset.printControls;
            });
        });
    }

    // ===================================
    // projects.html
    // ===================================
    // The address can choose what goes in, which is how tools/portfolio.py
    // drives it:
    //   ?projects=tally,ledLamp   these, in this order, whatever the filters say
    //   ?title=Selected+Work      instead of "Portfolio"
    //   ?sheet=letter+landscape   the paper, instead of the print dialog's
    function initPortfolio() {
        const list = document.getElementById("projectList");
        if (!list) return;

        const params = new URLSearchParams(location.search);
        const chosen = (params.get("projects") || "").split(",").map((s) => s.trim()).filter(Boolean);
        const title = params.get("title") || "Portfolio";
        const sheet = params.get("sheet") || "";
        if (/^(letter|a4) (portrait|landscape)$/.test(sheet)) {
            document.head.appendChild(el("style", null, `@page { size: ${sheet}; }`));
        }

        // Someone at the print dialog shouldn't wait long; the script can.
        const patience = sheet ? 30000 : 2500;

        // Printed addresses and QR codes always lead to the live site.
        const publicUrl = (url) => (url.startsWith(location.origin) ? "https://www.clbears.com" + url.slice(location.origin.length) : url);
        const slugOf = (a) => a.getAttribute("href").split("/").pop().replace(/\.html$/, "");

        // href -> details pulled from the project's own page (spec, summary, hero).
        const details = new Map();
        const pending = new Map();
        let rebuildTimer = 0;

        function parseDetails(html, url) {
            const doc = new DOMParser().parseFromString(html, "text/html");
            const text = (node) => (node ? node.textContent.replace(/\u2197/g, "").replace(/\s+/g, " ").trim() : "");
            // "View the full issue" says nothing on paper; the QR code does it.
            const onlyLink = (p) => { const a = p.querySelector("a"); return !!a && text(a) === text(p); };
            const hero = doc.querySelector("#projectHero img") || doc.querySelector("#projectHero video[poster]");
            const heroSrc = hero && (hero.getAttribute("src") && hero.tagName === "IMG" ? hero.getAttribute("src") : hero.getAttribute("poster"));
            return {
                specs: Array.from(doc.querySelectorAll("#projectLabel dt")).map((dt) => [text(dt), text(dt.nextElementSibling)]),
                summary: Array.from(doc.querySelectorAll("#projectSummary p")).filter((p) => !onlyLink(p)).map(text).filter(Boolean),
                meta: text(doc.querySelector("#projectMeta")),
                hero: heroSrc ? new URL(heroSrc, url).href : null,
            };
        }

        function fetchDetails(href) {
            if (pending.has(href)) return pending.get(href);
            const url = new URL(href, location.href);
            const local = url.origin === location.origin && url.pathname.endsWith(".html");
            const job = !local
                ? Promise.resolve(null)
                : fetch(url)
                      .then((res) => (res.ok ? res.text() : null))
                      .then((html) => (html ? parseDetails(html, url) : null))
                      .catch(() => null);
            pending.set(href, job.then((d) => {
                details.set(href, d);
                // Details that land after a portfolio was built: rebuild now,
                // not at print time, so its photos have time to load.
                if (document.getElementById("printPortfolio")) {
                    clearTimeout(rebuildTimer);
                    rebuildTimer = setTimeout(render, 150);
                }
                return d;
            }));
            return pending.get(href);
        }

        function parseDate(value) {
            const [y, m, d] = (value || "").split("-").map(Number);
            return y ? new Date(y, (m || 1) - 1, d || 1) : null;
        }

        function projectsShown() {
            const all = Array.from(list.querySelectorAll(":scope > a[data-date]"));
            const shown = chosen.length
                ? chosen.map((slug) => all.find((a) => slugOf(a) === slug)).filter(Boolean)
                : all.filter((a) => !a.classList.contains("filtered-out"));
            return shown
                .map((a) => {
                    // main.js appends a date <span>; the name is the bare text.
                    const name = Array.from(a.childNodes)
                        .filter((n) => n.nodeType === Node.TEXT_NODE)
                        .map((n) => n.textContent)
                        .join("")
                        .trim();
                    const date = parseDate(a.dataset.date);
                    return {
                        name,
                        href: a.getAttribute("href"),
                        url: publicUrl(a.href),
                        date: date ? date.toLocaleDateString("en-US", { month: "short", year: "numeric" }) : "",
                        year: a.dataset.year || (date ? String(date.getFullYear()) : ""),
                        categories: (a.dataset.categories || "")
                            .split(",")
                            .map((c) => c.trim())
                            .filter((c) => c && c !== "important"),
                        course: a.dataset.class || "",
                        preview: a.dataset.preview ? new URL(a.dataset.preview, location.href).href : null,
                    };
                });
        }

        function filterLabel() {
            const category = document.querySelector("#categoryFilters .filter-btn.active");
            const year = document.querySelector("#yearFilters .year-btn.active");
            const parts = [];
            if (category && category.dataset.filter !== "all") parts.push(category.textContent.trim());
            if (year && year.dataset.year !== "all") parts.push(year.textContent.trim());
            return parts.length ? parts.join(" · ") : "All projects";
        }

        // One <img> per photo, reused across rebuilds, so a rebuild at print
        // time never starts a photo loading from scratch.
        const images = new Map();
        function imageFor(src) {
            if (!images.has(src)) {
                const img = el("img");
                img.src = src;
                images.set(src, img);
            }
            return images.get(src);
        }

        // What the portfolio would show right now; unchanged → keep the
        // built one (and its already-loaded images).
        function signature(projects) {
            return JSON.stringify([
                filterLabel(),
                projects.map((p) => p.href),
                projects.filter((p) => details.has(p.href)).length,
                !!window.qrcode,
            ]);
        }

        function render() {
            const projects = projectsShown();
            const sig = signature(projects);
            const old = document.getElementById("printPortfolio");
            if (old && old.dataset.sig === sig) return old;
            if (old) old.remove();

            const root = hiddenEl("div");
            root.id = "printPortfolio";
            root.dataset.sig = sig;

            // Cover + contents
            const cover = el("section", "pf-cover");
            cover.appendChild(el("h1", null, title));
            if (!chosen.length) cover.appendChild(el("p", "pf-label", filterLabel()));
            const printed = new Date().toLocaleDateString("en-US", { month: "long", year: "numeric" });
            cover.appendChild(el("p", "pf-label", `${projects.length} project${projects.length === 1 ? "" : "s"} · ${printed}`));

            const contents = el("ol", "pf-contents");
            projects.forEach((p, i) => {
                const row = el("li");
                row.append(
                    el("span", "pf-num", pad(i + 1)),
                    el("span", null, p.name),
                    el("span", null, p.year),
                    el("span", "pf-cat", p.categories.join(", "))
                );
                contents.appendChild(row);
            });
            cover.appendChild(contents);
            root.appendChild(cover);

            // One page per project, always — print.css fixes its height.
            projects.forEach((p, i) => {
                const d = details.get(p.href) || {};
                const page = el("section", "pf-project");

                const head = el("header", "pf-head");
                head.append(el("span", "pf-num", pad(i + 1)), el("h2", null, p.name));
                page.appendChild(head);

                const meta = [p.date, p.course, p.categories.join(", "), d.meta].filter(Boolean);
                page.appendChild(el("p", "pf-meta", meta.join(" · ")));

                const src = d.hero || p.preview;
                if (src) {
                    const figure = el("figure", "pf-figure");
                    const img = imageFor(src);
                    img.alt = p.name;
                    figure.appendChild(img);
                    page.appendChild(figure);
                }

                const body = el("div", "pf-body");
                if (d.specs && d.specs.length) {
                    const dl = el("dl", "pf-specs");
                    d.specs.forEach(([k, v]) => dl.append(el("dt", null, k), el("dd", null, v)));
                    body.appendChild(dl);
                }
                if (d.summary && d.summary.length) {
                    const summary = el("div", "pf-summary");
                    d.summary.slice(0, 3).forEach((t) => summary.appendChild(el("p", null, t)));
                    body.appendChild(summary);
                }
                if (body.childNodes.length) page.appendChild(body);

                const foot = el("footer", "pf-foot");
                const footText = el("div", "pf-foot-text");
                footText.append(el("span", "pf-label", "Online"), el("span", "pf-url", shortUrl(p.url)));
                foot.append(qrNode(p.url), footText);
                if (i === projects.length - 1) {
                    const colophon = el("p", "pf-colophon", "© " + new Date().getFullYear() + " Christopher Lam. ");
                    colophon.appendChild(el("span", "motto", "Ad Astra per Aspera"));
                    footText.appendChild(colophon);
                }
                page.appendChild(foot);
                root.appendChild(page);
            });

            document.body.appendChild(root);
            return root;
        }

        // Fetch the shown projects' details, build, and let the photos load.
        tasks.push({
            prepare: async () => {
                await loadQr();
                await withTimeout(Promise.all(projectsShown().map((p) => fetchDetails(p.href))), patience);
                const root = render();
                await withTimeout(Promise.all(Array.from(root.querySelectorAll("img")).map((img) => img.decode().catch(() => {}))), patience);
            },
            ready: () => {
                const root = document.getElementById("printPortfolio");
                return !!root
                    && root.dataset.sig === signature(projectsShown())
                    && Array.from(root.querySelectorAll("img")).every((img) => img.complete);
            },
        });

        // A print that arrives unprepared still gets whatever is ready.
        window.addEventListener("beforeprint", render);
    }

    function init() {
        initPrintIntent();
        initPhotobook();
        initPrintRefs();
        initPortfolio();

        // ?printpreview prepares straight away (for checking a print).
        if (new URLSearchParams(location.search).has("printpreview")) prepareForPrint();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
