// Character catalog and writing-box geometry, shared by the page and the server's font engine.
(function () {
  'use strict';

  // ---------- Character catalog ----------
  const ASC = new Set([0x0E1B, 0x0E1D, 0x0E1F, 0x0E2C]);   // ป ฝ ฟ ฬ
  const DESC = new Set([0x0E0E, 0x0E0F, 0x0E24, 0x0E26]);  // ฎ ฏ ฤ ฦ
  const GROUPS = [
    ['thaiConsonant', 'พยัญชนะไทย'], ['thaiVowel', 'สระไทย'], ['thaiMark', 'สระบน/ล่าง และวรรณยุกต์'],
    ['thaiDigit', 'เลขไทย'], ['latinUpper', 'A–Z'], ['latinLower', 'a–z'], ['digit', '0–9'], ['punctuation', 'เครื่องหมาย'],
  ];
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  const CATALOG = [];
  function add(cps, role, group) {
    for (const cp of cps) CATALOG.push({ cp, ch: String.fromCodePoint(cp), role, group, ascender: ASC.has(cp), descender: DESC.has(cp) });
  }
  add(range(0x0E01, 0x0E2E), 'base', 'thaiConsonant');
  add([0x0E30, 0x0E32, 0x0E33, 0x0E40, 0x0E41, 0x0E42, 0x0E43, 0x0E44, 0x0E45, 0x0E2F, 0x0E46], 'base', 'thaiVowel');
  add([0x0E31, 0x0E34, 0x0E35, 0x0E36, 0x0E37, 0x0E47, 0x0E4D], 'upperVowel', 'thaiMark');
  add([0x0E48, 0x0E49, 0x0E4A, 0x0E4B, 0x0E4C], 'tone', 'thaiMark');
  add([0x0E38, 0x0E39, 0x0E3A], 'lowerVowel', 'thaiMark');
  add(range(0x0E50, 0x0E59), 'base', 'thaiDigit');
  add(range(0x41, 0x5A), 'base', 'latinUpper');
  add(range(0x61, 0x7A), 'base', 'latinLower');
  add(range(0x30, 0x39), 'base', 'digit');
  add([...".,!?'\"-()/:;&@#%+=*"].map(c => c.codePointAt(0)), 'base', 'punctuation');
  const BY_CP = new Map(CATALOG.map(c => [c.cp, c]));
  const isMark = role => role !== 'base';

  // Writing box geometry, font units (1000/em, y up, baseline 0). GUESS values, tune after real use.
  const G = {
    unitsPerEm: 1000, boxMinX: 0, boxMaxX: 1000, boxMaxY: 1000, boxMinY: -300,
    descender: -250, baseline: 0, xHeight: 450, capHeight: 650, upperVowelTop: 720, toneTop: 920,
    toneDrop: 200, ghostMinX: 300, ghostMaxX: 700, get ghostCenterX() { return (this.ghostMinX + this.ghostMaxX) / 2; },
  };

  globalThis.LaimueCatalog = { CATALOG, BY_CP, GROUPS, G, isMark };
})();
