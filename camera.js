// Camera capture for مُداراسة: several pages in one sitting, each one cropped
// to the paper itself, and near-identical shots dropped before they reach OCR.
//
// - getUserMedia with facingMode 'environment' (the back camera on a phone).
// - Paper detection + perspective correction in plain JS. jscanify (MIT) is
//   vendored and used when OpenCV is already on the page; it is not required,
//   because pulling ~8 MB of OpenCV just for corner detection is a bad trade
//   on a phone. Our own detector + homography runs everywhere.
// - dHash fingerprints each page; two shots within a few bits are the same
//   page photographed twice.

export class CameraError extends Error {
  constructor(code, vars) { super(code); this.code = code; this.vars = vars || {}; }
}

export function cameraErrorText(code, lang) {
  const ar = {
    'cam.unsupported': 'المتصفح ده مش بيدعم الكاميرا. استخدم Chrome أو Safari على الموبايل، أو ارفع صورة من المعرض.',
    'cam.denied': 'إذن الكاميرا مرفوض. اسمح بالكاميرا من إعدادات المتصفح للموقع ده، أو ارفع صورة من المعرض.',
    'cam.notFound': 'مفيش كاميرا متاحة على الجهاز ده. ارفع صورة من المعرض بدلًا منها.',
    'cam.busy': 'الكاميرا مشغولة بتطبيق تاني. اقفل التطبيق التاني وجرّب تاني.',
    'cam.failed': 'تعذّر تشغيل الكاميرا. جرّب تاني، أو ارفع صورة من المعرض.',
    'cam.noPages': 'مفيش صفحات اتلقطت لسه.'
  };
  const en = {
    'cam.unsupported': 'This browser cannot use the camera. Try Chrome or Safari on a phone, or upload a photo instead.',
    'cam.denied': 'Camera permission was refused. Allow the camera for this site in the browser settings, or upload a photo.',
    'cam.notFound': 'No camera on this device. Upload a photo instead.',
    'cam.busy': 'The camera is in use by another app. Close it and try again.',
    'cam.failed': 'The camera could not start. Try again, or upload a photo.',
    'cam.noPages': 'No pages captured yet.'
  };
  const table = lang === 'en' ? en : ar;
  return table[code] || (lang === 'en' ? en['cam.failed'] : ar['cam.failed']);
}

export function cameraSupported() {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices && !!navigator.mediaDevices.getUserMedia;
}

// ---------- capture ----------
export async function startStream(opts) {
  const o = opts || {};
  if (!cameraSupported()) throw new CameraError('cam.unsupported');
  const constraints = {
    audio: false,
    video: {
      facingMode: o.facingMode || 'environment',
      width: { ideal: o.width || 1920 },
      height: { ideal: o.height || 1080 }
    }
  };
  if (o.deviceId) constraints.video = { deviceId: { exact: o.deviceId } };
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (e) {
    const name = (e && e.name) || '';
    if (name === 'NotAllowedError' || name === 'SecurityError') throw new CameraError('cam.denied');
    if (name === 'NotFoundError' || name === 'OverconstrainedError') throw new CameraError('cam.notFound');
    if (name === 'NotReadableError' || name === 'AbortError') throw new CameraError('cam.busy');
    throw new CameraError('cam.failed');
  }
  return stream;
}

export function stopStream(stream) {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try { track.stop(); } catch (e) { /* ignore */ }
  }
}

export function frameFromVideo(video, opts) {
  const o = opts || {};
  const w = video.videoWidth || 0;
  const h = video.videoHeight || 0;
  if (!w || !h) throw new CameraError('cam.failed');
  const maxSide = o.maxSide || 2200;
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas;
}

// ---------- paper detection ----------
function grayOf(canvas, maxWidth) {
  const scale = Math.min(1, (maxWidth || 480) / canvas.width);
  const w = Math.max(8, Math.round(canvas.width * scale));
  const h = Math.max(8, Math.round(canvas.height * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const gray = new Uint8ClampedArray(w * h);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) | 0;
  }
  return { gray, w, h, scale };
}

