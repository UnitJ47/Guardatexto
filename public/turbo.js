'use strict';
// Pure helpers shared by the browser and Node. No remote calls or dependencies.
(function (root, factory) {
  const lib = factory();
  if (typeof module === 'object' && module.exports) module.exports = lib;
  if (root) root.GuardatextoTurbo = lib;
})(typeof window !== 'undefined' ? window : null, function () {
  function utf8Size(cp) { return cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4; }
  function splitUtf8(input, maxBytes = 330) {
    if (typeof input !== 'string') throw new TypeError('Texto inválido.');
    if (!Number.isInteger(maxBytes) || maxBytes < 4) throw new RangeError('Tamanho de trecho inválido.');
    if (!input) return [];
    const chunks = [];
    let start = 0, end = 0, bytes = 0, boundary = -1;
    while (end < input.length) {
      const cp = input.codePointAt(end);
      const step = cp > 0xffff ? 2 : 1;
      const add = utf8Size(cp);
      if (bytes > 0 && bytes + add > maxBytes) {
        const pos = boundary >= start + (end - start) / 2 ? boundary : end;
        chunks.push(input.slice(start, pos));
        start = pos;
        bytes = 0;
        boundary = -1;
        // Only scan the residual fragment, bounded by maxBytes.
        for (let i = start; i < end;) {
          const c = input.codePointAt(i), n = c > 0xffff ? 2 : 1;
          bytes += utf8Size(c);
          if (/\s/u.test(String.fromCodePoint(c))) boundary = i + n;
          i += n;
        }
      }
      bytes += add;
      if (/\s/u.test(String.fromCodePoint(cp))) boundary = end + step;
      end += step;
    }
    if (start < end) chunks.push(input.slice(start));
    return chunks;
  }
  function encodedLength(str) {
    // The remote service uses a URL with query parameters: count percent-encoded bytes.
    try { return encodeURIComponent(str).length; }
    catch { return [...str].reduce((n, ch) => n + 3 * utf8Size(ch.codePointAt(0)), 0); }
  }
  function batchUnits(units, maxItems = 48, maxEncoded = 6000) {
    if (!Number.isInteger(maxItems) || maxItems < 1 || !Number.isInteger(maxEncoded) || maxEncoded < 1) throw new RangeError('Limites de lote inválidos.');
    const batches = [];
    let batch = [], cost = 0;
    for (const unit of units) {
      const size = encodedLength(unit.text) + 8;
      if (batch.length && (batch.length >= maxItems || cost + size > maxEncoded)) {
        batches.push(batch); batch = []; cost = 0;
      }
      batch.push(unit); cost += size;
      if (batch.length >= maxItems || cost >= maxEncoded) {
        batches.push(batch); batch = []; cost = 0;
      }
    }
    if (batch.length) batches.push(batch);
    return batches;
  }
  class ProgressTracker {
    constructor(ownerLengths, occurrences) {
      this.remaining = ownerLengths.slice();
      this.occurrences = occurrences.slice();
      this.totalUnits = ownerLengths.reduce((n, x) => n + x, 0);
      this.totalFragments = occurrences.reduce((n, x) => n + x, 0);
      this.doneUnits = 0; this.doneFragments = 0;
      this.completed = new Set();
      this.seen = new Set();
    }
    mark(unitId, ownerId) {
      if (this.seen.has(unitId)) return false;
      if (!Number.isInteger(ownerId) || ownerId < 0 || ownerId >= this.remaining.length || this.remaining[ownerId] <= 0) throw new RangeError('Dono de trecho inválido.');
      this.seen.add(unitId); this.doneUnits++;
      this.remaining[ownerId]--;
      if (this.remaining[ownerId] === 0) {
        this.completed.add(ownerId);
        this.doneFragments += this.occurrences[ownerId];
      }
      return true;
    }
    get percent() { return this.totalFragments ? Math.round(100 * this.doneFragments / this.totalFragments) : 100; }
  }
  class LruCache {
    constructor(maxSize = 5000, ttlMs = 1800000, clock = () => Date.now()) {
      this.maxSize = maxSize; this.ttlMs = ttlMs; this.clock = clock;
      this.map = new Map();
    }
    get(key) {
      const entry = this.map.get(key);
      if (!entry) return undefined;
      if (entry.until <= this.clock()) { this.map.delete(key); return undefined; }
      this.map.delete(key); this.map.set(key, entry);
      return entry.value;
    }
    set(key, value) {
      if (this.maxSize <= 0) return;
      this.map.delete(key);
      this.map.set(key, { value, until: this.clock() + this.ttlMs });
      while (this.map.size > this.maxSize) this.map.delete(this.map.keys().next().value);
    }
    clear() { this.map.clear(); }
    get size() { return this.map.size; }
  }
  return { splitUtf8, batchUnits, encodedLength, ProgressTracker, LruCache };
});
