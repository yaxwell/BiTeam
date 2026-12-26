'use strict';
/*
 * Theme boot. Runs before the stylesheet paints so switching between the
 * orange-black and the pale-white theme never flashes the wrong surface.
 *
 * The authoritative copy lives in the app state; this mirrors it into
 * localStorage purely so the first frame is correct.
 */
(function () {
  try {
    var stored = localStorage.getItem('biteam.theme');
    var theme = stored === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', theme);
  } catch (e) {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
})();