// Otsu on the small image, keep the bright side, take the biggest blob, and
// read its four extreme points as the page corners.
export function detectPaperQuad(canvas, opts) {
  const o = opts || {};
  const { gray, w, h } = grayOf(canvas, o.maxWidth || 480);
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let bestVar = -1;
  const total = gray.length;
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
  const thresh = Math.max(60, best);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) mask[i] = gray[i] > thresh ? 1 : 0;

  // biggest bright blob (4-neighbour flood fill, iterative)
  const seen = new Uint8Array(w * h);
  let bestBlob = null;
  let bestSize = 0;
  const stack = new Int32Array(w * h);
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    let sp = 0;
    stack[sp++] = start;
    seen[start] = 1;
    const pixels = [];
    let minX = w;
    let maxX = 0;
    let minY = h;
    let maxY = 0;
    while (sp) {
      const idx = stack[--sp];
      const x = idx % w;
      const y = (idx / w) | 0;
      pixels.push(idx);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x > 0 && mask[idx - 1] && !seen[idx - 1]) { seen[idx - 1] = 1; stack[sp++] = idx - 1; }
      if (x < w - 1 && mask[idx + 1] && !seen[idx + 1]) { seen[idx + 1] = 1; stack[sp++] = idx + 1; }
      if (y > 0 && mask[idx - w] && !seen[idx - w]) { seen[idx - w] = 1; stack[sp++] = idx - w; }
      if (y < h - 1 && mask[idx + w] && !seen[idx + w]) { seen[idx + w] = 1; stack[sp++] = idx + w; }
    }
    if (pixels.length > bestSize) { bestSize = pixels.length; bestBlob = { pixels, minX, maxX, minY, maxY }; }
  }
  const area = bestSize / (w * h);
  if (!bestBlob || area < (o.minArea == null ? 0.18 : o.minArea)) return null;
  const bw = bestBlob.maxX - bestBlob.minX + 1;
  const bh = bestBlob.maxY - bestBlob.minY + 1;
  if (bw < w * 0.25 || bh < h * 0.25) return null;

  // extreme points of the blob: the four corners of a rotated rectangle
  let tl = null;
  let tr = null;
  let br = null;
  let bl = null;
  let minSum = Infinity;
  let maxSum = -Infinity;
  let minDiff = Infinity;
  let maxDiff = -Infinity;
  for (const idx of bestBlob.pixels) {
    const x = idx % w;
    const y = (idx / w) | 0;
    const sum2 = x + y;
    const diff = x - y;
    if (sum2 < minSum) { minSum = sum2; tl = { x, y }; }
    if (sum2 > maxSum) { maxSum = sum2; br = { x, y }; }
    if (diff > maxDiff) { maxDiff = diff; tr = { x, y }; }
    if (diff < minDiff) { minDiff = diff; bl = { x, y }; }
  }
  const scale = canvas.width / w;
  const up = (p) => ({ x: p.x * scale, y: p.y * (canvas.height / h) });
  const quad = { topLeft: up(tl), topRight: up(tr), bottomRight: up(br), bottomLeft: up(bl) };
  const sides = [
    dist(quad.topLeft, quad.topRight),
    dist(quad.topRight, quad.bottomRight),
    dist(quad.bottomRight, quad.bottomLeft),
    dist(quad.bottomLeft, quad.topLeft)
  ];
  if (Math.min(...sides) < Math.min(canvas.width, canvas.height) * 0.2) return null;
  return { quad, area, threshold: thresh };
}

function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

// ---------- perspective warp ----------
// Solve the 8 unknowns of the homography that maps dst → src, then walk the
// destination pixels and bilinear-sample the source.
function solveHomography(src, dst) {
  const a = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const sx = src[i].x;
    const sy = src[i].y;
    const dx = dst[i].x;
    const dy = dst[i].y;
    a.push([dx, dy, 1, 0, 0, 0, -sx * dx, -sx * dy]);
    b.push(sx);
    a.push([0, 0, 0, dx, dy, 1, -sy * dx, -sy * dy]);
    b.push(sy);
  }
  // Gaussian elimination with partial pivoting
  const n = 8;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    if (Math.abs(a[pivot][col]) < 1e-12) return null;
    if (pivot !== col) { const t = a[pivot]; a[pivot] = a[col]; a[col] = t; const tb = b[pivot]; b[pivot] = b[col]; b[col] = tb; }
    const pv = a[col][col];
    for (let c = col; c < n; c++) a[col][c] /= pv;
    b[col] /= pv;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = a[r][col];
      if (!f) continue;
      for (let c = col; c < n; c++) a[r][c] -= f * a[col][c];
      b[r] -= f * b[col];
    }
  }
  return b; // h11 h12 h13 h21 h22 h23 h31 h32
}

