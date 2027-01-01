// What the model gets to read of a page, made from Playwright's AI snapshot. Both browsers use it: the Playwright worker
// (bridge-page.mjs) and the desktop's in-app browser (src/iab-worker.ts).

export const SNAPSHOT_MAX_NODES = 200;
export const SNAPSHOT_MAX_DEPTH = 24;
export const SNAPSHOT_MAX_NAME = 120;
export const SNAPSHOT_MAX_VALUE = 200;
export const SNAPSHOT_SCAN = 5000;
/** A long page is gone through further, because only what is in view of it is listed. */
const VIEW_SCAN = 60_000;
export const SNAPSHOT_REF = /^(?:f\d+)?e\d+$/;
const SNAPSHOT_ROLE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
export const FIND_MAX_MATCHES = 20;

export const INTERACTIVE = new Set(['button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'listbox', 'option',
  'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'switch', 'slider', 'spinbutton', 'treeitem']);
const CONTEXT = new Set(['heading', 'dialog', 'alertdialog', 'alert']);
export const VALUE_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'slider']);
const PLAIN = new Set(['generic', 'none', 'presentation']);
/** What opens over a page and is meant to be dealt with first. */
const LAYERS = new Set(['dialog', 'alertdialog', 'listbox', 'menu']);

export function clip(value, limit) {
  if (typeof value !== 'string' || !value) return '';
  const text = (value.length > 2000 ? value.slice(0, 2000) : value).replace(/\s+/g, ' ').trim();
  return text.length > limit ? text.slice(0, limit) : text;
}

const isNode = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const refOf = (node) => (typeof node.ref === 'string' && SNAPSHOT_REF.test(node.ref) ? node.ref : '');

function childrenOf(node, role) {
  if (Array.isArray(node.children)) return node.children;
  return role && role !== 'text' && !VALUE_ROLES.has(role) && typeof node.text === 'string' && node.text.trim() ? [node.text] : [];
}

/** All words inside a node, for a plain box that acts as a button and has no name of its own. */
function wordsOf(node) {
  const words = [], stack = [node];
  for (let walked = 0; stack.length && walked < 60 && words.length < 12; walked += 1) {
    const next = stack.pop();
    if (typeof next === 'string') { if (next.trim()) words.push(next.trim()); continue; }
    if (!isNode(next)) continue;
    if (next !== node && typeof next.name === 'string' && next.name) { words.push(next.name); continue; }
    const kids = childrenOf(next, next.role);
    for (let index = kids.length - 1; index >= 0; index -= 1) stack.push(kids[index]);
  }
  return words.join(' ');
}
const hasControls = (node) => {
  const stack = [...(Array.isArray(node.children) ? node.children : [])];
  for (let walked = 0; stack.length && walked < 200; walked += 1) {
    const next = stack.pop();
    if (!isNode(next)) continue;
    if (INTERACTIVE.has(next.role) || next.cursor === 'pointer') return true;
    if (Array.isArray(next.children)) stack.push(...next.children);
  }
  return false;
};

function walkFind(input, ref) {
  const stack = Array.isArray(input) ? [...input] : [];
  let walked = 0;
  while (stack.length && walked++ < VIEW_SCAN) {
    const node = stack.pop();
    if (!isNode(node)) continue;
    if (node.ref === ref) return node;
    if (Array.isArray(node.children)) stack.push(...node.children);
  }
  return null;
}

/** How much a node has to say: everything but plain boxes. */
const contentOf = (node) => {
  if (typeof node === 'string') return node.trim() ? 1 : 0;
  if (!isNode(node)) return 0;
  return (PLAIN.has(node.role) && !node.name ? 0 : 1) + (Array.isArray(node.children) ? node.children.reduce((sum, child) => sum + contentOf(child), 0) : 0);
};

/**
 * What is open over the page comes first. `over` names what the browser saw lying on top of the page, by its refs; `whole`
 * means it covers all of it. What cannot be reached is left out: that is what lies under such a layer, and what libraries hide
 * from assistive programs while a menu or a dialog of theirs is open, which is a list of nameless things anyway.
 */
