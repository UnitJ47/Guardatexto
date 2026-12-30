'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const state = {
    file: null, busy: false, worker: null, abort: null, output: null,
    outputName: '', canvas: null, bitmap: null, warnings: [], previewURL: null, resultURL: null
  };

  const TESSERACT_VERSION = '5.1.1';
  const TESSERACT_CDN = `https://cdn.jsdelivr.net/npm/tesseract.js@${TESSERACT_VERSION}/dist/tesseract.min.js`;
  const WORKER_CDN = `https://cdn.jsdelivr.net/npm/tesseract.js@${TESSERACT_VERSION}/dist/worker.min.js`;
  const CORE_CDN = `https://cdn.jsdelivr.net/npm/tesseract.js-core@${TESSERACT_VERSION}`;
  const LANG_CDN = 'https://tessdata.projectnaptha.com/4.0.0';
  const OPENCV_CDN = 'https://docs.opencv.org/4.10.0/opencv.js';
  const MAX_FILE_BYTES = 40 * 1024 * 1024;
  const MAX_PIXELS = 30_000_000;
  const MAX_SIDE = 10_000;
  const OCR_MAX_SIDE = 2_800;
  const OCR_MAX_PIXELS = 8_000_000;
  const IMAGE_EXTENSIONS = new Set([
    'png', 'jpg', 'jpeg', 'jfif', 'webp', 'gif', 'bmp', 'dib', 'tif', 'tiff',
    'avif', 'heic', 'heif', 'svg', 'svgz', 'ico', 'apng', 'jxl'
  ]);
  let tesseractPromise = null;
  let openCVPromise = null;
  let openCVFailure = null;

  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const extOf = name => String(name || '').split('.').pop().toLowerCase();
  const safeMessage = error => String(error?.message || error || 'Falha desconhecida.');

  function status(message, kind = 'info') {
    const el = $('imageStatus');
    if (!el) return;
    el.textContent = message;
    el.dataset.kind = kind;
  }
  function progress(value, label, kind = 'info') {
    const p = $('imageProgress');
    if (p) p.value = Math.max(0, Math.min(100, value));
    if (label) status(label, kind);
  }
  function setBusy(value) {
    state.busy = value;
    const button = $('imageTranslateButton');
    if (button) button.textContent = value ? 'Cancelar processamento' : (state.output ? 'Baixar imagem traduzida' : 'Traduzir imagem');
    const input = $('imageFileInput');
    if (input) input.disabled = value;
    const lang = $('imageLanguage');
    if (lang) lang.disabled = value;
  }
  function isSupportedImage(file) {
    if (!file) return false;
    if (/^image\//i.test(file.type || '')) return true;
    return IMAGE_EXTENSIONS.has(extOf(file.name));
  }
  function loadScript(src, test) {
    if (test()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const old = [...document.scripts].find(s => s.src === src);
      if (old && old.dataset.gtxLoadState === 'loading') {
        old.addEventListener('load', () => test() ? resolve() : reject(new Error('A biblioteca carregou, mas não iniciou corretamente.')), { once: true });
        old.addEventListener('error', () => reject(new Error('Não foi possível carregar uma biblioteca de imagem.')), { once: true });
        return;
      }
      // A listener attached after a script has already fired load/error will never run.
      // Remove stale tags and make a fresh, observable attempt instead of hanging forever.
      if (old && !test()) old.remove();
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.dataset.gtxLoadState = 'loading';
      script.onload = () => {
        script.dataset.gtxLoadState = 'loaded';
        if (test()) resolve();
        else reject(new Error('A biblioteca baixou, mas não disponibilizou os recursos esperados.'));
      };
      script.onerror = () => {
        script.dataset.gtxLoadState = 'failed';
        reject(new Error('Falha ao baixar componente gratuito: ' + new URL(src).hostname));
      };
      document.head.append(script);
    });
  }
  async function ensureTesseract() {
    if (!tesseractPromise) {
      tesseractPromise = loadScript(TESSERACT_CDN, () => !!window.Tesseract?.createWorker)
        .catch(error => { tesseractPromise = null; throw error; });
    }
    await tesseractPromise;
  }
  async function ensureOpenCV() {
    if (window.cv?.Mat && window.cv?.inpaint) return window.cv;
    if (openCVFailure) throw openCVFailure;
    if (!openCVPromise) {
      openCVPromise = (async () => {
        // The OpenCV script's onload fires before its WebAssembly runtime is always
        // ready. Wait for the global object first, then for onRuntimeInitialized.
        await loadScript(OPENCV_CDN, () => !!window.cv);
        const cvRef = window.cv;
        if (cvRef?.Mat && cvRef?.inpaint) return cvRef;
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('OpenCV não inicializou dentro do tempo esperado.')), 45_000);
          const previous = cvRef?.onRuntimeInitialized;
          if (!cvRef) { clearTimeout(timer); reject(new Error('OpenCV não disponibilizou o runtime.')); return; }
          cvRef.onRuntimeInitialized = () => {
            clearTimeout(timer);
            try { if (typeof previous === 'function') previous(); } catch {}
            if (cvRef.Mat && cvRef.inpaint) resolve();
            else reject(new Error('OpenCV iniciou sem o módulo de restauração.'));
          };
          if (cvRef.Mat && cvRef.inpaint) { clearTimeout(timer); resolve(); }
        });
        return cvRef;
      })().catch(error => { openCVFailure = error; openCVPromise = null; throw error; });
    }
    return openCVPromise;
  }
  function getImageLanguage() {
    const choice = $('imageLanguage')?.value || 'auto';
    if (choice === 'en') return 'eng';
    if (choice === 'ja') return 'jpn';
    if (choice === 'ja-vertical') return 'jpn_vert';
    if (choice === 'zh') return 'chi_sim';
    if (choice === 'zh-traditional') return 'chi_tra';
    // Deliberately keep automatic OCR to three models. Loading every variant at once
    // consumed hundreds of MB and froze Chromium on ordinary PCs.
    return 'eng+jpn_vert+chi_sim';
  }
  function extractLines(data) {
    const out = [];
    const add = line => {
      const text = String(line?.text || '').replace(/\s+/gu, ' ').trim();
      const b = line?.bbox;
      if (!text || !b || ![b.x0, b.y0, b.x1, b.y1].every(Number.isFinite)) return;
      if (!/[\p{L}\p{N}]/u.test(text)) return;
      // CJK OCR confidence is often lower than Latin OCR; use a lower cutoff to
      // avoid dropping every short vertical Japanese line.
      if (Number.isFinite(line.confidence) && line.confidence < 12) return;
      if (out.some(x => x.text === text && Math.abs(x.bbox.x0 - b.x0) < 3 && Math.abs(x.bbox.y0 - b.y0) < 3)) return;
      out.push({ text, bbox: { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 }, confidence: line.confidence ?? 0 });
    };
    for (const block of data?.blocks || []) for (const para of block.paragraphs || []) for (const line of para.lines || []) add(line);
    if (!out.length) for (const line of data?.lines || []) add(line);
    return out.sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
  }
  function groupVerticalColumns(lines) {
    const vertical = [], other = [];
    for (const line of lines || []) {
      const w = Math.max(1, line.bbox.x1 - line.bbox.x0);
      const h = Math.max(1, line.bbox.y1 - line.bbox.y0);
      if (h >= w * 1.4 && h >= 18) vertical.push(line);
      else other.push(line);
    }
    vertical.sort((a, b) => a.bbox.y0 - b.bbox.y0 || b.bbox.x0 - a.bbox.x0);
    const groups = [];
    for (const line of vertical) {
      let best = null, bestGap = Infinity;
      for (const group of groups) {
        const g = group.bbox;
        const overlap = Math.max(0, Math.min(g.y1, line.bbox.y1) - Math.max(g.y0, line.bbox.y0));
        const minHeight = Math.max(1, Math.min(g.y1 - g.y0, line.bbox.y1 - line.bbox.y0));
        const overlapRatio = overlap / minHeight;
        const gap = Math.max(0, Math.max(g.x0, line.bbox.x0) - Math.min(g.x1, line.bbox.x1));
        const maxWidth = Math.max(g.x1 - g.x0, line.bbox.x1 - line.bbox.x0);
        if (overlapRatio >= .42 && gap <= Math.max(12, Math.min(24, maxWidth * 1.35)) && gap < bestGap) {
          best = group; bestGap = gap;
        }
      }
      if (best) {
        best.items.push(line);
        best.bbox.x0 = Math.min(best.bbox.x0, line.bbox.x0);
        best.bbox.y0 = Math.min(best.bbox.y0, line.bbox.y0);
        best.bbox.x1 = Math.max(best.bbox.x1, line.bbox.x1);
        best.bbox.y1 = Math.max(best.bbox.y1, line.bbox.y1);
      } else groups.push({ items: [line], bbox: { ...line.bbox } });
    }
    const combined = groups.map(group => {
      const items = group.items.sort((a, b) => b.bbox.x0 - a.bbox.x0);
      return {
        text: items.map(item => String(item.text).replace(/\s+/gu, '')).join(''),
        bbox: group.bbox,
        confidence: items.reduce((sum, item) => sum + (item.confidence || 0), 0) / Math.max(1, items.length)
      };
    });
    return [...other, ...combined].sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
  }
  function utf8Length(text) { return new TextEncoder().encode(text).length; }
  function splitForAPI(text, maxBytes = 460) {
    if (utf8Length(text) <= maxBytes) return [text];
    const sentences = text.match(/[^.!?。！？]+[.!?。！？]?/gu) || [text];
    const result = [];
    let current = '';
    for (const sentence of sentences) {
      if (utf8Length(sentence) > maxBytes) {
        if (current.trim()) result.push(current.trim());
        current = '';
        let piece = '';
        for (const char of sentence) {
          if (piece && utf8Length(piece + char) > maxBytes) { result.push(piece); piece = ''; }
          piece += char;
        }
        if (piece.trim()) result.push(piece.trim());
      } else if (current && utf8Length(current + sentence) > maxBytes) {
        result.push(current.trim()); current = sentence;
      } else current += sentence;
    }
    if (current.trim()) result.push(current.trim());
    return result.filter(Boolean);
  }
  async function readNDJSON(response, onEvent, signal) {
    if (!response.body?.getReader) throw new Error('Este navegador não oferece leitura de tradução em fluxo.');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        if (signal.aborted) throw new DOMException('Cancelado', 'AbortError');
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const row = buffer.slice(0, newline).trim(); buffer = buffer.slice(newline + 1);
          if (!row) continue;
          try { onEvent(JSON.parse(row)); } catch { /* Ignore only a malformed progress row. */ }
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) { try { onEvent(JSON.parse(buffer)); } catch {} }
    } finally { try { reader.releaseLock(); } catch {} }
  }
  async function translateChunks(texts, signal) {
    const expanded = [];
    texts.forEach((text, originalIndex) => splitForAPI(text).forEach(part => expanded.push({ part, originalIndex })));
    const translatedParts = new Array(expanded.length).fill(null);
    const failedParts = new Set();
    let cursor = 0;
    while (cursor < expanded.length) {
      if (signal.aborted) throw new DOMException('Cancelado', 'AbortError');
      const batch = []; let bytes = 0;
      while (cursor < expanded.length && batch.length < 32) {
        const item = expanded[cursor], size = utf8Length(item.part);
        if (batch.length && bytes + size > 6_200) break;
        batch.push(item); bytes += size; cursor++;
      }
      const start = cursor - batch.length;
      try {
        const response = await fetch('/api/translate-stream', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
          body: JSON.stringify({ sourceLanguage: 'auto', texts: batch.map(item => item.part) })
        });
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(body.error || `Serviço de tradução respondeu HTTP ${response.status}.`);
        }
        await readNDJSON(response, event => {
          if (event.type === 'phase' && event.message) status('Traduzindo: ' + event.message, 'info');
          if (event.type === 'result' && Number.isInteger(event.index) && event.index >= 0 && event.index < batch.length) {
            const item = event.result || {};
            const absolute = start + event.index;
            if (item.text && !item.error) translatedParts[absolute] = item.text;
            else failedParts.add(absolute);
          }
        }, signal);
      } catch (error) {
        if (error.name === 'AbortError') throw error;
        for (let i = start; i < expanded.length; i++) failedParts.add(i);
        state.warnings.push(`O serviço de tradução ficou indisponível; ${expanded.length - start} trecho(s) foram mantidos no original: ${safeMessage(error)}`);
        // Do not fire one more request per batch after a network/service outage.
        cursor = expanded.length;
      }
      progress(42 + 32 * cursor / Math.max(1, expanded.length), `Tradução de imagem: ${cursor}/${expanded.length} partes processadas`);
      await tick();
    }
    const translated = texts.slice();
    const failedOriginals = new Set();
    const collected = texts.map(() => []);
    expanded.forEach((item, index) => {
      if (failedParts.has(index) || !translatedParts[index]) failedOriginals.add(item.originalIndex);
      else collected[item.originalIndex].push(translatedParts[index]);
    });
    for (let i = 0; i < texts.length; i++) {
      if (!failedOriginals.has(i) && collected[i].length) translated[i] = collected[i].join(' ');
      else {
        translated[i] = texts[i];
        state.warnings.push(`Texto ${i + 1} mantido no idioma original porque não recebeu tradução.`);
      }
    }
    return { translated, failedOriginals };
  }
  function clampRect(box, width, height, pad = 3) {
    const x0 = Math.max(0, Math.floor(box.x0 - pad));
    const y0 = Math.max(0, Math.floor(box.y0 - pad));
    const x1 = Math.min(width, Math.ceil(box.x1 + pad));
    const y1 = Math.min(height, Math.ceil(box.y1 + pad));
    return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
  }
  function sampleBorder(imageData, width, height, r) {
    const d = imageData.data, samples = [];
    const add = (x, y) => {
      if (x < 0 || y < 0 || x >= width || y >= height) return;
      const i = (y * width + x) * 4;
      samples.push([d[i], d[i + 1], d[i + 2], d[i + 3]]);
    };
    const stepX = Math.max(1, Math.floor(r.w / 30)), stepY = Math.max(1, Math.floor(r.h / 30));
    for (let x = r.x; x < r.x + r.w; x += stepX) { add(x, r.y - 2); add(x, r.y + r.h + 1); }
    for (let y = r.y; y < r.y + r.h; y += stepY) { add(r.x - 2, y); add(r.x + r.w + 1, y); }
    if (!samples.length) return null;
    const mean = [0, 0, 0, 0];
    for (const p of samples) p.forEach((v, i) => mean[i] += v / samples.length);
    let variance = 0;
    for (const p of samples) variance += Math.pow((p[0] * .299 + p[1] * .587 + p[2] * .114) - (mean[0] * .299 + mean[1] * .587 + mean[2] * .114), 2) / samples.length;
    return { color: mean, deviation: Math.sqrt(variance) };
  }
  function estimateInk(imageData, width, height, r, bg) {
    const d = imageData.data, dark = [], light = [];
    const step = Math.max(1, Math.floor(Math.min(r.w, r.h) / 30));
    for (let y = r.y + 1; y < r.y + r.h - 1; y += step) for (let x = r.x + 1; x < r.x + r.w - 1; x += step) {
      const i = (y * width + x) * 4, lum = d[i] * .299 + d[i + 1] * .587 + d[i + 2] * .114;
      if (lum < 100) dark.push([d[i], d[i + 1], d[i + 2]]);
      else if (lum > 215) light.push([d[i], d[i + 1], d[i + 2]]);
    }
    const bgLuma = bg ? bg.color[0] * .299 + bg.color[1] * .587 + bg.color[2] * .114 : 255;
    const pixels = bgLuma > 128 ? dark : light;
    if (!pixels.length) return bgLuma > 128 ? '#202020' : '#ffffff';
    const avg = [0, 0, 0];
    pixels.forEach(p => p.forEach((v, i) => avg[i] += v / pixels.length));
    return `rgb(${avg.map(v => Math.round(v)).join(',')})`;
  }
  function wrapText(ctx, text, maxWidth) {
    const words = String(text).split(/\s+/u).filter(Boolean), lines = [];
    let line = '';
    for (const word of words) {
      if (ctx.measureText(word).width > maxWidth) {
        if (line) { lines.push(line); line = ''; }
        let part = '';
        for (const char of word) {
          if (part && ctx.measureText(part + char).width > maxWidth) { lines.push(part); part = ''; }
          part += char;
        }
        line = part;
        continue;
      }
      const candidate = line ? line + ' ' + word : word;
      if (line && ctx.measureText(candidate).width > maxWidth) { lines.push(line); line = word; }
      else line = candidate;
    }
    if (line) lines.push(line);
    return lines;
  }
  function fitText(ctx, text, rect, ink) {
    const maxWidth = Math.max(8, rect.w - 5), maxHeight = Math.max(8, rect.h - 4);
    let fontSize = Math.max(7, Math.min(32, rect.h * 0.76));
    let lines = [];
    while (fontSize >= 5.5) {
      ctx.font = `600 ${fontSize}px Arial, "Segoe UI", "Noto Sans", "Liberation Sans", sans-serif`;
      lines = wrapText(ctx, text, maxWidth);
      const lineHeight = fontSize * 1.12;
      if (lines.length * lineHeight <= maxHeight && lines.every(line => ctx.measureText(line).width <= maxWidth)) break;
      fontSize -= 0.5;
    }
    fontSize = Math.max(5.5, fontSize);
    ctx.font = `600 ${fontSize}px Arial, "Segoe UI", "Noto Sans", "Liberation Sans", sans-serif`;
    const lineHeight = Math.max(6, fontSize * 1.12);
    const totalHeight = lines.length * lineHeight;
    const centerY = rect.y + rect.h / 2;
    const lum = (() => { const m = String(ink).match(/\d+/gu); return m?.length >= 3 ? Number(m[0]) * .299 + Number(m[1]) * .587 + Number(m[2]) * .114 : 32; })();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(.8, fontSize * .09);
    ctx.strokeStyle = lum > 128 ? 'rgba(0,0,0,.72)' : 'rgba(255,255,255,.82)';
    ctx.fillStyle = ink;
    lines.forEach((line, i) => {
      const y = centerY - totalHeight / 2 + lineHeight * (i + .5);
      ctx.strokeText(line, rect.x + rect.w / 2, y, maxWidth);
      ctx.fillText(line, rect.x + rect.w / 2, y, maxWidth);
    });
    return { fontSize, lines: lines.length, overflowRisk: fontSize <= 6 };
  }
  function scaledOCRCanvas(sourceCanvas) {
    const side = Math.max(sourceCanvas.width, sourceCanvas.height);
    const pixels = sourceCanvas.width * sourceCanvas.height;
    // Small manga pages frequently contain tiny vertical glyphs. Upscale those
    // for OCR, while downscaling very large images to cap memory and CPU usage.
    const scale = side < 1_500
      ? Math.min(3, 2_200 / side, Math.sqrt(OCR_MAX_PIXELS / pixels))
      : Math.min(1, OCR_MAX_SIDE / side, Math.sqrt(OCR_MAX_PIXELS / pixels));
    if (Math.abs(scale - 1) < .001) return { canvas: sourceCanvas, scaleX: 1, scaleY: 1 };
    const width = Math.max(1, Math.round(sourceCanvas.width * scale));
    const height = Math.max(1, Math.round(sourceCanvas.height * scale));
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sourceCanvas, 0, 0, width, height);
    return { canvas, scaleX: sourceCanvas.width / width, scaleY: sourceCanvas.height / height };
  }
  async function recognize(canvas, language, signal) {
    await ensureTesseract();
    if (signal.aborted) throw new DOMException('Cancelado', 'AbortError');
    state.worker = await window.Tesseract.createWorker(language, 1, {
      workerPath: WORKER_CDN, corePath: CORE_CDN, langPath: LANG_CDN, cacheMethod: 'write',
      logger: message => {
        if (signal.aborted) return;
        if (message.status === 'loading language traineddata') progress(8 + (message.progress || 0) * 16, `Baixando OCR (${language})…`);
        else if (message.status === 'recognizing text') progress(25 + (message.progress || 0) * 15, 'Reconhecendo textos…');
      }
    });
    try { await state.worker.setParameters?.({ preserve_interword_spaces: '1', tessedit_pageseg_mode: '11' }); } catch {}
    const result = await state.worker.recognize(canvas, {}, { text: true, blocks: true });
    return extractLines(result.data);
  }
  function extensionForMime(mime) {
    if (mime === 'image/jpeg') return 'jpg';
    if (mime === 'image/webp') return 'webp';
    return 'png';
  }
  function preferredMime(file) {
    const type = String(file.type || '').toLowerCase();
    const ext = extOf(file.name);
    if (type === 'image/jpeg' || ['jpg', 'jpeg', 'jfif'].includes(ext)) return 'image/jpeg';
    if (type === 'image/webp' || ext === 'webp') return 'image/webp';
    if (type === 'image/png' || ['png', 'apng'].includes(ext)) return 'image/png';
    // Canvas encoders are broadly guaranteed for PNG; GIF, TIFF, BMP, AVIF,
    // HEIC, SVG and other decodable inputs are exported as PNG still images.
    return 'image/png';
  }
  function mimeFor(file) { return preferredMime(file); }
  function outputNameFor(file, mime) {
    const wantedExt = extensionForMime(mime);
    const originalExt = extOf(file.name);
    const originalMime = preferredMime(file);
    const outputExt = mime === originalMime && ['png', 'apng', 'jpg', 'jpeg', 'jfif', 'webp'].includes(originalExt)
      ? (originalExt === 'apng' ? 'png' : originalExt === 'jfif' ? 'jpg' : originalExt)
      : wantedExt;
    const stem = file.name.replace(/\.[^.]+$/u, '') || 'imagem';
    return `${stem}.${outputExt}`;
  }
  async function canvasBlob(canvas, mime) {
    const tryType = type => new Promise(resolve => canvas.toBlob(blob => resolve(blob), type, type === 'image/jpeg' || type === 'image/webp' ? .96 : undefined));
    let blob = await tryType(mime);
    if (blob && blob.type === mime) return { blob, mime };
    blob = await tryType('image/png');
    if (!blob) throw new Error('O navegador não conseguiu exportar a imagem.');
    return { blob, mime: 'image/png' };
  }
  async function loadImageCanvas(file) {
    let bitmap;
    try { bitmap = await createImageBitmap(file); }
    catch (error) { throw new Error(`O navegador não conseguiu abrir este formato de imagem (${safeMessage(error)}). Converta para PNG ou JPEG e tente novamente.`); }
    if (bitmap.width > MAX_SIDE || bitmap.height > MAX_SIDE || bitmap.width * bitmap.height > MAX_PIXELS) {
      bitmap.close();
      throw new Error(`Imagem grande demais para processar sem travar o navegador. Limite seguro: ${MAX_PIXELS.toLocaleString('pt-BR')} pixels e ${MAX_SIDE.toLocaleString('pt-BR')} px por lado.`);
    }
    const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: true });
    if (!ctx) { bitmap.close(); throw new Error('O navegador não conseguiu reservar memória para a imagem.'); }
    ctx.drawImage(bitmap, 0, 0);
    return { bitmap, canvas };
  }
  function imagePreviewURL(img, file) {
    if (img.dataset.objectUrl) URL.revokeObjectURL(img.dataset.objectUrl);
    const url = URL.createObjectURL(file); img.dataset.objectUrl = url; img.src = url;
  }
  function setPreview(file) {
    state.file = file; state.output = null; state.outputName = ''; state.warnings = [];
    if (state.resultURL) { URL.revokeObjectURL(state.resultURL); state.resultURL = null; }
    imagePreviewURL($('imageOriginalPreview'), file);
    $('imageFileName').textContent = file.name;
    $('imageFileInfo').textContent = `${(file.size / 1024 / 1024).toFixed(2)} MB · ${file.type || 'tipo detectado pelo navegador'} · formato de saída preservado quando suportado`;
    $('imagePreviewPanel').classList.remove('hidden');
    $('imageTranslateButton').disabled = false;
    $('imageTranslateButton').textContent = 'Traduzir imagem';
    $('imageResultPanel').classList.add('hidden');
    $('imageDownloadButton').classList.add('hidden'); $('imageDownloadButton').hidden = true;
    $('imageDimensions').textContent = '';
    progress(0, 'Imagem carregada. Pronta para reconhecimento.');
  }
  // Inpainting works on a local crop, never on the full page. Cap each crop as
  // well: one unusually large OCR box must not allocate another full-resolution
  // canvas + several OpenCV matrices and freeze Chromium.
  const MAX_INPAINT_PATCH_PIXELS = 1_200_000;
  const MAX_INPAINT_PATCH_SIDE = 1_600;
  function samplePatch(bitmap, outputCtx, rect, imageWidth, imageHeight) {
    const pad = Math.max(8, Math.min(24, Math.round(Math.max(rect.w, rect.h) * .22)));
    const left = Math.max(0, rect.x - pad), top = Math.max(0, rect.y - pad);
    const right = Math.min(imageWidth, rect.x + rect.w + pad), bottom = Math.min(imageHeight, rect.y + rect.h + pad);
    const width = Math.max(1, right - left), height = Math.max(1, bottom - top);
    const scale = Math.min(
      1,
      MAX_INPAINT_PATCH_SIDE / Math.max(width, height),
      Math.sqrt(MAX_INPAINT_PATCH_PIXELS / (width * height))
    );
    const patchWidth = Math.max(1, Math.round(width * scale));
    const patchHeight = Math.max(1, Math.round(height * scale));
    const sx = patchWidth / width, sy = patchHeight / height;
    const localX = Math.floor((rect.x - left) * sx);
    const localY = Math.floor((rect.y - top) * sy);
    const localRight = Math.min(patchWidth, Math.ceil((rect.x + rect.w - left) * sx));
    const localBottom = Math.min(patchHeight, Math.ceil((rect.y + rect.h - top) * sy));
    const patch = document.createElement('canvas'); patch.width = patchWidth; patch.height = patchHeight;
    const pctx = patch.getContext('2d', { willReadFrequently: true });
    if (!pctx) throw new Error('Memória insuficiente para preparar a restauração da imagem.');
    pctx.imageSmoothingEnabled = true;
    pctx.imageSmoothingQuality = 'high';
    pctx.drawImage(bitmap, left, top, width, height, 0, 0, patchWidth, patchHeight);
    return {
      patch, pctx, left, top, width: patchWidth, height: patchHeight,
      localRect: {
        x: localX, y: localY,
        w: Math.max(1, localRight - localX), h: Math.max(1, localBottom - localY)
      }
    };
  }
  // Modo simples: cobre a caixa do texto com a cor estimada das bordas e
  // escreve a tradução por cima. Não usa OpenCV/inpainting: evita travamentos
  // e dependências pesadas, mas fundos com textura podem deixar um retângulo visível.
  async function restoreOneRegion(bitmap, outputCtx, rect, imageWidth, imageHeight, signal, index, total) {
    if (signal.aborted) throw new DOMException('Cancelado', 'AbortError');
    const part = samplePatch(bitmap, outputCtx, rect, imageWidth, imageHeight);
    const pixels = part.pctx.getImageData(0, 0, part.width, part.height);
    const bg = sampleBorder(pixels, part.width, part.height, part.localRect);
    const ink = estimateInk(pixels, part.width, part.height, part.localRect, bg);
    const color = bg?.color || [255, 255, 255, 255];
    part.pctx.fillStyle = `rgba(${Math.round(color[0])},${Math.round(color[1])},${Math.round(color[2])},${Math.max(.85, Math.min(1, color[3] / 255))})`;
    part.pctx.fillRect(part.localRect.x, part.localRect.y, part.localRect.w, part.localRect.h);
    outputCtx.drawImage(part.patch, part.localRect.x, part.localRect.y, part.localRect.w, part.localRect.h, rect.x, rect.y, rect.w, rect.h);
    if (bg && bg.deviation >= 20) {
      state.warnings.push(`A região ${index + 1} tem fundo irregular; foi coberta com uma cor média das bordas. Pode aparecer uma área lisa.`);
    }
    progress(76 + 18 * (index + 1) / Math.max(1, total), `Apagando texto e preparando tradução: ${index + 1}/${total} regiões`);
    await tick();
    return { ink, restored: true };
  }
  async function processImage() {
    if (!state.file || state.busy) return;
    if (!isSupportedImage(state.file)) { status('Este arquivo não foi identificado como imagem. Escolha um arquivo que o navegador consiga abrir como imagem.', 'error'); return; }
    const file = state.file;
    const controller = new AbortController(); state.abort = controller; setBusy(true);
    let originalBitmap = null;
    try {
      progress(2, 'Abrindo imagem e verificando memória disponível…');
      const loaded = await loadImageCanvas(file); originalBitmap = loaded.bitmap; state.bitmap = originalBitmap; state.canvas = loaded.canvas;
      $('imageDimensions').textContent = `${originalBitmap.width} × ${originalBitmap.height} px`;
      const ocr = scaledOCRCanvas(loaded.canvas);
      if (ocr.canvas !== loaded.canvas) status(`Preparando OCR em escala reduzida (${ocr.canvas.width} × ${ocr.canvas.height}); a imagem final manterá a resolução original.`, 'info');
      await tick();
      const language = getImageLanguage();
      const detected = groupVerticalColumns(await recognize(ocr.canvas, language, controller.signal));
      const lines = detected.map(item => ({
        ...item,
        bbox: {
          x0: item.bbox.x0 * ocr.scaleX, y0: item.bbox.y0 * ocr.scaleY,
          x1: item.bbox.x1 * ocr.scaleX, y1: item.bbox.y1 * ocr.scaleY
        }
      }));
      if (controller.signal.aborted) throw new DOMException('Cancelado', 'AbortError');
      if (!lines.length) throw new Error('Nenhum texto foi reconhecido. Selecione o idioma correto (inglês, japonês horizontal/vertical ou chinês) e tente novamente.');
      progress(42, `${lines.length} região(ões) detectadas. Traduzindo os textos…`);
      const translated = await translateChunks(lines.map(line => line.text), controller.signal);
      if (controller.signal.aborted) throw new DOMException('Cancelado', 'AbortError');
      const changed = [];
      for (let i = 0; i < lines.length; i++) {
        if (!translated.failedOriginals.has(i) && translated.translated[i] && translated.translated[i].trim() !== lines[i].text.trim()) {
          changed.push({ line: lines[i], text: translated.translated[i] });
        }
      }
      if (!changed.length) {
        state.warnings.push('Nenhum texto recebeu tradução diferente do original. A imagem será preservada sem apagar os textos que não foram traduzidos.');
        progress(75, 'Nenhuma tradução confirmada; mantendo o original para evitar apagar texto.', 'warning');
      } else {
        const outCtx = loaded.canvas.getContext('2d', { willReadFrequently: true });
        for (let i = 0; i < changed.length; i++) {
          if (controller.signal.aborted) throw new DOMException('Cancelado', 'AbortError');
          const line = changed[i].line;
          const rect = clampRect(line.bbox, loaded.canvas.width, loaded.canvas.height, Math.max(1, Math.round(Math.min(loaded.canvas.width, loaded.canvas.height) * .001)));
          const restored = await restoreOneRegion(originalBitmap, outCtx, rect, loaded.canvas.width, loaded.canvas.height, controller.signal, i, changed.length);
          const fit = fitText(outCtx, changed[i].text, rect, restored.ink);
          if (fit.overflowRisk) state.warnings.push(`A tradução da região ${i + 1} ficou pequena para caber na caixa original.`);
          if ((i + 1) % 3 === 0) await tick();
        }
      }
      if (controller.signal.aborted) throw new DOMException('Cancelado', 'AbortError');
      progress(96, 'Preparando arquivo de saída…');
      const wantedMime = preferredMime(file);
      const output = await canvasBlob(loaded.canvas, wantedMime);
      state.output = output.blob;
      state.outputName = outputNameFor(file, output.mime);
      if (output.mime !== wantedMime || !['png', 'jpg', 'jpeg', 'jfif', 'webp', 'apng'].includes(extOf(file.name))) {
        state.warnings.push(`O formato de entrada (${file.type || extOf(file.name)}) foi exportado como ${output.mime === 'image/png' ? 'PNG' : output.mime} porque o navegador não oferece codificação confiável no formato original.`);
      }
      if (extOf(file.name) === 'gif' || extOf(file.name) === 'apng') state.warnings.push('Imagem animada: apenas o quadro exibido pelo navegador foi processado; a animação não é preservada.');
      state.resultURL = URL.createObjectURL(output.blob);
      $('imageTranslatedPreview').src = state.resultURL;
      $('imageResultPanel').classList.remove('hidden');
      $('imageDownloadButton').classList.remove('hidden'); $('imageDownloadButton').hidden = false; $('imageDownloadButton').disabled = false;
      $('imageDownloadButton').textContent = `Baixar ${state.outputName}`;
      $('imageDimensionsOut').textContent = `${loaded.canvas.width} × ${loaded.canvas.height} px · ${output.mime} · ${changed.length}/${lines.length} textos redesenhados`;
      progress(100, `Concluído: ${changed.length} texto(s) redesenhado(s), ${translated.failedOriginals.size} pendência(s).`);
      if (state.warnings.length) status(`Concluído com ${state.warnings.length} aviso(s): ${state.warnings[0]}`, 'warning');
    } catch (error) {
      if (error.name === 'AbortError') status('Processamento cancelado.', 'warning');
      else status(safeMessage(error), 'error');
    } finally {
      if (state.worker) { try { await state.worker.terminate(); } catch {} state.worker = null; }
      if (originalBitmap) { try { originalBitmap.close(); } catch {} }
      state.bitmap = null; state.canvas = null; state.abort = null; setBusy(false);
      if (!state.output) { $('imageDownloadButton').classList.add('hidden'); $('imageDownloadButton').hidden = true; }
      else { $('imageTranslateButton').disabled = true; $('imageTranslateButton').textContent = 'Imagem pronta'; }
    }
  }
  function downloadImage() {
    if (!state.output || !state.file) return;
    const url = URL.createObjectURL(state.output), a = document.createElement('a');
    a.href = url; a.download = state.outputName || state.file.name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15_000);
  }
  function choose(file) {
    if (!file) return;
    if (!isSupportedImage(file)) { status('O arquivo não foi identificado como imagem. Use um formato de imagem que o navegador consiga abrir.', 'error'); return; }
    if (file.size > MAX_FILE_BYTES) { status(`A imagem ultrapassa o limite seguro de ${(MAX_FILE_BYTES / 1024 / 1024).toFixed(0)} MB.`, 'error'); return; }
    setPreview(file);
  }
  function installGlobalDrop() {
    document.addEventListener('dragover', event => {
      if ([...(event.dataTransfer?.items || [])].some(item => item.kind === 'file' && (String(item.type || '').startsWith('image/') || item.type === ''))) {
        event.preventDefault();
        document.body.classList.add('gtx-image-dragging');
      }
    }, true);
    document.addEventListener('dragleave', event => {
      if (!event.relatedTarget) document.body.classList.remove('gtx-image-dragging');
    }, true);
    document.addEventListener('drop', event => {
      document.body.classList.remove('gtx-image-dragging');
      const file = event.dataTransfer?.files?.[0];
      if (!isSupportedImage(file)) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (!state.busy) choose(file);
    }, true);
  }
  function init() {
    const input = $('imageFileInput'), drop = $('imageDropzone'), button = $('imageTranslateButton'), download = $('imageDownloadButton');
    if (!input || !drop || !button || !download) return;
    input.accept = 'image/*';
    input.addEventListener('change', event => choose(event.target.files?.[0]));
    drop.addEventListener('click', () => { if (!state.busy) { input.value = ''; input.click(); } });
    drop.addEventListener('keydown', event => { if (!state.busy && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); input.value = ''; input.click(); } });
    drop.addEventListener('dragover', event => { event.preventDefault(); drop.classList.add('dragover'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
    drop.addEventListener('drop', event => { event.preventDefault(); event.stopPropagation(); drop.classList.remove('dragover'); if (!state.busy) choose(event.dataTransfer?.files?.[0]); });
    button.addEventListener('click', () => { if (state.busy) state.abort?.abort(); else if (state.output) downloadImage(); else processImage(); });
    download.addEventListener('click', downloadImage);
    installGlobalDrop();
    window.GuardatextoImages = { isImage: isSupportedImage, choose };
  }
  window.GuardatextoImageCore = {
    isSupportedImage, extractLines, groupVerticalColumns, splitForAPI, wrapText, mimeFor, preferredMime,
    outputNameFor, clampRect, scaledOCRCanvas, MAX_PIXELS, MAX_FILE_BYTES
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true }); else init();
})();
