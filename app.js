/*
 * PDF Metadata Inspector — application logic
 *
 * ES module. Imports { t, applyStaticI18n } from ./i18n.js and translates the
 * static markup on boot. All user-facing strings go through t().
 *
 * Storage: localStorage key 'pdfmeta:theme' (theme preference only).
 * Deps: PDF.js 3.11.174 loaded from cdnjs.cloudflare.com (library + worker),
 * Google Fonts. PDFs are parsed locally — nothing is uploaded.
 */
import { t, applyStaticI18n } from './i18n.js';

applyStaticI18n();

// Everything below lives inside this immediately-invoked function so its
// variables stay private and don't clash with anything else on the page.
(function () {
  "use strict";

  // Point PDF.js at its worker script. The worker is what actually parses
  // the PDF — it runs on a separate thread so the page stays responsive.
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

  /* ============================================================
     Icons
     A lookup table of tiny inline SVG strings, so we can drop icons
     into HTML without repeating the same markup everywhere.
     ============================================================ */
  var ICON = {
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="8" x2="12" y2="13"/><line x1="12" y1="16.5" x2="12.01" y2="16.5"/></svg>',
    dash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="7" y1="12" x2="17" y2="12"/></svg>',
    chev: '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 6 15 12 9 18"/></svg>',
    pages: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="12" height="16" rx="2"/><path d="M8 21h10a2 2 0 0 0 2-2V7"/></svg>',
    drive: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6"/><path d="M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/></svg>',
    tag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20.6 13.4 12 22l-9-9V3h10z"/><circle cx="7.5" cy="7.5" r="1.3"/></svg>',
    shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>',
    lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>'
  };

  /* ============================================================
     DOM refs + helpers
     Grab every element we need once, up front — easier to read than
     calling getElementById over and over later.
     ============================================================ */
  /**
   * Look up a DOM element by id (shorthand for document.getElementById).
   * @param {string} id - element id
   * @returns {HTMLElement|null} the element, or null if not found
   */
  var byId = function (id) { return document.getElementById(id); };
  var root = document.documentElement;

  var dropzone = byId("dropzone");
  var fileInput = byId("fileInput");
  var hero = byId("hero");
  var loadingEl = byId("loading");
  var errorEl = byId("error");
  var reportEl = byId("report");
  var tabsEl = byId("tabs");
  var panelsEl = byId("panels");
  var noMatchEl = byId("noMatch");
  var searchInput = byId("searchInput");
  var toastEl = byId("toast");
  var toastMsgEl = byId("toastMsg");
  var overlay = byId("dropOverlay");

  var lastReport = null; // the finished JSON report, kept for copy/download
  var busy = false;      // true while a file is being processed (blocks re-entry)
  var activeTab = "overview"; // which report tab is currently selected
  var model = null;      // the parsed report data used to render the UI

  // Map of characters that are special in HTML → their safe escaped versions.
  var ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  /**
   * Escape user-controlled text before putting it into HTML, so a filename
   * or metadata value containing < or " can't inject markup into the page.
   * @param {*} value - any value; null/undefined become ""
   * @returns {string} HTML-safe string
   */
  function esc(value) {
    return String(value === undefined || value === null ? "" : value).replace(/[&<>"']/g, function (c) {
      return ESC[c];
    });
  }

  /**
   * Return a promise that resolves after `ms` milliseconds — used to let the
   * loading screen paint between steps so it doesn't freeze on one message.
   * @param {number} [ms] - delay in milliseconds (default 30)
   * @returns {Promise<void>} resolves after the delay
   */
  function tick(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms || 30); });
  }

  /**
   * Turn a byte count into a friendly "1.4 MB" / "850 KB" string.
   * @param {number} n - byte count
   * @returns {string} formatted size, or "" for null/undefined
   */
  function fmtBytes(n) {
    if (!n && n !== 0) return "";
    if (n < 1024) return n + " B";
    var units = ["KB", "MB", "GB", "TB"];
    var i = -1;
    do { n /= 1024; i++; } while (n >= 1024 && i < units.length - 1);
    return n.toFixed(n >= 100 ? 0 : 1) + " " + units[i];
  }

  /**
   * Format a millisecond timestamp as a localized date+time string.
   * @param {number} ts - epoch milliseconds
   * @returns {string} localized date string, or "—" on failure
   */
  function fmtDate(ts) {
    try {
      return new Date(ts).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    } catch (e) {
      return "—";
    }
  }

  /**
   * Parse a PDF date string and return a human-readable local time string.
   * Handles the PDF "D:20240301101200+02'00'" format (with optional timezone
   * offset) and plain ISO dates from XMP packets.
   * @param {string} raw - raw date string from Info dict or XMP
   * @returns {string} localized date+time, the input if unparseable, "" if empty
   */
  function fmtPdfDate(raw) {
    if (!raw) return "";
    var s = String(raw).trim();

    // XMP dates are ISO 8601 (e.g. 2024-03-01T10:12:00+02:00)
    if (s.charAt(0) !== "D") {
      var iso = new Date(s);
      if (!isNaN(iso.getTime()) && /^\d{4}-\d{2}-\d{2}/.test(s)) {
        return iso.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
      }
      return s;
    }

    var m = s.match(/^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(?:([Zz+\-])(\d{2})'?(?:(\d{2})'?)?)?/);
    if (!m) return s;
    var y = +m[1], mo = +(m[2] || 1), d = +(m[3] || 1);
    var h = +(m[4] || 0), mi = +(m[5] || 0), se = +(m[6] || 0);
    var base = Date.UTC(y, mo - 1, d, h, mi, se);
    if (isNaN(base)) return s;
    var sign = m[7];
    var offsetMin = 0;
    if (sign && sign !== "Z" && sign !== "z") {
      offsetMin = (+(m[8] || 0) * 60 + +(m[9] || 0)) * (sign === "-" ? -1 : 1);
    }
    var instant = base - offsetMin * 60000;
    try {
      return new Date(instant).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    } catch (e) {
      return s;
    }
  }

  /**
   * Show a small notification that disappears after ~2 seconds.
   * @param {string} message - text to display
   * Side effect: shows #toast and schedules its hiding; cancels any pending toast.
   */
  function toast(message) {
    toastMsgEl.textContent = message;
    toastEl.classList.add("show");
    clearTimeout(toast._t); // cancel any toast timer already running
    toast._t = setTimeout(function () { toastEl.classList.remove("show"); }, 2200);
  }

  /* ============================================================
     Theme
     The theme was already applied by a tiny script in <head> (so the page
     doesn't flash the wrong colors). Here we just handle the toggle button.
     ============================================================ */
  var themeBtn = byId("themeToggle");
  /**
   * Update the theme button's label/tooltip to describe what clicking will do.
   * Side effect: writes aria-label/title attributes from the current theme.
   */
  function syncTheme() {
    var dark = root.dataset.theme !== "light";
    var label = dark ? t("theme.toLight") : t("theme.toDark");
    themeBtn.setAttribute("aria-label", label);
    themeBtn.setAttribute("title", label);
  }
  themeBtn.addEventListener("click", function () {
    var next = root.dataset.theme === "light" ? "dark" : "light";
    root.dataset.theme = next; // flip the theme attribute on <html>
    // Remember the choice (try/catch because localStorage can fail in private mode).
    try { localStorage.setItem("pdfmeta:theme", next); } catch (e) {}
    syncTheme();
  });
  syncTheme();

  /* ============================================================
     Views
     The page has four "screens" — hero (upload), loading, error, report —
     and only one is visible at a time. showView() toggles them.
     ============================================================ */
  /**
   * Switch which of the four page views (hero/loading/error/report) is visible.
   * @param {string} name - view id: "hero" | "loading" | "error" | "report"
   * Side effects: toggles `hidden` on each view element; scrolls to top unless "report".
   */
  function showView(name) {
    hero.hidden = name !== "hero";
    loadingEl.hidden = name !== "loading";
    errorEl.hidden = name !== "error";
    reportEl.hidden = name !== "report";
    if (name !== "report") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  /**
   * Update the title/subtitle shown on the loading screen.
   * @param {string} title - heading text
   * @param {string} sub - subtitle text
   */
  function setStatus(title, sub) {
    byId("loadTitle").textContent = title;
    byId("loadSub").textContent = sub;
  }

  /**
   * Switch to the error screen with a title and message.
   * @param {string} message - error body text
   * @param {string} [title] - heading; defaults to the generic error title
   */
  function showError(message, title) {
    byId("errTitle").textContent = title || t("err.title");
    byId("errMsg").textContent = message;
    showView("error");
  }

  /**
   * Go back to the upload screen and clear all state (report, busy flag,
   * rendered panels, search box, file input).
   */
  function resetView() {
    lastReport = null;
    busy = false;
    model = null;
    fileInput.value = "";
    panelsEl.innerHTML = "";
    tabsEl.innerHTML = "";
    noMatchEl.hidden = true;
    searchInput.value = "";
    showView("hero");
  }

  // "Try again" on the error screen and "New file" on the report both reset.
  byId("errRetry").addEventListener("click", resetView);
  byId("newBtn").addEventListener("click", resetView);

  /* ============================================================
     Password dialog
     When a PDF is encrypted, PDF.js pauses and asks for the password via
     onPassword. We can't show a native prompt mid-parse, so we pop our own
     <dialog> and "resume" PDF.js by calling back with whatever the user typed.
     ============================================================ */
  var pwDialog = byId("pwDialog");
  var pwInput = byId("pwInput");
  var pwError = byId("pwError");
  var pwReason = byId("pwReason");
  var pwResolve = null; // stores the Promise's resolve function while the dialog is open

  // Submitting the form counts as "user entered a password".
  byId("pwForm").addEventListener("submit", function (e) {
    e.preventDefault(); // stop the page from reloading
    if (!pwInput.value) { pwInput.focus(); return; }
    closePassword(pwInput.value);
  });
  byId("pwCancel").addEventListener("click", function () { closePassword(null); });
  // Pressing Escape on the dialog also cancels.
  pwDialog.addEventListener("cancel", function (e) {
    e.preventDefault();
    closePassword(null);
  });

  /**
   * Finish the password request: resolve the pending Promise with the
   * password (or null if the user cancelled), then close the dialog.
   * @param {string|null} value - password to hand to PDF.js, or null to cancel
   * Side effect: closes #pwDialog and clears pwResolve.
   */
  function closePassword(value) {
    if (pwResolve) {
      var resolve = pwResolve;
      pwResolve = null;
      if (pwDialog.open) pwDialog.close();
      resolve(value);
    }
  }

  /**
   * Show the password dialog and return a Promise that resolves with the
   * password the user types (or null on cancel).
   * @param {boolean} incorrect - true to show the "wrong password" message for retries
   * @returns {Promise<string|null>} resolves on submit/cancel
   * Side effects: stores resolve in pwResolve, resets the input, focuses it.
   */
  function askPassword(incorrect) {
    return new Promise(function (resolve) {
      pwResolve = resolve;
      pwError.hidden = !incorrect;
      pwReason.textContent = incorrect
        ? t("pw.reasonBad")
        : t("pw.reason");
      pwInput.value = "";
      if (!pwDialog.open) pwDialog.showModal();
      setTimeout(function () { pwInput.focus(); }, 40);
    });
  }

  /* ============================================================
     XMP parsing
     XMP is XML-based metadata. Rather than depend on namespaces, we walk
     every XML element and collect the ones that have text content.
     ============================================================ */
  /**
   * Turn an XMP XML string into a flat, de-duplicated list of {name, value}
   * pairs. Walks every element: leaf elements become pairs, <li> containers
   * are joined with ", ". Returns [] on malformed XML.
   * @param {string} xmlText - raw XMP packet XML
   * @returns {Array<{name: string, value: string}>}
   */
  function xmpElements(xmlText) {
    var out = [];
    try {
      // DOMParser turns the XML text into a real DOM we can query.
      var doc = new DOMParser().parseFromString(xmlText, "application/xml");
      if (doc.querySelector("parsererror")) return out; // malformed XML → empty list
      var skip = ["xmpmeta", "rdf", "Description", "li", "Seq", "Alt", "Bag"];
      var containers = ["li", "Seq", "Alt", "Bag"];
      var all = doc.getElementsByTagName("*"); // every element in the document
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        var ln = el.localName; // tag name without the namespace prefix
        if (skip.indexOf(ln) !== -1) continue;

        // Leaf elements (no children) are simple key/value pairs.
        if (el.children.length === 0) {
          var text = (el.textContent || "").trim();
          if (text) out.push({ name: ln, value: text });
          continue;
        }

        // Arrays (rdf:Alt / Seq / Bag) are stored as nested containers.
        var descendants = el.getElementsByTagName("*");
        var structured = false;
        for (var d = 0; d < descendants.length; d++) {
          if (containers.indexOf(descendants[d].localName) === -1) { structured = true; break; }
        }
        if (structured) continue; // has real nested structure — skip it here

        // Otherwise collect the <li> items into one comma-joined value.
        var items = [];
        for (var e = 0; e < descendants.length; e++) {
          if (descendants[e].localName === "li") {
            var item = (descendants[e].textContent || "").trim();
            if (item) items.push(item);
          }
        }
        var value = items.length ? items.join(", ") : (el.textContent || "").trim();
        if (value) out.push({ name: ln, value: value });
      }
    } catch (e) {}
    // De-duplicate by name (XMP can repeat properties across namespaces).
    var seen = new Set();
    return out.filter(function (f) {
      if (seen.has(f.name)) return false;
      seen.add(f.name);
      return true;
    });
  }

  /**
   * Pretty-print the raw XMP XML by re-serializing it with newlines
   * between tags, for the "Raw XMP packet" disclosure.
   * @param {string} xmlText - raw XMP packet XML
   * @returns {string} formatted XML; the input unchanged on parse failure
   */
  function prettyXml(xmlText) {
    try {
      var doc = new DOMParser().parseFromString(xmlText, "application/xml");
      if (doc.querySelector("parsererror")) return xmlText;
      return new XMLSerializer().serializeToString(doc).replace(/></g, ">\n<");
    } catch (e) {
      return xmlText;
    }
  }

  /**
   * Normalize however pdf.js hands us the XMP packet (Metadata object,
   * Uint8Array, or ArrayBuffer view) into a plain string.
   * @param {*} meta - value of meta.metadata from pdf.js getMetadata()
   * @returns {string} decoded XMP XML, or "" if unavailable
   */
  function readMetadata(meta) {
    if (!meta) return "";
    try {
      if (typeof meta.getRaw === "function") {
        var raw = meta.getRaw();
        if (typeof raw === "string" && raw.length) return raw;
        if (raw && raw.length) return new TextDecoder("utf-8").decode(raw);
      }
      if (meta instanceof Uint8Array) return new TextDecoder("utf-8").decode(meta);
      if (ArrayBuffer.isView(meta)) {
        return new TextDecoder("utf-8").decode(new Uint8Array(meta.buffer, meta.byteOffset, meta.byteLength));
      }
    } catch (e) {}
    return "";
  }

  // pdf.js adds flags to the info object that are not document Info entries —
  // these keys are computed by pdf.js, not real PDF metadata.
  var SYNTHETIC_INFO = [
    "PDFFormatVersion", "EncryptFilterName", "IsLinearized",
    "IsAcroFormPresent", "IsXFAPresent", "IsCollectionPresent", "IsSignaturesPresent"
  ];

  /**
   * Copy only the real document-info entries (non-empty, non-synthetic) into a
   * fresh object, so the report shows genuine PDF metadata.
   * @param {Object} info - raw info dictionary from pdf.js getMetadata()
   * @returns {Object} filtered {key: value} map
   */
  function filterInfo(info) {
    var out = {};
    Object.keys(info).forEach(function (key) {
      if (key.startsWith("__")) return; // internal pdf.js fields start with __
      if (SYNTHETIC_INFO.indexOf(key) !== -1) return;
      var value = info[key];
      if (value === undefined || value === null || value === "") return;
      out[key] = value;
    });
    return out;
  }

  /**
   * Guess a paper name ("Letter", "A4", …) from page dimensions in points.
   * @param {number} w - page width in points
   * @param {number} h - page height in points
   * @returns {string} paper name, or "" if no standard size matches
   */
  function paperName(w, h) {
    /**
     * Treat measurements within 6pt as equal, tolerating rounding.
     * @param {number} a - first measurement
     * @param {number} b - second measurement
     * @returns {boolean} true if |a - b| <= 6
     */
    var near = function (a, b) { return Math.abs(a - b) <= 6; };
    if (near(w, 612) && near(h, 792)) return "Letter";
    if (near(w, 595) && near(h, 842)) return "A4";
    if (near(w, 612) && near(h, 1008)) return "Legal";
    if (near(w, 420) && near(h, 595)) return "A5";
    if (near(w, 1224) && near(h, 1584)) return "Tabloid";
    return "";
  }

  /* ============================================================
     Rendering helpers
     These functions turn plain data into the HTML strings that make up
     the report. Everything user-controlled passes through esc() first.
     ============================================================ */
  /**
   * Make a simple {label, value} record; opts.mono/group are display hints.
   * @param {string} label - field label
   * @param {*} value - field value (null/"" render as "not set")
   * @param {Object} [opts] - {mono?: boolean, group?: string}
   * @returns {Object} row record consumed by rowsHTML()/listOf()
   */
  function row(label, value, opts) {
    opts = opts || {};
    return { label: label, value: value, mono: !!opts.mono, group: opts.group };
  }

  /**
   * Turn a list of row() records into one big HTML definition-list string.
   * Each row gets a hidden data-search attribute so the filter box can find it.
   * @param {Array<Object>} list - row() records (null entries are skipped)
   * @returns {string} <dl class="rows">…</dl> HTML; all values escaped via esc()
   */
  function rowsHTML(list) {
    var html = "";
    list.forEach(function (r) {
      if (!r) return;
      // "group" rows render as section headers instead of key/value pairs.
      if (r.group) {
        html += '<div class="row-group">' + esc(r.group) + "</div>";
        return;
      }
      var empty = r.value === undefined || r.value === null || r.value === "";
      var value = empty ? "" : String(r.value);
      html +=
        '<div class="row' + (empty ? " is-empty" : "") + '" data-search="' +
        esc((r.label + " " + value).toLowerCase()) + '">' + // searchable text
          '<span class="k">' + esc(r.label) + "</span>" +
          '<span class="v' + (r.mono ? " mono" : "") + '">' +
            (empty ? "<em>" + esc(t("row.notSet")) + "</em>" : esc(value)) +
          "</span>" +
          (empty
            ? '<span class="copy" aria-hidden="true"></span>' // spacer keeps alignment
            : '<button class="copy" type="button" data-copy="' + esc(value) +
              '" aria-label="' + esc(t("copy.aria", { label: r.label })) +
              '" title="' + esc(t("copy.title")) + '" data-clbl="' + esc(r.label) + '">' + ICON.copy + "</button>") +
        "</div>";
    });
    return '<dl class="rows">' + html + "</dl>";
  }

  /**
   * rowsHTML, but first drop rows that have no value — used for "quick look" lists.
   * @param {Array<Object>} list - row() records
   * @returns {string} HTML containing only valued rows (group headers kept)
   */
  function listOf(list) {
    return rowsHTML(list.filter(function (r) { return r && (r.group || (r.value !== undefined && r.value !== null && r.value !== "")); }));
  }

  /**
   * The "nothing here" placeholder box (icon + title + subtitle).
   * @param {string} title - heading text
   * @param {string} sub - supporting text
   * @returns {string} HTML for an .empty placeholder
   */
  function emptyState(title, sub) {
    return '<div class="empty">' + ICON.file + "<strong>" + esc(title) + "</strong><span>" + esc(sub) + "</span></div>";
  }

  /**
   * One row of the "Metadata health" checklist.
   * @param {"ok"|"warn"|"idle"} state - ok = green check, warn = amber, idle = gray dash
   * @param {string} label - check name
   * @param {string} hint - explanation text
   * @returns {string} <li class="check …"> HTML
   */
  function checkRow(state, label, hint) {
    var icon = state === "ok" ? ICON.check : state === "warn" ? ICON.warn : ICON.dash;
    return '<li class="check ' + state + '">' +
      '<span class="check-ico" aria-hidden="true">' + icon + "</span>" +
      '<span class="check-text"><strong>' + esc(label) + "</strong><span>" + esc(hint) + "</span></span>" +
      "</li>";
  }

  /* ============================================================
     File handling
     ============================================================ */
  // Clicking the dropzone opens the hidden file picker — except when the
  // click landed on the file input itself (which would double-trigger).
  dropzone.addEventListener("click", function (e) {
    if (e.target === fileInput) return;
    fileInput.click();
  });
  // Keyboard users can press Enter/Space on the dropzone to open the picker.
  dropzone.addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fileInput.click();
    }
  });
  // Fires when the user picks a file in the OS dialog.
  fileInput.addEventListener("change", function (e) { handleFile(e.target.files[0]); });

  // Drag-over the dropzone: highlight it. preventDefault is required —
  // without it the browser would open the dropped file instead.
  ["dragenter", "dragover"].forEach(function (ev) {
    dropzone.addEventListener(ev, function (e) {
      e.preventDefault();
      dropzone.classList.add("drag");
    });
  });
  ["dragleave", "drop"].forEach(function (ev) {
    dropzone.addEventListener(ev, function (e) {
      e.preventDefault();
      dropzone.classList.remove("drag");
    });
  });

  // --- Window-level drag & drop: dropping a file ANYWHERE on the page works ---
  var dragDepth = 0; // counts nested dragenter/dragleave so the overlay stays
                     // visible while moving between child elements
  /**
   * Whether a drag/drop event carries OS files (checks dataTransfer.types).
   * @param {DragEvent} e - drag event
   * @returns {boolean} true if the drag contains files
   */
  function hasFiles(e) {
    var types = e.dataTransfer && e.dataTransfer.types;
    if (!types) return false;
    for (var i = 0; i < types.length; i++) {
      if (types[i] === "Files") return true;
    }
    return false;
  }
  window.addEventListener("dragenter", function (e) {
    if (!hasFiles(e)) return;
    dragDepth++;
    overlay.classList.add("on"); // show the "drop anywhere" overlay
  });
  window.addEventListener("dragleave", function () {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) overlay.classList.remove("on");
  });
  window.addEventListener("dragover", function (e) {
    if (hasFiles(e)) e.preventDefault(); // required to allow dropping
  });
  window.addEventListener("drop", function (e) {
    dragDepth = 0;
    overlay.classList.remove("on");
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
  });

  // Flags used while processing a password-protected PDF.
  var neededPassword = false;
  var passwordTries = 0;
  var passwordCancelled = false;

  /**
   * The main pipeline: validate → hash → sniff header → parse with PDF.js →
   * extract Info dict + XMP + page stats → build the report model → render.
   * Sets `busy` while running; drives the loading/error/report views.
   * @param {File} file - the PDF file chosen by the user
   * Side effects: reads file bytes, fills `model`/`lastReport`, renders the report.
   * Thrown/handled internally: PDF.js errors are mapped to friendly error screens.
   */
  async function handleFile(file) {
    if (!file || busy) return; // ignore clicks while a file is already loading

    // Quick sanity check: the name or MIME type should say "PDF".
    var lower = (file.name || "").toLowerCase();
    if (!lower.endsWith(".pdf") && file.type !== "application/pdf") {
      showError(t("err.notPdfMsg"), t("err.notPdfTitle"));
      return;
    }

    // Reset all per-file state, then show the loading screen.
    busy = true;
    neededPassword = false;
    passwordTries = 0;
    passwordCancelled = false;
    lastReport = null;
    showView("loading");
    setStatus(t("status.reading"), t("status.hashing"));
    await tick(60); // let the loading screen paint before heavy work begins

    try {
      var buf = await file.arrayBuffer(); // read the whole file into memory

      // Compute a SHA-256 fingerprint so users can verify the file's identity.
      var sha256 = "";
      try {
        var digest = await crypto.subtle.digest("SHA-256", buf);
        sha256 = Array.prototype.map
          .call(new Uint8Array(digest), function (b) { return b.toString(16).padStart(2, "0"); })
          .join("");
      } catch (e) {}

      // Sniff the first 2 KB for the "%PDF-x.y" header and the /Linearized
      // flag — cheaper than asking PDF.js for things it doesn't expose.
      var headText = new TextDecoder("latin1").decode(new Uint8Array(buf.slice(0, 2048)));
      var verMatch = headText.match(/%PDF-(\d\.\d)/);
      var pdfVersion = verMatch ? verMatch[1] : "";
      var linearized = /\/Linearized\b/.test(headText);

      setStatus(t("status.parsing"), t("status.parsingSub"));
      await tick(40);

      // Hand the bytes to PDF.js. isEvalSupported:false is a security measure —
      // it stops the PDF's embedded JavaScript from running in our page.
      var loadingTask = pdfjsLib.getDocument({
        data: new Uint8Array(buf),
        isEvalSupported: false
      });
      /**
       * PDF.js callback fired when a password is needed or was wrong.
       * Shows our dialog, then calls `callback` with the password (or aborts).
       * @param {Function} callback - pdf.js resume function; pass the password
       * @param {number} reason - 1 = NEED_PASSWORD, 2 = INCORRECT_PASSWORD
       */
      loadingTask.onPassword = function (callback, reason) {
        neededPassword = true;
        // 2 = INCORRECT_PASSWORD (1 = NEED_PASSWORD)
        var incorrect = reason === 2 || passwordTries > 0;
        passwordTries++;
        askPassword(incorrect).then(function (pw) {
          if (pw === null) {
            // Abort instead of calling back with null: pdf.js retries forever on null.
            passwordCancelled = true;
            try { loadingTask.destroy(); } catch (e) {}
            showError(t("err.pwMsg"), t("err.pwTitle"));
            busy = false;
            return;
          }
          callback(pw); // give PDF.js the password and let it continue
        });
      };
      var pdf = await loadingTask.promise; // resolves once the doc is open

      // Pull the two metadata sources: the classic /Info dictionary and XMP.
      var meta = {};
      try { meta = (await pdf.getMetadata()) || {}; } catch (e) {}
      var info = filterInfo(meta.info || {});
      var xmpRaw = readMetadata(meta.metadata);

      // "Tagged" means the PDF has a structure tree for accessibility tools.
      var marked = null;
      try {
        var markInfo = await pdf.getMarkInfo();
        if (markInfo && typeof markInfo.Marked === "boolean") marked = markInfo.Marked;
      } catch (e) {}

      setStatus(t("status.inspecting"), t("status.measuring"));
      var numPages = pdf.numPages;
      var scanCount = Math.min(numPages, 300); // cap the scan so huge PDFs stay fast
      var sizes = new Map();      // page-size label → how many pages have it
      var rotations = new Map();  // rotation angle → how many pages have it
      var firstPageSize = "";

      // Visit each page (up to the cap) and record its dimensions + rotation.
      for (var i = 1; i <= scanCount; i++) {
        try {
          var page = await pdf.getPage(i);
          var vp = page.getViewport({ scale: 1 }); // scale 1 = points, no zoom
          var w = Math.round(vp.width);
          var h = Math.round(vp.height);
          var name = paperName(w, h);
          var label = w + " × " + h + " pt" + (name ? " · " + name : "");
          sizes.set(label, (sizes.get(label) || 0) + 1);
          var rot = page.rotate || 0;
          rotations.set(rot, (rotations.get(rot) || 0) + 1);
          if (i === 1) firstPageSize = label;
        } catch (e) {} // a single unreadable page shouldn't stop the scan
        if (i % 30 === 0) {
          setStatus(t("status.inspecting"), t("status.pageProgress", { i: i, total: scanCount.toLocaleString() }));
        }
      }

      // Turn the Maps into readable summaries like "612 × 792 pt · Letter (4×), …".
      var sizeStr = Array.from(sizes.entries())
        .sort(function (a, b) { return b[1] - a[1]; })
        .map(function (pair) { return pair[1] > 1 ? pair[0] + " (" + pair[1] + "×)" : pair[0]; })
        .join(", ");
      var rotStr = Array.from(rotations.entries())
        .sort(function (a, b) { return b[1] - a[1]; })
        .map(function (pair) { return pair[0] + "°" + (pair[1] > 1 ? " (" + pair[1] + "×)" : ""); })
        .join(", ");

      /* ---------- XMP fields ---------- */
      // Flatten the XMP packet into {name, value} pairs once, then provide
      // xmpFind() to look up a field by any of several possible names
      // (different producers name the same thing differently).
      var xmpFields = xmpElements(xmpRaw);
      /**
       * Look up an XMP field by any of several possible names — different
       * producers name the same thing differently.
       * @param {string[]} names - candidate element names, in priority order
       * @returns {string} first matching value, or ""
       */
      function xmpFind(names) {
        for (var k = 0; k < names.length; k++) {
          var hit = xmpFields.find(function (f) { return f.name === names[k]; });
          if (hit) return hit.value;
        }
        return "";
      }
      // PDF/A conformance is declared via pdfaid:part / pdfaid:conformance.
      var pdfaidPart = xmpFind(["part"]);
      var pdfaidConf = xmpFind(["conformance"]);
      var isPdfA = !!(pdfaidPart || /pdfaid/i.test(xmpRaw));

      /* ---------- Build model ---------- */
      // Sort the Info dictionary so well-known fields (Title, Author…)
      // come first, then everything else alphabetically.
      var infoEntries = Object.entries(info);
      var preferred = ["Title", "Author", "Subject", "Keywords", "Creator", "Producer", "CreationDate", "ModDate", "Trapped"];
      infoEntries.sort(function (a, b) {
        var ia = preferred.indexOf(a[0]);
        var ib = preferred.indexOf(b[0]);
        if (ia === -1 && ib === -1) return String(a[0]).localeCompare(String(b[0]));
        if (ia === -1) return 1;
        if (ib === -1) return -1;
        return ia - ib;
      });

      // Normalize each Info entry into a display row: dates get formatted,
      // arrays get joined, objects get JSON-stringified.
      var infoRows = infoEntries.map(function (pair) {
        var key = pair[0];
        var val = pair[1];
        if (Array.isArray(val)) val = val.join(", ");
        else if (val instanceof Date) val = fmtDate(val);
        else if (val && typeof val === "object") val = JSON.stringify(val);
        else if (/date$/i.test(key) || /^CreationDate$|^ModDate$/i.test(key)) {
          val = fmtPdfDate(String(val)) || String(val);
        }
        return row(key, val, { mono: /^[a-zA-Z]+ID$/.test(key) }); // *ID fields in monospace
      });

      // "Headline" values for the report — prefer the classic Info dict,
      // fall back to the equivalent XMP field when it's missing.
      var title = info.Title || xmpFind(["title"]);
      var author = info.Author || xmpFind(["creator"]);
      var subject = info.Subject || xmpFind(["description"]);
      var keywords = info.Keywords || xmpFind(["subject", "keywords"]);
      var creatorTool = xmpFind(["CreatorTool"]) || info.Creator || "";
      var producer = info.Producer || xmpFind(["Producer"]) || "";
      var created = fmtPdfDate(info.CreationDate) || fmtPdfDate(xmpFind(["CreateDate"]));
      var modified = fmtPdfDate(info.ModDate) || fmtPdfDate(xmpFind(["ModifyDate"]));

      // A curated shortlist of the most interesting XMP fields for display.
      var xmpCurated = [
        row("Title", xmpFind(["title"])),
        row("Author", xmpFind(["creator"])),
        row("Description", xmpFind(["description"])),
        row("Keywords", xmpFind(["subject", "keywords"])),
        row("Creator tool", xmpFind(["CreatorTool"])),
        row("Create date", fmtPdfDate(xmpFind(["CreateDate"])) || xmpFind(["CreateDate"])),
        row("Modify date", fmtPdfDate(xmpFind(["ModifyDate"])) || xmpFind(["ModifyDate"])),
        row("Metadata date", fmtPdfDate(xmpFind(["MetadataDate"])) || xmpFind(["MetadataDate"])),
        row("Document ID", xmpFind(["DocumentID"])),
        row("Instance ID", xmpFind(["InstanceID"])),
        row("Original document ID", xmpFind(["OriginalDocumentID"])),
        row("PDF/A", pdfaidPart ? "PDF/A-" + pdfaidPart + (pdfaidConf ? pdfaidConf.toLowerCase() : "") : (isPdfA ? "Yes" : "")),
        row("Format", xmpFind(["format"]))
      ].filter(function (r) { return r.value; }); // drop empty rows

      // Every XMP property, alphabetically — for the "all fields" disclosure.
      var allXmpRows = xmpFields
        .slice()
        .sort(function (a, b) { return a.name.localeCompare(b.name); })
        .map(function (f) { return row(f.name, f.value); });

      var xmpPresent = !!xmpRaw;

      // The "model" is one big plain object holding everything the report
      // needs — renderReport() reads from this instead of scattered variables.
      model = {
        file: file,
        sha256: sha256,
        pdfVersion: pdfVersion,
        linearized: linearized,
        numPages: numPages,
        scanCount: scanCount,
        sizes: sizes,
        rotations: rotations,
        sizeStr: sizeStr,
        firstPageSize: firstPageSize,
        rotStr: rotStr,
        info: info,
        infoRows: infoRows,
        xmpRaw: xmpRaw,
        xmpCurated: xmpCurated,
        allXmpRows: allXmpRows,
        xmpPresent: xmpPresent,
        xmpFields: xmpFields,
        pdfaidPart: pdfaidPart,
        pdfaidConf: pdfaidConf,
        isPdfA: isPdfA,
        marked: marked,
        title: title,
        author: author,
        subject: subject,
        keywords: keywords,
        creatorTool: creatorTool,
        producer: producer,
        created: created,
        modified: modified,
        passwordProtected: neededPassword
      };

      setStatus(t("status.building"), t("status.almost"));
      await tick(120);

      renderReport(model);

      // lastReport is a simplified, JSON-friendly snapshot used by the
      // "Copy report" and "Download JSON" buttons.
      lastReport = {
        file: {
          name: file.name,
          size: file.size,
          sizeFormatted: fmtBytes(file.size),
          mimeType: file.type || "application/pdf",
          lastModified: new Date(file.lastModified).toISOString(),
          sha256: sha256,
          pdfVersion: pdfVersion || null,
          linearized: linearized,
          passwordProtected: neededPassword
        },
        pages: numPages,
        pageSizes: Object.fromEntries(sizes),
        rotations: Object.fromEntries(rotations),
        documentInfo: info,
        xmp: Object.fromEntries(xmpFields.map(function (f) { return [f.name, f.value]; })),
        xmpRawPresent: xmpPresent,
        pdfA: isPdfA ? { part: pdfaidPart, conformance: pdfaidConf } : null
      };

      try { pdf.destroy(); } catch (e) {} // free PDF.js resources
      showView("report");
      busy = false;
    } catch (err) {
      if (passwordCancelled) return; // user cancelled the password dialog — already handled
      console.error(err);
      busy = false;
      // Pick a friendly error screen based on what went wrong.
      if (err && err.name === "PasswordException") {
        showError(t("err.pwMsg2"), t("err.pwTitle"));
      } else if (err && err.name === "InvalidPDFException") {
        showError(t("err.invalidMsg"), t("err.invalidTitle"));
      } else {
        showError(t("err.parseFail", { msg: err && err.message ? err.message : String(err) }));
      }
    }
  }

  /* ============================================================
     Report rendering
     renderReport() takes the parsed "model" and builds all the HTML for
     the four tabs: Overview, Document info, XMP, and Structure.
     ============================================================ */
  // The four tabs, in display order.
  var TABS = [
    { id: "overview", label: t("tab.overview") },
    { id: "info", label: t("tab.info") },
    { id: "xmp", label: "XMP" },
    { id: "structure", label: t("tab.structure") }
  ];

  /**
   * Build all the HTML for the four report tabs (Overview, Document info,
   * XMP, Structure) from the parsed model and inject it into the DOM.
   * @param {Object} m - report model built by handleFile()
   * Side effects: fills #fileName/#fileSub/#fileChips/#stats/#tabs/#panels
   * and wires the copy-XML button; ends by calling setTab("overview").
   */
  function renderReport(m) {
    var file = m.file;

    // --- File header: name, subtitle line, and status chips ---
    byId("fileName").textContent = file.name;
    byId("fileName").title = file.name; // tooltip shows the full name if truncated

    // Subtitle: title (if any) · page count · file size.
    var subBits = [];
    if (m.title) subBits.push("“" + m.title + "”");
    subBits.push(t(m.numPages === 1 ? "count.pageOne" : "count.pageMany", { n: m.numPages.toLocaleString() }));
    subBits.push(fmtBytes(file.size));
    byId("fileSub").textContent = subBits.join(" · ");

    // Chips: little pills highlighting notable properties (PDF/A, linearized…).
    var chips = [];
    if (m.pdfaidPart) {
      chips.push('<span class="chip good">' + ICON.check + "PDF/A-" + esc(m.pdfaidPart) + (m.pdfaidConf ? esc(m.pdfaidConf.toLowerCase()) : "") + "</span>");
    }
    if (m.linearized) {
      chips.push('<span class="chip good">' + ICON.check + t("chip.fastweb") + "</span>");
    }
    if (m.marked === true) {
      chips.push('<span class="chip good">' + ICON.check + t("chip.tagged") + "</span>");
    }
    if (m.passwordProtected) {
      chips.push('<span class="chip warn">' + ICON.lock + t("chip.pw") + "</span>");
    }
    if (!chips.length) {
      chips.push('<span class="chip">' + t("chip.standard") + "</span>");
    }
    byId("fileChips").innerHTML = chips.join("");

    /* ---- Stat tiles ---- */
    // Four big numbers at the top: pages, file size, PDF version, compliance.
    var statCompliance = m.pdfaidPart
      ? "PDF/A-" + m.pdfaidPart + (m.pdfaidConf ? m.pdfaidConf.toLowerCase() : "")
      : (m.isPdfA ? "PDF/A" : t("stat.notDeclared"));
    var stats = [
      { label: t("stat.pages"), value: m.numPages.toLocaleString(), icon: ICON.pages, small: false },
      { label: t("stat.size"), value: fmtBytes(file.size), icon: ICON.drive, small: false },
      { label: t("stat.version"), value: m.pdfVersion ? "v" + m.pdfVersion : t("stat.unknown"), icon: ICON.tag, small: false },
      { label: t("stat.compliance"), value: statCompliance, icon: ICON.shield, small: true }
    ];
    byId("stats").innerHTML = stats.map(function (s) {
      return '<div class="stat">' +
        '<div class="label">' + s.icon + esc(s.label) + "</div>" +
        '<div class="value' + (s.small ? " small" : "") + '" title="' + esc(s.value) + '">' + esc(s.value) + "</div>" +
        "</div>";
    }).join("");

    /* ---- Overview ---- */
    // "Quick look" rows show only fields that actually have values.
    var quick = listOf([
      row(t("field.title"), m.title),
      row(t("field.author"), m.author),
      row(t("field.subject"), m.subject),
      row(t("field.keywords"), m.keywords),
      row(t("field.creatorTool"), m.creatorTool),
      row(t("field.producer"), m.producer),
      row(t("field.created"), m.created),
      row(t("field.modified"), m.modified),
      row(t("stat.pages"), m.numPages.toLocaleString()),
      row(t("field.pageSize"), m.firstPageSize)
    ]);
    // Count how many descriptive fields are present, for the panel subtitle.
    var quickCount = [m.title, m.author, m.subject, m.keywords, m.creatorTool, m.producer, m.created, m.modified]
      .filter(Boolean).length;

    // The "Metadata health" checklist — each item is ok / warn / idle.
    var checks = [
      checkRow(m.title ? "ok" : "warn", t("check.title"), m.title ? t("check.titleOk") : t("check.titleWarn")),
      checkRow(m.author ? "ok" : "warn", t("check.author"), m.author ? t("check.authorOk") : t("check.authorWarn")),
      checkRow(m.producer || m.creatorTool ? "ok" : "warn", t("check.software"), m.producer || m.creatorTool || t("check.softwareWarn")),
      checkRow(m.xmpPresent ? "ok" : "idle", t("check.xmp"), m.xmpPresent ? t("check.xmpOk") : t("check.xmpWarn")),
      checkRow(m.isPdfA ? "ok" : "idle", "PDF/A", m.isPdfA ? t("check.pdfaOk") : t("check.pdfaWarn")),
      checkRow(m.linearized ? "ok" : "idle", t("check.fwb"), m.linearized ? t("check.fwbOk") : t("check.fwbWarn")),
      checkRow(m.marked === true ? "ok" : "idle", t("check.tagged"), m.marked === true ? t("check.taggedOk") : t("check.taggedWarn"))
    ].join("");

    var overviewHTML =
      '<div class="split">' +
        '<section class="panel">' +
          '<div class="panel-head"><h2>' + t("panel.summary") + '</h2><span class="panel-sub">' +
            (quickCount ? t(quickCount === 1 ? "count.descOne" : "count.descMany", { n: quickCount }) : t("overview.subFallback")) + "</span></div>" +
          (quickCount
            ? quick
            : emptyState(t("empty.noDesc"), t("empty.noDescSub"))) +
        "</section>" +
        '<div class="stack">' +
          '<section class="panel">' +
            '<div class="panel-head"><h2>' + t("panel.health") + '</h2></div>' +
            '<ul class="checks">' + checks + "</ul>" +
          "</section>" +
          '<aside class="callout">' + t("callout.html") + "</aside>" +
        "</div>" +
      "</div>";

    /* ---- Document info ---- */
    // Every entry from the PDF's classic /Info dictionary.
    var infoHTML =
      '<section class="panel">' +
        '<div class="panel-head"><h2>' + t("panel.infoDict") + '</h2><span class="panel-sub">' +
          (m.infoRows.length ? t(m.infoRows.length === 1 ? "count.entryOne" : "count.entryMany", { n: m.infoRows.length }) : t("sub.empty")) +
        "</span></div>" +
        (m.infoRows.length
          ? rowsHTML(m.infoRows)
          : emptyState(t("empty.noDocInfo"), t("empty.noDocInfoSub"))) +
      "</section>";

    /* ---- XMP ---- */
    // Three possible blocks: curated fields, "all fields" disclosure,
    // and the raw XML disclosure — each only rendered when data exists.
    var xmpBody = "";
    if (m.xmpCurated.length) {
      xmpBody +=
        '<section class="panel">' +
          '<div class="panel-head"><h2>' + t("panel.xmpMeta") + '</h2><span class="panel-sub">' + t(m.xmpCurated.length === 1 ? "count.fieldOne" : "count.fieldMany", { n: m.xmpCurated.length }) + "</span></div>" +
          rowsHTML(m.xmpCurated) +
        "</section>";
    } else if (!m.xmpPresent) {
      xmpBody +=
        '<section class="panel">' +
          '<div class="panel-head"><h2>' + t("panel.xmpMeta") + '</h2></div>' +
          emptyState(t("empty.noXmp"), t("empty.noXmpSub")) +
        "</section>";
    }
    if (m.allXmpRows.length) {
      xmpBody +=
        '<details class="disclosure">' +
          "<summary>" + ICON.chev + t("disc.allXmp", { n: m.allXmpRows.length }) + "</summary>" +
          '<div class="disc-body">' + rowsHTML(m.allXmpRows) + "</div>" +
        "</details>";
    }
    if (m.xmpPresent) {
      xmpBody +=
        '<details class="disclosure">' +
          "<summary>" + ICON.chev + t("disc.rawXmp") + "</summary>" +
          '<div class="disc-body">' +
            '<div class="raw-toolbar"><button class="btn tiny" type="button" id="copyXmlBtn">' + t("btn.copyXml") + "</button></div>" +
            '<pre class="raw">' + esc(prettyXml(m.xmpRaw)) + "</pre>" +
          "</div>" +
        "</details>";
    }

    /* ---- Structure ---- */
    // Two panels: page geometry stats, and file/integrity facts (incl. SHA-256).
    var structureHTML =
      '<div class="split">' +
        '<section class="panel">' +
          '<div class="panel-head"><h2>' + t("panel.pages") + '</h2><span class="panel-sub">' + t("count.totalPages", { n: m.numPages.toLocaleString() }) + "</span></div>" +
          rowsHTML([
            row(t("row.pageCount"), m.numPages.toLocaleString()),
            row(t("row.pagesScanned"), m.scanCount < m.numPages ? t("row.scannedOf", { scanned: m.scanCount, total: m.numPages.toLocaleString() }) : m.numPages.toLocaleString()),
            row(t("row.pageSizes"), m.sizeStr),
            row(t("row.rotations"), m.rotStr || "0°"),
            row(t("row.firstPage"), m.firstPageSize),
            row(t("row.tagged"), m.marked === true ? t("val.yes") : (m.marked === false ? t("val.no") : ""))
          ]) +
        "</section>" +
        '<section class="panel">' +
          '<div class="panel-head"><h2>' + t("panel.fileIntegrity") + '</h2></div>' +
          rowsHTML([
            row(t("row.fileName"), file.name),
            row(t("stat.size"), fmtBytes(file.size)),
            row(t("row.mimeType"), file.type || "application/pdf"),
            row(t("row.lastModified"), file.lastModified ? fmtDate(file.lastModified) : ""),
            row(t("row.headerVersion"), m.pdfVersion ? "%PDF-" + m.pdfVersion : ""),
            row(t("row.linearized"), m.linearized ? t("val.yes") : t("val.no")),
            row("SHA-256", m.sha256, { mono: true })
          ]) +
        "</section>" +
      "</div>";

    // panels maps tab id → the HTML for that tab's content.
    var panels = {
      overview: overviewHTML,
      info: infoHTML,
      xmp: xmpBody || emptyState(t("empty.noXmpMeta"), t("empty.noXmpMetaSub")),
      structure: structureHTML
    };

    // Build the tab buttons. Each gets a count badge where it makes sense
    // (number of Info entries / XMP fields).
    tabsEl.innerHTML = TABS.map(function (tab) {
      var count = "";
      if (tab.id === "info" && m.infoRows.length) count = '<span class="count">' + m.infoRows.length + "</span>";
      if (tab.id === "xmp") {
        var xmpCount = m.allXmpRows.length || (m.xmpPresent ? 1 : 0);
        count = xmpCount ? '<span class="count">' + xmpCount + "</span>" : "";
      }
      var label = tab.id === "info"
        ? '<span class="full">' + esc(tab.label) + '</span><span class="short">' + esc(t("tab.infoShort")) + '</span>'
        : esc(tab.label);
      return '<button class="tab" type="button" role="tab" id="tab-' + tab.id + '" data-tab="' + tab.id +
        '" aria-controls="panel-' + tab.id + '" aria-selected="false" tabindex="-1">' +
        label + count + "</button>";
    }).join("");

    // Build one <section> per tab, all hidden except the one setTab() reveals.
    panelsEl.innerHTML = TABS.map(function (tab) {
      return '<section class="tabpanel" role="tabpanel" id="panel-' + tab.id +
        '" aria-labelledby="tab-' + tab.id + '" hidden>' + panels[tab.id] + "</section>";
    }).join("");

    // Wire up the "Copy XML" button inside the raw-XMP disclosure (if present).
    var copyXmlBtn = byId("copyXmlBtn");
    if (copyXmlBtn) {
      copyXmlBtn.addEventListener("click", function () {
        copyText(m.xmpRaw, t("toast.xmpCopied"));
      });
    }

    searchInput.value = "";
    noMatchEl.hidden = true;
    setTab("overview");
  }

  /* ============================================================
     Tabs + filtering
     ============================================================ */
  // Clicking a tab switches to it. We listen on the container and use
  // event delegation, so it works even though the buttons are re-created
  // every time a new report renders.
  tabsEl.addEventListener("click", function (e) {
    var btn = e.target.closest("[data-tab]");
    if (btn) setTab(btn.dataset.tab);
  });

  // Arrow-key navigation between tabs (standard tablist keyboard pattern).
  tabsEl.addEventListener("keydown", function (e) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    var tabs = Array.prototype.slice.call(tabsEl.querySelectorAll("[data-tab]"));
    var idx = tabs.indexOf(document.activeElement);
    if (idx === -1) return;
    e.preventDefault();
    var next = e.key === "ArrowRight" ? (idx + 1) % tabs.length : (idx - 1 + tabs.length) % tabs.length;
    tabs[next].focus();
    setTab(tabs[next].dataset.tab);
  });

  /**
   * Show one tab's panel and hide the others; also update aria-selected
   * and tabindex so keyboard/screen-reader users know where they are.
   * @param {string} id - tab id: "overview" | "info" | "xmp" | "structure"
   * Side effects: sets activeTab, toggles panel.hidden, re-applies the filter.
   */
  function setTab(id) {
    activeTab = id;
    Array.prototype.forEach.call(tabsEl.querySelectorAll("[data-tab]"), function (btn) {
      var selected = btn.dataset.tab === id;
      btn.setAttribute("aria-selected", selected ? "true" : "false");
      btn.tabIndex = selected ? 0 : -1;
    });
    Array.prototype.forEach.call(panelsEl.querySelectorAll(".tabpanel"), function (panel) {
      panel.hidden = panel.id !== "panel-" + id;
    });
    applyFilter();
  }

  /**
   * Live-filter the rows in the active tab by the search box text.
   * Side effects: toggles row.hidden, opens disclosures containing matches,
   * and shows/hides the "no matches" message.
   */
  function applyFilter() {
    var q = searchInput.value.trim().toLowerCase();
    var panel = byId("panel-" + activeTab);
    if (!panel) return;

    // Hide rows whose searchable text doesn't contain the query.
    var rows = panel.querySelectorAll(".row");
    var visible = 0;
    Array.prototype.forEach.call(rows, function (r) {
      var match = !q || (r.dataset.search || "").indexOf(q) !== -1;
      r.hidden = !match;
      if (match) visible++;
    });

    // Reveal disclosures that contain matches while filtering
    Array.prototype.forEach.call(panel.querySelectorAll("details.disclosure"), function (d) {
      if (q) {
        var has = Array.prototype.some.call(d.querySelectorAll(".row"), function (r) { return !r.hidden; });
        if (has) d.open = true;
      }
    });

    // Show "no matches" only when a query exists and hid every row.
    noMatchEl.hidden = !(q && rows.length > 0 && visible === 0);
  }

  searchInput.addEventListener("input", applyFilter); // fires on every keystroke

  /* ============================================================
     Copy + export
     ============================================================ */
  /**
   * Copy text to the clipboard and confirm with a toast.
   * @param {string} text - text to copy
   * @param {string} [message] - toast message; defaults to "copied"
   * Side effect: writes to navigator.clipboard; shows success/failure toast.
   */
  async function copyText(text, message) {
    try {
      await navigator.clipboard.writeText(text);
      toast(message || t("toast.copied"));
    } catch (e) {
      toast(t("toast.clipFail"));
    }
  }

  // One delegated listener handles every per-row copy button.
  panelsEl.addEventListener("click", function (e) {
    var btn = e.target.closest("button[data-copy]");
    if (!btn) return;
    copyText(btn.dataset.copy, btn.dataset.clbl
      ? t("toast.copiedItem", { label: btn.dataset.clbl.toLowerCase() })
      : t("toast.copied"));
  });

  // "Copy report" puts the whole JSON report on the clipboard.
  byId("copyBtn").addEventListener("click", function () {
    if (!lastReport) return;
    copyText(JSON.stringify(lastReport, null, 2), t("toast.reportCopied"));
  });

  // "Download JSON" saves the report as a .json file.
  byId("dlBtn").addEventListener("click", function () {
    if (!lastReport) return;
    var blob = new Blob([JSON.stringify(lastReport, null, 2)], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = (lastReport.file.name || "document").replace(/\.pdf$/i, "") + "-metadata.json";
    document.body.appendChild(a); // must be in the DOM for the click to work in all browsers
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000); // clean up the temp URL
    toast(t("toast.jsonSaved"));
  });

  /* ---------- Language selector ---------- */
  // Custom dropdown: the button face swaps to a short code on small screens
  // via CSS, while the menu always lists full names. Each language is a
  // separate HTML file, so picking one navigates to it.
  const langSelect = document.getElementById('langSelect');
  if (langSelect) {
    const langBtn = langSelect.querySelector('.lang-btn');
    const langMenu = langSelect.querySelector('.lang-menu');
    const langItems = [...langMenu.querySelectorAll('li')];
    const langFull = langBtn.querySelector('.lang-full');
    const langCode = langBtn.querySelector('.lang-code');
    const curFile = location.pathname.split('/').pop() || 'index.html';
    /** Sync the language button label with the current page's language file. */
    const markLang = () => {
      langItems.forEach(li => {
        const on = li.dataset.value === curFile;
        li.setAttribute('aria-selected', on ? 'true' : 'false');
        if (on) { langFull.textContent = li.dataset.full; langCode.textContent = li.dataset.code; }
      });
    };
    /** Hide the language menu and reset aria-expanded on the button. */
    const closeLang = () => { langMenu.hidden = true; langBtn.setAttribute('aria-expanded', 'false'); };
    markLang();
    langBtn.addEventListener('click', e => {
      e.stopPropagation();
      const open = langMenu.hidden;
      langMenu.hidden = !open;
      langBtn.setAttribute('aria-expanded', String(open));
    });
    langItems.forEach(li => li.addEventListener('click', () => { location.href = li.dataset.value; }));
    document.addEventListener('click', e => { if (!langSelect.contains(e.target)) closeLang(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeLang(); });
  }

  /* ---------- Share ---------- */
  // Share the current page via the Web Share API, falling back to copying the URL.
  const shareBtn = document.getElementById('shareBtn');
  if (shareBtn) shareBtn.addEventListener('click', async () => {
    const data = { title: document.title, url: location.href };
    try {
      if (navigator.share) { await navigator.share(data); }
      else {
        await navigator.clipboard.writeText(location.href);
        toast(t('nav.copied'));
      }
    } catch (e) {}
  });
  // ---------- Footer share + contact dialog ----------
  const footShare = document.getElementById('footShare');
  if (footShare && shareBtn) footShare.addEventListener('click', () => shareBtn.click());

  const contactSheet = document.getElementById('contactSheet');
  const contactBtns = document.querySelectorAll('[data-contact-open]');
  const contactForm = document.getElementById('contactForm');
  const contactStatus = document.getElementById('contactStatus');
  const cfSend = document.getElementById('cfSend');

  /** Hide the contact dialog sheet. */
  function closeContact(){ if (contactSheet) contactSheet.hidden = true; }
  contactBtns.forEach(btn => btn.addEventListener('click', () => {
    if (!contactSheet) return;
    contactStatus.hidden = true; contactStatus.textContent = '';
    contactStatus.className = 'cStatus';
    contactSheet.hidden = false;
    const n = document.getElementById('cfName'); if (n) n.focus();
  }));
  document.querySelectorAll('[data-close-contact]').forEach(el => el.addEventListener('click', closeContact));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && contactSheet && !contactSheet.hidden) closeContact(); });

  if (contactForm) contactForm.addEventListener('submit', async ev => {
    ev.preventDefault();
    if (cfSend.disabled) return;
    /**
     * Show a status message inside the contact form.
     * @param {string} msg - status text
     * @param {boolean} ok - true for success styling, false for error
     */
    const status = (msg, ok) => {
      contactStatus.hidden = false;
      contactStatus.textContent = msg;
      contactStatus.className = 'cStatus ' + (ok ? 'ok' : 'err');
    };
    const name = document.getElementById('cfName').value.trim();
    const email = document.getElementById('cfEmail').value.trim();
    const message = document.getElementById('cfMessage').value.trim();
    if (!name) { status(t('contact.errName'), false); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { status(t('contact.errEmail'), false); return; }
    if (message.length < 10) { status(t('contact.errMessage'), false); return; }
    cfSend.disabled = true;
    const sendLabel = cfSend.querySelector('span');
    const oldLabel = sendLabel ? sendLabel.textContent : '';
    if (sendLabel) sendLabel.textContent = t('contact.sending');
    try {
      const body = new URLSearchParams({
        name, email, message,
        // Honeypot: bots fill the hidden "website" field; humans never see it.
        website: document.querySelector('#contactForm [name="website"]').value || ''
      });
      const res = await fetch('https://jctansg.alwaysdata.net/contact/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        contactForm.reset();
        status(t('contact.success'), true);
        setTimeout(closeContact, 2200);
      } else {
        status(t('contact.error'), false);
      }
    } catch (e) {
      status(t('contact.error'), false);
    } finally {
      cfSend.disabled = false;
      if (sendLabel) sendLabel.textContent = oldLabel;
    }
  });

})();
