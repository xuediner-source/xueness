const { ipcRenderer } = require('electron');

/** How long the mark stays where something was pressed. */
const MARK_MS = 1100;
// For the capsule and for the light round the screen. Neither page has a script of its own: the few words are written from here, always as text.
window.addEventListener('DOMContentLoaded', () => {
  const part = id => document.getElementById(id), capsule = part('capsule');
  let state = null, width = 0, marked = 0, fading = null;
  /** The electron flies from where it was to where the next step goes. */
  const point = () => {
    const mark = part('mark'), at = state.mark;
    if (!mark || !at || at.id === marked || state.leaving) return;
    marked = at.id; mark.style.transform = `translate(${at.x}px, ${at.y}px)`; mark.dataset.on = at.id % 2 ? 'a' : 'b';
    clearTimeout(fading); fading = setTimeout(() => { delete mark.dataset.on; }, MARK_MS);
  };
  /** "按「查找」": what is done now, with the name of what it is done to. */
  const doing = () => {
    const { step, labels } = state, words = step && labels.steps?.[step.verb];
    if (!words) return null;
    const name = step.name.length > 24 ? step.name.slice(0, 23) + '…' : step.name;
    return name ? fill(words[0], name) : words[1];
  };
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
    point();
    if (!capsule) return;
    const question = state.stopping ? null : state.question, name = question && /"([^"]+)"/.exec(question.what)?.[1];
    part('what').textContent = state.stopping ? labels.stopping : question ? labels.asks[question.why] ?? labels.asks.other : state.waiting ? labels.waiting : doing() ?? (state.phase === 'act' ? labels.acting : labels.looking);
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
