/* PANTaU — patient dashboard */
(function () {
  'use strict';

  var P = window.PANTaU;
  var $ = function (id) { return document.getElementById(id); };

  var alertBox = $('alertArea');
  var formAlert = $('formAlert');
  var form = $('readingForm');
  var devicesBox = $('devices');
  var banner = $('draftBanner');
  var navButtons = document.querySelectorAll('[data-view]');
  var views = { dashboard: $('view-dashboard'), history: $('view-history') };
  var titles = {
    dashboard: ['Dashboard', 'Add a new reading and see your latest values.'],
    history: ['History', 'All readings recorded so far, newest first.']
  };

  var DEVICE_NAMES = { oximeter: 'Oximeter', bp: 'Blood Pressure Monitor', glucose: 'Blood Glucose Monitor' };
  var COUNTDOWN_SECONDS = 60;
  var LATE_SECONDS = 120;
  var DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
  var REFRESH_MS = 60 * 1000;

  // Wide limits that only catch typing mistakes. Not medical thresholds.
  var BP_LIMITS = { systolic: [50, 300], diastolic: [30, 200], bpm: [20, 250] };
  var SPO2_LIMITS = [50, 100];
  var PULSE_LIMITS = [20, 250];

  var me = null;
  var readings = [];
  var loadFailed = false;
  var loading = false;
  var reloadAgain = false;
  var lastLoaded = 0;
  var draft = null;
  var patientAgeText = '—';
  var patientGender = '—';

  /* ---------- Errors ---------- */
  function handleError(err, container) {
    if (err && err.status === 401) { location.replace('account.html'); return; }
    P.showAlert(container || alertBox, 'danger', P.errorMessage(err));
  }

  /* ---------- Views ---------- */
  function showView(name) {
    if (!views[name]) name = 'dashboard';
    Object.keys(views).forEach(function (key) { views[key].hidden = key !== name; });
    navButtons.forEach(function (btn) {
      var on = btn.getAttribute('data-view') === name;
      btn.classList.toggle('is-active', on);
      if (on) btn.setAttribute('aria-current', 'page'); else btn.removeAttribute('aria-current');
    });
    $('pageTitle').textContent = titles[name][0];
    $('pageSub').textContent = titles[name][1];
    if (location.hash !== '#' + name) window.history.replaceState(null, '', '#' + name);
    window.scrollTo(0, 0);
    if (name === 'dashboard' && (lastLoaded || loadFailed)) renderGraph(); // the graph is measured while visible
  }

  navButtons.forEach(function (btn) {
    btn.addEventListener('click', function () { showView(btn.getAttribute('data-view')); });
  });
  window.addEventListener('hashchange', function () { showView(location.hash.slice(1)); });

  /* ---------- Patient ---------- */
  function renderPatient() {
    var info = P.parseIC(me.ic) || {};
    var age = me.age != null ? me.age : info.age;
    var gender = me.gender || info.gender;
    var ageText = age != null ? age + ' years' : '—';

    $('ptName').textContent = me.name;
    $('ptIc').textContent = P.formatIC(me.ic);
    $('ptAge').textContent = ageText;
    $('ptGender').textContent = gender || '—';

    patientAgeText = ageText;
    patientGender = gender || '—';

    titles.dashboard[1] = 'Hello, ' + me.name + '. ' + titles.dashboard[1];
    $('pageSub').textContent = titles.dashboard[1];
  }

  /* ---------- Draft (saved for now in this browser only) ---------- */
  function draftKey() { return 'pantau.draft.v1.' + me.id; }

  function readDraft() {
    try {
      var raw = localStorage.getItem(draftKey());
      if (!raw) return null;
      var d = JSON.parse(raw);
      var first = d && d.firstSavedAt ? new Date(d.firstSavedAt).getTime() : NaN;
      if (!d || d.v !== 1 || isNaN(first) || Date.now() - first > DRAFT_TTL_MS) {
        localStorage.removeItem(draftKey());
        return null;
      }
      return d;
    } catch (e) {
      return null;
    }
  }

  function writeDraft(d) {
    try {
      localStorage.setItem(draftKey(), JSON.stringify(d));
      return true;
    } catch (e) {
      return false;
    }
  }

  function clearDraft() {
    try { localStorage.removeItem(draftKey()); } catch (e) { /* ignore */ }
    draft = null;
  }

  function showDraftBanner() {
    if (!draft) { banner.hidden = true; updateFormState(); return; }
    var d = P.toDate(draft.firstSavedAt);
    var when = d ? ' (saved ' + P.formatDate(d) + ', ' + P.formatTime(d) + ')' : '';
    $('draftText').textContent = 'You have an unfinished reading saved on this device' + when + '. Continue it or discard it before adding a new reading.';
    banner.hidden = false;
    updateFormState();
  }

  /* ---------- Device cards ---------- */
  function openDevices() {
    return Array.prototype.map.call(devicesBox.querySelectorAll('[data-device]'), function (el) {
      return el.getAttribute('data-device');
    });
  }

  function updateFormState() {
    var count = openDevices().length;
    $('devicesEmpty').hidden = count > 0;
    $('noteGroup').hidden = count === 0;
    $('timeHint').hidden = count === 0;
    $('formActions').hidden = count === 0;
    $('addDeviceBtn').disabled = count === 3 || !banner.hidden;

    document.querySelectorAll('[data-device-option]').forEach(function (btn) {
      btn.disabled = openDevices().indexOf(btn.getAttribute('data-device-option')) !== -1;
    });
    if (count === 3 || !banner.hidden) setMenu(false);
  }

  function setMenu(open) {
    $('deviceMenu').hidden = !open;
    $('addDeviceBtn').setAttribute('aria-expanded', String(open));
  }

  function addDevice(name, focus) {
    if (!Object.prototype.hasOwnProperty.call(DEVICE_NAMES, name)) return;
    if (devicesBox.querySelector('[data-device="' + name + '"]')) return;
    var card = $('tpl-' + name).content.firstElementChild.cloneNode(true);
    devicesBox.append(card);
    updateFormState();
    tickTimer();
    if (focus) {
      var first = card.querySelector('input, select');
      if (first) first.focus();
    }
  }

  function removeDevice(name) {
    var card = devicesBox.querySelector('[data-device="' + name + '"]');
    if (card) card.remove();
    if (draft) {
      if (name === 'bp') { draft.bp1SavedAt = null; draft.bp1Key = null; }
      if (draft.times) {
        (name === 'bp' ? ['bp1', 'bp2'] : [name]).forEach(function (kind) {
          draft.times[kind] = null;
          if (draft.keys) draft.keys[kind] = '';
        });
      }
      writeDraft(draft);
    }
    P.clearAlert(formAlert);
    updateFormState();
  }

  $('addDeviceBtn').addEventListener('click', function () {
    setMenu($('deviceMenu').hidden);
  });

  document.querySelectorAll('[data-device-option]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      addDevice(btn.getAttribute('data-device-option'), true);
      setMenu(false);
    });
  });

  devicesBox.addEventListener('click', function (e) {
    var remove = e.target.closest('[data-remove]');
    if (remove) { removeDevice(remove.getAttribute('data-remove')); return; }
    var save = e.target.closest('[data-save]');
    if (save) saveForNow(save.getAttribute('data-save'));
  });

  devicesBox.addEventListener('input', function (e) {
    var el = e.target;
    if (el.hasAttribute('data-digits')) el.value = el.value.replace(/\D/g, '');
    else if (el.hasAttribute('data-decimal')) el.value = el.value.replace(/[^\d.,]/g, '');
  });

  devicesBox.addEventListener('change', function (e) {
    if (e.target.id === 'glucoseUnit') updateGlucoseHint();
  });

  function updateGlucoseHint() {
    var unit = $('glucoseUnit');
    var hint = $('glucoseHint');
    if (!unit || !hint) return;
    hint.textContent = unit.value === 'mmol/L'
      ? 'Most meters in Malaysia show mmol/L, for example 5.6.'
      : 'mg/dL is a whole number, for example 100.';
  }

  /* ---------- Note ---------- */
  function updateNoteUI() {
    var other = $('noteSelect').value === '__other';
    $('noteOtherField').hidden = !other;
    if (!other) $('noteOther').value = '';
  }

  $('noteSelect').addEventListener('change', function () {
    updateNoteUI();
    if (!$('noteOtherField').hidden) $('noteOther').focus();
  });

  /* ---------- Validation ---------- */
  function readInt(id, label, limits) {
    var input = $(id);
    var raw = input.value.trim();
    var n = Number(raw);
    if (!/^\d+$/.test(raw) || n < limits[0] || n > limits[1]) {
      P.setFieldError(input, label + ' must be a whole number from ' + limits[0] + ' to ' + limits[1] + '.');
      return null;
    }
    return n;
  }

  // prefix is "bp1" or "bp2". Reading 2 may be left completely empty.
  function readBp(prefix, label, required) {
    var ids = [prefix + 'Sys', prefix + 'Dia', prefix + 'Bpm'];
    var anyFilled = ids.some(function (id) { return $(id).value.trim() !== ''; });
    if (!anyFilled && !required) return { ok: true, value: null };

    var sys = readInt(ids[0], label + ' systolic', BP_LIMITS.systolic);
    var dia = readInt(ids[1], label + ' diastolic', BP_LIMITS.diastolic);
    var bpm = readInt(ids[2], label + ' BPM', BP_LIMITS.bpm);
    var ok = sys !== null && dia !== null && bpm !== null;
    if (ok && sys <= dia) {
      P.setFieldError($(ids[0]), 'Systolic must be higher than diastolic.');
      ok = false;
    }
    return { ok: ok, value: ok ? { systolic: sys, diastolic: dia, bpm: bpm } : null };
  }

  // Returns the data for one device card, or null when something is wrong (errors are shown on the fields).
  function validateDevice(name) {
    var card = devicesBox.querySelector('[data-device="' + name + '"]');
    if (!card) return {};
    P.clearFieldErrors(card);

    if (name === 'bp') {
      var r1 = readBp('bp1', 'Reading 1', true);
      var r2 = readBp('bp2', 'Reading 2', false);
      if (!r1.ok || !r2.ok) return null;
      return { bp1: r1.value, bp2: r2.value };
    }

    if (name === 'oximeter') {
      var spo2 = readInt('spo2', 'SpO₂', SPO2_LIMITS);
      var pulse = readInt('oxiBpm', 'Oximeter BPM', PULSE_LIMITS);
      if (spo2 === null || pulse === null) return null;
      return { oximeter: { spo2: spo2, bpm: pulse } };
    }

    var unit = $('glucoseUnit').value;
    var input = $('glucoseValue');
    var raw = input.value.trim().replace(',', '.');
    var n = Number(raw);
    var valid = unit === 'mmol/L'
      ? (/^\d{1,2}(\.\d)?$/.test(raw) && n >= 1 && n <= 40)
      : (/^\d{2,3}$/.test(raw) && n >= 20 && n <= 720);
    if (!valid) {
      P.setFieldError(input, unit === 'mmol/L'
        ? 'Glucose must be from 1.0 to 40.0 mmol/L, with one decimal at most.'
        : 'Glucose must be a whole number from 20 to 720 mg/dL.');
      return null;
    }
    return { glucose: { value: n, unit: unit } };
  }

  function focusFirstInvalid() {
    var bad = form.querySelector('[aria-invalid="true"]');
    if (bad) bad.focus();
  }

  /* ---------- Save for now (draft) ---------- */
  function collectValues() {
    var values = {};
    form.querySelectorAll('input[id], select[id]').forEach(function (el) { values[el.id] = el.value; });
    return values;
  }

  function restoreValues(values) {
    var targets = {};
    form.querySelectorAll('input[id], select[id]').forEach(function (el) { targets[el.id] = el; });
    Object.keys(values || {}).forEach(function (id) {
      var el = targets[id];
      if (!el) return;
      var value = String(values[id]);
      if (el.tagName === 'SELECT') {
        var exists = Array.prototype.some.call(el.options, function (o) { return o.value === value; });
        if (exists) el.value = value;
      } else {
        el.value = value;
      }
    });
  }

  // A short fingerprint of each reading's values, to tell whether a reading changed after it was saved.
  function readingKeys() {
    function join(ids) {
      var parts = ids.map(function (id) { var el = $(id); return el ? el.value.trim() : ''; });
      return parts.some(function (p) { return p !== ''; }) ? parts.join('/') : '';
    }
    return {
      bp1: join(['bp1Sys', 'bp1Dia', 'bp1Bpm']),
      bp2: join(['bp2Sys', 'bp2Dia', 'bp2Bpm']),
      oximeter: join(['spo2', 'oxiBpm']),
      glucose: join(['glucoseValue', 'glucoseUnit'])
    };
  }

  function saveForNow(name) {
    P.clearAlert(formAlert);
    if (!validateDevice(name)) {
      focusFirstInvalid();
      P.showAlert(formAlert, 'warning', 'Please fix the highlighted fields before saving.');
      return;
    }

    var now = new Date().toISOString();
    var d = readDraft() || { v: 1, firstSavedAt: now, bp1SavedAt: null, bp1Key: null };
    d.devices = openDevices();
    d.values = collectValues();
    d.times = d.times || {};
    d.keys = d.keys || {};

    // Each reading gets its own time when it is saved, and a new time only if its values change.
    var current = readingKeys();
    (name === 'bp' ? ['bp1', 'bp2'] : [name]).forEach(function (kind) {
      if (!current[kind]) { d.times[kind] = null; d.keys[kind] = ''; return; }
      if (kind === 'bp1' && !d.times.bp1 && d.bp1SavedAt && d.bp1Key === current.bp1) {
        d.times.bp1 = d.bp1SavedAt; // draft saved before per-reading times existed
        d.keys.bp1 = current.bp1;
      }
      if (!d.times[kind] || d.keys[kind] !== current[kind]) { d.times[kind] = now; d.keys[kind] = current[kind]; }
    });

    // The countdown for Reading 2 starts when Reading 1 is saved.
    if (name === 'bp') { d.bp1SavedAt = d.times.bp1; d.bp1Key = d.keys.bp1; }

    if (!writeDraft(d)) {
      P.showAlert(formAlert, 'danger', 'This browser could not save the reading. You can still press Submit.', { title: 'Not saved' });
      return;
    }
    draft = d;
    P.showAlert(formAlert, 'success', DEVICE_NAMES[name] + ' is saved on this device. Press Submit when you are done.', { title: 'Saved for now', autoHide: true });
    tickTimer();
  }

  function resumeDraft() {
    if (!draft) return;
    devicesBox.replaceChildren();
    (draft.devices || []).forEach(function (name) { addDevice(name, false); });
    restoreValues(draft.values);
    updateNoteUI();
    updateGlucoseHint();
    banner.hidden = true;
    updateFormState();
    tickTimer();
  }

  $('draftContinue').addEventListener('click', resumeDraft);
  $('draftDiscard').addEventListener('click', function () {
    clearDraft();
    banner.hidden = true;
    updateFormState();
  });

  /* ---------- Countdown for blood pressure Reading 2 ---------- */
  function tickTimer() {
    var el = $('bpTimer');
    if (!el) return;

    if (!draft || !draft.bp1SavedAt) {
      el.className = 'timer';
      el.textContent = 'Fill in Reading 1 and press “Save for now” to start the 1-minute timer.';
      return;
    }

    var elapsed = Math.floor((Date.now() - new Date(draft.bp1SavedAt).getTime()) / 1000);
    if (elapsed < COUNTDOWN_SECONDS) {
      var left = COUNTDOWN_SECONDS - elapsed;
      el.className = 'timer';
      el.textContent = 'Wait ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0') + ' before Reading 2. You can still enter it or submit early.';
    } else if (elapsed <= LATE_SECONDS) {
      el.className = 'timer timer--ready';
      el.textContent = 'Reading 2 can be taken now. It is optional.';
    } else {
      el.className = 'timer';
      el.textContent = 'More than 2 minutes have passed since Reading 1. You can still enter Reading 2, or submit without it.';
    }
  }

  /* ---------- Submit ---------- */
  function clearForm(removeSavedDraft) {
    devicesBox.replaceChildren();
    $('noteSelect').value = '';
    updateNoteUI();
    P.clearFieldErrors(form);
    P.clearAlert(formAlert);
    if (removeSavedDraft) clearDraft();
    banner.hidden = true;
    updateFormState();
  }

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    P.clearFieldErrors(form);
    P.clearAlert(formAlert);

    var names = openDevices();
    if (!names.length) {
      P.showAlert(formAlert, 'warning', 'Press “+ Add Reading” and add at least one device.');
      return;
    }

    var payload = { bp1: null, bp2: null, oximeter: null, glucose: null, note: null };
    var ok = true;

    names.forEach(function (name) {
      var data = validateDevice(name);
      if (data) Object.assign(payload, data); else ok = false;
    });

    var choice = $('noteSelect').value;
    if (choice === '__other') {
      var typed = $('noteOther').value.trim();
      if (!typed) {
        P.setFieldError($('noteOther'), 'Type your note, or choose another option.');
        ok = false;
      } else {
        payload.note = typed.slice(0, 100);
      }
    } else if (choice) {
      payload.note = choice;
    }

    if (!ok) {
      focusFirstInvalid();
      P.showAlert(formAlert, 'warning', 'Please fix the highlighted fields.');
      return;
    }

    // The time each reading was saved with "Save for now".
    // A reading that was never saved, or that changed after saving, gets the time of this Submit.
    var nowIso = new Date().toISOString();
    var current = readingKeys();
    var timeFor = function (kind) {
      if (!current[kind]) return null;
      if (draft && !draft.times) return kind === 'bp2' ? nowIso : draft.firstSavedAt; // draft from before per-reading times
      if (draft && draft.times[kind] && draft.keys && draft.keys[kind] === current[kind]) return draft.times[kind];
      return nowIso;
    };
    if (payload.bp1) payload.bp1.at = timeFor('bp1');
    if (payload.bp2) payload.bp2.at = timeFor('bp2');
    if (payload.oximeter) payload.oximeter.at = timeFor('oximeter');
    if (payload.glucose) payload.glucose.at = timeFor('glucose');

    var btn = $('saveBtn');
    P.setBusy(btn, true, 'Submitting…');
    try {
      await P.api.addReading(payload);
      clearDraft();
      clearForm(false);
      P.showAlert(formAlert, 'success', 'Your reading has been saved to the database.', { title: 'Saved', autoHide: true });
      await loadReadings();
    } catch (err) {
      handleError(err, formAlert);
    }
    P.setBusy(btn, false);
  });

  $('clearBtn').addEventListener('click', function () { clearForm(true); });

  /* ---------- Display helpers ---------- */
  function whenParts(r) {
    var d = P.toDate(r.measured_at || r.created_at);
    return d ? { date: P.formatDate(d), time: P.formatTime(d) } : { date: '—', time: '—' };
  }

  // Date and time of one reading (field is its own time column). Older entries fall back to the entry time.
  function whenText(r, field) {
    var d = P.toDate((field && r[field]) || r.measured_at || r.created_at);
    var text = d ? P.formatDate(d) + ', ' + P.formatTime(d) : '—';
    return text + (r.note ? ' · ' + r.note : '');
  }

  // Time (no seconds) a single reading was saved. Reading 2 of older entries has no time, so it shows none.
  function readingTime(r, field, allowFallback) {
    var d = P.toDate(r[field] || (allowFallback ? (r.measured_at || r.created_at) : null));
    return d ? P.formatTime(d) : '';
  }

  function bpText(sys, dia, bpm) {
    return sys == null ? '—' : sys + '/' + dia + ' · ' + bpm;
  }

  // SpO₂ and pulse come from the same device at the same moment, so they share one cell: "94 · 33".
  function oximeterText(r) {
    return r.spo2 == null ? '—' : r.spo2 + ' · ' + r.oximeter_bpm;
  }

  function glucoseText(r) {
    if (r.glucose_value == null) return '—';
    var v = r.glucose_unit === 'mmol/L' ? Number(r.glucose_value).toFixed(1) : String(Math.round(r.glucose_value));
    return v + ' ' + r.glucose_unit;
  }

  function findLatest(test) {
    for (var i = 0; i < readings.length; i++) {
      if (test(readings[i])) return readings[i];
    }
    return null;
  }

  /* ---------- Latest readings ---------- */
  function renderLatest() {
    var has = readings.length > 0;
    $('latestEmpty').hidden = has;
    $('latestWrap').hidden = !has;
    if (!has) {
      $('latestEmpty').textContent = loadFailed
        ? 'Readings could not be loaded.'
        : 'No readings yet. Press “+ Add Reading” to add your first one.';
      return;
    }

    var bp = findLatest(function (r) { return r.bp1_systolic != null; });
    $('latBp').textContent = bp ? bp.bp1_systolic + '/' + bp.bp1_diastolic : '—';
    $('latBpSub').textContent = bp ? 'Reading 1 · BPM ' + bp.bp1_bpm : '';
    var hasSecond = !!bp && bp.bp2_systolic != null;
    $('latBpSub2').hidden = !hasSecond;
    $('latBpSub2').textContent = hasSecond
      ? 'Reading 2 · ' + bp.bp2_systolic + '/' + bp.bp2_diastolic + ' · BPM ' + bp.bp2_bpm + (readingTime(bp, 'bp2_at', false) ? ' · ' + readingTime(bp, 'bp2_at', false) : '')
      : '';
    $('latBpTime').textContent = bp ? whenText(bp, 'bp1_at') : 'No reading yet';

    var ox = findLatest(function (r) { return r.spo2 != null; });
    $('latSpo2').textContent = ox ? ox.spo2 : '—';
    $('latSpo2Sub').textContent = ox ? 'Oximeter BPM ' + ox.oximeter_bpm : '';
    $('latSpo2Time').textContent = ox ? whenText(ox, 'oximeter_at') : 'No reading yet';

    var glu = findLatest(function (r) { return r.glucose_value != null; });
    $('latGlu').textContent = glu ? (glu.glucose_unit === 'mmol/L' ? Number(glu.glucose_value).toFixed(1) : String(Math.round(glu.glucose_value))) : '—';
    $('latGluUnit').textContent = glu ? glu.glucose_unit : '';
    $('latGluTime').textContent = glu ? whenText(glu, 'glucose_at') : 'No reading yet';
  }

  /* ---------- History (table and phone cards) ---------- */
  // time (optional) is the time of that single reading, shown in small text under the value.
  function cell(text, className, time) {
    var td = document.createElement('td');
    if (className) td.className = className;
    td.textContent = text;
    if (time) {
      var small = document.createElement('small');
      small.className = 'cell-time';
      small.textContent = time;
      td.append(small);
    }
    return td;
  }

  function buildRow(r, number) {
    var tr = document.createElement('tr');
    var w = whenParts(r);
    tr.append(
      cell(String(number), 'num'),
      cell(w.date),
      cell(w.time),
      cell(bpText(r.bp1_systolic, r.bp1_diastolic, r.bp1_bpm), 'num', r.bp1_systolic != null ? readingTime(r, 'bp1_at', true) : ''),
      cell(bpText(r.bp2_systolic, r.bp2_diastolic, r.bp2_bpm), 'num', r.bp2_systolic != null ? readingTime(r, 'bp2_at', false) : ''),
      cell(oximeterText(r), 'num', r.spo2 != null ? readingTime(r, 'oximeter_at', true) : ''),
      cell(glucoseText(r), 'num', r.glucose_value != null ? readingTime(r, 'glucose_at', true) : '')
    );

    var noteTd = document.createElement('td');
    noteTd.className = 'note';
    if (r.note) {
      var tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = r.note;
      noteTd.append(tag);
    } else {
      noteTd.textContent = '—';
    }
    tr.append(noteTd);
    return tr;
  }

  function buildCard(r, number) {
    var article = document.createElement('article');
    article.className = 'entry-card';
    var w = whenParts(r);

    var head = document.createElement('div');
    head.className = 'entry-card__head';
    var when = document.createElement('strong');
    when.textContent = w.date + ' · ' + w.time;
    var no = document.createElement('span');
    no.textContent = '#' + number;
    head.append(when, no);

    var dl = document.createElement('dl');
    function add(label, value, time) {
      var wrap = document.createElement('div');
      var dt = document.createElement('dt');
      dt.textContent = label;
      var dd = document.createElement('dd');
      dd.textContent = value;
      if (time) {
        var small = document.createElement('span');
        small.className = 'cell-time';
        small.textContent = time;
        dd.append(small);
      }
      wrap.append(dt, dd);
      dl.append(wrap);
    }
    if (r.bp1_systolic != null) add('BP Reading 1', r.bp1_systolic + '/' + r.bp1_diastolic + ' mmHg · BPM ' + r.bp1_bpm, readingTime(r, 'bp1_at', true));
    if (r.bp2_systolic != null) add('BP Reading 2', r.bp2_systolic + '/' + r.bp2_diastolic + ' mmHg · BPM ' + r.bp2_bpm, readingTime(r, 'bp2_at', false));
    if (r.spo2 != null) add('Oximeter', 'SpO₂ ' + r.spo2 + '% · BPM ' + r.oximeter_bpm, readingTime(r, 'oximeter_at', true));
    if (r.glucose_value != null) add('Glucose', glucoseText(r), readingTime(r, 'glucose_at', true));

    article.append(head, dl);
    if (r.note) {
      var tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = r.note;
      article.append(tag);
    }
    return article;
  }

  function renderHistory() {
    var body = $('readingsBody');
    var cards = $('historyCards');
    body.replaceChildren();
    cards.replaceChildren();

    var count = readings.length;
    $('historyCount').textContent = count ? '(' + count + (count === 1 ? ' entry)' : ' entries)') : '';
    $('historyEmpty').hidden = count > 0;
    $('tableWrap').hidden = count === 0;
    cards.hidden = count === 0;
    if (!count) {
      $('historyEmpty').textContent = loadFailed
        ? 'Readings could not be loaded.'
        : 'No readings yet. Add your first reading from the Dashboard.';
      return;
    }

    readings.forEach(function (r, i) {
      var number = count - i;
      body.append(buildRow(r, number));
      cards.append(buildCard(r, number));
    });
  }

  /* ---------- Loading / refreshing ---------- */
  function byNewest(a, b) {
    var da = P.toDate(a.measured_at || a.created_at);
    var db = P.toDate(b.measured_at || b.created_at);
    var ta = da ? da.getTime() : 0;
    var tb = db ? db.getTime() : 0;
    if (tb !== ta) return tb - ta;
    return (b.id || 0) - (a.id || 0);
  }

  async function loadReadings(manual) {
    if (loading) { reloadAgain = true; return; }
    loading = true;
    var buttons = document.querySelectorAll('.js-refresh');
    if (manual) buttons.forEach(function (btn) { P.setBusy(btn, true, 'Refreshing…'); });

    try {
      var res = await P.api.getReadings();
      readings = (res.readings || []).slice().sort(byNewest);
      loadFailed = false;
      P.clearAlert(alertBox);
      lastLoaded = Date.now();
      $('latUpdated').textContent = 'Updated ' + P.formatTime(new Date()) + '.';
    } catch (err) {
      readings = [];
      loadFailed = true;
      handleError(err);
    }

    renderLatest();
    renderGraph();
    renderHistory();
    updatePrintSummary();
    if (manual) buttons.forEach(function (btn) { P.setBusy(btn, false); });
    loading = false;
    if (reloadAgain) { reloadAgain = false; loadReadings(); }
  }

  document.querySelectorAll('.js-refresh').forEach(function (btn) {
    btn.addEventListener('click', function () { loadReadings(true); });
  });

  // Keep the data fresh: when returning to the tab, and once a minute while the page is open.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && Date.now() - lastLoaded > 30000) loadReadings();
  });
  window.addEventListener('online', function () { loadReadings(); });
  setInterval(function () {
    if (document.visibilityState === 'visible') loadReadings();
  }, REFRESH_MS);

  /* ---------- Graph on the Dashboard (the chart itself is drawn by graph.js) ---------- */
  var Graph = window.PANTaUGraph;
  var GRAPH_PERIOD_KEY = 'pantau.graphPeriod';
  var graphPeriod = '7';
  var lastChartWidth = 0;
  try {
    var savedPeriod = localStorage.getItem(GRAPH_PERIOD_KEY);
    if (savedPeriod === '7' || savedPeriod === '30' || savedPeriod === 'all') graphPeriod = savedPeriod;
  } catch (e) { /* ignore */ }

  function showChartTip(box, tip, c) {
    tip.replaceChildren();
    c.p.tip.forEach(function (line, i) { tip.append(i === 0 ? el('strong', null, line) : el('span', null, line)); });
    tip.hidden = false;
    var left = c.x + 14;
    var top = c.y - 12;
    if (left + tip.offsetWidth > box.clientWidth) left = c.x - 14 - tip.offsetWidth;
    if (left < 0) left = 0;
    if (top + tip.offsetHeight > box.clientHeight) top = box.clientHeight - tip.offsetHeight;
    if (top < 0) top = 0;
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
  }

  function nearestPoint(pts, x, y) {
    var best = null;
    var bestD = 24 * 24;
    pts.forEach(function (c) {
      var d = (c.x - x) * (c.x - x) + (c.y - y) * (c.y - y);
      if (d < bestD) { bestD = d; best = c; }
    });
    return best;
  }

  function renderGraph() {
    var box = $('chartBox');
    var empty = $('chartEmpty');
    var note = $('chartNote');
    if (!box || !Graph) return;

    document.querySelectorAll('#graphPeriod [data-period]').forEach(function (btn) {
      btn.setAttribute('aria-pressed', String(btn.getAttribute('data-period') === graphPeriod));
    });

    var since = graphPeriod === 'all' ? 0 : Date.now() - Number(graphPeriod) * 24 * 60 * 60 * 1000;
    var data = Graph.chartPoints(readings, since);
    var any = ['sys', 'dia', 'spo2', 'glu'].some(function (id) { return data[id].length > 0; });
    if (!any) {
      box.replaceChildren();
      note.textContent = '';
      lastChartWidth = 0;
      empty.hidden = false;
      empty.textContent = loadFailed
        ? 'Readings could not be loaded.'
        : readings.length
          ? 'No readings in this period. Choose “Last 30 days” or “All”.'
          : 'No readings yet. The graph appears after your first reading.';
      return;
    }
    empty.hidden = true;

    var width = Math.floor(box.clientWidth);
    if (width < 200) return; // the Dashboard is not visible right now
    var chart = Graph.buildChart(data, { width: width, height: width < 520 ? 300 : 340, print: false });
    if (!chart) return;
    lastChartWidth = width;

    var tip = el('div', 'chart-tip');
    tip.hidden = true;
    tip.setAttribute('role', 'status');
    box.replaceChildren(chart.svg, tip);
    note.textContent = chart.note + ' Hover or tap a point for its details.';

    function onPoint(e) {
      var rect = chart.svg.getBoundingClientRect();
      var c = nearestPoint(chart.pts, e.clientX - rect.left, e.clientY - rect.top);
      if (!c) { tip.hidden = true; chart.ring.setAttribute('visibility', 'hidden'); return; }
      chart.ring.setAttribute('cx', c.x);
      chart.ring.setAttribute('cy', c.y);
      chart.ring.setAttribute('visibility', 'visible');
      showChartTip(box, tip, c);
    }
    chart.svg.addEventListener('pointermove', onPoint);
    chart.svg.addEventListener('pointerdown', onPoint);
    chart.svg.addEventListener('pointerleave', function (e) {
      if (e.pointerType === 'touch') return; // keep the details open after a tap
      tip.hidden = true;
      chart.ring.setAttribute('visibility', 'hidden');
    });
  }

  document.querySelectorAll('#graphPeriod [data-period]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      graphPeriod = btn.getAttribute('data-period');
      try { localStorage.setItem(GRAPH_PERIOD_KEY, graphPeriod); } catch (e) { /* ignore */ }
      renderGraph();
    });
  });

  // Redraw when the width changes (phone turned, window resized, sidebar changes).
  (function watchChartWidth() {
    var box = $('chartBox');
    if (!box) return;
    function check() {
      var width = Math.floor(box.clientWidth);
      if (width >= 200 && width !== lastChartWidth && (lastLoaded || loadFailed)) renderGraph();
    }
    if (window.ResizeObserver) new ResizeObserver(check).observe(box);
    else window.addEventListener('resize', check);
  })();

  /* ---------- Print / Export PDF ----------
     The printed report is built here as A4 portrait pages. Because the site decides where each page ends,
     the page numbers are always right, and the browser's own header and footer (page title and web address)
     are switched off with a zero page margin. The report shows no app name. */
  var PRINT_TITLE = 'Health Readings Report';
  var PAGE_MM = 296;          // height of one printed page (A4 is 297 mm)
  var PAGE_TOP_MM = 12;
  var PAGE_FOOTER_MM = 18;
  var PAGE_SAFETY_MM = 5;
  var PX_PER_MM = 96 / 25.4;
  var PRINT_COLS_PX = [80, 60, 112, 112, 98, 94, 146]; // Date, Time, BP 1, BP 2, Oximeter, Glucose, Note = 702 px (whole pixels, so every line prints)
  var savedTitle = null;
  var keyFormat = new Intl.DateTimeFormat('en-CA', { timeZone: P.TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function entryDate(r) { return P.toDate(r.measured_at || r.created_at); }

  // Malaysia date of an entry as YYYY-MM-DD, the same format a calendar input gives.
  function dateKey(d) {
    var p = {};
    keyFormat.formatToParts(d).forEach(function (part) { p[part.type] = part.value; });
    return p.year + '-' + p.month + '-' + p.day;
  }

  function keyToDate(key) { return new Date(key + 'T12:00:00Z'); }
  function isoKey(d) { return d.toISOString().slice(0, 10); }
  function keyText(key, options) {
    return keyToDate(key).toLocaleDateString('en-GB', Object.assign({ timeZone: 'UTC' }, options));
  }
  function shortDate(key) { return keyText(key, { day: '2-digit', month: 'short', year: 'numeric' }); }

  // Which day / week (Monday to Sunday) / month an entry belongs to.
  function groupOf(key, mode) {
    if (mode === 'day') {
      return { id: key, label: keyText(key, { weekday: 'long', day: '2-digit', month: 'short', year: 'numeric' }) };
    }
    if (mode === 'week') {
      var start = keyToDate(key);
      start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
      var end = new Date(start.getTime());
      end.setUTCDate(end.getUTCDate() + 6);
      var s = isoKey(start);
      var e = isoKey(end);
      var startText = s.slice(0, 4) === e.slice(0, 4) ? keyText(s, { day: '2-digit', month: 'short' }) : shortDate(s);
      return { id: s, label: 'Week of ' + startText + ' – ' + shortDate(e) };
    }
    return { id: key.slice(0, 7), label: keyText(key.slice(0, 7) + '-01', { month: 'long', year: 'numeric' }) };
  }

  // Entries inside the dates picked on the calendar (empty = all), newest first.
  function printEntries() {
    var from = $('printFrom').value;
    var to = $('printTo').value;
    return readings.filter(function (r) {
      var d = entryDate(r);
      if (!d) return false;
      var key = dateKey(d);
      return (!from || key >= from) && (!to || key <= to);
    });
  }

  function updatePrintSummary() {
    var from = $('printFrom').value;
    var to = $('printTo').value;
    var mode = $('printGroup').value;
    $('printNewPage').disabled = mode === 'none';
    if (mode === 'none') $('printNewPage').checked = false;

    if (from && to && from > to) {
      $('printError').textContent = 'The From date must not be after the To date.';
      $('printError').hidden = false;
      $('printSummary').textContent = '';
      return;
    }
    $('printError').hidden = true;
    var n = printEntries().length;
    $('printSummary').textContent = (!from && !to ? 'All readings will print: ' : 'In the chosen dates: ') + n + (n === 1 ? ' entry.' : ' entries.');
  }

  ['printFrom', 'printTo', 'printGroup'].forEach(function (id) {
    $(id).addEventListener('change', updatePrintSummary);
  });

  function valueCell(value, time) {
    var td = el('td', 'c');
    td.append(el('span', 'pv', value));
    if (time) td.append(el('span', 'pt', time));
    return td;
  }

  function printRow(r, alt) {
    var tr = el('tr', alt ? 'alt' : '');
    var d = entryDate(r);
    tr.append(
      el('td', null, d ? P.formatDate(d) : '—'),
      el('td', null, d ? P.formatTime(d) : '—'),
      valueCell(bpText(r.bp1_systolic, r.bp1_diastolic, r.bp1_bpm), r.bp1_systolic != null ? readingTime(r, 'bp1_at', true) : ''),
      valueCell(bpText(r.bp2_systolic, r.bp2_diastolic, r.bp2_bpm), r.bp2_systolic != null ? readingTime(r, 'bp2_at', false) : ''),
      valueCell(oximeterText(r), r.spo2 != null ? readingTime(r, 'oximeter_at', true) : ''),
      valueCell(glucoseText(r), r.glucose_value != null ? readingTime(r, 'glucose_at', true) : ''),
      el('td', null, r.note || '—')
    );
    return tr;
  }

  function printHead() {
    var thead = el('thead');
    var tr = el('tr');
    [
      ['Date', ''], ['Time', ''],
      ['BP Reading 1', 'sys/dia mmHg · BPM'], ['BP Reading 2', 'sys/dia mmHg · BPM'],
      ['Oximeter', 'SpO₂ % · BPM'], ['Glucose', 'mmol/L or mg/dL'], ['Note', '']
    ].forEach(function (h) {
      var th = el('th', null, h[0]);
      if (h[1]) th.append(el('small', null, h[1]));
      tr.append(th);
    });
    thead.append(tr);
    return thead;
  }

  function printTable(rows) {
    var table = el('table', 'print-table');
    var cols = document.createElement('colgroup');
    PRINT_COLS_PX.forEach(function (w) {
      var col = document.createElement('col');
      col.style.width = w + 'px';
      cols.append(col);
    });
    var tbody = el('tbody');
    rows.forEach(function (tr) { tbody.append(tr); });
    table.append(cols, printHead(), tbody);
    return table;
  }

  function printHeader(entries) {
    var head = el('div', 'pr-head');
    head.append(el('div', 'pr-title', PRINT_TITLE));
    var meta = el('div', 'pr-meta');
    var now = new Date();
    [
      ['Name', me.name],
      ['IC number', P.formatIC(me.ic)],
      ['Age / Gender', patientAgeText + ' / ' + patientGender],
      ['Printed', P.formatDate(now) + ', ' + P.formatTime(now)]
    ].forEach(function (pair) {
      var line = el('div', null, pair[0] + ': ');
      line.append(el('strong', null, pair[1]));
      meta.append(line);
    });
    head.append(meta);
    var newest = entryDate(entries[0]);
    var oldest = entryDate(entries[entries.length - 1]);
    head.append(el('div', 'pr-period', 'Period: ' + P.formatDate(oldest) + ' – ' + P.formatDate(newest) + ' · ' + entries.length + (entries.length === 1 ? ' entry' : ' entries')));
    return head;
  }

  // The graph for the printed report: the same chart, always light, for the entries being printed.
  function printGraphBlock(entries) {
    if (!Graph || !$('printGraph').checked) return null;
    var chart = Graph.buildChart(Graph.chartPoints(entries, 0), { width: PRINT_COLS_PX.reduce(function (a, b) { return a + b; }, 0), height: 300, print: true });
    if (!chart) return null;
    var wrap = el('div', 'pr-graph');
    wrap.append(el('div', 'pr-graph__title', 'Readings over time'), chart.svg, el('div', 'pr-graph__note', chart.note));
    return wrap;
  }

  // Builds the A4 pages inside #printRoot. Returns false when there is nothing to print.
  function buildPrintReport() {
    var root = $('printRoot');
    root.replaceChildren();
    document.body.classList.remove('print-ready');

    var entries = printEntries();
    if (!entries.length) return false;

    var mode = $('printGroup').value;
    var newPageEach = mode !== 'none' && $('printNewPage').checked;

    // 1. Rows and group headings, newest first
    var items = [];
    var group = null;
    entries.forEach(function (r, i) {
      if (mode !== 'none') {
        var g = groupOf(dateKey(entryDate(r)), mode);
        if (!group || group.id !== g.id) {
          group = { id: g.id, label: g.label, count: 0 };
          items.push({ type: 'group', group: group });
        }
        group.count += 1;
      }
      items.push({ type: 'row', tr: printRow(r, i % 2 === 1) });
    });
    items.forEach(function (item) {
      if (item.type !== 'group') return;
      var tr = el('tr', 'group-row');
      var td = el('td', null, item.group.label);
      td.colSpan = PRINT_COLS_PX.length;
      td.append(el('span', null, ' · ' + item.group.count + (item.group.count === 1 ? ' entry' : ' entries')));
      tr.append(td);
      item.tr = tr;
    });

    // 2. Measure every row once, in the same layout the printed page uses
    var header = printHeader(entries);
    var probe = el('div', 'print-page print-probe');
    var probeTable = printTable(items.map(function (item) { return item.tr; }));
    var probeGraph = printGraphBlock(entries);
    probe.append(header);
    if (probeGraph) probe.append(probeGraph);
    probe.append(probeTable);
    root.append(probe);
    var headerH = header.offsetHeight + (parseFloat(getComputedStyle(header).marginBottom) || 0);
    var graphH = probeGraph ? probeGraph.offsetHeight + (parseFloat(getComputedStyle(probeGraph).marginBottom) || 0) : 0;
    var theadH = probeTable.tHead.offsetHeight;
    items.forEach(function (item) { item.h = item.tr.offsetHeight; });

    // 3. Split into pages
    var capacity = (PAGE_MM - PAGE_TOP_MM - PAGE_FOOTER_MM - PAGE_SAFETY_MM) * PX_PER_MM;
    var pages = [];
    var used = 0;
    function startPage() {
      pages.push([]);
      used = theadH + (pages.length === 1 ? headerH + graphH : 0);
    }
    startPage();
    items.forEach(function (item, i) {
      var need = item.h;
      if (item.type === 'group') {
        if (newPageEach && pages[pages.length - 1].length) startPage();
        else if (items[i + 1]) need += items[i + 1].h; // keep a heading together with its first row
      }
      if (used + need > capacity && pages[pages.length - 1].length) startPage();
      pages[pages.length - 1].push(item.tr);
      used += item.h;
    });

    // 4. Build the pages with a footer on each: name, IC and page number
    root.replaceChildren();
    pages.forEach(function (rows, index) {
      var page = el('section', 'print-page');
      if (index === 0) {
        page.append(printHeader(entries));
        var graphBlock = printGraphBlock(entries);
        if (graphBlock) page.append(graphBlock);
      }
      page.append(printTable(rows));
      var footer = el('div', 'pr-footer');
      footer.append(
        el('span', null, me.name + ' · IC ' + P.formatIC(me.ic)),
        el('span', null, 'Page ' + (index + 1) + ' of ' + pages.length)
      );
      page.append(footer);
      root.append(page);
    });

    // A neutral page title also names a saved PDF file, for example "Health Readings 2026-11-25"
    if (savedTitle === null) savedTitle = document.title;
    document.title = 'Health Readings ' + dateKey(new Date());
    document.body.classList.add('print-ready');
    return true;
  }

  function cleanupPrint() {
    document.body.classList.remove('print-ready');
    $('printRoot').replaceChildren();
    if (savedTitle !== null) { document.title = savedTitle; savedTitle = null; }
  }

  window.addEventListener('beforeprint', function () { buildPrintReport(); });
  window.addEventListener('afterprint', cleanupPrint);

  $('printBtn').addEventListener('click', function () {
    updatePrintSummary();
    if (!$('printError').hidden) return;
    if (!readings.length) {
      P.showAlert(alertBox, 'info', 'There are no readings to print yet.');
      return;
    }
    if (!buildPrintReport()) {
      P.showAlert(alertBox, 'info', 'There are no readings in the chosen dates.');
      return;
    }
    P.clearAlert(alertBox);
    window.print();
  });

  /* ---------- Log out ---------- */
  $('logoutBtn').addEventListener('click', async function () {
    try { await P.api.logout(); } catch (err) { /* leave anyway */ }
    location.href = 'index.html';
  });

  /* ---------- Start ---------- */
  async function init() {
    try {
      me = await P.api.me();
    } catch (err) {
      if (err.status === 401) { location.replace('account.html'); return; }
      handleError(err);
      return;
    }
    if (me.role !== 'user') { location.replace('index.html'); return; }

    renderPatient();
    draft = readDraft();
    showDraftBanner();
    updateFormState();
    showView(location.hash.slice(1));
    setInterval(tickTimer, 1000);
    await loadReadings();
  }

  init();
})();
