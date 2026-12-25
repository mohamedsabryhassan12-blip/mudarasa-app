// OCR for مُدارسة: a decision per page, not per file.
//
// The old behaviour threw a whole 40-page PDF away because one page was a
// photo. Here every page is judged on its own: a page with no text layer is
// rendered at scale 2, cleaned up (grayscale → Otsu → deskew), read by
// tesseract.js with 'ara+eng' and blocks:true, and — when a key is available —
// also sent to a vision model; arScore() from extract.js decides which reading
// is the real Arabic.
//
// Nothing here writes to the DOM outside the panel it is given, and nothing is
// generated from OCR text until a human presses «أكدت النص».

const { callVision, visionAvailable } = window.__a17mods['providers'];

export const OCR_CONF = 60;              // words below this are highlighted
export const MIN_PAGE_CHARS = 8;         // no text layer at all
export const SPARSE_PAGE_CHARS = 40;     // a header or a page number only
export const RENDER_SCALE = 2;
export const LANGS = 'ara+eng';
const MAX_PIXELS = 4.2e6;                // keeps a scale-2 A4 page inside mobile memory

// ---------- per-page decision ----------
export function pageDecision(pageText, opts) {
  const o = opts || {};
  const min = o.min == null ? MIN_PAGE_CHARS : o.min;
  const sparse = o.sparse == null ? SPARSE_PAGE_CHARS : o.sparse;
  const chars = String(pageText || '').replace(/\s/g, '').length;
  if (chars < min) return { ocr: true, chars, reason: 'noTextLayer' };
  if (chars < sparse) return { ocr: true, chars, reason: 'sparse' };
  return { ocr: false, chars, reason: 'ok' };
}

export function ocrErrorText(code, lang, vars) {
  const ar = {
    'ocr.noEngine': 'محرّك OCR مش متحمّل. الملف اللي فشل: {url}. لو ده 404 فمسار المحرك في البناء غلط (شوف checkOcrAssets)، ولو الرابط صح فالمتصفح مش بيدعم WebAssembly.',
    'ocr.failed': 'تعذّر قراءة الصفحة كصورة. جرّب صورة أوضح، أو الصق نص الصفحة يدويًا.',
    'ocr.cancelled': 'اتلغى OCR.',
    'ocr.noCanvas': 'مفيش صورة للصفحة تتقرأ.'
  };
  const en = {
    'ocr.noEngine': 'The OCR engine did not load. Failing file: {url}. A 404 means the build has the wrong engine path (see checkOcrAssets); a correct URL means the browser lacks WebAssembly.',
    'ocr.failed': 'This page could not be read as an image. Try a clearer photo, or paste the page text.',
    'ocr.cancelled': 'OCR cancelled.',
    'ocr.noCanvas': 'There is no page image to read.'
  };
  const table = lang === 'en' ? en : ar;
  let out = table[code] || (lang === 'en' ? en['ocr.failed'] : ar['ocr.failed']);
  if (vars) {
    for (const k of Object.keys(vars)) out = out.split('{' + k + '}').join(String(vars[k] == null ? '' : vars[k]));
  }
  return out.replace(/[ ]*[(][ ]*[)][ ]*/g, ' ').trim();
}

export class OcrError extends Error {
  constructor(code, vars) { super(code); this.code = code; this.vars = vars || {}; }
}

export function ocrAvailable() {
  return typeof WebAssembly === 'object' && typeof document !== 'undefined';
}

// ---------- engine ----------
// Where the engine files live. The default is the sibling vendor folder of this
// module (app/ocr.js → app/vendor-tesseract-). A build that moves them
// can point somewhere else once, at start-up.
let assetsBase = null;
let assetsOverride = null;

// Accepts either a directory (default file names inside it) or an explicit map,
// because a bundler that renames files cannot be served by a directory alone:
// tesseract builds `${corePath}/<its own file name>` and
// `${langPath}/<lang>.traineddata.gz` itself, so those two must stay folders
// with the original names inside.
export function setOcrAssetsBase(value) {
  if (!value) { assetsBase = null; assetsOverride = null; return; }
  if (typeof value === 'string') {
    assetsBase = String(value).replace(/[/]?$/, '/');
    assetsOverride = null;
    return;
  }
  assetsOverride = {
    script: value.script || '',
    worker: value.worker || '',
    core: value.core ? String(value.core).replace(/[/]?$/, '') : '',
    lang: value.lang ? String(value.lang).replace(/[/]?$/, '') : ''
  };
  assetsBase = null;
}

