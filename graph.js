/* PANTaU — line chart of the readings (inline SVG, no library).
   Used by the Dashboard graph and by the printed report. */
(function () {
  'use strict';

  var P = window.PANTaU;
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var HOUR = 3600000;
  var DAY = 24 * HOUR;
  var MALAYSIA_OFFSET = 8 * HOUR;
  var MMOL_DIVISOR = 18; // mg/dL ÷ 18 = mmol/L

  // One line per device: blood pressure (as mean pressure), oximeter SpO₂ and glucose. All points are circles; the colour tells them apart (the glucose line is also dotted).
  var SERIES = [
    { id: 'map', name: 'Mean pressure', unit: 'mmHg', axis: 'L', color: '--ch-map', shape: 'circle', hollow: false, dash: '', prefer: ['up', 'down', 'right', 'left'] },
    { id: 'spo2', name: 'SpO₂', unit: '%', axis: 'L', color: '--ch-spo2', shape: 'circle', hollow: false, dash: '', prefer: ['up', 'down', 'right', 'left'] },
    { id: 'glu', name: 'Glucose', unit: 'mmol/L', axis: 'R', color: '--ch-glu', shape: 'circle', hollow: false, dash: '2 4', prefer: ['up', 'down', 'right', 'left'] }
  ];

  var dayKeyFormat = new Intl.DateTimeFormat('en-CA', { timeZone: P.TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
  var shortDayFormat = new Intl.DateTimeFormat('en-GB', { timeZone: P.TIMEZONE, day: '2-digit', month: 'short' });

  function dayKey(d) {
    var p = {};
    dayKeyFormat.formatToParts(d).forEach(function (part) { p[part.type] = part.value; });
    return p.year + '-' + p.month + '-' + p.day;
  }

  function svgEl(tag, attrs, text) {
    var node = document.createElementNS(SVG_NS, tag);
    Object.keys(attrs || {}).forEach(function (key) { node.setAttribute(key, attrs[key]); });
    if (text != null) node.textContent = text;
    return node;
  }

  function r1(n) { return Math.round(n * 10) / 10; }

  /* ---------- Data ---------- */
  // Builds the points of each line from the readings. `since` (ms) drops older points; 0 keeps all.
  // Every point has its own time (the time of that single reading), a value to plot, and the text for its tooltip.
  function chartPoints(list, since) {
    var out = { map: [], spo2: [], glu: [] };

    function stamp(r, field) {
      var d = P.toDate(r[field] || r.measured_at || r.created_at);
      return d ? d.getTime() : null;
    }
    function when(t) {
      var d = new Date(t);
      return P.formatDate(d) + ', ' + P.formatTime(d);
    }
    function add(id, t, v, lines, converted) {
      if (t == null || t < since) return;
      out[id].push({ t: t, v: v, tip: lines, converted: !!converted });
    }

    list.forEach(function (r) {
      ['1', '2'].forEach(function (n) {
        var sys = r['bp' + n + '_systolic'];
        if (sys == null) return;
        var dia = r['bp' + n + '_diastolic'];
        var t = stamp(r, 'bp' + n + '_at');
        if (t == null) return;
        // Mean arterial pressure: diastolic + (systolic - diastolic) / 3. Each reading gets its own point.
        var mean = dia + (sys - dia) / 3;
        var tip = ['Mean pressure ' + Math.round(mean) + ' mmHg', 'Reading ' + n + ': ' + sys + '/' + dia + ' mmHg · BPM ' + r['bp' + n + '_bpm'], when(t)];
        if (r.note) tip.push(r.note);
        add('map', t, mean, tip);
      });

      if (r.spo2 != null) {
        var to = stamp(r, 'oximeter_at');
        if (to != null) {
          var oxi = ['SpO₂ ' + r.spo2 + ' %', 'Oximeter BPM ' + r.oximeter_bpm, when(to)];
          if (r.note) oxi.push(r.note);
          add('spo2', to, r.spo2, oxi);
        }
      }

      if (r.glucose_value != null) {
        var tg = stamp(r, 'glucose_at');
        if (tg != null) {
          var mg = r.glucose_unit === 'mg/dL';
          var raw = Number(r.glucose_value);
          var mmol = mg ? raw / MMOL_DIVISOR : raw;
          var title = 'Glucose ' + (mg ? Math.round(raw) + ' mg/dL (≈ ' + mmol.toFixed(1) + ' mmol/L)' : raw.toFixed(1) + ' mmol/L');
          var glu = [title, when(tg)];
          if (r.note) glu.push(r.note);
          add('glu', tg, mmol, glu, mg);
        }
      }
    });

    Object.keys(out).forEach(function (id) {
      out[id].sort(function (a, b) { return a.t - b.t; });
    });
    return out;
  }

  /* ---------- Scales ---------- */
  function niceTicks(lo, hi, count) {
    if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
    var raw = (hi - lo) / count;
    var mag = Math.pow(10, Math.floor(Math.log10(raw)));
    var norm = raw / mag;
    var step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
    var start = Math.floor(lo / step) * step;
    var end = Math.ceil(hi / step) * step;
    var ticks = [];
    for (var v = start; v <= end + step / 2; v += step) ticks.push(Number(v.toFixed(6)));
    return { min: start, max: end, ticks: ticks, step: step };
  }

  function valueAxis(values, count, minPad, floor, ceiling) {
    var lo = Math.min.apply(null, values);
    var hi = Math.max.apply(null, values);
    var pad = Math.max((hi - lo) * 0.1, minPad);
    lo -= pad;
    hi += pad;
    if (floor != null) lo = Math.max(lo, floor);
    if (ceiling != null) hi = Math.min(hi, ceiling);
    return niceTicks(lo, hi, count);
  }

  // Time ticks on Malaysia-time boundaries, as few as needed to stay readable.
  function timeTicks(tmin, tmax, plotW) {
    var steps = [HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY, 14 * DAY, 30 * DAY, 60 * DAY, 90 * DAY, 180 * DAY, 365 * DAY];
    var maxCount = Math.max(2, Math.floor(plotW / 80));
    var step = steps[steps.length - 1];
    for (var i = 0; i < steps.length; i++) {
      if ((tmax - tmin) / steps[i] <= maxCount) { step = steps[i]; break; }
    }
    var ticks = [];
    for (var t = Math.ceil((tmin + MALAYSIA_OFFSET) / step) * step - MALAYSIA_OFFSET; t <= tmax; t += step) ticks.push(t);
    return { ticks: ticks, step: step };
  }

  /* ---------- Drawing ---------- */
  function styleOf(s) { return 'var(' + s.color + ')'; }

  function marker(s, x, y) {
    var r = 4.5;
    var node;
    if (s.shape === 'circle') {
      node = svgEl('circle', { cx: r1(x), cy: r1(y), r: r });
    } else if (s.shape === 'square') {
      node = svgEl('rect', { x: r1(x - r), y: r1(y - r), width: 2 * r, height: 2 * r });
    } else if (s.shape === 'triangle') {
      var k = r + 1.2;
      node = svgEl('polygon', { points: r1(x) + ',' + r1(y - k) + ' ' + r1(x + k) + ',' + r1(y + r) + ' ' + r1(x - k) + ',' + r1(y + r) });
    } else {
      var d = r + 1.8;
      node = svgEl('polygon', { points: r1(x) + ',' + r1(y - d) + ' ' + r1(x + d) + ',' + r1(y) + ' ' + r1(x) + ',' + r1(y + d) + ' ' + r1(x - d) + ',' + r1(y) });
    }
    if (s.hollow) {
      node.style.fill = 'var(--ch-bg)';
      node.style.stroke = styleOf(s);
      node.style.strokeWidth = '2';
    } else {
      node.style.fill = styleOf(s);
      node.style.stroke = 'var(--ch-bg)';
      node.style.strokeWidth = '1.5';
    }
    return node;
  }

  function labelText(s, v) {
    return s.id === 'glu' ? v.toFixed(1) : String(Math.round(v));
  }

  // data: result of chartPoints. o: { width, height, print }.
  // Returns { svg, pts, ring, note } or null when there is nothing to draw.
  function buildChart(data, o) {
    var W = o.width;
    var H = o.height;
    var present = SERIES.filter(function (s) { return data[s.id].length > 0; });
    if (!present.length) return null;
    var leftSeries = present.filter(function (s) { return s.axis === 'L'; });
    var hasL = leftSeries.length > 0;
    var hasR = present.some(function (s) { return s.axis === 'R'; });

    // Legend (wraps onto more rows on a narrow screen)
    var items = present.map(function (s) {
      var text = s.name + ' (' + s.unit + ')';
      return { s: s, text: text, w: 34 + text.length * 6.8 + 16 };
    });
    var row = 0;
    var cx = 4;
    items.forEach(function (it) {
      if (cx + it.w > W - 4 && cx > 4) { row += 1; cx = 4; }
      it.x = cx;
      it.row = row;
      cx += it.w;
    });
    var legendH = (row + 1) * 22 + 4;

    var top = legendH + 26;
    var bottom = H - 44;
    var left = hasL ? 46 : 14;
    var right = W - (hasR ? 50 : 14);
    var plotW = right - left;
    var plotH = bottom - top;
    if (plotW < 120 || plotH < 80) return null;

    // Time axis
    var times = [];
    present.forEach(function (s) { data[s.id].forEach(function (p) { times.push(p.t); }); });
    var tmin = Math.min.apply(null, times);
    var tmax = Math.max.apply(null, times);
    var span = Math.max(tmax - tmin, 6 * HOUR);
    var mid = (tmin + tmax) / 2;
    tmin = mid - span / 2 - span * 0.04;
    tmax = mid + span / 2 + span * 0.04;
    function xAt(t) { return left + (t - tmin) / (tmax - tmin) * plotW; }

    // Value axes: left for mmHg and %, right for glucose
    var tickCount = Math.max(3, Math.floor(plotH / 50));
    var L = null;
    var R = null;
    if (hasL) {
      var lv = [];
      leftSeries.forEach(function (s) { data[s.id].forEach(function (p) { lv.push(p.v); }); });
      var onlySpo2 = leftSeries.length === 1 && leftSeries[0].id === 'spo2';
      L = valueAxis(lv, tickCount, 3, null, onlySpo2 ? 100 : null);
    }
    if (hasR) {
      R = valueAxis(data.glu.map(function (p) { return p.v; }), tickCount, 1, 0, null);
    }
    function yAt(axis, v) { return bottom - (v - axis.min) / (axis.max - axis.min) * plotH; }

    var leftUnits = [];
    if (present.some(function (s) { return s.id === 'map'; })) leftUnits.push('mmHg');
    if (present.some(function (s) { return s.id === 'spo2'; })) leftUnits.push('%');

    var counts = present.map(function (s) { return s.name + ' ' + data[s.id].length; }).join(', ');
    var svg = svgEl('svg', { 'class': 'chart', width: W, height: H, viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Line chart of readings over time. Points: ' + counts + '.' });

    // Legend
    items.forEach(function (it) {
      var y = 16 + it.row * 22;
      var line = svgEl('line', { x1: it.x, x2: it.x + 26, y1: y - 4, y2: y - 4, 'class': 'ch-line' });
      line.style.stroke = styleOf(it.s);
      if (it.s.dash) line.setAttribute('stroke-dasharray', it.s.dash);
      svg.append(line, marker(it.s, it.x + 13, y - 4), svgEl('text', { x: it.x + 32, y: y, 'class': 'ch-legend' }, it.text));
    });

    // Grid and value axes
    var grid = hasL ? L : R;
    grid.ticks.forEach(function (v) {
      var y = r1(yAt(grid, v));
      svg.append(svgEl('line', { x1: left, x2: right, y1: y, y2: y, 'class': 'ch-grid' }));
    });
    function tickLabel(axis, v) { return axis.step >= 1 ? String(v) : v.toFixed(1); }
    if (hasL) {
      L.ticks.forEach(function (v) {
        svg.append(svgEl('text', { x: left - 7, y: r1(yAt(L, v)) + 4, 'class': 'ch-tick ch-end' }, tickLabel(L, v)));
      });
      svg.append(svgEl('text', { x: 4, y: top - 12, 'class': 'ch-axis-title' }, leftUnits.join(' · ')));
    }
    if (hasR) {
      R.ticks.forEach(function (v) {
        svg.append(svgEl('text', { x: right + 7, y: r1(yAt(R, v)) + 4, 'class': 'ch-tick' }, tickLabel(R, v)));
      });
      svg.append(svgEl('text', { x: W - 4, y: top - 12, 'class': 'ch-axis-title ch-end' }, 'mmol/L'));
    }

    // Time axis
    svg.append(svgEl('line', { x1: left, x2: right, y1: bottom, y2: bottom, 'class': 'ch-axis' }));
    var tk = timeTicks(tmin, tmax, plotW);
    var prevDay = null;
    tk.ticks.forEach(function (t) {
      var x = r1(xAt(t));
      var d = new Date(t);
      var day = dayKey(d);
      var l1;
      var l2 = '';
      if (tk.step < DAY) {
        l1 = P.formatTime(d);
        if (day !== prevDay) l2 = shortDayFormat.format(d);
      } else {
        l1 = shortDayFormat.format(d);
        if (prevDay === null || day.slice(0, 4) !== prevDay.slice(0, 4)) l2 = day.slice(0, 4);
      }
      prevDay = day;
      svg.append(svgEl('line', { x1: x, x2: x, y1: bottom, y2: bottom + 4, 'class': 'ch-axis' }));
      svg.append(svgEl('text', { x: x, y: bottom + 18, 'class': 'ch-tick ch-mid' }, l1));
      if (l2) svg.append(svgEl('text', { x: x, y: bottom + 32, 'class': 'ch-tick ch-mid' }, l2));
    });

    // Lines first, then markers on top
    var pts = [];
    present.forEach(function (s) {
      var axis = s.axis === 'L' ? L : R;
      var coords = data[s.id].map(function (p) { return { x: xAt(p.t), y: yAt(axis, p.v), p: p, s: s }; });
      if (coords.length > 1) {
        var path = svgEl('polyline', { points: coords.map(function (c) { return r1(c.x) + ',' + r1(c.y); }).join(' '), fill: 'none', 'class': 'ch-line' });
        path.style.stroke = styleOf(s);
        if (s.dash) path.setAttribute('stroke-dasharray', s.dash);
        svg.append(path);
      }
      coords.forEach(function (c) { pts.push(c); });
    });
    pts.forEach(function (c) { svg.append(marker(c.s, c.x, c.y)); });

    // Value labels: newest first, skipping any label that would overlap another label or a marker
    var placed = pts.map(function (c) { return { x0: c.x - 7, x1: c.x + 7, y0: c.y - 7, y1: c.y + 7 }; });
    function collides(b) {
      return placed.some(function (q) { return b.x0 < q.x1 && b.x1 > q.x0 && b.y0 < q.y1 && b.y1 > q.y0; });
    }
    pts.slice().sort(function (a, b) { return b.p.t - a.p.t; }).forEach(function (c) {
      var text = labelText(c.s, c.p.v);
      var w = text.length * 6.6 + 2;
      var h = 12;
      for (var i = 0; i < c.s.prefer.length; i++) {
        var dir = c.s.prefer[i];
        var b;
        var anchor = 'ch-mid';
        var tx = c.x;
        if (dir === 'up') b = { x0: c.x - w / 2, x1: c.x + w / 2, y0: c.y - 9 - h, y1: c.y - 9 };
        else if (dir === 'down') b = { x0: c.x - w / 2, x1: c.x + w / 2, y0: c.y + 9, y1: c.y + 9 + h };
        else if (dir === 'right') { b = { x0: c.x + 9, x1: c.x + 9 + w, y0: c.y - h / 2, y1: c.y + h / 2 }; anchor = ''; tx = b.x0; }
        else { b = { x0: c.x - 9 - w, x1: c.x - 9, y0: c.y - h / 2, y1: c.y + h / 2 }; anchor = 'ch-end'; tx = b.x1; }
        if (b.x0 < 0 || b.x1 > W || b.y0 < top - 14 || b.y1 > bottom + 2 || collides(b)) continue;
        svg.append(svgEl('text', { x: r1(tx), y: r1(b.y1 - 2.5), 'class': 'ch-label ' + anchor }, text));
        placed.push(b);
        break;
      }
    });

    var ring = svgEl('circle', { r: 9, 'class': 'ch-ring', visibility: 'hidden' });
    svg.append(ring);

    var converted = data.glu.some(function (p) { return p.converted; });
    var note = 'Times are Malaysia time (UTC+8).' +
      (data.map.length ? ' Blood pressure is drawn as mean pressure = diastolic + (systolic − diastolic) ÷ 3.' : '') +
      ' Pulse (BPM) is shown in the table.' +
      (converted ? ' Glucose in mg/dL is converted to mmol/L (÷18) for the chart.' : '');
    return { svg: svg, pts: pts, ring: ring, note: note };
  }

  window.PANTaUGraph = { chartPoints: chartPoints, buildChart: buildChart };
})();