export function warpPerspective(canvas, quad, opts) {
  const o = opts || {};
  const src = [
    { x: quad.topLeft.x, y: quad.topLeft.y },
    { x: quad.topRight.x, y: quad.topRight.y },
    { x: quad.bottomRight.x, y: quad.bottomRight.y },
    { x: quad.bottomLeft.x, y: quad.bottomLeft.y }
  ];
  const widthTop = dist(src[0], src[1]);
  const widthBottom = dist(src[3], src[2]);
  const heightLeft = dist(src[0], src[3]);
  const heightRight = dist(src[1], src[2]);
  const outW = Math.max(1, Math.round(o.width || Math.max(widthTop, widthBottom)));
  const outH = Math.max(1, Math.round(o.height || Math.max(heightLeft, heightRight)));
  const dst = [{ x: 0, y: 0 }, { x: outW, y: 0 }, { x: outW, y: outH }, { x: 0, y: outH }];
  const h = solveHomography(src, dst);
  if (!h) return null;

  const sctx = canvas.getContext('2d', { willReadFrequently: true });
  const sData = sctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const sw = canvas.width;
  const sh = canvas.height;
  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const octx = out.getContext('2d');
  const img = octx.createImageData(outW, outH);
  const [h11, h12, h13, h21, h22, h23, h31, h32] = h;
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const denom = h31 * x + h32 * y + 1;
      const sx = (h11 * x + h12 * y + h13) / denom;
      const sy = (h21 * x + h22 * y + h23) / denom;
      const i = (y * outW + x) * 4;
      if (sx < 0 || sy < 0 || sx >= sw - 1 || sy >= sh - 1) {
        img.data[i] = 255; img.data[i + 1] = 255; img.data[i + 2] = 255; img.data[i + 3] = 255;
        continue;
      }
      const x0 = sx | 0;
      const y0 = sy | 0;
      const fx = sx - x0;
      const fy = sy - y0;
      for (let c = 0; c < 3; c++) {
        const p00 = sData[(y0 * sw + x0) * 4 + c];
        const p10 = sData[(y0 * sw + x0 + 1) * 4 + c];
        const p01 = sData[((y0 + 1) * sw + x0) * 4 + c];
        const p11 = sData[((y0 + 1) * sw + x0 + 1) * 4 + c];
        const top = p00 + (p10 - p00) * fx;
        const bottom = p01 + (p11 - p01) * fx;
        img.data[i + c] = top + (bottom - top) * fy;
      }
      img.data[i + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  return out;
}

// ---------- duplicate detection ----------
export function dhash(canvas, size) {
  // 16x16 rather than the usual 8x8: two dense text pages look identical at
  // 8x8, and telling pages apart is the whole job here.
  const n = size || 16;
  const c = document.createElement('canvas');
  c.width = n + 1;
  c.height = n;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, n + 1, n);
  const d = ctx.getImageData(0, 0, n + 1, n).data;
  const gray = [];
  for (let i = 0; i < d.length; i += 4) gray.push(d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114);
  let bits = '';
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const left = gray[y * (n + 1) + x];
      const right = gray[y * (n + 1) + x + 1];
      bits += left > right ? '1' : '0';
    }
  }
  let hex = '';
  for (let i = 0; i < bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}

export function hamming(a, b) {
  if (!a || !b || a.length !== b.length) return Infinity;
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) { d += x & 1; x >>= 1; }
  }
  return d;
}

export function findDuplicate(hash, pages, threshold) {
  const t = threshold == null ? (hash && hash.length >= 48 ? 10 : 6) : threshold;
  for (let i = 0; i < (pages || []).length; i++) {
    const p = pages[i];
    if (p && p.hash && hamming(hash, p.hash) <= t) return i;
  }
  return -1;
}

