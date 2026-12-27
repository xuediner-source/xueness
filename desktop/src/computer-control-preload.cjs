const { ipcRenderer } = require('electron');

// For the capsule and for the light round the screen. Neither page has a script of its own: the few words are written from here, always as text.
window.addEventListener('DOMContentLoaded', () => {
  const part = id => document.getElementById(id), capsule = part('capsule');
  let state = null, width = 0;
  const fill = (template, ...values) => String(template).replace(/\{(\d)\}/g, (_all, index) => String(values[Number(index)] ?? ''));
  const elapsed = () => {
    const seconds = Math.max(0, Math.round((Date.now() - state.startedAt) / 1000)), minutes = Math.floor(seconds / 60);
    return minutes ? fill(state.labels.minutes, minutes, seconds % 60) : fill(state.labels.seconds, seconds);
  };
  const draw = () => {
    if (!state) return;
    const { labels } = state;
    document.body.dataset.state = state.stopping ? 'stopping' : state.waiting ? 'waiting' : state.phase;
    document.body.toggleAttribute('data-leaving', state.leaving === true);
    if (!capsule) return;
    const question = state.stopping ? null : state.question, name = question && /"([^"]+)"/.exec(question.what)?.[1];
    part('what').textContent = state.stopping ? labels.stopping : question ? labels.asks[question.why] ?? labels.asks.other : state.waiting ? labels.waiting : state.phase === 'act' ? labels.acting : labels.looking;
    part('more').textContent = question ? (name ? fill(labels.named, name.length > 24 ? name.slice(0, 23) + '…' : name) : '') : elapsed();
    for (const [id, text] of [['yes', labels.allow], ['no', labels.refuse]]) { part(id).textContent = text; part(id).hidden = !question; }
    part('open').title = [state.title, labels.open].filter(Boolean).join('\n');
    part('stop').textContent = labels.stop;
    part('stop').title = state.shortcut ? fill(labels.shortcut, state.shortcut) : '';
    part('stop').disabled = state.stopping;
    // The window is as wide as its words, so that it covers no more than it has to.
    const next = Math.ceil(capsule.offsetWidth);
    if (next !== width) { width = next; ipcRenderer.send('xueness:computer-control-width', next); }
  };
  ipcRenderer.on('xueness:computer-control', (_event, next) => { state = next; draw(); });
  if (capsule) {
    part('stop').addEventListener('click', () => ipcRenderer.send('xueness:computer-control-stop'));
    part('open').addEventListener('click', () => ipcRenderer.send('xueness:computer-control-open'));
    for (const id of ['yes', 'no']) part(id).addEventListener('click', () => { if (state?.question) ipcRenderer.send('xueness:computer-control-answer', state.question.id, id === 'yes'); });
    setInterval(draw, 1000);
  }
  ipcRenderer.send('xueness:computer-control-ready');
});
