'use strict';
(function () {
  var slug = location.pathname.split('/')[2] || '';
  var base = '/api/public/form/' + encodeURIComponent(slug);
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var icons = function () { if (window.lucide) window.lucide.createIcons(); };

  var MAX_BYTES = 8 * 1024 * 1024;
  var STEPS = ['step-1-form', 'step-family', 'result-approved', 'result-conditional', 'result-rejected', 'result-review', 'result-new-guest', 'result-pending-wait', 'result-expired'];
  var REL_OPTIONS = [['Kid', 'Kid / Child'], ['Spouse', 'Spouse / Partner'], ['Parent', 'Parent'], ['Uncle/Aunt', 'Uncle / Aunt'], ['Relative', 'Relative']];

  var primary = null;      // { fname, lname, email, phone }
  var licence = { front: null, back: null };  // Files chosen by the guest
  var family = [];         // [{ fname, lname, rel }]
  var pendingRef = null;   // ref returned for a not-found guest
  var busy = false;

  function show(id) {
    STEPS.forEach(function (s) { var el = $(s); if (el) el.classList.toggle('hidden', s !== id); });
    window.scrollTo(0, 0);
    icons();
  }
  function showError(id, msg) { var e = $(id); e.textContent = msg; e.classList.remove('hidden'); }
  function clearErrors() { ['step1-error', 'family-error', 'ng-error'].forEach(function (id) { $(id).classList.add('hidden'); }); }

  /* ---------- input helpers (from the mock) ---------- */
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

  /* ---------- licence photos (front + back) ---------- */
  var SIDE_NAME = { front: 'Front', back: 'Back' };
  var EMERALD = ['border-emerald-500', 'bg-emerald-50', 'dark:bg-emerald-950/20'];
  var IDLE = ['border-slate-300', 'dark:border-slate-700', 'bg-slate-50', 'dark:bg-slate-950'];
  function setDlLabel(side, file) {
    var text = $('dl-' + side + '-text'), label = $('dl-' + side + '-label'), thumb = $('dl-' + side + '-thumb');
    thumb.classList.add('hidden'); thumb.removeAttribute('src');
    if (file) {
      text.textContent = SIDE_NAME[side] + ' attached: ' + file.name;
      IDLE.forEach(function (c) { label.classList.remove(c); });
      EMERALD.forEach(function (c) { label.classList.add(c); });
      makeThumb(file).then(function (url) {
        if (url && licence[side] === file) { thumb.src = url; thumb.classList.remove('hidden'); }
      });
    } else {
      text.textContent = 'Take Photo or Select File';
      EMERALD.forEach(function (c) { label.classList.remove(c); });
      IDLE.forEach(function (c) { label.classList.add(c); });
    }
  }
  // Small data: URL preview (the page CSP does not allow blob: images).
  function makeThumb(file) {
    return loadBitmap(file).then(function (bmp) {
      var scale = Math.min(1, 96 / Math.max(bmp.width, bmp.height));
      var cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(bmp.width * scale)); cv.height = Math.max(1, Math.round(bmp.height * scale));
      cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
      if (bmp.close) bmp.close();
      return cv.toDataURL('image/jpeg', 0.7);
    }).catch(function () { return null; });
  }
  ['front', 'back'].forEach(function (side) {
    $('input-licence-' + side).addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (f && f.size > MAX_BYTES) {
        e.target.value = '';
        licence[side] = null;
        setDlLabel(side, null);
        showError('step1-error', 'That photo is too large (8 MB maximum). Please choose a smaller one or retake it.');
        return;
      }
      $('step1-error').classList.add('hidden');
      licence[side] = f || null;
      setDlLabel(side, licence[side]);
    });
  });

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

  /* ---------- step 1 -> family ---------- */
  $('checkin-form').addEventListener('submit', function (e) {
    e.preventDefault();
    clearErrors();
    if (!licence.front) { showError('step1-error', "Please add a photo of the FRONT of your driver's licence."); return; }
    if (!licence.back) { showError('step1-error', "Please add a photo of the BACK of your driver's licence."); return; }
    if (licence.front.size > MAX_BYTES || licence.back.size > MAX_BYTES) { showError('step1-error', 'That photo is too large (8 MB maximum).'); return; }
    primary = {
      fname: $('input-fname').value.trim(),
      lname: $('input-lname').value.trim(),
      email: $('input-email').value.trim(),
      phone: $('input-phone').value.trim()
    };
    show('step-family');
    renderFamilyRows();
  });
  $('input-phone').addEventListener('input', function (e) { formatPhoneNumber(e.target); });
  $('input-email').addEventListener('blur', function (e) { autoCorrectEmail(e.target); });

  /* ---------- family ---------- */
  function renderFamilyRows(focusLast) {
    var c = $('family-rows-container');
    if (!family.length) {
      c.innerHTML = '<div class="text-center py-4 text-xs sm:text-[11px] text-slate-500 bg-slate-50 dark:bg-slate-950/50 rounded-xl border border-dashed border-slate-200 dark:border-slate-800">No family members added. Click "Add Member" if traveling in a group.</div>';
      return;
    }
    c.innerHTML = family.map(function (fam, i) {
      return '<div class="p-2 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 space-y-1.5">' +
        '<div class="grid grid-cols-2 gap-1.5">' +
        '<input type="text" data-i="' + i + '" data-k="fname" maxlength="60" aria-label="Family member first name" placeholder="First Name" autocapitalize="words" value="' + esc(fam.fname) + '" class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded px-2 py-2 sm:py-1 text-base sm:text-[11px] text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500">' +
        '<input type="text" data-i="' + i + '" data-k="lname" maxlength="60" aria-label="Family member last name" placeholder="Last Name" autocapitalize="words" value="' + esc(fam.lname) + '" class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded px-2 py-2 sm:py-1 text-base sm:text-[11px] text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500">' +
        '</div><div class="flex items-center justify-between space-x-2">' +
        '<select data-i="' + i + '" data-k="rel" aria-label="Relationship" class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded px-2 py-2 sm:py-1 text-base sm:text-[10px] text-slate-700 dark:text-slate-300">' +
        REL_OPTIONS.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (fam.rel === o[0] ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') +
        '</select>' +
        '<button type="button" data-act="rm-family" data-i="' + i + '" class="text-rose-600 dark:text-rose-400 hover:text-rose-700 dark:hover:text-rose-300 text-xs sm:text-[10px] font-bold px-3 py-2 sm:px-2 sm:py-0.5">Remove</button>' +
        '</div></div>';
    }).join('');
    if (focusLast) { var ins = c.querySelectorAll('input[data-k="fname"]'); if (ins.length) ins[ins.length - 1].focus(); }
  }
  function onFamilyEdit(e) {
    var t = e.target, i = t.getAttribute && t.getAttribute('data-i');
    if (i == null || !family[+i]) return;
    family[+i][t.getAttribute('data-k')] = t.value; // commit on every keystroke / change
  }
  $('family-rows-container').addEventListener('input', onFamilyEdit);
  $('family-rows-container').addEventListener('change', onFamilyEdit);

  /* ---------- lookup ---------- */
  function setBusy(btn, textEl, on, label) {
    busy = on;
    btn.disabled = on;
    if (textEl) textEl.textContent = on ? 'Checking, please wait...' : label;
  }
  function handleHttpError(res, data, errId) {
    if (res.status === 404) { show('result-expired'); return; }
    showError(errId, (data && data.error) || 'Something went wrong. Please try again.');
  }

  async function runLookup() {
    if (busy) return;
    clearErrors();
    var btn = $('verify-btn'), txt = $('verify-btn-text');
    setBusy(btn, txt, true, 'Verify & Check Database');
    try {
      var front = await prepPhoto(licence.front), back = await prepPhoto(licence.back);
      var fd = new FormData();
      fd.append('fname', primary.fname);
      fd.append('lname', primary.lname);
      fd.append('email', primary.email);
      fd.append('phone', primary.phone);
      fd.append('terms', '1');
      fd.append('truth', '1');
      fd.append('family', JSON.stringify(family.map(function (m) { return { fname: m.fname.trim(), lname: m.lname.trim(), rel: m.rel }; }).filter(function (m) { return m.fname && m.lname; })));
      fd.append('licence_front', front, front === licence.front ? (licence.front.name || 'licence-front') : 'licence-front.jpg');
      fd.append('licence_back', back, back === licence.back ? (licence.back.name || 'licence-back') : 'licence-back.jpg');
      fd.append('website', $('input-website').value || '');
      var res = await fetch(base + '/lookup', { method: 'POST', body: fd, credentials: 'same-origin' });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) { handleHttpError(res, data, 'family-error'); return; }
      showResult(data);
    } catch (err) {
      showError('family-error', 'Could not reach the server. Check your connection and try again.');
    } finally {
      setBusy(btn, txt, false, 'Verify & Check Database');
    }
  }

  function showResult(d) {
    switch (d.result) {
      case 'approved':
        $('approved-group-list').innerHTML = (d.members || []).map(function (m) {
          return '<div class="flex items-center justify-between p-2 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800">' +
            '<div><span class="text-xs font-bold text-slate-900 dark:text-white block">' + esc(m.name) + '</span>' +
            '<span class="text-[10px] sm:text-[9px] text-indigo-600 dark:text-indigo-400 font-semibold uppercase">' + esc(m.rel) + '</span></div>' +
            '<div class="text-right"><span class="text-lg sm:text-sm font-mono font-black text-emerald-700 dark:text-emerald-400 tracking-wider">#' + esc(m.token) + '</span></div></div>';
        }).join('');
        show('result-approved'); break;
      case 'conditional':
        $('cond-guest-name').textContent = d.name || '--';
        show('result-conditional'); break;
      case 'rejected': show('result-rejected'); break;
      case 'pending': show('result-review'); break;
      case 'not_found': pendingRef = d.ref; show('result-new-guest'); break;
      default: showError('family-error', 'Unexpected response. Please try again.');
    }
  }

  /* ---------- new guest application ---------- */
  $('new-guest-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    if (busy) return;
    clearErrors();
    var btn = $('ng-submit');
    busy = true; btn.disabled = true; btn.textContent = 'Submitting, please wait...';
    try {
      var res = await fetch(base + '/apply', {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ref: pendingRef,
          social: $('ng-social').value.trim(),
          residence: $('ng-residence').value.trim(),
          community: $('ng-community').value.trim(),
          verifier_fname: $('ng-verifier-fname').value.trim(),
          verifier_lname: $('ng-verifier-lname').value.trim(),
          accompanying: $('ng-accompanying').value.trim(),
          website: $('ng-website').value || ''
        })
      });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) { handleHttpError(res, data, 'ng-error'); return; }
      if (data.result === 'received') { pendingRef = null; show('result-pending-wait'); }
      else showError('ng-error', 'Unexpected response. Please try again.');
    } catch (err) {
      showError('ng-error', 'Could not reach the server. Check your connection and try again.');
    } finally {
      busy = false; btn.disabled = false; btn.textContent = 'Submit Application for Review';
    }
  });

  /* ---------- reset ---------- */
  function resetForm() {
    family = []; primary = null; licence = { front: null, back: null }; pendingRef = null;
    $('checkin-form').reset();
    $('new-guest-form').reset();
    setDlLabel('front', null); setDlLabel('back', null);
    $('email-fix-hint').classList.add('hidden');
    clearErrors();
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
    switch (b.getAttribute('data-act')) {
      case 'open-terms': toggleTerms(true); break;
      case 'close-terms': toggleTerms(false); break;
      case 'add-family': family.push({ fname: '', lname: '', rel: 'Kid' }); renderFamilyRows(true); break;
      case 'rm-family': family.splice(+b.getAttribute('data-i'), 1); renderFamilyRows(); break;
      case 'back': clearErrors(); show('step-1-form'); break;
      case 'verify': runLookup(); break;
      case 'reset': resetForm(); break;
    }
  });

  icons();
})();
