/* PANTaU — home page device slideshow: one photo in the middle, the neighbours smaller at each side. */
(function () {
  'use strict';

  var root = document.getElementById('coverflow');
  if (!root) return;

  var slides = Array.prototype.slice.call(root.querySelectorAll('.cf-slide'));
  var n = slides.length;
  if (!n) return;

  var dotsBox = document.getElementById('cfDots');
  var caption = document.getElementById('cfCaption');
  var pauseBtn = document.getElementById('cfPause');
  var INTERVAL = 3500;
  var SWIPE_PX = 40;

  var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var active = 0;
  var timer = null;
  var userPaused = reduceMotion; // people who asked for less motion start paused
  var hovering = false;
  var swiped = false;

  var dots = slides.map(function (slide, i) {
    var dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'cf-dot';
    dot.setAttribute('aria-label', 'Show ' + slide.getAttribute('data-label') + ' (' + (i + 1) + ' of ' + n + ')');
    dot.addEventListener('click', function () { go(i, true); });
    dotsBox.append(dot);
    return dot;
  });

  function position(i) {
    var d = (((i - active) % n) + n) % n;
    if (d > n / 2) d -= n;
    if (d === 0) return 'center';
    if (d === 1) return 'right';
    if (d === -1) return 'left';
    return d > 0 ? 'hidden-right' : 'hidden-left';
  }

  function render() {
    slides.forEach(function (slide, i) {
      var pos = position(i);
      slide.setAttribute('data-pos', pos);
      slide.setAttribute('aria-hidden', pos === 'center' ? 'false' : 'true');
    });
    dots.forEach(function (dot, i) {
      if (i === active) dot.setAttribute('aria-current', 'true'); else dot.removeAttribute('aria-current');
    });
    caption.textContent = slides[active].getAttribute('data-label');
  }

  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  function start() {
    stop();
    if (userPaused || hovering || document.hidden) return;
    timer = setInterval(function () { go(active + 1, false); }, INTERVAL);
  }

  function go(i, byPerson) {
    active = ((i % n) + n) % n;
    render();
    if (byPerson) start(); // restart the wait after a manual change
  }

  function updatePauseButton() {
    pauseBtn.setAttribute('aria-label', userPaused ? 'Play slideshow' : 'Pause slideshow');
    pauseBtn.querySelector('.cf-ic-pause').hidden = userPaused;
    pauseBtn.querySelector('.cf-ic-play').hidden = !userPaused;
  }

  document.getElementById('cfPrev').addEventListener('click', function () { go(active - 1, true); });
  document.getElementById('cfNext').addEventListener('click', function () { go(active + 1, true); });
  pauseBtn.addEventListener('click', function () {
    userPaused = !userPaused;
    updatePauseButton();
    start();
  });

  // A photo at the side comes to the middle when it is clicked or tapped.
  slides.forEach(function (slide, i) {
    slide.addEventListener('click', function () {
      if (swiped || slide.getAttribute('data-pos') === 'center') return;
      go(i, true);
    });
  });

  // Stop while the pointer is over the slideshow or focus is inside it, and while the tab is hidden.
  root.addEventListener('mouseenter', function () { hovering = true; stop(); });
  root.addEventListener('mouseleave', function () { hovering = false; start(); });
  root.addEventListener('focusin', function () { hovering = true; stop(); });
  root.addEventListener('focusout', function () { hovering = false; start(); });
  document.addEventListener('visibilitychange', start);

  root.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowLeft') { go(active - 1, true); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { go(active + 1, true); e.preventDefault(); }
  });

  // Swipe on a phone
  var startX = null;
  root.addEventListener('pointerdown', function (e) { startX = e.clientX; swiped = false; });
  root.addEventListener('pointerup', function (e) {
    if (startX === null) return;
    var dx = e.clientX - startX;
    startX = null;
    if (Math.abs(dx) < SWIPE_PX) return;
    swiped = true;
    go(dx < 0 ? active + 1 : active - 1, true);
  });
  root.addEventListener('pointercancel', function () { startX = null; });

  updatePauseButton();
  render();
  start();
})();