// The engine is served from jsDelivr by default, at pinned versions: the app
// build does not ship vendor/tesseract any more, and a default that points at a
// folder which is not there is a 404 in production. A self-hosted build calls
// setOcrAssetsBase('/vendor-tesseract-') once and gets the local files back.
export const OCR_CDN = {
  script: 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js',
  worker: 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/worker.min.js',
  core: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@6.0.0',
  lang: 'https://cdn.jsdelivr.net/gh/naptha/tessdata@gh-pages/4.0.0_fast'
};

// Deliberately no module-relative URL resolution here: the build inlines
// modules into a classic script, where that syntax is a parse error. Everything
// is either the pinned CDN constant above or an explicit base the caller passes.
function documentRelative(path) {
  try { return new URL(path, document.baseURI).href; } catch (e) { return path; }
}

// Where the engine is read from, resolved in one place.
export function ocrAssetUrls() {
  if (assetsOverride) {
    const o = assetsOverride;
    return {
      script: o.script || OCR_CDN.script,
      worker: o.worker || OCR_CDN.worker,
      core: o.core || OCR_CDN.core,
      lang: o.lang || OCR_CDN.lang,
      base: 'override'
    };
  }
  if (assetsBase) {
    const base = assetsBase;
    return {
      script: base + 'tesseract.min.js',
      worker: base + 'worker.min.js',
      core: base + 'core',
      lang: base + 'lang',
      base
    };
  }
  return Object.assign({}, OCR_CDN, { base: 'cdn' });
}

export function ocrAssetsBase() {
  return ocrAssetUrls().base;
}

// A build-time guard: names the engine file that is missing instead of failing
// later with a bare "no engine".
export async function checkOcrAssets(opts) {
  const o = opts || {};
  const urls = ocrAssetUrls();
  const langs = String(o.langs || LANGS).split('+').filter(Boolean);
  const probes = [
    { name: 'script', url: urls.script },
    { name: 'worker', url: urls.worker },
    { name: 'core', url: urls.core + '/tesseract-core-simd-lstm.wasm.js' }
  ];
  for (const lang of langs) probes.push({ name: 'lang-' + lang, url: urls.lang + '/' + lang + '.traineddata.gz' });
  const missing = [];
  for (const probe of probes) {
    try {
      const res = await fetch(probe.url, { method: 'GET', cache: 'no-store' });
      if (!res.ok) missing.push({ name: probe.name, url: probe.url, status: res.status });
    } catch (e) {
      missing.push({ name: probe.name, url: probe.url, status: 0 });
    }
  }
  return { ok: missing.length === 0, urls, missing };
}

let scriptPromise = null;
export function loadTesseract() {
  if (typeof window !== 'undefined' && window.Tesseract) return Promise.resolve(window.Tesseract);
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve, reject) => {
    if (typeof document === 'undefined') { reject(new OcrError('ocr.noEngine')); return; }
    const s = document.createElement('script');
    const scriptUrl = ocrAssetUrls().script;
    s.src = scriptUrl;
    s.async = true;
    s.onload = () => (window.Tesseract ? resolve(window.Tesseract) : reject(new OcrError('ocr.noEngine', { url: scriptUrl })));
    s.onerror = () => reject(new OcrError('ocr.noEngine', { url: scriptUrl }));
    document.head.appendChild(s);
  });
  return scriptPromise;
}

let workerPromise = null;
let currentLogger = null;

export async function getWorker(opts) {
  const o = opts || {};
  if (!workerPromise) {
    workerPromise = (async () => {
      const T = await loadTesseract();
      const urls = ocrAssetUrls();
      const worker = await T.createWorker(o.langs || LANGS, 1, {
        workerPath: urls.worker,
        corePath: urls.core,
        langPath: urls.lang,
        cacheMethod: 'write',
        logger: (m) => { if (currentLogger) currentLogger(m); }
      });
      await worker.setParameters({ preserve_interword_spaces: '1', tessedit_pageseg_mode: '3' });
      return worker;
    })();
    workerPromise.catch(() => { workerPromise = null; });
  }
  return workerPromise;
}

