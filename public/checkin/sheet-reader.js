/* CSG sheet reader: reads the first sheet of a .xlsx or .csv file in the browser, with no third-party code.
   Replaces the vendored SheetJS 0.18.5 build, which has known security issues and no fixed release on npm.

   window.CSGSheet.read(arrayBuffer) -> Promise<Array<Object>>
     The first non-blank row is the header row. Each later non-blank row becomes an object keyed by
     header text (trimmed). Empty cells are left out, like SheetJS sheet_to_json. Numbers in .xlsx come
     back as numbers, everything else as strings; CSV values are always strings (keeps phone leading zeros).

   .xlsx is a zip of XML files: we read the zip directory, inflate entries with the browser's own
   DecompressionStream, and parse the XML with DOMParser. Legacy .xls (binary) is not supported. */
(function () {
  'use strict';

  var MAX_ENTRY_BYTES = 64 * 1024 * 1024; // refuse zip bombs: no single part may inflate past 64 MB
  var MAX_ROWS = 100000;

  /* ---------- zip ---------- */
  function u16(b, o) { return b[o] | (b[o + 1] << 8); }
  function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

  function zipEntries(bytes) {
    var eocd = -1;
    for (var i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
      if (u32(bytes, i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('That file is not a valid .xlsx workbook.');
    var count = u16(bytes, eocd + 10), p = u32(bytes, eocd + 16), out = {};
    for (var n = 0; n < count; n++) {
      if (p + 46 > bytes.length || u32(bytes, p) !== 0x02014b50) throw new Error('That .xlsx file looks damaged.');
      var method = u16(bytes, p + 10), csize = u32(bytes, p + 20), size = u32(bytes, p + 24);
      var nlen = u16(bytes, p + 28), elen = u16(bytes, p + 30), clen = u16(bytes, p + 32), local = u32(bytes, p + 42);
      var name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nlen));
      out[name.replace(/^\/+/, '')] = { method: method, csize: csize, size: size, local: local };
      p += 46 + nlen + elen + clen;
    }
    return out;
  }

  async function inflateRaw(data) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open .xlsx files. Save the sheet as .csv and import that instead.');
    var reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    var chunks = [], total = 0;
    for (;;) {
      var r = await reader.read();
      if (r.done) break;
      total += r.value.length;
      if (total > MAX_ENTRY_BYTES) { reader.cancel(); throw new Error('That workbook is too large to import.'); }
      chunks.push(r.value);
    }
    var buf = new Uint8Array(total), o = 0;
    chunks.forEach(function (c) { buf.set(c, o); o += c.length; });
    return buf;
  }

  async function readEntry(bytes, entries, name) {
    var e = entries[name];
    if (!e) return null;
    if (e.size > MAX_ENTRY_BYTES) throw new Error('That workbook is too large to import.');
    var lp = e.local;
    if (u32(bytes, lp) !== 0x04034b50) throw new Error('That .xlsx file looks damaged.');
    var start = lp + 30 + u16(bytes, lp + 26) + u16(bytes, lp + 28);
    var data = bytes.subarray(start, start + e.csize);
    var raw;
    if (e.method === 0) raw = data;
    else if (e.method === 8) raw = await inflateRaw(data);
    else throw new Error('That .xlsx file uses a compression type this importer does not support.');
    return new TextDecoder('utf-8').decode(raw);
  }

  /* ---------- xml helpers ---------- */
  function parseXml(text) {
    var doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('That .xlsx file looks damaged.');
    return doc;
  }
  function byTag(node, tag) { return node.getElementsByTagNameNS('*', tag); }
  function kids(node, tag) {
    var out = [];
    for (var c = node.firstElementChild; c; c = c.nextElementSibling) if (c.localName === tag) out.push(c);
    return out;
  }
  // Text of a shared/inline string: every <t> except phonetic runs (<rPh>).
  function richText(node) {
    var s = '', ts = byTag(node, 't');
    for (var i = 0; i < ts.length; i++) {
      var p = ts[i].parentNode;
      if (p && p.localName === 'rPh') continue;
      s += ts[i].textContent;
    }
    return s;
  }
  function colIndex(ref) {
    var m = /^([A-Z]+)/i.exec(ref || ''), n = 0;
    if (!m) return -1;
    var letters = m[1].toUpperCase();
    for (var i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
    return n - 1;
  }
  function rowIndex(ref) { var m = /(\d+)$/.exec(ref || ''); return m ? parseInt(m[1], 10) - 1 : -1; }

  function resolveTarget(target) {
    if (!target) return null;
    if (target.charAt(0) === '/') return target.slice(1);
    var parts = ('xl/' + target).split('/'), out = [];
    parts.forEach(function (p) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); });
    return out.join('/');
  }

  async function firstSheetPath(bytes, entries) {
    var wbText = await readEntry(bytes, entries, 'xl/workbook.xml');
    var relText = await readEntry(bytes, entries, 'xl/_rels/workbook.xml.rels');
    if (wbText && relText) {
      var sheet = byTag(parseXml(wbText), 'sheet')[0];
      var rid = sheet && (sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || sheet.getAttribute('r:id'));
      var rels = byTag(parseXml(relText), 'Relationship');
      for (var i = 0; i < rels.length; i++) {
        if (rels[i].getAttribute('Id') === rid) {
          var path = resolveTarget(rels[i].getAttribute('Target'));
          if (entries[path]) return path;
        }
      }
    }
    var names = Object.keys(entries).filter(function (n) { return /^xl\/worksheets\/[^/]+\.xml$/.test(n); }).sort();
    if (!names.length) throw new Error('No worksheet found in that file.');
    return names[0];
  }

  async function readXlsx(bytes) {
    var entries = zipEntries(bytes);
    var shared = [];
    var ssText = await readEntry(bytes, entries, 'xl/sharedStrings.xml');
    if (ssText) {
      var sis = byTag(parseXml(ssText), 'si');
      for (var i = 0; i < sis.length; i++) shared.push(richText(sis[i]));
    }
    var sheetDoc = parseXml(await readEntry(bytes, entries, await firstSheetPath(bytes, entries)));
    var grid = [], rows = byTag(sheetDoc, 'row');
    if (rows.length > MAX_ROWS) throw new Error('That sheet has too many rows to import.');
    for (var r = 0; r < rows.length; r++) {
      var ri = rowIndex(rows[r].getAttribute('r'));
      if (ri < 0) ri = grid.length;
      var line = [], next = 0, cells = kids(rows[r], 'c');
      for (var c = 0; c < cells.length; c++) {
        var cell = cells[c], ci = colIndex(cell.getAttribute('r'));
        if (ci < 0) ci = next;
        next = ci + 1;
        var t = cell.getAttribute('t') || 'n', vNode = kids(cell, 'v')[0], v = vNode ? vNode.textContent : '';
        var val;
        if (t === 's') val = shared[parseInt(v, 10)];
        else if (t === 'inlineStr') { var is = kids(cell, 'is')[0]; val = is ? richText(is) : ''; }
        else if (t === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
        else if (t === 'n') val = v === '' ? '' : Number(v);
        else val = v; // str, e (error), d (ISO date)
        if (val !== undefined && val !== '') line[ci] = val;
      }
      grid[ri] = line;
    }
    return grid;
  }

  /* ---------- csv ---------- */
  function readCsv(text) {
    text = text.replace(/^﻿/, '');
    var firstLine = text.split(/\r?\n/, 1)[0] || '';
    var delim = ',';
    [';', '\t'].forEach(function (d) { if (firstLine.split(d).length > firstLine.split(delim).length) delim = d; });
    var grid = [], row = [], field = '', q = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (q) {
        if (ch === '"') { if (text.charAt(i + 1) === '"') { field += '"'; i++; } else q = false; }
        else field += ch;
      } else if (ch === '"') q = true;
      else if (ch === delim) { row.push(field); field = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text.charAt(i + 1) === '\n') i++;
        row.push(field); grid.push(row); row = []; field = '';
        if (grid.length > MAX_ROWS) throw new Error('That file has too many rows to import.');
      } else field += ch;
    }
    if (field !== '' || row.length) { row.push(field); grid.push(row); }
    return grid.map(function (r) { return r.map(function (v) { return v === '' ? undefined : v; }); });
  }

  /* ---------- grid -> objects ---------- */
  function isBlank(line) {
    if (!line) return true;
    for (var i = 0; i < line.length; i++) if (line[i] !== undefined && String(line[i]).trim() !== '') return false;
    return true;
  }
  function toObjects(grid) {
    var h = 0;
    while (h < grid.length && isBlank(grid[h])) h++;
    if (h >= grid.length) return [];
    var head = grid[h], keys = [], seen = {};
    for (var k = 0; k < head.length; k++) {
      if (head[k] === undefined) { keys[k] = null; continue; }
      var key = String(head[k]).trim(), base = key, n = 1;
      while (seen[key]) key = base + '_' + n++;
      seen[key] = true;
      keys[k] = key;
    }
    var out = [];
    for (var r = h + 1; r < grid.length; r++) {
      var line = grid[r];
      if (isBlank(line)) continue;
      var obj = {};
      for (var c = 0; c < line.length; c++) {
        if (keys[c] && line[c] !== undefined && line[c] !== '') obj[keys[c]] = line[c];
      }
      out.push(obj);
    }
    return out;
  }

  async function read(buffer) {
    var bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (bytes.length >= 4 && u32(bytes, 0) === 0x04034b50) return toObjects(await readXlsx(bytes));
    if (bytes.length >= 8 && u32(bytes, 0) === 0xe011cfd0) throw new Error('Old .xls files are not supported. Open it in Excel and save as .xlsx or .csv, then import again.');
    return toObjects(readCsv(new TextDecoder('utf-8').decode(bytes)));
  }

  window.CSGSheet = { read: read };
})();
