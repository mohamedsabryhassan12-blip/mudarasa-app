/* A17 boot — runs before the app bundle.
 *
 * 1. Applies the saved language before the first paint, so no text reflows after boot.
 * 2. Keeps the vendor libraries out of the first load: pdf.js, mammoth and JSZip are
 *    fetched the first time something actually needs them, behind small facades the
 *    app can call the same way it called the eager globals.
 * 3. Holds the work card in a "getting ready" state until the app is really wired.
 */
(function () {
  'use strict';
  var w = window;
  var d = document;
  var html = d.documentElement;
  var LS_SETTINGS = 'a17.settings.v1';

  /* ---- 1. saved language, before first paint ---- */
  var lang = 'ar';
  try {
    var raw = w.localStorage.getItem(LS_SETTINGS);
    if (raw) {
      var saved = JSON.parse(raw);
      if (saved && (saved.lang === 'en' || saved.lang === 'ar')) lang = saved.lang;
    }
  } catch (e) { /* storage blocked: keep Arabic */ }
  html.setAttribute('lang', lang);
  html.setAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
  html.setAttribute('data-boot-lang', lang);

  var bootText = d.getElementById('bootText');
  if (bootText) {
    var wanted = bootText.getAttribute(lang === 'en' ? 'data-boot-en' : 'data-boot-ar');
    if (wanted) bootText.textContent = wanted;
  }

  /* ---- 2. vendor scripts on first use ---- */
  var loading = {};

  function inject(src, globalName) {
    if (!loading[src]) {
      loading[src] = new Promise(function (resolve, reject) {
        var s = d.createElement('script');
        s.src = src;
        s.async = true;
        s.onload = function () { resolve(w[globalName]); };
        s.onerror = function () {
          delete loading[src];
          reject(new Error('a17:vendor-failed:' + src));
        };
        (d.head || html).appendChild(s);
      });
    }
    return loading[src];
  }

  function handOver(name, value) {
    Object.defineProperty(w, name, { value: value, writable: true, configurable: true, enumerable: true });
  }

  /* pdf.js: extract.js reads window.pdfjsLib synchronously, so hand it a facade that
     starts the download on the first getDocument() and forwards the worker URL. */
  var pdfReal = null;
  var pdfLoading = null;
  var pdfFacade = {
    GlobalWorkerOptions: {},
    getDocument: function (options) {
      return {
        promise: loadPdf().then(function (lib) {
          if (!lib || typeof lib.getDocument !== 'function') throw new Error('a17:vendor-broken:pdf');
          return lib.getDocument(options).promise;
        })
      };
    }
  };

  function loadPdf() {
    if (!pdfLoading) {
      var wantedWorker = pdfFacade.GlobalWorkerOptions.workerSrc;
      handOver('pdfjsLib', undefined); // let pdf.js install its own global
      pdfLoading = inject('vendor-pdf.min.js', 'pdfjsLib').then(function (lib) {
        pdfReal = lib || w.pdfjsLib || null;
        if (pdfReal && pdfReal.GlobalWorkerOptions && !pdfReal.GlobalWorkerOptions.workerSrc && wantedWorker) {
          pdfReal.GlobalWorkerOptions.workerSrc = wantedWorker;
        }
        handOver('pdfjsLib', pdfReal);
        return pdfReal;
      });
    }
    return pdfLoading;
  }

  /* mammoth: every call in extract.js is awaited, so a promise-returning facade is enough. */
  var mammothReal = null;
  var mammothLoading = null;
  var mammothFacade = {
    convertToHtml: function (input) {
      return loadMammoth().then(function (m) { return m.convertToHtml(input); });
    },
    extractRawText: function (input) {
      return loadMammoth().then(function (m) { return m.extractRawText(input); });
    }
  };

  function loadMammoth() {
    if (!mammothLoading) {
      handOver('mammoth', undefined);
      mammothLoading = inject('vendor-mammoth.browser.min.js', 'mammoth').then(function (lib) {
        mammothReal = lib || w.mammoth || null;
        handOver('mammoth', mammothReal);
        return mammothReal;
      });
    }
    return mammothLoading;
  }

  /* JSZip: extract.js only awaits loadAsync, but export.js constructs one synchronously,
     so the export buttons are gated below and the facade covers the async path. */
  var jszipReal = null;
  var jszipLoading = null;
  var jszipFacade = function () {
    throw new Error('a17:vendor-pending:jszip');
  };
  jszipFacade.loadAsync = function (data, options) {
    return loadJsZip().then(function (Z) { return Z.loadAsync(data, options); });
  };
  jszipFacade.load = jszipFacade.loadAsync;

  function loadJsZip() {
    if (!jszipLoading) {
      handOver('JSZip', undefined);
      jszipLoading = inject('vendor-jszip.min.js', 'JSZip').then(function (lib) {
        jszipReal = lib || w.JSZip || null;
        handOver('JSZip', jszipReal);
        return jszipReal;
      });
    }
    return jszipLoading;
  }

  // Before the facades are replaced, plain reads of these globals must not throw.
  handOver('pdfjsLib', pdfFacade);
  handOver('mammoth', mammothFacade);
  handOver('JSZip', jszipFacade);

  w.__a17Vendor = { pdf: loadPdf, mammoth: loadMammoth, jszip: loadJsZip };

  // Word / download-all build a zip: fetch JSZip on the first such click, then replay it.
  d.addEventListener('click', function (event) {
    if (jszipReal) return;
    var target = event.target;
    var btn = target && target.closest ? target.closest('#expDocx, #expAll') : null;
    if (!btn) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.stopImmediatePropagation) event.stopImmediatePropagation();
    btn.setAttribute('aria-busy', 'true');
    loadJsZip().then(function () {
      btn.removeAttribute('aria-busy');
      btn.click();
    }, function () {
      btn.removeAttribute('aria-busy');
      btn.click(); // let the app report the failure in its own words
    });
  }, true);

  /* ---- 3. leave the "getting ready" state once the app has wired itself ---- */
  function markReady() {
    if (!html.classList.contains('app-booting')) return;
    html.classList.remove('app-booting');
    var veil = d.getElementById('bootVeil');
    if (veil && veil.parentNode) veil.parentNode.removeChild(veil);
    var card = d.getElementById('workCard');
    if (card) card.removeAttribute('aria-busy');
  }

  if (d.readyState === 'loading') {
    d.addEventListener('DOMContentLoaded', function () { setTimeout(markReady, 0); });
  } else {
    setTimeout(markReady, 0);
  }
  // never leave the card stuck behind the veil
  setTimeout(markReady, 8000);
})();