export async function terminateWorker() {
  if (!workerPromise) return;
  try { const w = await workerPromise; await w.terminate(); } catch (e) { /* ignore */ }
  workerPromise = null;
}

function collectWords(blocks) {
  const words = [];
  const lines = [];
  for (const b of blocks || []) {
    for (const p of b.paragraphs || []) {
      for (const l of p.lines || []) {
        const lineWords = [];
        for (const w of l.words || []) {
          const rec = { text: String(w.text || ''), conf: Number(w.confidence), bbox: w.bbox || null, line: lines.length };
          if (rec.text.trim()) { words.push(rec); lineWords.push(rec); }
        }
        if (lineWords.length) lines.push({ text: String(l.text || '').trim(), words: lineWords, bbox: l.bbox || null });
      }
    }
  }
  return { words, lines };
}

// tesseract.js v6 returns text only unless blocks are asked for explicitly.
export async function ocrCanvas(canvas, opts) {
  const o = opts || {};
  if (!canvas) throw new OcrError('ocr.noCanvas');
  const worker = await getWorker({ langs: o.langs });
  currentLogger = typeof o.onProgress === 'function' ? o.onProgress : null;
  let data;
  try {
    const out = await worker.recognize(canvas, { rotateAuto: !!o.rotateAuto }, { text: true, blocks: true });
    data = out && out.data;
  } catch (e) {
    if (e && e.code) throw e;
    throw new OcrError('ocr.failed');
  } finally {
    currentLogger = null;
  }
  if (!data) throw new OcrError('ocr.failed');
  const { words, lines } = collectWords(data.blocks);
  return {
    text: String(data.text || '').replace(/\u00A0/g, ' ').trim(),
    confidence: Number(data.confidence) || 0,
    words,
    lines,
    engine: 'tesseract',
    langs: o.langs || LANGS
  };
}

// ---------- image cleanup ----------
export function toGray(imageData) {
  const { data, width, height } = imageData;
  const gray = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) | 0;
  }
  return gray;
}

export function otsuThreshold(gray) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const total = gray.length;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let bestVar = -1;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > bestVar) { bestVar = between; best = t; }
  }
  return best || 128;
}

// Skew by projection profile: rotate the sampling grid by each candidate
// angle and keep the one where ink concentrates in the fewest rows (text lines
// line up). A horizontal shear would leave every row sum unchanged, so this
// samples the rotated coordinates instead of shifting within a row.
export function estimateSkew(gray, width, height, opts) {
  const o = opts || {};
  const maxAngle = o.maxAngle == null ? 7 : o.maxAngle;
  const step = o.step == null ? 0.5 : o.step;
  const scale = Math.min(1, 400 / width);
  const w = Math.max(40, Math.floor(width * scale));
  const h = Math.max(40, Math.floor(height * scale));
  const bin = new Uint8Array(w * h);
  let ink = 0;
  for (let y = 0; y < h; y++) {
    const sy = Math.min(height - 1, Math.floor(y / scale));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(width - 1, Math.floor(x / scale));
      if (gray[sy * width + sx] < 128) { bin[y * w + x] = 1; ink++; }
    }
  }
  if (!ink || ink < w * 2) return 0;
  const cx = w / 2;
  const cy = h / 2;
  const score = (deg) => {
    const a = (deg * Math.PI) / 180;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    let total = 0;
    for (let y = 0; y < h; y++) {
      const dy = y - cy;
      let count = 0;
      for (let x = 0; x < w; x++) {
        const dx = x - cx;
        const xin = Math.round(dx * ca + dy * sa + cx);
        if (xin < 0 || xin >= w) continue;
        const yin = Math.round(-dx * sa + dy * ca + cy);
        if (yin < 0 || yin >= h) continue;
        if (bin[yin * w + xin]) count++;
      }
      total += count * count;
    }
    return total;
  };
  let bestDeg = 0;
  let bestScore = -1;
  const zero = score(0);
  for (let deg = -maxAngle; deg <= maxAngle + 1e-9; deg += step) {
    const sc = score(deg);
    if (sc > bestScore) { bestScore = sc; bestDeg = deg; }
  }
  if (!zero || bestScore < zero * 1.02) return 0;
  return Math.abs(bestDeg) < 0.4 ? 0 : Number(bestDeg.toFixed(2));
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export function rotateCanvas(src, deg) {
  if (!deg) return src;
  const rad = (deg * Math.PI) / 180;
  const w = src.width;
  const h = src.height;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const out = makeCanvas(w * cos + h * sin, w * sin + h * cos);
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate(rad);
  ctx.drawImage(src, -w / 2, -h / 2);
  return out;
}

