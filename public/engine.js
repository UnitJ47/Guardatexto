'use strict';

// Separators, line endings, RPG Maker codes and literal backslashes are left in their original positions.
const MARKER_RE = /^[\t ]*-{3,}[\t ]*\d+[\t ]*$/u;
const CODE_RE = /\\(?:[A-Za-z]+(?:\[[^\]\r\n]*\])?|[{}.!|<>^$\\])|\\(?![A-Za-z{}.!|<>^$\\])|\\[vncigps]\[[^\]\r\n]*\]|\$\{[^}\r\n]+\}|\{\{[^{}\r\n]+\}\}|\{[A-Za-z_][\w.:\-]*\}|%(?:\d+\$)?[-+0 #]*\d*(?:\.\d+)?[sdif]|%\d+|\[(?:color|size|font|icon|img|name|var|switch|actor)(?:=[^\]\r\n]+)?\]|<\/?[A-Za-z][^>\r\n]*>|https?:\/\/[^\s<>]+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|(?:en|if)\([^()\r\n]{1,120}\)|\$[A-Za-z_][\w.:-]*|@[A-Za-z_][\w.:-]*|__[A-Z0-9_]+__|%[A-Z][A-Z0-9_]*%|\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/giu;
const LETTER_RE = /\p{L}/u;
// Plugin metadata tags such as <SG説明: ...> are executable/configuration
// records, not dialogue. Keep the entire physical line byte-for-byte intact.
const PLUGIN_COMMAND_LINE_RE = /^\s*<[^>\r\n]{1,180}(?::|：)[^>\r\n]*(?:>|$)\s*$/u;
function matchesSourceLanguage(text, language) {
  if (!language || language === 'auto') return true;
  const hasLatin = /\p{Script=Latin}/u.test(text);
  const hasKana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
  const hasHan = /\p{Script=Han}/u.test(text);
  if (language === 'en') return hasLatin && !hasKana && !hasHan;
  if (language === 'ja') return hasKana || (hasHan && !hasLatin);
  if (language === 'zh') return hasHan && !hasKana;
  if (language === 'ko') return /\p{Script=Hangul}/u.test(text);
  if (language === 'ru') return /\p{Script=Cyrillic}/u.test(text);
  if (language === 'ar') return /\p{Script=Arabic}/u.test(text);
  if (language === 'es' || language === 'fr' || language === 'de') return hasLatin && !hasKana && !hasHan;
  return true;
}
// Never send lines that appear to be executable syntax or technical metadata to a translator.
const TECH_LINE_RE = /^\s*(?:(?:\/\/|\/\*|\*\/|<!--|#!|<\?xml)|(?:const|let|var|function|return|class|import|export|while|for|if(?!\s*\()|else|switch)\b[^\r\n]*|(?:[{}\[\],;]+)|(?:[A-Za-z_$][\w.$]*\s*(?::=|=>|=)\s*.+)|(?:[A-Za-z_][\w.-]*(?:\|[-+]?\d+(?:\.\d+)?){2,}\|?))\s*$/u;

function splitLinesKeepingEol(input) {
  const parts = [];
  let i = 0;
  const re = /\r\n|\n|\r/g;
  let m;
  while ((m = re.exec(input)) !== null) {
    parts.push({ text: input.slice(i, m.index), eol: m[0] });
    i = m.index + m[0].length;
  }
  parts.push({ text: input.slice(i), eol: '' });
  return parts;
}

function splitProtected(line, strict = true, sourceLanguage = 'auto', customTokens = []) {
  if (!line || MARKER_RE.test(line) || PLUGIN_COMMAND_LINE_RE.test(line) || (strict && TECH_LINE_RE.test(line)) || !matchesSourceLanguage(line, sourceLanguage)) {
    return [{ type: 'protected', text: line }];
  }
  CODE_RE.lastIndex = 0;
  const tokenRegex = customTokens.filter(Boolean).map(token => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a,b)=>b.length-a.length);
  const combined = tokenRegex.length ? new RegExp('(?:' + CODE_RE.source + ')|' + tokenRegex.join('|'), 'giu') : CODE_RE;
  combined.lastIndex = 0;
  const parts = [];
  let start = 0;
  for (const match of line.matchAll(combined)) {
    if (match.index > start) parts.push({ type: 'candidate', text: line.slice(start, match.index) });
    parts.push({ type: 'protected', text: match[0] });
    start = match.index + match[0].length;
  }
  if (start < line.length) parts.push({ type: 'candidate', text: line.slice(start) });
  if (!parts.length) parts.push({ type: 'candidate', text: line });
  return parts.flatMap(part => {
    if (part.type === 'protected') return [part];
    const result = /^(\s*)([\s\S]*?)(\s*)$/u.exec(part.text);
    const [, before, middle, after] = result;
    const rv = [];
    if (before) rv.push({ type: 'protected', text: before });
    if (middle) rv.push({ type: LETTER_RE.test(middle) ? 'text' : 'protected', text: middle });
    if (after) rv.push({ type: 'protected', text: after });
    return rv;
  });
}

function getPlan(source, strict = true, sourceLanguage = 'auto', customTokens = []) {
  const physicalLines = splitLinesKeepingEol(source);
  const pieces = [];
  let markerCount = 0;
  let commandCount = 0;
  let translatedLines = 0;
  let plainChars = 0;
  let lineNumber = 0;
  for (const line of physicalLines) {
    lineNumber++;
    const marker = MARKER_RE.test(line.text);
    if (marker) markerCount++;
    let hasText = false;
    for (const p of splitProtected(line.text, strict, sourceLanguage, customTokens)) {
      if (p.type === 'text') { hasText = true; plainChars += p.text.length; }
      if (p.type === 'protected') {
        CODE_RE.lastIndex = 0;
        commandCount += [...p.text.matchAll(CODE_RE)].length;
      }
      pieces.push({ ...p, line: lineNumber });
    }
    if (hasText) translatedLines++;
    if (line.eol) pieces.push({ type: 'protected', text: line.eol, eol: true });
  }
  const candidates = pieces.filter(p => p.type === 'text').map(p => p.text);
  return {
    pieces,
    candidates,
    stats: {
      markers: markerCount,
      commands: commandCount,
      lines: physicalLines.length - (physicalLines.length > 1 && physicalLines.at(-1).text === '' ? 1 : 0),
      translatableLines: translatedLines,
      fragments: candidates.length,
      characters: plainChars,
      newline: source.includes('\r\n') ? 'CRLF' : source.includes('\r') ? 'CR' : 'LF',
      bom: source.charCodeAt(0) === 0xfeff
    }
  };
}

function reassemble(plan, translated) {
  if (translated.length !== plan.candidates.length) throw new Error('Tradução incompleta: número de fragmentos divergente.');
  let idx = 0;
  const result = plan.pieces.map(p => p.type === 'text' ? String(translated[idx++]) : p.text).join('');
  return result;
}

function audit(plan, translatedText, strict = true, replacements = null) {
  // Audit the immutable original layout instead of re-tokenizing translated text.
  // Re-tokenizing created false positives for URLs, HTML, emails and new natural words.
  const check = [];
  const lines = splitLinesKeepingEol(translatedText);
  const sourceEols = plan.pieces.filter(p => p.eol).map(p => p.text);
  const resultEols = lines.filter(p => p.eol).map(p => p.eol);
  check.push({name: 'Quebras de linha intactas', ok: JSON.stringify(sourceEols) === JSON.stringify(resultEols)});
  const originalMarkers = plan.pieces.filter(p => p.type === 'protected' && MARKER_RE.test(p.text)).map(p => p.text);
  const resultMarkers = lines.filter(p => MARKER_RE.test(p.text)).map(p => p.text);
  check.push({name: 'Separadores do RPG Maker', ok: JSON.stringify(originalMarkers) === JSON.stringify(resultMarkers)});
  check.push({name: 'Quantidade de linhas', ok: lines.length === sourceEols.length + 1});
  if (replacements) {
    check.push({name: 'Reconstrução a partir do original', ok: translatedText === reassemble(plan, replacements)});
    check.push({name: 'Todas as falas preenchidas', ok: replacements.length === plan.candidates.length && replacements.every(x => typeof x === 'string' && x.trim().length > 0)});
    check.push({name: 'Traduções sem novas linhas ou controles', ok: replacements.every(x => !/[\r\n]/u.test(x) && !/\\(?:[a-z]+\[[^\]\r\n]*\]|[{}.!|<>^$\\])/iu.test(x))});
  }
  return {ok: check.every(c => c.ok), checks: check, stats: plan.stats};
}

function entriesPreview(source, maxItems = 6) {
  const lines = splitLinesKeepingEol(source);
  const entries = [];
  let key = 'Início'; let body = [];
  const add = () => { if (body.join('').trim() && entries.length < maxItems) entries.push({ key, text: body.join('').slice(0, 500) }); };
  for (const line of lines) {
    if (MARKER_RE.test(line.text)) { add(); if (entries.length >= maxItems) break; key = line.text.trim(); body = []; }
    else body.push(line.text + line.eol);
  }
  if (entries.length < maxItems) add();
  return entries;
}

function batchText(texts, maxItems = 45, maxChars = 4500) {
  const batches = [];
  let active = []; let len = 0;
  for (let i = 0; i < texts.length; ++i) {
    const t = texts[i];
    if (active.length && (active.length >= maxItems || len + t.length > maxChars)) {
      batches.push(active); active = []; len = 0;
    }
    active.push({ index: i, text: t }); len += t.length;
    if (len >= maxChars) { batches.push(active); active = []; len = 0; }
  }
  if (active.length) batches.push(active);
  return batches;
}
const GuardatextoCore = { MARKER_RE, CODE_RE, PLUGIN_COMMAND_LINE_RE, matchesSourceLanguage, getPlan, reassemble, audit, entriesPreview, batchText, splitLinesKeepingEol, splitProtected };
if (typeof module !== 'undefined' && module.exports) module.exports = GuardatextoCore;
if (typeof window !== 'undefined') window.GuardatextoCore = GuardatextoCore;