// ---------- the scanner panel ----------
// Everything the UI needs in one mount: preview, capture, auto-crop, a page
// strip with delete, and a finish button that hands back the pages.
export function mountCameraScanner(opts) {
  const o = opts || {};
  const host = typeof o.mount === 'string' ? document.getElementById(o.mount) : o.mount;
  if (!host) return null;
  const lang = o.lang === 'en' ? 'en' : 'ar';
  const t = (ar, en) => (lang === 'en' ? en : ar);
  const pages = [];
  let stream = null;
  let running = false;

  host.innerHTML = '';
  host.className = (host.className + ' cam-scanner').trim();
  host.style.position = 'relative';

  const stage = document.createElement('div');
  stage.style.position = 'relative';
  stage.style.background = '#111';
  stage.style.borderRadius = '14px';
  stage.style.overflow = 'hidden';
  stage.style.minHeight = '240px';
  const video = document.createElement('video');
  video.playsInline = true;
  video.muted = true;
  video.autoplay = true;
  video.style.width = '100%';
  video.style.display = 'block';
  stage.appendChild(video);
  host.appendChild(stage);

  const status = document.createElement('p');
  status.className = 'hint';
  status.setAttribute('aria-live', 'polite');
  host.appendChild(status);

  const bar = document.createElement('div');
  bar.style.display = 'flex';
  bar.style.gap = '0.5rem';
  bar.style.flexWrap = 'wrap';
  bar.style.marginTop = '0.5rem';
  const shoot = document.createElement('button');
  shoot.type = 'button';
  shoot.className = 'primary';
  shoot.textContent = t('التقط صفحة', 'Capture page');
  const finish = document.createElement('button');
  finish.type = 'button';
  finish.className = 'ghost-btn';
  finish.textContent = t('خلص — اقرأ الصفحات', 'Done — read the pages');
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'quiet-btn';
  cancel.textContent = t('إلغاء', 'Cancel');
  bar.appendChild(shoot);
  bar.appendChild(finish);
  bar.appendChild(cancel);
  host.appendChild(bar);

  const strip = document.createElement('div');
  strip.style.display = 'flex';
  strip.style.gap = '0.4rem';
  strip.style.overflowX = 'auto';
  strip.style.marginTop = '0.6rem';
  host.appendChild(strip);

  const count = document.createElement('span');
  count.className = 'status-line';
  count.style.marginInlineStart = '0.5rem';
  bar.appendChild(count);

  function renderStrip() {
    strip.innerHTML = '';
    pages.forEach((p, i) => {
      const wrap = document.createElement('div');
      wrap.style.position = 'relative';
      const thumb = document.createElement('canvas');
      thumb.width = 64;
      thumb.height = 84;
      thumb.getContext('2d').drawImage(p.canvas, 0, 0, 64, 84);
      thumb.style.border = '1px solid rgba(0,0,0,.2)';
      thumb.style.borderRadius = '6px';
      wrap.appendChild(thumb);
      const del = document.createElement('button');
      del.type = 'button';
      del.textContent = '×';
      del.setAttribute('aria-label', t('حذف الصفحة', 'Delete page'));
      del.style.position = 'absolute';
      del.style.top = '-6px';
      del.style.insetInlineEnd = '-6px';
      del.style.width = '20px';
      del.style.height = '20px';
      del.style.borderRadius = '10px';
      del.style.border = '0';
      del.style.cursor = 'pointer';
      del.addEventListener('click', () => { pages.splice(i, 1); renderStrip(); });
      wrap.appendChild(del);
      strip.appendChild(wrap);
    });
    count.textContent = pages.length ? t(`${pages.length} صفحة`, `${pages.length} page(s)`) : '';
    if (o.onChange) o.onChange(pages.slice());
  }

  async function open() {
    if (running) return;
    try {
      // An injected stream is used as-is: handy for a file picker, and it is
      // how the tests drive the panel without a physical camera.
      stream = o.stream || await startStream({ facingMode: o.facingMode });
      video.srcObject = stream;
      await video.play().catch(() => {});
      running = true;
      status.textContent = t('وجّه الكاميرا على الصفحة، ثم «التقط صفحة». الصفحة تتقصّ لوحدها.', 'Point the camera at the page, then “Capture page”. The page is cropped automatically.');
    } catch (e) {
      status.textContent = cameraErrorText(e && e.code ? e.code : 'cam.failed', lang);
      if (o.onError) o.onError(e);
    }
  }

  function close() {
    stopStream(stream);
    stream = null;
    running = false;
    video.srcObject = null;
  }

  shoot.addEventListener('click', () => {
    if (!running) { status.textContent = cameraErrorText('cam.failed', lang); return; }
    let frame;
    try { frame = frameFromVideo(video); }
    catch (e) { status.textContent = cameraErrorText(e.code || 'cam.failed', lang); return; }
    let shot = frame;
    let cropped = false;
    if (o.autoCrop !== false) {
      const found = detectPaperQuad(frame);
      if (found) {
        const warped = warpPerspective(frame, found.quad);
        if (warped) { shot = warped; cropped = true; }
      }
    }
    const hash = dhash(shot);
    const dup = findDuplicate(hash, pages);
    if (dup >= 0 && !o.allowDuplicates) {
      status.textContent = t(`الصفحة دي مكررة على الصفحة ${dup + 1} — مش هتتضاف. حرّك الورقة وجرّب تاني.`,
        `This looks the same as page ${dup + 1} — not added. Move the paper and try again.`);
      return;
    }
    pages.push({ canvas: shot, hash, cropped, at: Date.now() });
    renderStrip();
    status.textContent = cropped
      ? t('اتقصّت على الورقة. اقلب الصفحة والتقط اللي بعدها.', 'Cropped to the paper. Turn the page and capture the next one.')
      : t('التقطت — مقدرتش أحدد حدود الورقة، فخدت الكادر كله.', 'Captured — paper edges not found, the whole frame was kept.');
    if (o.onCapture) o.onCapture(pages[pages.length - 1], pages.slice());
  });

  finish.addEventListener('click', () => {
    if (!pages.length) { status.textContent = cameraErrorText('cam.noPages', lang); return; }
    close();
    if (o.onDone) o.onDone(pages.slice());
  });

  cancel.addEventListener('click', () => {
    close();
    if (o.onCancel) o.onCancel();
  });

  open();

  return {
    video,
    get pages() { return pages.slice(); },
    open,
    close,
    capture: () => shoot.click(),
    destroy() { close(); host.innerHTML = ''; }
  };
}