// Grayscale, then a soft contrast stretch around the Otsu threshold, then
// deskew. A hard binarisation loses the thin Arabic strokes on a clean render,
// so the default is a stretch; `binarize: true` is there for hard scans.
export function preprocess(canvas, opts) {
  const o = opts || {};
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, w, h);
  const gray = toGray(img);
  const threshold = otsuThreshold(gray);
  const soft = o.soft == null ? 40 : o.soft;
  const lo = Math.max(0, threshold - soft);
  const hi = Math.min(255, threshold + soft);
  const span = Math.max(1, hi - lo);
  const out = ctx.createImageData(w, h);
  for (let i = 0, p = 0; p < gray.length; p++, i += 4) {
    let v;
    if (o.binarize) v = gray[p] > threshold ? 255 : 0;
    else v = Math.max(0, Math.min(255, Math.round(((gray[p] - lo) / span) * 255)));
    out.data[i] = v; out.data[i + 1] = v; out.data[i + 2] = v; out.data[i + 3] = 255;
  }
  const clean = makeCanvas(w, h);
  clean.getContext('2d').putImageData(out, 0, 0);
  let skew = 0;
  if (o.deskew !== false) {
    skew = estimateSkew(gray, w, h, o);
    if (skew) return { canvas: rotateCanvas(clean, skew), threshold, skew, width: w, height: h };
  }
  return { canvas: clean, threshold, skew, width: w, height: h };
}

