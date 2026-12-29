/* mQuickCalc global search modal (Ctrl/Cmd+K)
 * Ported from jsonversal versal-search-modal.js — adapted for mQC token system.
 * Data: build-time generated /js/mqc-search-data.js (window.__MQC_TOOLS__),
 *       lazily injected on first open (zero per-page preload cost). */
(function () {
  const modal = document.getElementById('search-modal');
  if (!modal) return;
  const input = document.getElementById('search-input');
  const list = document.getElementById('search-results');
  const empty = document.getElementById('search-empty');

  let TOOLS = Array.isArray(window.__MQC_TOOLS__) ? window.__MQC_TOOLS__ : [];
  let dataState = Array.isArray(window.__MQC_TOOLS__) ? 'ready' : 'idle';
  let dataPromise = null;

  function setPlaceholder() {
    if (!TOOLS.length) return;
    input.setAttribute('placeholder', 'Search ' + TOOLS.length + ' calculators... (try: bmi, loan, stopwatch)');
  }

  function ensureData() {
    if (dataState === 'ready' || dataState === 'failed') return Promise.resolve();
    if (dataPromise) return dataPromise;
    const url = modal.getAttribute('data-src');
    if (!url) { dataState = 'failed'; return Promise.resolve(); }
    dataState = 'loading';
    dataPromise = new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = url;
      s.async = true;
      s.onload = () => {
        if (Array.isArray(window.__MQC_TOOLS__)) { TOOLS = window.__MQC_TOOLS__; dataState = 'ready'; setPlaceholder(); }
        else dataState = 'failed';
        resolve();
      };
      s.onerror = () => { dataState = 'failed'; resolve(); };
      document.head.appendChild(s);
    });
    return dataPromise;
  }
  setPlaceholder();

  function search(q) {
    const query = (q || '').toLowerCase().trim();
    if (!query) return [];
    const words = query.split(/\s+/);
    const results = [];
    for (const t of TOOLS) {
      const titleL = t.title.toLowerCase();
      const descL = t.description.toLowerCase();
      const kwL = (t.keywords || []).join(' ').toLowerCase();
      let score = 0, allMatch = true;
      for (const w of words) {
        const inTitle = titleL.includes(w);
        const inDesc = descL.includes(w);
        const inKw = kwL.includes(w);
        if (!inTitle && !inDesc && !inKw) { allMatch = false; break; }
        if (inTitle) score += 10;
        if (inDesc) score += 3;
        if (inKw) score += 5;
        if (titleL.indexOf(w) === 0) score += 5;
      }
      if (allMatch) results.push({ title: t.title, description: t.description, href: t.href, _score: score });
    }
    results.sort((a, b) => b._score - a._score || a.title.localeCompare(b.title));
    return results.slice(0, 30);
  }

  let activeIdx = -1;
  let currentResults = [];

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
  }

  function render(q) {
    currentResults = search(q);
    activeIdx = currentResults.length > 0 ? 0 : -1;
    if (currentResults.length === 0) {
      list.innerHTML = '';
      empty.hidden = !q;
      return;
    }
    empty.hidden = true;
    list.innerHTML = currentResults.map((r, i) => `
      <li><a href="${r.href}" class="${i === 0 ? 'active' : ''}">
        <span class="result-title">${escapeHtml(r.title)}</span>
        <span class="result-desc">${escapeHtml(r.description)}</span>
      </a></li>`).join('');
  }

  function setActive(i) {
    if (i < 0) i = currentResults.length - 1;
    if (i >= currentResults.length) i = 0;
    activeIdx = i;
    const links = list.querySelectorAll('a');
    links.forEach((a, idx) => a.classList.toggle('active', idx === i));
    const active = links[i];
    if (active) active.scrollIntoView({ block: 'nearest' });
  }

  function open() {
    const params = new URLSearchParams(location.search);
    const q = params.get('q') || '';
    input.value = q;
    modal.showModal();
    render(q);
    ensureData().then(() => render(input.value));
    setTimeout(() => { input.focus(); input.select(); }, 30);
    document.documentElement.style.overflow = 'hidden';
  }

  function close() {
    modal.close();
    document.documentElement.style.overflow = '';
  }

  input.addEventListener('input', () => render(input.value));

  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(activeIdx + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(activeIdx - 1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const r = currentResults[activeIdx];
      if (r) location.href = r.href;
    } else if (e.key === 'Escape') { e.preventDefault(); close(); }
  });

  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });
  modal.addEventListener('cancel', (e) => { e.preventDefault(); close(); });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (modal.open) close(); else open();
    }
  });

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('#open-search');
    if (btn) { e.preventDefault(); open(); }
  });

  const params2 = new URLSearchParams(location.search);
  if (params2.get('search') === '1') open();
})();
