/* Sign-in card: typing code panel (desktop only) and show / hide password buttons. */
(function () {
  'use strict';
  var EYE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  var EYE_OFF = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.9 4.2A10 10 0 0 1 12 4c6.5 0 10 8 10 8a17 17 0 0 1-2.4 3.4M6.6 6.6A16.6 16.6 0 0 0 2 12s3.5 8 10 8a9.7 9.7 0 0 0 5.4-1.6"/><path d="m2 2 20 20"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
  var CODE = {
    book: '<span class="c">// reserve an instrument</span>\n<span class="k">const</span> slot = <span class="k">await</span> hari.<span class="f">book</span>({\n  instrument: <span class="s">"HPLC"</span>,\n  day: <span class="s">"Tuesday"</span>,\n  time: <span class="s">"10:00"</span>,\n});\n\n<span class="c">// </span><span class="s">&#10003;</span><span class="c"> confirmed, see you at the bench</span>',
    invoice: '<span class="c">// raise an invoice</span>\n<span class="k">const</span> inv = <span class="k">await</span> hari.<span class="f">invoice</span>({\n  item: <span class="s">"NMR tubes"</span>,\n  vendor: <span class="s">"Sigma-Aldrich"</span>,\n  status: <span class="s">"pending"</span>,\n});\n\n<span class="c">// </span><span class="s">&#10003;</span><span class="c"> sent for approval</span>',
    rota: '<span class="c">// draw this week\'s rota</span>\n<span class="k">const</span> turn = <span class="k">await</span> rota.<span class="f">draw</span>({\n  lab: <span class="s">"E222"</span>,\n  place: <span class="s">"Fume hood"</span>,\n  repeat: <span class="k">false</span>,\n});\n\n<span class="c">// </span><span class="s">&#10003;</span><span class="c"> fair turns, a tidy lab</span>'
  };

  function typeCode(box) {
    var pre = box.querySelector('pre'), html = CODE[box.getAttribute('data-code')];
    if (!pre || !html) return;
    var cur = '<span class="cur"></span>';
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) { pre.innerHTML = html + cur; return; }
    var i = 0;
    function step() {
      if (!box.offsetParent) { setTimeout(step, 1000); return; }          // hidden (phone): do nothing
      if (i >= html.length) { setTimeout(function () { i = 0; step(); }, 4200); return; }
      if (html.charAt(i) === '<') { i = html.indexOf('>', i) + 1; }          // tags and entities appear at once
      else if (html.charAt(i) === '&') { i = html.indexOf(';', i) + 1; }
      else { i++; }
      pre.innerHTML = html.slice(0, i) + cur;
      var ch = html.charAt(i - 1);
      setTimeout(step, ch === '\n' ? 260 : 34 + Math.random() * 40);
    }
    step();
  }

  function eyes() {
    document.querySelectorAll('.bk-login .bk-fi input[type="password"]').forEach(function (inp) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'lg-eye'; b.setAttribute('aria-label', 'Show password'); b.innerHTML = EYE;
      b.addEventListener('click', function () {
        var show = inp.type === 'password';
        inp.type = show ? 'text' : 'password';
        b.innerHTML = show ? EYE_OFF : EYE; b.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      });
      inp.parentNode.appendChild(b);
    });
  }

  function start() { eyes(); document.querySelectorAll('.lg-code[data-code]').forEach(typeCode); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