// ---------- PDF pages and image files ----------
export async function renderPdfPage(page, opts) {
  const o = opts || {};
  let scale = o.scale || RENDER_SCALE;
  let viewport = page.getViewport({ scale });
  const pixels = viewport.width * viewport.height;
  if (pixels > MAX_PIXELS) {
    scale = scale * Math.sqrt(MAX_PIXELS / pixels);
    viewport = page.getViewport({ scale });
  }
  const canvas = makeCanvas(viewport.width, viewport.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  return canvas;
}

export async function ocrPdfPage(page, opts) {
  const o = opts || {};
  const canvas = await renderPdfPage(page, o);
  const pre = preprocess(canvas, o);
  const result = await ocrCanvas(pre.canvas, o);
  return Object.assign(result, { canvas: pre.canvas, source: canvas, skew: pre.skew, threshold: pre.threshold });
}

export async function canvasFromFile(file, opts) {
  const o = opts || {};
  let bitmap;
  try { bitmap = await createImageBitmap(file); }
  catch (e) { throw new OcrError('ocr.failed'); }
  const maxSide = o.maxSide || 2400;
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = makeCanvas(bitmap.width * scale, bitmap.height * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  if (bitmap.close) bitmap.close();
  return canvas;
}

export async function ocrFile(file, opts) {
  const canvas = await canvasFromFile(file, opts);
  const pre = preprocess(canvas, opts);
  const result = await ocrCanvas(pre.canvas, opts);
  return Object.assign(result, { canvas: pre.canvas, source: canvas, skew: pre.skew, threshold: pre.threshold });
}

// ---------- vision pass, then arScore decides ----------
const VISION_PROMPT = 'انسخ كل النص الظاهر في هذه الصفحة كما هو، بالعربية والإنجليزية، سطرًا بسطر. '
  + 'لا تترجم، لا تلخص، لا تعلّق، ولا تضف أي كلمة من عندك. لو فيه جدول اكتب خلاياه مفصولة بشرطة — .';

export function canvasToBase64(canvas, mime, quality) {
  const url = canvas.toDataURL(mime || 'image/jpeg', quality == null ? 0.85 : quality);
  const comma = url.indexOf(',');
  return { base64: url.slice(comma + 1), mimeType: (mime || 'image/jpeg') };
}

// Asking "does this provider have a vision model" costs one discovery call, so
// the answer is cached per provider/model until the settings change.
let visionCache = { key: '', ok: false };

export async function visionReady(settings, signal) {
  const key = [settings && settings.provider, settings && settings.model, settings && settings.visionModel, settings && settings.apiKey ? 'key' : 'nokey'].join('|');
  if (visionCache.key === key) return visionCache.ok;
  const ok = await visionAvailable({ settings, signal });
  visionCache = { key, ok };
  return ok;
}

export function resetVisionCache() { visionCache = { key: '', ok: false }; }

export async function visionTranscribe(canvas, opts) {
  const o = opts || {};
  if (!o.settings || !o.settings.apiKey) throw new OcrError('err.noKey');
  const img = canvasToBase64(canvas, o.mime, o.quality);
  const text = await callVision({
    settings: o.settings,
    base64: img.base64,
    mimeType: img.mimeType,
    prompt: VISION_PROMPT,
    maxTokens: o.maxTokens || 3000,
    signal: o.signal
  });
  return String(text || '').replace(/\u00A0/g, ' ').trim();
}

let arScoreRef = null;
async function getArScore() {
  if (arScoreRef) return arScoreRef;
  try {
    const mod = await Promise.resolve(window.__a17mods['extract']);
    arScoreRef = mod.arScore;
  } catch (e) {
    arScoreRef = null;
  }
  return arScoreRef;
}

// Both readings of the same page; the more plausible Arabic wins. Tesseract
// wins ties because it is local, free and deterministic.
export async function decideBetween(candidate) {
  const tesseract = String(candidate.tesseract || '');
  const vision = String(candidate.vision || '');
  const arScore = await getArScore();
  if (!vision) return { text: tesseract, winner: 'tesseract', scores: { tesseract: arScore ? arScore(tesseract) : null, vision: null } };
  if (!tesseract) return { text: vision, winner: 'vision', scores: { tesseract: null, vision: arScore ? arScore(vision) : null } };
  if (!arScore) {
    return { text: tesseract, winner: 'tesseract', scores: { tesseract: null, vision: null } };
  }
  const st = arScore(tesseract);
  const sv = arScore(vision);
  // A vision model that lost half the page is not a better reading.
  const shortVision = vision.replace(/\s/g, '').length < tesseract.replace(/\s/g, '').length * 0.5;
  const winner = sv > st && !shortVision ? 'vision' : 'tesseract';
  return { text: winner === 'vision' ? vision : tesseract, winner, scores: { tesseract: st, vision: sv } };
}

// Full pipeline for one page: local OCR, optional vision, arScore, review model.
export async function ocrPageFull(source, opts) {
  const o = opts || {};
  const isPdfPage = !!(source && typeof source.getViewport === 'function');
  const base = isPdfPage
    ? await ocrPdfPage(source, o)
    : await ocrFile(source, o);
  let visionText = '';
  let visionError = '';
  let visionTried = false;
  if (o.settings && o.settings.apiKey && o.vision !== false) {
    // No vision model on this provider is not an error: the page is simply read
    // by the on-device engine, which is the normal path anyway.
    const ready = await visionReady(o.settings, o.signal);
    if (ready) {
      visionTried = true;
      try {
        visionText = await visionTranscribe(base.source || base.canvas, o);
      } catch (e) {
        visionError = e && e.code ? e.code : 'err.other';
      }
    }
  }
  const decided = await decideBetween({ tesseract: base.text, vision: visionText });
  const review = buildReview(base, { threshold: o.confidence || OCR_CONF, text: decided.text });
  return Object.assign(base, {
    text: decided.text,
    winner: decided.winner,
    scores: decided.scores,
    visionText,
    visionError,
    visionTried,
    review
  });
}

// pdf.js needs a worker script. The app sets it when it extracts a PDF; if this
// runs first, look for the file next to the page and fail loudly when it is not
// there instead of dying inside pdf.js.
async function ensurePdfWorker(lib, opts) {
  if (lib.GlobalWorkerOptions.workerSrc) return;
  const candidates = [];
  if (opts && opts.pdfWorkerSrc) candidates.push(String(opts.pdfWorkerSrc));
  candidates.push(documentRelative('vendor-pdf.worker.min.js'));
  candidates.push(documentRelative('assets/pdf.worker.min.js'));
  for (const url of candidates) {
    try {
      const res = await fetch(url, { method: 'HEAD' });
      if (res.ok) { lib.GlobalWorkerOptions.workerSrc = url; return; }
    } catch (e) { /* try the next candidate */ }
  }
  throw new OcrError('ocr.failed', { detail: 'pdf.js worker not found — set pdfjsLib.GlobalWorkerOptions.workerSrc or pass opts.pdfWorkerSrc' });
}

// ---------- a whole PDF ----------
// For a PDF whose text layer is unusable (broken font maps, garbage glyphs):
// render each page and read it as an image. Accepts a File/Blob or an
// ArrayBuffer; pages can be limited with `pages: [1,2,5]`.
export async function ocrPdfFile(fileOrBuffer, opts) {
  const o = opts || {};
  const lib = typeof window !== 'undefined' ? window.pdfjsLib : null;
  if (!lib) throw new OcrError('ocr.failed', { detail: 'pdf.js is not loaded on the page' });
  await ensurePdfWorker(lib, o);
  let data;
  if (fileOrBuffer instanceof ArrayBuffer) data = new Uint8Array(fileOrBuffer);
  else if (fileOrBuffer && typeof fileOrBuffer.arrayBuffer === 'function') data = new Uint8Array(await fileOrBuffer.arrayBuffer());
  else throw new OcrError('ocr.failed', { detail: 'expected a File, Blob or ArrayBuffer' });

  let pdf;
  try {
    pdf = await lib.getDocument({ data, isEvalSupported: false }).promise;
  } catch (e) {
    const msg = String((e && e.message) || '');
    if (/password/i.test(msg)) throw new OcrError('err.pdfPassword');
    throw new OcrError('ocr.failed', { detail: 'the PDF could not be opened' });
  }

  const wanted = Array.isArray(o.pages) && o.pages.length ? new Set(o.pages) : null;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    if (wanted && !wanted.has(i)) continue;
    if (o.signal && o.signal.aborted) throw new OcrError('ocr.cancelled');
    if (typeof o.onStatus === 'function') o.onStatus(i, pdf.numPages);
    const page = await pdf.getPage(i);
    const res = await ocrPageFull(page, o);
    const chars = String(res.text || '').replace(/\s/g, '').length;
    const lowConfidence = Number.isFinite(res.confidence) && res.confidence < (o.unreadBelow == null ? 50 : o.unreadBelow);
    pages.push({
      page: i,
      text: res.text,
      chars,
      confidence: res.confidence,
      words: res.words.length,
      skew: res.skew,
      winner: res.winner,
      visionTried: !!res.visionTried,
      // A page a person should look at: nothing read, low mean confidence, or
      // words flagged under the review threshold.
      needsReview: chars === 0 || lowConfidence || !!(res.review && res.review.lowCount),
      review: res.review
    });
    if (page.cleanup) page.cleanup();
  }
  return {
    text: pages.map((x) => x.text).filter(Boolean).join('\n\n'),
    pages,
    numPages: pdf.numPages,
    langs: o.langs || LANGS,
    empty: pages.every((x) => !String(x.text || '').replace(/\s/g, '').length)
  };
}

// ---------- review model: words below the threshold are marked ----------
export function buildReview(result, opts) {
  const o = opts || {};
  const threshold = o.threshold == null ? OCR_CONF : o.threshold;
  const text = o.text != null ? o.text : (result && result.text) || '';
  const words = (result && result.words) || [];
  const useWords = words.length > 0 && o.text == null;
  const segments = [];
  let lowCount = 0;
  if (useWords) {
    let lastLine = -1;
    for (const w of words) {
      const low = Number.isFinite(w.conf) && w.conf < threshold;
      if (low) lowCount++;
      const newLine = w.line !== lastLine;
      lastLine = w.line;
      const prev = segments[segments.length - 1];
      if (prev && prev.low === low) prev.text += (newLine ? '\n' : ' ') + w.text;
      else segments.push({ text: w.text, low });
    }
  } else {
    segments.push({ text, low: false });
  }
  return {
    text,
    segments,
    lowCount,
    wordCount: words.length,
    threshold,
    confidence: result ? result.confidence : 0,
    engine: result ? result.engine : '',
    hasWordBoxes: useWords
  };
}

// ---------- the human gate ----------
function hash(text) {
  let h = 0x811c9dc5;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return h.toString(16);
}

// Generation is blocked until someone presses «أكدت النص» on this exact text.
// Same rule as the A10 clinic: machine-read text is not trusted until a human
// has seen it.
export const confirmGate = {
  required: false,
  confirmed: false,
  signature: '',
  require(text) {
    this.required = true;
    this.confirmed = false;
    this.signature = hash(text);
  },
  confirm(text) {
    if (!this.required) return true;
    if (hash(text) !== this.signature) {
      this.require(text);
      return false;
    }
    this.confirmed = true;
    return true;
  },
  reset() {
    this.required = false;
    this.confirmed = false;
    this.signature = '';
  },
  canGenerate(text) {
    if (!this.required) return true;
    return this.confirmed && hash(text) === this.signature;
  }
};

// Review panel: highlighted text, an editable copy, and the confirm button.
export function mountReviewPanel(opts) {
  const o = opts || {};
  const host = typeof o.mount === 'string' ? document.getElementById(o.mount) : o.mount;
  if (!host) return null;
  const review = o.review || buildReview({ text: o.text || '' });
  const threshold = review.threshold;
  host.innerHTML = '';
  host.classList.add('ocr-review');

  const head = document.createElement('p');
  head.className = 'hint';
  head.textContent = review.lowCount
    ? `مراجعة النص: ${review.lowCount} كلمة ثقتها أقل من ${threshold}٪ مظللة. صحّحها أو استبدل النص، ثم اضغط «أكدت النص» — مفيش توليد قبلها.`
    : `مراجعة النص: الثقة ${Math.round(review.confidence || 0)}٪، ومفيش كلمات تحت ${threshold}٪. راجعه ثم اضغط «أكدت النص».`;
  host.appendChild(head);

  const view = document.createElement('div');
  view.className = 'ocr-review-text';
  view.dir = 'rtl';
  view.style.whiteSpace = 'pre-wrap';
  view.style.maxHeight = '260px';
  view.style.overflow = 'auto';
  view.style.padding = '0.6rem 0.8rem';
  view.style.border = '1px solid rgba(165,54,39,.25)';
  view.style.borderRadius = '12px';
  view.style.lineHeight = '1.9';
  (review.segments || []).forEach((seg) => {
    if (seg.low) {
      const mark = document.createElement('mark');
      mark.textContent = seg.text + ' ';
      mark.style.background = 'rgba(220,180,60,.45)';
      mark.style.borderRadius = '3px';
      view.appendChild(mark);
    } else {
      view.appendChild(document.createTextNode(seg.text + ' '));
    }
  });
  host.appendChild(view);

  const area = document.createElement('textarea');
  area.className = 'field textarea';
  area.rows = 8;
  area.dir = 'rtl';
  area.value = review.text;
  area.style.marginTop = '0.5rem';
  host.appendChild(area);

  const row = document.createElement('div');
  row.style.display = 'flex';
  row.style.gap = '0.5rem';
  row.style.alignItems = 'center';
  row.style.marginTop = '0.5rem';
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.className = 'primary';
  ok.textContent = 'أكدت النص';
  const status = document.createElement('span');
  status.className = 'status-line';
  row.appendChild(ok);
  row.appendChild(status);
  host.appendChild(row);

  confirmGate.require(review.text);
  status.textContent = 'التوليد مقفول لحد التأكيد.';

  const current = () => area.value;
  const sync = () => {
    if (confirmGate.confirmed && hashText(current()) !== confirmGate.signature) {
      confirmGate.require(current());
      status.textContent = 'النص اتغيّر بعد التأكيد — أكّده تاني.';
    }
  };
  area.addEventListener('input', sync);

  ok.addEventListener('click', () => {
    const text = current();
    const done = confirmGate.confirm(text);
    if (!done) { status.textContent = 'أكّد النص الحالي مرة تانية.'; return; }
    status.textContent = 'تم التأكيد — التوليد مفتوح.';
    if (o.onConfirm) o.onConfirm(text, review);
  });

  return { element: host, textarea: area, confirm: ok, status, review, gate: confirmGate };
}

function hashText(text) { return hash(text); }
