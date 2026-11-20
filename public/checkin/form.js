'use strict';
(function () {
  var slug = location.pathname.split('/')[2] || '';
  var base = '/api/public/form/' + encodeURIComponent(slug);
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var icons = function () { if (window.lucide) window.lucide.createIcons(); };

  var MAX_BYTES = 8 * 1024 * 1024;
  var STEPS = ['step-1-form', 'step-page', 'step-family', 'result-approved', 'result-conditional', 'result-review', 'result-received', 'result-family-done', 'result-expired', 'result-soon', 'result-unassigned'];
  // The form's pages, set by the event team per link: [{ title, items: [{ id, label, type, help, options, required }] }].
  var PAGES = [{ title: '', items: [] }];
  var LIC = 'off'; // licence: required | optional | off (also decides family members' licences)
  var REL_OPTIONS = [['Kid', 'Kid / Child'], ['Spouse', 'Spouse / Partner'], ['Parent', 'Parent'], ['Uncle/Aunt', 'Uncle / Aunt'], ['Relative', 'Relative']];
  var INPB = 'bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-2.5 sm:py-1.5 text-base sm:text-xs text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500 transition';
  var INP = 'w-full ' + INPB;
  var INP1 = 'w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-2.5 sm:py-1.5 text-base sm:text-xs text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500 transition';
  var LBL = 'block text-[11px] sm:text-[10px] font-medium text-slate-700 dark:text-slate-300 mb-0.5';
  // Built-in fields keep their placeholders and autofill hints.
  var BUILTIN = {
    fname: { ph: 'John', ac: 'given-name', cap: 'words', max: 60 }, lname: { ph: 'Doe', ac: 'family-name', cap: 'words', max: 60 },
    email: { ph: 'alex@example.com', ac: 'email', max: 254 }, phone: { ph: '0412 345 678', ac: 'tel', max: 30 },
    residence: { ph: 'Brisbane, QLD', max: 120 }, social: { ph: '@instagram_user', max: 80 }, community: { ph: 'Chabad Brisbane / Local Synagogue', max: 120 }, notes: { ph: 'Additional notes', max: 500 }
  };

  var meH = { front: null, back: null, tf: '', tb: '' };    // applicant's own licence
  var fileH = {};        // custom file fields: id -> File
  var vals = {};         // typed answers by input name (f_<id>, verifier_fname, verifier_lname)
  var people = [];       // [{ fname, lname, rel, age, open, front, back, tf, tb }]
  var curRef = null;     // ref for the current step
  var hideCodes = false; // pre-check forms never show entry codes
  var famRef = null;     // ref to add family after approval
  var lastApproved = null;
  var busy = false;
  var later = [];        // pages after page 1 for this person (all of them, or only the missing fields)
  var pageIdx = 0;       // which of `later` is showing
  var laterMode = 'more';

  var ERR_IDS = ['step1-error', 'page-error', 'family-error'];
  function show(id) {
    STEPS.forEach(function (s) { var el = $(s); if (el) el.classList.toggle('hidden', s !== id); });
    $('precheck-note').classList.toggle('hidden', !(isPrecheck && id === 'step-1-form'));
    window.scrollTo(0, 0);
    icons();
  }
  function showError(id, msg) { var e = $(id); e.textContent = msg; e.classList.remove('hidden'); }
  function clearErrors() { ERR_IDS.forEach(function (id) { $(id).classList.add('hidden'); }); }

  /* ---------- input helpers ---------- */
  function formatPhoneNumber(input) {
    var value = input.value.replace(/\D/g, '');
    if (value.startsWith('04') && value.length <= 10) {
      if (value.length > 7) value = value.replace(/(\d{4})(\d{3})(\d{1,3})/, '$1 $2 $3');
      else if (value.length > 4) value = value.replace(/(\d{4})(\d{1,3})/, '$1 $2');
    }
    input.value = value;
  }
  var hintTimer = null;
  function autoCorrectEmail(input) {
    var val = input.value.trim().toLowerCase();
    if (!val || val.indexOf('@') < 0) return;
    var fixes = { 'gmil.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gmal.com': 'gmail.com', 'hotmial.com': 'hotmail.com', 'hotmal.com': 'hotmail.com', 'yaho.com': 'yahoo.com', 'outlok.com': 'outlook.com' };
    var parts = val.split('@');
    if (parts.length === 2 && fixes[parts[1]]) {
      input.value = parts[0] + '@' + fixes[parts[1]];
      var hint = $('hint-' + input.id);
      if (!hint) return;
      hint.textContent = 'Auto-corrected domain to @' + fixes[parts[1]];
      hint.classList.remove('hidden');
      clearTimeout(hintTimer);
      hintTimer = setTimeout(function () { hint.classList.add('hidden'); }, 3000);
    }
  }

  /* ---------- photo helpers ---------- */
  function makeThumb(file) {
    return loadBitmap(file).then(function (bmp) {
      var scale = Math.min(1, 96 / Math.max(bmp.width, bmp.height));
      var cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(bmp.width * scale)); cv.height = Math.max(1, Math.round(bmp.height * scale));
      cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
      if (bmp.close) bmp.close();
      return cv.toDataURL('image/jpeg', 0.7);
    }).catch(function () { return ''; });
  }

  // Downscale to <= 1600px on the longest side, JPEG 0.85. Falls back to the original file if the browser cannot decode it.
  function loadBitmap(file) {
    if (window.createImageBitmap) {
      return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () { return createImageBitmap(file); });
    }
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('decode')); };
      img.src = url;
    });
  }
  function prepPhoto(file) {
    return loadBitmap(file).then(function (bmp) {
      var w = bmp.width, h = bmp.height, scale = Math.min(1, 1600 / Math.max(w, h));
      var cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
      var cv = document.createElement('canvas');
      cv.width = cw; cv.height = ch;
      var ctx = cv.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cw, ch);
      ctx.drawImage(bmp, 0, 0, cw, ch);
      if (bmp.close) bmp.close();
      return new Promise(function (resolve) {
        cv.toBlob(function (blob) { resolve(blob && blob.size ? blob : file); }, 'image/jpeg', 0.85);
      });
    }).catch(function () { return file; });
  }


  /* ---------- upload boxes (front + back) ---------- */
  var SIDE_NAME = { front: 'Front', back: 'Back' };
  function holderOf(key) {
    if (key === 'me') return meH;
    return people[+key.slice(1)] || null;
  }
  function boxHtml(key, side, h) {
    var file = h[side], thumb = h[side === 'front' ? 'tf' : 'tb'], id = 'f-' + key + '-' + side;
    var cls = file ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/20' : 'border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950';
    return '<div>' + labelHtml(key, side, h) + '<input type="file" id="' + id + '" accept="image/*" data-box="' + key + '" data-side="' + side + '" class="sr-only"></div>';
  }
  function labelHtml(key, side, h) {
    var file = h[side], thumb = h[side === 'front' ? 'tf' : 'tb'], id = 'f-' + key + '-' + side;
    var cls = file ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/20' : 'border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950';
    return '<label for="' + id + '" class="' + cls + ' w-full hover:border-indigo-500 border border-dashed rounded-lg py-3 sm:py-2 px-3 flex items-center justify-center space-x-2 cursor-pointer transition">' +
      '<i data-lucide="camera" class="w-5 h-5 sm:w-4 sm:h-4 text-indigo-600 dark:text-indigo-400 flex-none"></i>' +
      (thumb ? '<img alt="" src="' + esc(thumb) + '" class="h-9 w-12 sm:h-7 sm:w-10 rounded object-cover flex-none border border-slate-300 dark:border-slate-700">' : '') +
      '<span class="text-sm sm:text-xs text-slate-700 dark:text-slate-300 font-medium truncate">' + (file ? esc(SIDE_NAME[side] + ' attached: ' + file.name) : 'Licence ' + SIDE_NAME[side].toLowerCase() + ': take photo or select file') + '</span></label>';
  }
  function boxesHtml(key, h) { return boxHtml(key, 'front', h) + boxHtml(key, 'back', h); }
  function renderSimpleBoxes() {
    if ($('me-boxes')) $('me-boxes').innerHTML = boxesHtml('me', meH);
    icons();
  }
  function onFile(e) {
    var t = e.target;
    if (!t.matches || !t.matches('input[type=file][data-box]')) return;
    var key = t.getAttribute('data-box'), side = t.getAttribute('data-side'), h = holderOf(key);
    if (!h) return;
    var errId = currentErrId();
    var f = t.files && t.files[0];
    if (f && f.size > MAX_BYTES) {
      t.value = ''; h[side] = null; h[side === 'front' ? 'tf' : 'tb'] = '';
      showError(errId, 'That photo is too large (8 MB maximum). Please choose a smaller one or retake it.');
      rerenderBoxes(key); return;
    }
    $(errId).classList.add('hidden');
    h[side] = f || null; h[side === 'front' ? 'tf' : 'tb'] = '';
    rerenderBoxes(key);
    if (f) makeThumb(f).then(function (url) { if (h[side] === f && url) { h[side === 'front' ? 'tf' : 'tb'] = url; var lb = document.querySelector('label[for="f-' + key + '-' + side + '"]'); if (lb) { lb.outerHTML = labelHtml(key, side, h); icons(); } } });
  }
  function rerenderBoxes(key) {
    if (key === 'me') renderSimpleBoxes(); else renderAllPeople();
  }
  document.addEventListener('change', onFile);

  /* ---------- people component (more-info + add family) ---------- */
  function isFamilyPage() { return !$('step-family').classList.contains('hidden'); }
  /** Adults (and children 18+) are asked for a licence, if this form asks for licences at all. */
  function needsLic(p) { return LIC !== 'off' && (p.rel !== 'Kid' || (p.age !== '' && +p.age >= 18)); }
  function licRequired(p) { return LIC === 'required' && needsLic(p); }
  function personHtml(p, i) {
    var kid = p.rel === 'Kid', k = 'p' + i, under18 = kid && (p.age === '' || +p.age < 18);
    var done = needsLic(p) && p.front && p.back;
    var lic;
    if (LIC === 'off') lic = '';
    else if (under18) lic = '<p class="text-[11px] sm:text-[10px] text-slate-500 dark:text-slate-400">' + (p.age === '' ? 'Enter age to see licence requirements.' : 'No licence needed (under 18)') + '</p>';
    else lic = '<button type="button" data-act="toggle-lic" data-i="' + i + '" aria-expanded="' + (p.open ? 'true' : 'false') + '" class="px-3 py-2 sm:px-2 sm:py-1 bg-indigo-100 dark:bg-indigo-900/60 hover:bg-indigo-200 dark:hover:bg-indigo-800 text-indigo-700 dark:text-indigo-300 border border-indigo-300 dark:border-indigo-700/50 rounded-lg text-xs sm:text-[10px] font-bold transition">' + (p.open ? 'Hide licence' : 'Upload licence') + '</button>' +
      (done ? '<span class="text-[11px] sm:text-[10px] font-bold text-emerald-700 dark:text-emerald-400">Licence added</span>' : licRequired(p) ? '<span class="text-[11px] sm:text-[10px] text-amber-700 dark:text-amber-400 font-semibold">Licence required</span>' : '<span class="text-[11px] sm:text-[10px] text-slate-500 dark:text-slate-400">Licence optional</span>');
    return '<div class="p-2 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 space-y-1.5" data-person="' + i + '">' +
      '<div class="grid grid-cols-2 gap-1.5">' +
      '<input type="text" data-i="' + i + '" data-k="fname" maxlength="60" aria-label="First name" placeholder="First Name" autocapitalize="words" value="' + esc(p.fname) + '" class="' + INP + '">' +
      '<input type="text" data-i="' + i + '" data-k="lname" maxlength="60" aria-label="Last name" placeholder="Last Name" autocapitalize="words" value="' + esc(p.lname) + '" class="' + INP + '"></div>' +
      '<div class="flex items-center gap-2">' +
      '<select data-i="' + i + '" data-k="rel" aria-label="Relationship" class="' + INPB + ' flex-1 min-w-0">' +
      REL_OPTIONS.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (p.rel === o[0] ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select>' +
      (kid ? '<input type="number" inputmode="numeric" min="0" max="30" step="1" data-i="' + i + '" data-k="age" aria-label="Age" placeholder="Age" value="' + esc(p.age) + '" class="' + INPB + ' w-20 flex-none">' : '') +
      '<button type="button" data-act="rm-person" data-i="' + i + '" class="text-rose-600 dark:text-rose-400 hover:text-rose-700 dark:hover:text-rose-300 text-xs sm:text-[10px] font-bold px-2 py-2 sm:py-0.5 flex-none">Remove</button></div>' +
      '<div class="flex items-center gap-2 flex-wrap">' + lic + '</div>' +
      (p.open && !under18 && LIC !== 'off' ? '<div class="space-y-2 pt-1">' + boxesHtml(k, p) + '</div>' : '') + '</div>';
  }
  function renderAllPeople() {
    var html = people.length ? people.map(personHtml).join('') :
      '<div class="text-center py-4 text-xs sm:text-[11px] text-slate-500 bg-slate-50 dark:bg-slate-950/50 rounded-xl border border-dashed border-slate-200 dark:border-slate-800">No one added. Tap "Add person" if others are coming with you.</div>';
    var fam = isFamilyPage(), more = $('people-more');
    if (more) more.innerHTML = fam ? '' : html;
    $('people-family').innerHTML = fam ? html : '';
    icons();
  }
  function onPersonEdit(e) {
    var t = e.target, i = t.getAttribute && t.getAttribute('data-i');
    var k = t.getAttribute && t.getAttribute('data-k');
    if (i == null || !k || !people[+i]) return;
    var p = people[+i], was = needsLic(p);
    p[k] = t.value;
    if (k === 'rel' || (k === 'age' && (was !== needsLic(p)))) {
      if (k === 'rel' && p.rel !== 'Kid') p.age = '';
      if (k === 'age') p.open = p.open || licRequired(p);
      renderAllPeople();
      if (k === 'age') { var el = document.querySelector('#' + (isFamilyPage() ? 'people-family' : 'people-more') + ' input[data-i="' + i + '"][data-k="age"]'); if (el) el.focus(); }
    }
  }
  ['input', 'change'].forEach(function (ev) {
    document.addEventListener(ev, function (e) { if (e.target.closest && e.target.closest('#people-more, #people-family')) onPersonEdit(e); });
  });
  function addPerson() { people.push({ fname: '', lname: '', rel: 'Kid', age: '', open: false, front: null, back: null, tf: '', tb: '' }); renderAllPeople(); var l = document.querySelectorAll('input[data-k="fname"]'); var vis = Array.prototype.filter.call(l, function (n) { return n.offsetParent; }); if (vis.length) vis[vis.length - 1].focus(); }

  /** Validates people; returns an error string (and opens the offending row) or ''. */
  function validatePeople() {
    for (var i = 0; i < people.length; i++) {
      var p = people[i], who = (p.fname.trim() || 'person ' + (i + 1));
      if (!p.fname.trim() || !p.lname.trim()) return 'Enter a first and last name for person ' + (i + 1) + '.';
      if (p.rel === 'Kid') {
        var a = String(p.age).trim();
        if (a === '' || !/^\d+$/.test(a) || +a > 30) return 'Enter the age of ' + who + ' (0 to 30).';
      }
      if (licRequired(p) && (!p.front || !p.back)) { p.open = true; renderAllPeople(); return 'Please add the front and back of the driver\'s licence for ' + who + '.'; }
      if (needsLic(p) && !!p.front !== !!p.back) { p.open = true; renderAllPeople(); return 'Please add both sides of the driver\'s licence for ' + who + ', or neither.'; }
    }
    return '';
  }
  function appendPeople(fd, files) {
    fd.append('family', JSON.stringify(people.map(function (p) { return { fname: p.fname.trim(), lname: p.lname.trim(), rel: p.rel, age: p.rel === 'Kid' ? +p.age : null }; })));
    people.forEach(function (p, i) {
      if (!needsLic(p) || !p.front || !p.back) return;
      files.push(['family_' + i + '_front', p.front], ['family_' + i + '_back', p.back]);
    });
  }

  /* ---------- fields ---------- */
  function optTag(req) { return req ? ' *' : ' <span class="font-normal text-slate-500 dark:text-slate-400">(Optional)</span>'; }
  function helpHtml(it) { return it.help ? '<p class="text-[11px] sm:text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">' + esc(it.help) + '</p>' : ''; }
  function fileLabel(it) {
    var f = fileH[it.id], id = 'in-' + it.id;
    var cls = f ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/20' : 'border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950';
    return '<label for="' + id + '" id="lbl-' + id + '" class="' + cls + ' w-full hover:border-indigo-500 border border-dashed rounded-lg py-3 sm:py-2 px-3 flex items-center justify-center space-x-2 cursor-pointer transition">' +
      '<i data-lucide="paperclip" class="w-5 h-5 sm:w-4 sm:h-4 text-indigo-600 dark:text-indigo-400 flex-none"></i>' +
      '<span class="text-sm sm:text-xs text-slate-700 dark:text-slate-300 font-medium truncate">' + (f ? esc('Attached: ' + f.name) : 'Take a photo or choose a file (photo or PDF)') + '</span></label>';
  }
  function fieldHtml(it, first) {
    var id = 'in-' + it.id, nm = 'f_' + it.id, v = vals[nm] || '', b = BUILTIN[it.id] || {}, inp = first ? INP1 : INP;
    var lab = '<label for="' + id + '" class="' + LBL + '">' + esc(it.label) + optTag(it.required) + '</label>';
    switch (it.type) {
      case 'licence':
        return '<div class="pt-1"><p class="' + LBL + '">' + esc(it.label) + optTag(it.required) + '</p>' + helpHtml(it) + '<div id="me-boxes" class="space-y-2.5">' + boxesHtml('me', meH) + '</div></div>';
      case 'family':
        return '<div class="pt-2 border-t border-slate-200 dark:border-slate-800"><div class="flex items-center justify-between mb-2 gap-2">' +
          '<div><h3 class="text-sm sm:text-xs font-bold text-slate-900 dark:text-white">' + esc(it.label) + '</h3>' +
          '<p class="text-xs sm:text-[10px] text-slate-500 dark:text-slate-400">' + esc(it.help || 'Add children, spouse, or relatives entering with you.') + '</p></div>' +
          '<button type="button" data-act="add-person" class="px-3 py-2 sm:px-2 sm:py-1 flex-none bg-indigo-100 dark:bg-indigo-900/60 hover:bg-indigo-200 dark:hover:bg-indigo-800 text-indigo-700 dark:text-indigo-300 border border-indigo-300 dark:border-indigo-700/50 rounded-lg text-xs sm:text-[10px] font-bold transition flex items-center space-x-1"><i data-lucide="plus" class="w-3.5 h-3.5 sm:w-3 sm:h-3"></i><span>Add person</span></button>' +
          '</div><div id="people-more" class="space-y-2"></div></div>';
      case 'voucher':
        return '<div class="space-y-1"><label for="' + id + '" class="' + LBL + '">' + esc(it.label) + optTag(it.required) + '</label>' + helpHtml(it) + '<div class="grid grid-cols-2 gap-1.5">' +
          '<input type="text" id="' + id + '" data-v="verifier_fname" maxlength="60" placeholder="First name" aria-label="Voucher first name" value="' + esc(vals.verifier_fname || '') + '" class="' + inp + '">' +
          '<input type="text" data-v="verifier_lname" maxlength="60" placeholder="Last name" aria-label="Voucher last name" value="' + esc(vals.verifier_lname || '') + '" class="' + inp + '"></div></div>';
      case 'file':
        return '<div><p class="' + LBL + '">' + esc(it.label) + optTag(it.required) + '</p>' + helpHtml(it) + fileLabel(it) +
          '<input type="file" id="' + id + '" data-cf="' + esc(it.id) + '" accept="image/*,application/pdf" class="sr-only"></div>';
      case 'textarea':
        return '<div>' + lab + helpHtml(it) + '<textarea id="' + id + '" data-v="' + nm + '" rows="3" maxlength="2000" class="' + inp + '">' + esc(v) + '</textarea></div>';
      case 'select':
        return '<div>' + lab + helpHtml(it) + '<select id="' + id + '" data-v="' + nm + '" class="' + inp + '"><option value="">Choose...</option>' +
          (it.options || []).map(function (o) { return '<option value="' + esc(o) + '"' + (o === v ? ' selected' : '') + '>' + esc(o) + '</option>'; }).join('') + '</select></div>';
      case 'checkbox':
        return '<div class="flex items-start space-x-2.5 sm:space-x-2"><input type="checkbox" id="' + id + '" data-v="' + nm + '"' + (v ? ' checked' : '') + ' class="mt-0.5 h-5 w-5 sm:h-3.5 sm:w-3.5 flex-none rounded bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-indigo-600 focus:ring-indigo-500">' +
          '<label for="' + id + '" class="text-xs sm:text-[10px] text-slate-700 dark:text-slate-300 leading-tight">' + esc(it.label) + optTag(it.required) + helpHtml(it) + '</label></div>';
      default:
        var type = it.type === 'email' ? 'email' : it.type === 'phone' ? 'tel' : it.type === 'number' ? 'number' : it.type === 'date' ? 'date' : 'text';
        return '<div>' + lab + helpHtml(it) + '<input type="' + type + '" id="' + id + '" data-v="' + nm + '" data-t="' + esc(it.type) + '" maxlength="' + (b.max || 200) + '"' +
          (b.ph ? ' placeholder="' + esc(b.ph) + '"' : '') + (b.ac ? ' autocomplete="' + b.ac + '"' : '') + (b.cap ? ' autocapitalize="' + b.cap + '"' : '') +
          (it.type === 'email' ? ' autocapitalize="none" autocorrect="off" spellcheck="false"' : '') + (it.type === 'phone' ? ' inputmode="tel"' : '') +
          ' value="' + esc(v) + '" class="' + inp + '">' + (it.type === 'email' ? '<p id="hint-' + id + '" class="hidden text-[11px] sm:text-[9px] text-amber-700 dark:text-amber-400 mt-0.5 font-medium"></p>' : '') + '</div>';
    }
  }
  /** Fields of a page; first + last name side by side when they follow each other. */
  function itemsHtml(items, first) {
    var out = [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].id === 'fname' && items[i + 1] && items[i + 1].id === 'lname') { out.push('<div class="grid grid-cols-2 gap-2">' + fieldHtml(items[i], first) + fieldHtml(items[i + 1], first) + '</div>'); i++; }
      else out.push(fieldHtml(items[i], first));
    }
    return out.join('');
  }
  document.addEventListener('input', function (e) {
    var t = e.target, k = t.getAttribute && t.getAttribute('data-v');
    if (!k) return;
    if (t.getAttribute('data-t') === 'phone') formatPhoneNumber(t);
    vals[k] = t.type === 'checkbox' ? (t.checked ? 'Yes' : '') : t.value;
  });
  document.addEventListener('change', function (e) {
    var t = e.target, k = t.getAttribute && t.getAttribute('data-v');
    if (k) vals[k] = t.type === 'checkbox' ? (t.checked ? 'Yes' : '') : t.value;
    var cf = t.getAttribute && t.getAttribute('data-cf');
    if (!cf) return;
    var f = t.files && t.files[0];
    if (f && f.size > MAX_BYTES) { t.value = ''; f = null; showError(currentErrId(), 'That file is too large (8 MB maximum). Please choose a smaller one.'); }
    fileH[cf] = f || null;
    var lb = $('lbl-in-' + cf); if (lb) { lb.outerHTML = fileLabel({ id: cf }); icons(); }
  });
  document.addEventListener('focusout', function (e) { var t = e.target; if (t.getAttribute && t.getAttribute('data-t') === 'email') { autoCorrectEmail(t); vals[t.getAttribute('data-v')] = t.value; } });

  /** Checks one page's answers in the browser (the server checks again). Returns an error or ''. */
  function checkItems(items) {
    for (var i = 0; i < items.length; i++) {
      var it = items[i], v = String(vals['f_' + it.id] || '').trim();
      switch (it.type) {
        case 'licence':
          if (it.required && (!meH.front || !meH.back)) return "Please add the front and back of your driver's licence.";
          if (!!meH.front !== !!meH.back) return "Please add both sides of your driver's licence, or neither.";
          break;
        case 'family': { var perr = validatePeople(); if (perr) return perr; break; }
        case 'voucher':
          if (it.required && (!String(vals.verifier_fname || '').trim() || !String(vals.verifier_lname || '').trim())) return 'Please fill in "' + it.label + '" (first and last name).';
          break;
        case 'file': if (it.required && !fileH[it.id]) return 'Please add a file for "' + it.label + '".'; break;
        default:
          if (!v) { if (it.required) return it.type === 'checkbox' ? 'Please tick "' + it.label + '".' : it.id === 'fname' || it.id === 'lname' ? 'Enter your first and last name.' : 'Please fill in "' + it.label + '".'; break; }
          if (it.type === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return 'Enter a valid email address.';
          if (it.type === 'phone' && v.replace(/\D/g, '').length < 8) return 'Enter a valid phone number.';
      }
    }
    return '';
  }

  /* ---------- page 1 ---------- */
  function consentOk() { return $('input-terms').checked && $('input-truth').checked; }
  function syncContinue() { $('continue-btn').disabled = busy || !consentOk(); }
  $('input-terms').addEventListener('change', syncContinue);
  $('input-truth').addEventListener('change', syncContinue);
  $('checkin-form').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !consentOk()) { e.preventDefault(); showError('step1-error', 'Please accept the Conditions of Entry and confirm your details are accurate to continue.'); }
  });
  $('input-terms').addEventListener('change', function () { if (consentOk()) $('step1-error').classList.add('hidden'); });
  $('input-truth').addEventListener('change', function () { if (consentOk()) $('step1-error').classList.add('hidden'); });

  function setBusy(on) { busy = on; syncContinue(); ['page-btn', 'family-btn'].forEach(function (id) { $(id).disabled = on; }); }
  function handleHttpError(res, data, errId) {
    if (res.status === 404) { show('result-expired'); return; }
    showError(errId, (data && data.error) || 'Something went wrong. Please try again.');
  }
  async function post(path, init, errId) {
    if (busy) return;
    setBusy(true);
    try {
      var res = await fetch(base + path, Object.assign({ method: 'POST', credentials: 'same-origin' }, init));
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) { handleHttpError(res, data, errId); return; }
      showResult(data, errId);
    } catch (err) {
      showError(errId, 'Could not reach the server. Check your connection and try again.');
    } finally { setBusy(false); }
  }
  /** Typed answers for these items, as name -> value. */
  function valuesFor(items) {
    var out = {};
    items.forEach(function (it) {
      if (it.type === 'voucher') { out.verifier_fname = String(vals.verifier_fname || '').trim(); out.verifier_lname = String(vals.verifier_lname || '').trim(); }
      else if (['licence', 'family', 'file'].indexOf(it.type) < 0) out['f_' + it.id] = String(vals['f_' + it.id] || '').trim();
    });
    return out;
  }

  $('checkin-form').addEventListener('submit', function (e) {
    e.preventDefault();
    clearErrors();
    if (!consentOk()) { showError('step1-error', 'Please accept the Conditions of Entry and confirm your details are accurate to continue.'); return; }
    var err = checkItems(PAGES[0].items);
    if (err) { showError('step1-error', err); return; }
    post('/lookup', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values: valuesFor(PAGES[0].items), terms: true, truth: true, website: $('input-website').value || '' })
    }, 'step1-error');
  });

  /* ---------- later pages ---------- */
  function openLater(pages, mode) {
    later = pages.filter(function (p) { return p.items.length; });
    laterMode = mode; pageIdx = 0;
    if (!later.length) { show('result-received'); return; }
    renderPage();
    show('step-page');
  }
  function renderPage() {
    var pg = later[pageIdx], last = pageIdx === later.length - 1;
    $('page-step').textContent = later.length > 1 ? 'Step ' + (pageIdx + 2) + ' of ' + (later.length + 1) : '';
    $('page-title').textContent = pg.title || (laterMode === 'missing' ? 'We need a few more details' : 'More information');
    $('page-sub').textContent = laterMode === 'missing' ? 'We do not have these details on file yet.' : 'Please provide the details below for security review.';
    $('page-fields').innerHTML = itemsHtml(pg.items, false);
    $('page-btn-text').textContent = last ? (laterMode === 'missing' ? 'Continue' : 'Submit Application for Review') : 'Next';
    $('page-back').classList.toggle('hidden', pageIdx === 0);
    $('page-error').classList.add('hidden');
    renderAllPeople();
    icons();
  }
  $('page-form').addEventListener('submit', function (e) {
    e.preventDefault();
    clearErrors();
    var err = checkItems(later[pageIdx].items);
    if (err) { showError('page-error', err); return; }
    if (pageIdx < later.length - 1) { pageIdx++; renderPage(); window.scrollTo(0, 0); return; }
    submitLater();
  });
  async function submitLater() {
    var items = later.reduce(function (a, p) { return a.concat(p.items); }, []);
    lastScreen = 'more';
    var fd = new FormData(), files = [];
    fd.append('ref', curRef);
    fd.append('website', $('ng-website').value || '');
    var v = valuesFor(items);
    Object.keys(v).forEach(function (k) { fd.append(k, v[k]); });
    items.forEach(function (it) {
      if (it.type === 'licence' && meH.front && meH.back) files.push(['licence_front', meH.front], ['licence_back', meH.back]);
      if (it.type === 'family') appendPeople(fd, files);
      if (it.type === 'file' && fileH[it.id]) files.push(['f_' + it.id, fileH[it.id], true]);
    });
    $('page-btn-text').textContent = 'Submitting, please wait...';
    await attachFiles(fd, files);
    await post('/apply', { body: fd }, 'page-error');
    if (!$('step-page').classList.contains('hidden')) $('page-btn-text').textContent = pageIdx === later.length - 1 ? (laterMode === 'missing' ? 'Continue' : 'Submit Application for Review') : 'Next';
  }
  /** Photos are shrunk before upload; other files (PDF) go as they are. */
  async function attachFiles(fd, files) {
    for (var i = 0; i < files.length; i++) {
      var f = files[i][1];
      if (files[i][2] && !/^image\//.test(f.type || '')) { fd.append(files[i][0], f, f.name || 'file'); continue; }
      var b = await prepPhoto(f);
      fd.append(files[i][0], b, b === f ? (f.name || 'photo') : (files[i][2] ? 'photo.jpg' : 'licence.jpg'));
    }
  }

  /* ---------- shared response handling ---------- */
  function showResult(d) {
    switch (d.result) {
      case 'need_more':
        curRef = d.ref;
        var want = d.fields || [];
        var items = PAGES.slice(1).reduce(function (a, p) { return a.concat(p.items); }, []).filter(function (it) { return want.indexOf(it.id) >= 0; });
        openLater([{ title: '', items: items }], 'missing'); break;
      case 'more_info':
        curRef = d.ref; meH = { front: null, back: null, tf: '', tb: '' }; people = []; fileH = {};
        openLater(PAGES.slice(1), 'more'); break;
      case 'received': curRef = null; famRef = null; show(lastScreen === 'family' ? 'result-family-done' : 'result-received'); if (lastScreen !== 'family') watchStatus(d.watch); break;
      case 'approved':
        hideCodes = !!d.hide_codes; famRef = d.ref; lastApproved = d.members || []; renderApproved(); $('goto-family-btn').classList.toggle('hidden', !famRef); show('result-approved'); break;
      case 'conditional':
        $('cond-guest-name').textContent = d.name || '--'; show('result-conditional'); break;
      case 'pending': show('result-review'); watchStatus(d.watch); break;
      default: showError(currentErrId(), 'Unexpected response. Please try again.');
    }
  }
  var lastScreen = '';

  /* ---------- waiting for review: check the status every 30 seconds ---------- */
  var WATCH_EVERY = 30000, WATCH_FOR = 4 * 3600000;
  var watch = { ref: null, timer: null, until: 0 };
  function stopWatch() { clearTimeout(watch.timer); watch.timer = null; watch.ref = null; setWatchNote(''); }
  function setWatchNote(text) { ['watch-note-review', 'watch-note-received'].forEach(function (id) { var el = $(id); if (el) { el.textContent = text; el.classList.toggle('hidden', !text); } }); }
  function watchStatus(ref) {
    stopWatch();
    if (!ref) return;
    watch.ref = ref; watch.until = Date.now() + WATCH_FOR;
    setWatchNote('This page checks for an update every 30 seconds. Keep it open to see your result here.');
    watch.timer = setTimeout(checkStatus, WATCH_EVERY);
  }
  async function checkStatus() {
    var ref = watch.ref;
    if (!ref) return;
    if (Date.now() > watch.until) { stopWatch(); setWatchNote('Still under review. We will be in contact with you.'); return; }
    try {
      var res = await fetch(base + '/status?ref=' + encodeURIComponent(ref), { credentials: 'same-origin', cache: 'no-store' });
      var d = await res.json().catch(function () { return {}; });
      if (ref !== watch.ref) return; // the person started again meanwhile
      if (d.result === 'approved' || d.result === 'conditional') { stopWatch(); showResult(d); return; }
      if (d.result === 'stopped') { stopWatch(); return; }
      setWatchNote('Still under review (last checked ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + '). This page checks again every 30 seconds.');
    } catch (e) { /* offline for a moment: try again next time */ }
    if (ref === watch.ref) watch.timer = setTimeout(checkStatus, WATCH_EVERY);
  }

  function currentErrId() {
    for (var i = 0; i < ERR_IDS.length; i++) { var p = $(ERR_IDS[i]).closest('[id^="step-"]'); if (p && !p.classList.contains('hidden')) return ERR_IDS[i]; }
    return 'step1-error';
  }
  function renderApproved() {
    $('approved-note').textContent = hideCodes ? 'You are approved. Bring your physical Driver\'s License to Security. Your entry code will be given to you by the event team.' : 'Present codes below & Physical Driver\'s License to Security.';
    $('approved-group-list').innerHTML = lastApproved.map(function (m) {
      var right = hideCodes && m.status === 'approved'
        ? '<span class="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800">Approved</span>'
        : m.token
        ? '<span class="text-lg sm:text-sm font-mono font-black text-emerald-700 dark:text-emerald-400 tracking-wider">#' + esc(m.token) + '</span>'
        : '<span class="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ' + (m.status === 'conditional' ? 'bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800' : 'bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 border border-indigo-300 dark:border-indigo-800') + '">' + (m.status === 'conditional' ? 'Conditional' : 'Pending review') + '</span>';
      return '<div class="flex items-center justify-between gap-2 p-2 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800">' +
        '<div class="min-w-0"><span class="text-xs font-bold text-slate-900 dark:text-white block truncate">' + esc(m.name) + '</span>' +
        '<span class="text-[10px] sm:text-[9px] text-indigo-600 dark:text-indigo-400 font-semibold uppercase">' + esc(m.rel) + '</span></div>' +
        '<div class="text-right flex-none">' + right + '</div></div>';
    }).join('');
  }

  /* ---------- add family (approved guests) ---------- */
  function submitFamily() {
    clearErrors();
    if (!people.length) { showError('family-error', 'Add at least one person.'); return; }
    var perr = validatePeople();
    if (perr) { showError('family-error', perr); return; }
    lastScreen = 'family';
    var fd = new FormData(), files = [];
    fd.append('ref', famRef);
    appendPeople(fd, files);
    $('family-btn-text').textContent = 'Submitting, please wait...';
    attachFiles(fd, files).then(function () { return post('/family', { body: fd }, 'family-error'); }).then(function () { $('family-btn-text').textContent = 'Submit for review'; });
  }

  /* ---------- reset ---------- */
  function resetForm() {
    stopWatch();
    people = []; curRef = null; famRef = null; lastScreen = ''; vals = {}; fileH = {}; later = []; pageIdx = 0;
    meH = { front: null, back: null, tf: '', tb: '' };
    $('checkin-form').reset();
    renderFirst();
    clearErrors(); syncContinue();
    show('step-1-form');
  }

  /* ---------- terms modal ---------- */
  function toggleTerms(on) {
    $('modal-terms').classList.toggle('hidden', !on);
    document.body.style.overflow = on ? 'hidden' : '';
  }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') toggleTerms(false); });
  $('modal-terms').addEventListener('click', function (e) { if (e.target === e.currentTarget) toggleTerms(false); });

  /* ---------- click delegation ---------- */
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-act]');
    if (!b) return;
    var i = +b.getAttribute('data-i');
    switch (b.getAttribute('data-act')) {
      case 'open-terms': toggleTerms(true); break;
      case 'close-terms': toggleTerms(false); break;
      case 'add-person': addPerson(); break;
      case 'rm-person': people.splice(i, 1); renderAllPeople(); break;
      case 'toggle-lic': if (people[i]) { people[i].open = !people[i].open; renderAllPeople(); } break;
      case 'page-back': if (pageIdx > 0) { pageIdx--; renderPage(); window.scrollTo(0, 0); } break;
      case 'submit-family': submitFamily(); break;
      case 'goto-family': clearErrors(); people = []; show('step-family'); addPerson(); break;
      case 'goto-approved': clearErrors(); show('result-approved'); break;
      case 'reset': resetForm(); break;
    }
  });

  /* ---------- form settings from the event team ---------- */
  var isPrecheck = false;
  function renderFirst() {
    var p1 = PAGES[0];
    $('p1-title').textContent = p1.title || '';
    $('p1-title').classList.toggle('hidden', !p1.title);
    $('p1-fields').innerHTML = itemsHtml(p1.items, true);
  }
  function fmtWhen(s) {
    var d = new Date(String(s || '').indexOf('T') > 0 ? s : String(s || '').replace(' ', 'T') + 'Z');
    return isNaN(d) ? '' : d.toLocaleString(undefined, { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });
  }
  /** Conditions text: blank line between paragraphs, "# " starts a heading. Rendered as text, never HTML. */
  function renderConditions(text) {
    $('terms-body').innerHTML = String(text || '').split(/\n\s*\n/).map(function (para) {
      para = para.trim();
      if (!para) return '';
      if (para.indexOf('# ') === 0) return '<h4 class="font-bold text-indigo-700 dark:text-indigo-300 mb-0.5">' + esc(para.slice(2)) + '</h4>';
      return '<p class="whitespace-pre-line">' + esc(para) + '</p>';
    }).join('');
  }
  async function loadConfig() {
    var res, d;
    try { res = await fetch(base + '/config', { credentials: 'same-origin' }); d = await res.json().catch(function () { return {}; }); }
    catch (e) { renderConditions('Could not load the Conditions of Entry. Check your connection and reload the page.'); return; }
    if (res.status === 404) { show('result-expired'); return; }
    if (!res.ok) return;
    if (d.state === 'unassigned') { document.title = 'Not available yet'; show('result-unassigned'); icons(); return; }
    if (Array.isArray(d.pages) && d.pages.length) PAGES = d.pages;
    LIC = 'off';
    PAGES.forEach(function (p) { p.items.forEach(function (it) { if (it.type === 'licence') LIC = it.required ? 'required' : 'optional'; }); });
    isPrecheck = d.kind === 'precheck';
    var title = d.title || (isPrecheck ? 'Pre-event Security Check' : 'Guest Entry Security Check');
    $('card-title').textContent = title;
    if (d.event) {
      var when = fmtWhen(d.event.starts_at);
      $('hdr-title').textContent = d.event.name;
      $('terms-event').textContent = d.event.name;
      $('hdr-sub').textContent = [when, d.event.site].filter(Boolean).join(' | ') || 'Security Gate & Registration Portal';
    }
    document.title = title + ' - ' + (d.event ? d.event.name : $('hdr-title').textContent);
    renderConditions(d.conditions);
    renderFirst();
    if (d.state === 'soon') {
      $('soon-text').textContent = 'This form opens ' + fmtWhen(d.opens_at) + '. Please come back then.';
      show('result-soon');
      return;
    }
    show('step-1-form');
  }

  syncContinue();
  icons();
  loadConfig();
})();
