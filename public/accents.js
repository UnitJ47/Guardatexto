'use strict';
// Normalizes translated, editable language only. Never pass the original RPG Maker
// separators, escape codes or line endings through this function.
(function (root, factory) {
  const lib = factory();
  if (typeof module === 'object' && module.exports) module.exports = lib;
  if (root) root.GuardatextoAccents = lib;
})(typeof window !== 'undefined' ? window : null, function () {
  const STANDALONE_ACCENTS = /[\^~´`\u02C6\u02DC\u02CA\u02CB\u00A8]/gu;
  // Portuguese accents decompose into one of these Unicode combining marks.
  // Other writing systems (e.g. Japanese dakuten) are not stripped.
  const LATIN_DIACRITICS = /[\u0300-\u036F]/gu;
  const ACCENTS_IN_TEXT = /[\u0300-\u036F\^~´`\u02C6\u02DC\u02CA\u02CB\u00A8]|[áàâãäåÁÀÂÃÄÅéèêëÉÈÊËíìîïÍÌÎÏóòôõöÓÒÔÕÖúùûüÚÙÛÜçÇñÑ]/u;
  function withoutAccents(text) {
    if (typeof text !== 'string') throw new TypeError('A tradução precisa ser um texto.');
    return text.normalize('NFD').replace(LATIN_DIACRITICS, '').normalize('NFC').replace(STANDALONE_ACCENTS, '');
  }
  function convert(text, mode = 'keep') {
    if (mode === 'keep') return text;
    if (mode === 'remove') return withoutAccents(text);
    throw new Error('Modo de acentuação inválido.');
  }
  function containsAccent(text) { return ACCENTS_IN_TEXT.test(text); }
  return { withoutAccents, convert, containsAccent };
});
