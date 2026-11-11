'use strict';
(function () {
  var slug = location.pathname.split('/')[2] || '';
  var base = '/api/public/form/' + encodeURIComponent(slug);
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var icons = function () { if (window.lucide) window.lucide.createIcons(); };

  var MAX_BYTES = 8 * 1024 * 1024;
  var STEPS = ['step-1-form', 'step-licence', 'step-more', 'step-family', 'result-approved', 'result-conditional', 'result-review', 'result-received', 'result-family-done', 'result-expired', 'result-soon'];
  // Which fields this form asks for (set by the event team per link): required | optional | off.
  var F = { phone: 'required', licence: 'required', residence: 'required', social: 'optional', community: 'optional', voucher: 'optional', notes: 'optional', family: 'optional' };
  var REL_OPTIONS = [['Kid', 'Kid / Child'], ['Spouse', 'Spouse / Partner'], ['Parent', 'Parent'], ['Uncle/Aunt', 'Uncle / Aunt'], ['Relative', 'Relative']];
  var INPB = 'bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-2.5 sm:py-1.5 text-base sm:text-xs text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500 transition';
  var INP = 'w-full ' + INPB;

  var licH = { front: null, back: null, tf: '', tb: '' };   // licence page holder
  var meH = { front: null, back: null, tf: '', tb: '' };    // applicant's own licence on the more-info page
  var people = [];       // [{ fname, lname, rel, age, open, front, back, tf, tb }]
  var curRef = null;     // ref for the current step
  var famRef = null;     // ref to add family after approval
  var lastApproved = null;
  var busy = false;

  var ERR_IDS = ['step1-error', 'lic-error', 'more-error', 'family-error'];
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
      var hint = $('email-fix-hint');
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
    if (key === 'lic') return licH;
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
    $('lic-boxes').innerHTML = boxesHtml('lic', licH);
    $('me-boxes').innerHTML = boxesHtml('me', meH);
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
    if (key === 'lic' || key === 'me') renderSimpleBoxes(); else renderAllPeople();
  }
  document.addEventListener('change', onFile);

  /* ---------- people component (more-info + add family) ---------- */
  function isFamilyPage() { return !$('step-family').classList.contains('hidden'); }
  /** Adults (and children 18+) are asked for a licence, if this form asks for licences at all. */
  function needsLic(p) { return F.licence !== 'off' && (p.rel !== 'Kid' || (p.age !== '' && +p.age >= 18)); }
  function licRequired(p) { return F.licence === 'required' && needsLic(p); }
  function personHtml(p, i) {
    var kid = p.rel === 'Kid', k = 'p' + i, under18 = kid && (p.age === '' || +p.age < 18);
    var done = needsLic(p) && p.front && p.back;
    var lic;
    if (F.licence === 'off') lic = '';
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
      (p.open && !under18 && F.licence !== 'off' ? '<div class="space-y-2 pt-1">' + boxesHtml(k, p) + '</div>' : '') + '</div>';
  }
  function renderAllPeople() {
    var html = people.length ? people.map(personHtml).join('') :
      '<div class="text-center py-4 text-xs sm:text-[11px] text-slate-500 bg-slate-50 dark:bg-slate-950/50 rounded-xl border border-dashed border-slate-200 dark:border-slate-800">No one added. Tap "Add person" if others are coming with you.</div>';
    $('people-more').innerHTML = isFamilyPage() ? '' : html;
    $('people-family').innerHTML = isFamilyPage() ? html : '';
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
  ['people-more', 'people-family'].forEach(function (id) {
    $(id).addEventListener('input', onPersonEdit);
    $(id).addEventListener('change', onPersonEdit);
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
  async function attachFiles(fd, files) {
    for (var i = 0; i < files.length; i++) {
      var f = files[i][1], b = await prepPhoto(f);
      fd.append(files[i][0], b, b === f ? (f.name || 'licence') : 'licence.jpg');
    }
  }

  /* ---------- page 1: identity ---------- */
  function consentOk() { return $('input-terms').checked && $('input-truth').checked; }
  function syncContinue() { $('continue-btn').disabled = busy || !consentOk(); }
  $('input-terms').addEventListener('change', syncContinue);
  $('input-truth').addEventListener('change', syncContinue);
  $('checkin-form').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !consentOk()) { e.preventDefault(); showError('step1-error', 'Please accept the Conditions of Entry and confirm your details are accurate to continue.'); }
  });
  $('input-terms').addEventListener('change', function () { if (consentOk()) $('step1-error').classList.add('hidden'); });
  $('input-truth').addEventListener('change', function () { if (consentOk()) $('step1-error').classList.add('hidden'); });
  $('input-phone').addEventListener('input', function (e) { formatPhoneNumber(e.target); });
  $('input-email').addEventListener('blur', function (e) { autoCorrectEmail(e.target); });

  function setBusy(on) { busy = on; syncContinue(); ['lic-btn', 'more-btn', 'family-btn'].forEach(function (id) { $(id).disabled = on; }); }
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

  $('checkin-form').addEventListener('submit', function (e) {
    e.preventDefault();
    clearErrors();
    if (!consentOk()) { showError('step1-error', 'Please accept the Conditions of Entry and confirm your details are accurate to continue.'); return; }
    var fname = $('input-fname').value.trim(), lname = $('input-lname').value.trim(), email = $('input-email').value.trim(), phone = $('input-phone').value.trim();
    if (!fname || !lname) { showError('step1-error', 'Enter your first and last name.'); return; }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { showError('step1-error', 'Enter a valid email address.'); return; }
    var pd = F.phone === 'off' ? '' : phone.replace(/\D/g, '');
    if ((F.phone === 'required' || pd) && pd.length < 8) { showError('step1-error', 'Enter a valid phone number.'); return; }
    post('/lookup', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fname: fname, lname: lname, email: email, phone: F.phone === 'off' ? '' : phone, terms: true, truth: true, website: $('input-website').value || '' })
    }, 'step1-error');
  });

  /* ---------- shared response handling ---------- */
  function showResult(d) {
    switch (d.result) {
      case 'need_licence':
        curRef = d.ref; licH = { front: null, back: null, tf: '', tb: '' }; renderSimpleBoxes(); show('step-licence'); break;
      case 'more_info':
        curRef = d.ref; meH = { front: null, back: null, tf: '', tb: '' }; people = []; renderSimpleBoxes(); renderAllPeople(); show('step-more'); break;
      case 'received': curRef = null; famRef = null; show(lastScreen === 'family' ? 'result-family-done' : 'result-received'); break;
      case 'approved':
        famRef = d.ref; lastApproved = d.members || []; renderApproved(); $('goto-family-btn').classList.toggle('hidden', !famRef); show('result-approved'); break;
      case 'conditional':
        $('cond-guest-name').textContent = d.name || '--'; show('result-conditional'); break;
      case 'pending': show('result-review'); break;
      default: showError(currentErrId(), 'Unexpected response. Please try again.');
    }
  }
  var lastScreen = '';
  function currentErrId() {
    for (var i = 0; i < ERR_IDS.length; i++) { var p = $(ERR_IDS[i]).closest('[id^="step-"]'); if (p && !p.classList.contains('hidden')) return ERR_IDS[i]; }
    return 'step1-error';
  }
  function renderApproved() {
    $('approved-group-list').innerHTML = lastApproved.map(function (m) {
      var right = m.token
        ? '<span class="text-lg sm:text-sm font-mono font-black text-emerald-700 dark:text-emerald-400 tracking-wider">#' + esc(m.token) + '</span>'
        : '<span class="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ' + (m.status === 'conditional' ? 'bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800' : 'bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 border border-indigo-300 dark:border-indigo-800') + '">' + (m.status === 'conditional' ? 'Conditional' : 'Pending review') + '</span>';
      return '<div class="flex items-center justify-between gap-2 p-2 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800">' +
        '<div class="min-w-0"><span class="text-xs font-bold text-slate-900 dark:text-white block truncate">' + esc(m.name) + '</span>' +
        '<span class="text-[10px] sm:text-[9px] text-indigo-600 dark:text-indigo-400 font-semibold uppercase">' + esc(m.rel) + '</span></div>' +
        '<div class="text-right flex-none">' + right + '</div></div>';
    }).join('');
  }

  /* ---------- licence page ---------- */
  function submitLicence() {
    clearErrors();
    if (!licH.front || !licH.back) { showError('lic-error', "Please add the front and back of your driver's licence."); return; }
    lastScreen = 'licence';
    var fd = new FormData(), files = [['licence_front', licH.front], ['licence_back', licH.back]];
    fd.append('ref', curRef);
    $('lic-btn-text').textContent = 'Uploading, please wait...';
    attachFiles(fd, files).then(function () { return post('/licence', { body: fd }, 'lic-error'); }).then(function () { $('lic-btn-text').textContent = 'Continue'; });
  }

  /* ---------- more information page ---------- */
  $('more-form').addEventListener('submit', function (e) {
    e.preventDefault();
    clearErrors();
    if (F.residence === 'required' && !$('ng-residence').value.trim()) { showError('more-error', 'Please enter your place of residence.'); $('ng-residence').focus(); return; }
    if (F.licence === 'required' && (!meH.front || !meH.back)) { showError('more-error', "Please add the front and back of your driver's licence."); return; }
    if (F.licence === 'optional' && !!meH.front !== !!meH.back) { showError('more-error', "Please add both sides of your driver's licence, or neither."); return; }
    var perr = validatePeople();
    if (perr) { showError('more-error', perr); return; }
    lastScreen = 'more';
    var fd = new FormData(), files = F.licence !== 'off' && meH.front && meH.back ? [['licence_front', meH.front], ['licence_back', meH.back]] : [];
    fd.append('ref', curRef);
    fd.append('social', $('ng-social').value.trim());
    fd.append('residence', $('ng-residence').value.trim());
    fd.append('community', $('ng-community').value.trim());
    fd.append('verifier_fname', $('ng-verifier-fname').value.trim());
    fd.append('verifier_lname', $('ng-verifier-lname').value.trim());
    fd.append('accompanying', $('ng-accompanying').value.trim());
    fd.append('website', $('ng-website').value || '');
    if (F.family !== 'off') appendPeople(fd, files);
    $('more-btn').textContent = 'Submitting, please wait...';
    attachFiles(fd, files).then(function () { return post('/apply', { body: fd }, 'more-error'); }).then(function () { $('more-btn').textContent = 'Submit Application for Review'; });
  });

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
    people = []; curRef = null; famRef = null; lastScreen = '';
    licH = { front: null, back: null, tf: '', tb: '' }; meH = { front: null, back: null, tf: '', tb: '' };
    $('checkin-form').reset(); $('more-form').reset();
    $('email-fix-hint').classList.add('hidden');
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
      case 'submit-licence': submitLicence(); break;
      case 'submit-family': submitFamily(); break;
      case 'goto-family': clearErrors(); people = []; show('step-family'); addPerson(); break;
      case 'goto-approved': clearErrors(); show('result-approved'); break;
      case 'reset': resetForm(); break;
    }
  });

  /* ---------- form settings from the event team ---------- */
  var isPrecheck = false;
  function setLabel(id, text, mode) { var el = $(id); if (el) el.textContent = text + (mode === 'required' ? ' *' : ' (Optional)'); }
  function applyFields() {
    $('wrap-phone').classList.toggle('hidden', F.phone === 'off');
    $('contact-grid').classList.toggle('min-[420px]:grid-cols-2', F.phone !== 'off');
    setLabel('lbl-phone', 'Phone', F.phone);
    ['social', 'community', 'voucher', 'notes', 'residence', 'licence', 'family'].forEach(function (k) { $('wrap-' + k).classList.toggle('hidden', F[k] === 'off'); });
    setLabel('lbl-residence', 'Place of Residence (City / Suburb)', F.residence);
    setLabel('lbl-licence', "Your driver's licence", F.licence);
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
    if (d.fields) F = d.fields;
    isPrecheck = d.kind === 'precheck';
    if (d.event) {
      var when = fmtWhen(d.event.starts_at);
      $('hdr-title').textContent = d.event.name;
      $('terms-event').textContent = d.event.name;
      document.title = (isPrecheck ? 'Pre-event Security Check' : 'Guest Entry Security Check') + ' - ' + d.event.name;
      $('hdr-sub').textContent = [when, d.event.site].filter(Boolean).join(' | ') || 'Security Gate & Registration Portal';
    }
    if (isPrecheck) $('card-title').textContent = 'Pre-event Security Check';
    renderConditions(d.conditions);
    applyFields();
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
