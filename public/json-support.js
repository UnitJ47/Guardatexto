'use strict';
// JSON support: translates only string values. Keys, numbers, booleans, null,
// arrays, objects, whitespace, and all non-text portions remain untouched.
(function (root, factory) {
  const lib = factory();
  if (typeof module === 'object' && module.exports) module.exports = lib;
  if (root) root.GuardatextoJSON = lib;
})(typeof window !== 'undefined' ? window : null, function () {
  function scanValueStrings(source) {
    JSON.parse(source); // Validate the entire document before scanning source offsets.
    let i = 0;
    const values = [];
    const isWS = c => c === ' ' || c === '\t' || c === '\r' || c === '\n';
    function ws() { while (i < source.length && isWS(source[i])) i++; }
    function readString() {
      if (source[i] !== '"') throw new SyntaxError(`Esperava uma string JSON na posição ${i}.`);
      const start = i++;
      while (i < source.length) {
        const c = source[i++];
        if (c === '"') {
          const end = i;
          return { start, end, value: JSON.parse(source.slice(start, end)) };
        }
        if (c === '\\') {
          if (i >= source.length) throw new SyntaxError('Escape incompleto em string JSON.');
          i++; // JSON.parse already validates the escape sequence.
        }
      }
      throw new SyntaxError('String JSON não terminada.');
    }
    function value(path) {
      ws();
      const c = source[i];
      if (c === '"') {
        const token = readString();
        values.push({ ...token, path: path.slice(), pathLabel: formatPath(path) });
        return;
      }
      if (c === '{') {
        i++; ws();
        if (source[i] === '}') { i++; return; }
        for (;;) {
          ws();
          const key = readString().value;
          ws();
          if (source[i++] !== ':') throw new SyntaxError(`Esperava ':' na posição ${i - 1}.`);
          value(path.concat(key));
          ws();
          const sep = source[i++];
          if (sep === '}') return;
          if (sep !== ',') throw new SyntaxError(`Esperava ',' ou '}' na posição ${i - 1}.`);
        }
      }
      if (c === '[') {
        i++; ws();
        if (source[i] === ']') { i++; return; }
        let index = 0;
        for (;;) {
          value(path.concat(index++));
          ws();
          const sep = source[i++];
          if (sep === ']') return;
          if (sep !== ',') throw new SyntaxError(`Esperava ',' ou ']' na posição ${i - 1}.`);
        }
      }
      const start = i;
      while (i < source.length && !isWS(source[i]) && source[i] !== ',' && source[i] !== ']' && source[i] !== '}') i++;
      if (i === start) throw new SyntaxError(`Valor JSON inesperado na posição ${i}.`);
      // Primitive tokens are intentionally not collected or modified.
    }
    value([]); ws();
    if (i !== source.length) throw new SyntaxError(`Conteúdo extra após o JSON na posição ${i}.`);
    return values;
  }

  function formatPath(path) {
    if (!path.length) return '$';
    return '$' + path.map(part => typeof part === 'number' ? `[${part}]` : `[${JSON.stringify(part)}]`).join('');
  }

  function makePlan(source, Core, Turbo, maxBytes = 300, sourceLanguage = 'auto', customTokens = []) {
    const scanned = scanValueStrings(source);
    const values = [];
    const candidates = [];
    let commandCount = 0;
    let textValueCount = 0;
    let skippedSentinels = 0;
    for (const value of scanned) {
      const pieces = [];
      const original = value.value;
      // RPG/plugin files often encode boolean-like flags as strings. Do not
      // turn those into localized words (e.g. "true" -> "verdadeiro").
      if (/^(?:true|false|null)$/iu.test(original.trim())) {
        skippedSentinels++;
        continue;
      }
      const lines = Core.splitLinesKeepingEol(original);
      let hasCandidate = false;
      for (const line of lines) {
        const parts = Core.splitProtected(line.text, false, sourceLanguage, customTokens);
        for (const part of parts) {
          if (part.type === 'text' && /\p{L}/u.test(part.text)) {
            const chunks = Turbo.splitUtf8(part.text, maxBytes);
            for (const chunk of chunks) {
              if (!chunk) continue;
              pieces.push({ type: 'candidate', text: chunk });
              candidates.push(chunk);
              hasCandidate = true;
            }
          } else {
            pieces.push({ type: 'raw', text: part.text });
            if (part.type === 'protected') {
              Core.CODE_RE.lastIndex = 0;
              commandCount += [...part.text.matchAll(Core.CODE_RE)].length;
            }
          }
        }
        if (line.eol) pieces.push({ type: 'raw', text: line.eol });
      }
      if (hasCandidate) {
        textValueCount++;
        values.push({ start: value.start, end: value.end, original, pathLabel: value.pathLabel, pieces });
      }
    }
    const lines = source.split(/\r\n|\n|\r/u).length;
    return {
      source,
      values,
      candidates,
      stats: {
        markers: 0,
        lines,
        translatableLines: textValueCount,
        commands: commandCount,
        fragments: candidates.length,
        stringValues: scanned.length,
        translatedValues: textValueCount,
        skippedSentinels
      }
    };
  }

  function reassemble(plan, mapped) {
    const replacements = [];
    for (const value of plan.values) {
      const text = value.pieces.map(piece => piece.type === 'candidate' ? mapped.get(piece.text) : piece.text).join('');
      if (text.includes('\u0000')) throw new Error(`Caractere inválido na tradução de ${value.pathLabel}.`);
      replacements.push({ start: value.start, end: value.end, raw: JSON.stringify(text), pathLabel: value.pathLabel });
    }
    let output = plan.source;
    replacements.sort((a, b) => b.start - a.start);
    for (const replacement of replacements) {
      output = output.slice(0, replacement.start) + replacement.raw + output.slice(replacement.end);
    }
    return output;
  }

  function sameStructure(before, after) {
    if (typeof before !== typeof after) return false;
    if (before === null || after === null) return before === after;
    if (Array.isArray(before) || Array.isArray(after)) {
      return Array.isArray(before) && Array.isArray(after) && before.length === after.length && before.every((v, i) => sameStructure(v, after[i]));
    }
    if (typeof before === 'object') {
      const a = Object.keys(before), b = Object.keys(after);
      return a.length === b.length && a.every((key, i) => key === b[i] && sameStructure(before[key], after[key]));
    }
    if (typeof before === 'string') return true;
    return Object.is(before, after);
  }

  function audit(plan, output) {
    let parsed;
    try { parsed = JSON.parse(output); }
    catch (error) { return { ok: false, message: `JSON final inválido: ${error.message}` }; }
    let original;
    try { original = JSON.parse(plan.source); }
    catch (error) { return { ok: false, message: `JSON original inválido: ${error.message}` }; }
    if (!sameStructure(original, parsed)) return { ok: false, message: 'A estrutura (chaves, arrays, tipos ou valores não textuais) foi alterada.' };
    const newValues = scanValueStrings(output);
    if (newValues.length !== scanValueStrings(plan.source).length) return { ok: false, message: 'A quantidade de valores textuais mudou.' };
    return { ok: true, checks: ['JSON válido', 'Chaves e ordem preservadas', 'Arrays e objetos preservados', 'Números, booleanos e null preservados', 'Quantidade de valores textuais preservada'] };
  }

  return { scanValueStrings, makePlan, reassemble, audit, formatPath };
});