export function layersFirst(input, over = []) {
  if (!Array.isArray(input)) return { nodes: input };
  const seen = new Set(over.flatMap((layer) => (Array.isArray(layer?.refs) ? layer.refs : []))), covering = new Set(over.filter((layer) => layer?.whole === true).flatMap((layer) => layer.refs));
  const layers = [], stack = input.map((node) => [node, false]);
  for (let walked = 0; stack.length && walked < VIEW_SCAN; walked += 1) {
    const [node, under] = stack.pop();
    if (!isNode(node)) continue;
    const gone = under || node.ariaHidden === true, named = LAYERS.has(node.role) && (!node.box || (node.box.width > 4 && node.box.height > 4));
    if (!gone && (named || seen.has(node.ref))) { layers.push(node); continue; }
    if (Array.isArray(node.children)) for (const child of node.children) stack.push([child, gone]);
  }
  layers.reverse();
  const without = (moved, cutHidden) => {
    let hidden = 0;
    const rest = (nodes) => nodes.flatMap((node) => {
      if (!isNode(node)) return [node];
      if (moved.has(node)) return [];
      if (cutHidden && node.ariaHidden === true) { const size = contentOf(node); if (size > 8) { hidden += size; return []; } }
      return [Array.isArray(node.children) ? { ...node, children: rest(node.children) } : node];
    });
    return { nodes: rest(input), hidden };
  };
  const first = (moved) => moved.map((node) => ({ ...node, ...(LAYERS.has(node.role) || covering.has(node.ref) ? { layer: true } : {}) }));
  // The page was put aside by whoever opened the layer.
  if (layers.length) { const page = without(new Set(layers), true); if (page.hidden) return { nodes: [...first(layers), ...page.nodes], behind: page.hidden }; }
  // Lists that stand in the page itself stay where they are; what lies on top of it is moved up.
  const top = layers.filter((node) => seen.has(node.ref));
  if (!top.length) return { nodes: input };
  const page = without(new Set(top), false).nodes;
  // A bare film over the page says nothing; then the page is shown, and a click on it says what is in the way.
  if (top.some((node) => covering.has(node.ref)) && top.reduce((sum, node) => sum + contentOf(node), 0) > 1) return { nodes: first(top), behind: page.reduce((sum, node) => sum + contentOf(node), 0) };
  return { nodes: [...first(top), ...page] };
}

/**
 * The part of a long page that is in view, with half a screen around it, and how much lies above and below. Pages that fit
 * the limit are left as they are. Needs the boxes of the nodes; a page without them is left alone as well.
 */
export function aroundView(input, view, maxNodes) {
  let count = 0, boxes = 0;
  const stack = Array.isArray(input) ? [...input] : [];
  for (let walked = 0; stack.length && walked < VIEW_SCAN; walked += 1) {
    const node = stack.pop();
    if (typeof node === 'string') { if (node.trim()) count += 1; continue; }
    if (!isNode(node)) continue;
    if (node.box) boxes += 1;
    if (!PLAIN.has(node.role) || node.cursor === 'pointer') count += 1;
    const kids = childrenOf(node, node.role); stack.push(...kids);
  }
  if (!view || !boxes || count <= maxNodes) return { nodes: input };
  const top = -view.height / 2, bottom = view.height * 1.5;
  let above = 0, below = 0;
  const cut = (nodes, around) => nodes.flatMap((node) => {
    if (typeof node === 'string') return around ? [node] : [];
    if (!isNode(node)) return [];
    const box = node.box, seen = !box || box.height <= 0 ? around : box.y < bottom && box.y + box.height > top;
    const kids = Array.isArray(node.children) ? cut(node.children, seen) : undefined;
    if (seen || kids?.length) return [kids ? { ...node, children: kids } : node];
    if (!PLAIN.has(node.role) || node.cursor === 'pointer') { if (box.y + box.height <= top) above += 1; else below += 1; }
    return [];
  });
  return { nodes: cut(input, true), above, below };
}

export function limitAccessibilityTree(input, { interactive = false, root, masked = new Set(), maxNodes = SNAPSHOT_MAX_NODES, view, layers } = {}) {
  const nodes = [];
  let nodeCount = 0, totalNodes = 0, walked = 0, truncated = false, outside = {};
  let source = input;
  if (root !== undefined) {
    const found = walkFind(input, root);
    if (!found) return { nodes, nodeCount, totalNodes, truncated: false, rootMissing: true };
    source = [found];
  } else if (Array.isArray(input)) {
    const { nodes: open, behind } = layersFirst(input, layers);
    const { nodes: near, above = 0, below = 0 } = view ? aroundView(open, view, maxNodes) : { nodes: open };
    source = near;
    if (above || below) outside = { above, below };
    if (behind) outside.behind = behind;
  }
  const stack = [];
  if (!Array.isArray(source)) truncated = true;
  else for (let index = source.length - 1; index >= 0; index -= 1) stack.push([source[index], 0, nodes]);
  while (stack.length) {
    if (walked >= SNAPSHOT_SCAN) { truncated = true; break; }
    const [raw, depth, bucket] = stack.pop();
    walked += 1;
    let node = raw;
    if (typeof raw === 'string') {
      if (!raw.trim() || interactive) continue;
      node = { role: 'text', name: raw };
    }
    if (!isNode(node)) continue;
    const role = typeof node.role === 'string' && SNAPSHOT_ROLE.test(node.role) ? node.role : '';
    const ref = refOf(node), plain = PLAIN.has(role);
    // A box with a hand for a pointer is a button in all but name.
    const clickable = plain && Boolean(ref) && node.cursor === 'pointer';
    const leaf = clickable && !hasControls(node);
    const name = clip(node.name || (role === 'text' ? node.text : '') || (leaf ? wordsOf(node) : ''), SNAPSHOT_MAX_NAME);
    const children = leaf && name ? [] : childrenOf(node, role);
    const redundantWrapper = plain && !clickable && !name && node.disabled !== true && node.checked === undefined && node.selected !== true && node.expanded === undefined;
    const skipped = !role || (role === 'text' && !name) || redundantWrapper || (interactive && !INTERACTIVE.has(role) && !CONTEXT.has(role) && !clickable);
    if (skipped) {
      if (children.length && depth < SNAPSHOT_MAX_DEPTH) for (let index = children.length - 1; index >= 0; index -= 1) stack.push([children[index], depth, bucket]);
      else if (children.length) truncated = true;
      continue;
    }
    totalNodes += 1;
    const emit = bucket && depth <= SNAPSHOT_MAX_DEPTH && nodeCount < maxNodes;
    let childBucket = null;
    if (!emit) truncated = true;
    else {
      const slim = { role };
      if (name) slim.name = name;
      if (ref) slim.ref = ref;
      if (clickable) slim.clickable = true;
      if (node.layer === true) slim.layer = true;
      if (node.active === true) slim.focused = true;
      if (node.disabled === true) slim.disabled = true;
      if (node.checked === true || node.checked === 'mixed') slim.checked = node.checked;
      if (node.pressed === true || node.pressed === 'mixed') slim.pressed = node.pressed;
      if (node.selected === true) slim.selected = true;
      if (node.expanded === true || node.expanded === false) slim.expanded = node.expanded;
      if (Number.isInteger(node.level) && node.level >= 1 && node.level <= 9) slim.level = node.level;
      if (VALUE_ROLES.has(role) && typeof node.text === 'string' && node.text) {
        if (!ref || masked.has(ref)) slim.masked = true;
        else slim.value = clip(node.text, SNAPSHOT_MAX_VALUE);
      }
      if (role === 'link' && typeof node.url === 'string' && /^https?:\/\//i.test(node.url)) slim.url = node.url.slice(0, 300);
      slim._children = [];
      bucket.push(slim);
      nodeCount += 1;
      childBucket = slim._children;
    }
    // A control that only repeats its own name below it says it once.
    const kids = name && children.length === 1 && typeof children[0] === 'string' && clip(children[0], SNAPSHOT_MAX_NAME) === name ? [] : children;
    if (depth >= SNAPSHOT_MAX_DEPTH) { if (kids.length) truncated = true; continue; }
    const next = emit ? childBucket : null;
    for (let index = kids.length - 1; index >= 0; index -= 1) stack.push([kids[index], depth + 1, next]);
  }
  const attach = (list) => { for (const item of list) { const kids = item._children; delete item._children; if (kids && kids.length) { item.children = kids; attach(kids); } } };
  attach(nodes);
  return { nodes, nodeCount, totalNodes: totalNodes + (outside.above ?? 0) + (outside.below ?? 0), truncated, ...outside };
}

/** The fields whose values are shown, so that the secret ones among them can be covered. */
export function valueRefs(input) {
  const refs = [];
  const stack = Array.isArray(input) ? [...input] : [];
  let walked = 0;
  while (stack.length && walked++ < SNAPSHOT_SCAN && refs.length < 80) {
    const node = stack.pop();
    if (!isNode(node)) continue;
    if (VALUE_ROLES.has(node.role) && typeof node.text === 'string' && node.text && refOf(node)) refs.push(node.ref);
    if (Array.isArray(node.children)) stack.push(...node.children);
  }
  return refs;
}

/** Everything that has the words in its name, its text or the value of a field; with the nearest ref, so that it can be used. */
export function findMatches(input, query, { max = FIND_MAX_MATCHES, masked = new Set() } = {}) {
  const needle = query.toLowerCase();
  const found = [];
  let total = 0, walked = 0, truncated = false;
  const stack = [];
  if (Array.isArray(input)) for (let index = input.length - 1; index >= 0; index -= 1) stack.push([input[index], [], '']);
  while (stack.length) {
    if (walked++ >= VIEW_SCAN) { truncated = true; break; }
    const [raw, path, around] = stack.pop();
    const node = typeof raw === 'string' ? { role: 'text', name: raw } : raw;
    if (!isNode(node)) continue;
    const role = typeof node.role === 'string' && SNAPSHOT_ROLE.test(node.role) ? node.role : '';
    const name = clip(node.name || (role === 'text' ? node.text : ''), SNAPSHOT_MAX_NAME), ref = refOf(node);
    const value = VALUE_ROLES.has(role) && ref && !masked.has(ref) ? clip(node.text, SNAPSHOT_MAX_VALUE) : '';
    // The words of a control are its name already.
    const named = role && name && name.toLowerCase().includes(needle), at = ref || around;
    if (named || (value && value.toLowerCase().includes(needle))) {
      // The words inside something that was found already are not found a second time.
      const again = role === 'text' && at && found.some((other) => other.ref === at);
      if (!again) { total += 1; found.push({ path: path.slice(-3), role, name: name || value, order: found.length, ...(node.cursor === 'pointer' ? { clickable: true } : {}), ...(at ? { ref: at } : {}) }); }
    }
    const label = role && !PLAIN.has(role) && role !== 'text' ? (name ? `${role} "${name.slice(0, 60)}"` : role) : '';
    const children = named && INTERACTIVE.has(role) ? [] : childrenOf(node, role);
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push([children[index], label ? [...path, label + (ref ? ` [ref=${ref}]` : '')] : path, ref || around]);
  }
  // Exactly these words before words that only contain them, and what can be used before plain text.
  const whole = new RegExp(`(?<![\\p{L}\\p{N}])${needle.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu');
  const rank = ({ role, name, clickable }) => (name.toLowerCase() === needle ? 0 : whole.test(name) ? 2 : 4) + (INTERACTIVE.has(role) || clickable ? 0 : 1);
  const matches = found.sort((a, b) => rank(a) - rank(b) || a.order - b.order).slice(0, max).map(({ order: _order, ...match }) => match);
  return { matches, total, truncated: truncated || total > matches.length };
}
