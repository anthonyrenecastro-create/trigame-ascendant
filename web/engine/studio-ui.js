// Ascendant Studio UI logic (Wave 4) — DOM-free, Node-tested.
//
// Everything here is pure data/functions: workspace layout state,
// hierarchy grouping/filtering, keyboard shortcut mapping, context-menu
// models, recent-project bookkeeping, animation-timeline state, gizmo
// handle geometry + picking, frame-telemetry history, the character rig
// editor field schema, asset-thumbnail descriptors and the error log.
// studio.js owns the DOM; this module owns the decisions.

import { clamp, add, sub, scale, dot, length, normalize } from './math.js';
import { normalizeRig, CHARACTER_RIG_PRESETS } from './characters.js';

// ------------------------------------------------------------- layout
export const LAYOUT_STORAGE_KEY = 'trigame-studio-layout-v1';
export const DOCK_TABS = Object.freeze(
  ['console', 'animation', 'telemetry', 'problems']);
export const DEFAULT_LAYOUT = Object.freeze({
  leftWidth: 300, rightWidth: 360, bottomHeight: 196,
  leftOpen: true, rightOpen: true, bottomOpen: true,
  bottomTab: 'console',
});
const LAYOUT_LIMITS = {
  leftWidth: [200, 560], rightWidth: [260, 640], bottomHeight: [110, 520],
};

/** Clamp + validate a (possibly partial/corrupt) layout object. */
export function normalizeLayout(input = {}) {
  const out = { ...DEFAULT_LAYOUT };
  if (!input || typeof input !== 'object') return out;
  for (const [key, [lo, hi]] of Object.entries(LAYOUT_LIMITS)) {
    if (Number.isFinite(input[key])) out[key] = clamp(input[key], lo, hi);
  }
  for (const key of ['leftOpen', 'rightOpen', 'bottomOpen']) {
    if (typeof input[key] === 'boolean') out[key] = input[key];
  }
  if (DOCK_TABS.includes(input.bottomTab)) out.bottomTab = input.bottomTab;
  return out;
}
export const serializeLayout = (layout) =>
  JSON.stringify(normalizeLayout(layout));
export function deserializeLayout(text) {
  try { return normalizeLayout(JSON.parse(text)); }
  catch { return { ...DEFAULT_LAYOUT }; }
}
/** CSS grid template for the workspace given a layout. Closed docks
 *  collapse to 0 so the viewport takes the space. */
export function layoutGrid(layoutInput) {
  const layout = normalizeLayout(layoutInput);
  return {
    columns: `${layout.leftOpen ? layout.leftWidth : 0}px 6px 1fr 6px ` +
      `${layout.rightOpen ? layout.rightWidth : 0}px`,
    rows: `auto 1fr ${layout.bottomOpen ? '6px' : '0px'} ` +
      `${layout.bottomOpen ? layout.bottomHeight : 0}px auto`,
  };
}

// ---------------------------------------------------------- hierarchy
export const ENTITY_CATEGORIES = Object.freeze([
  'all', 'character', 'agent', 'architecture', 'nature', 'energy',
  'spacecraft', 'group', 'mesh',
]);
const ARCHITECTURE = /tower|column|arch|wall|door|hall|dais|platform|pad|dwelling|roof|bridge|stair|obelisk|pylon|banner|buttress|plinth|cornice|panel/i;
const NATURE = /tree|canopy|rock|terrain|mountain|crystal|shard|foliage|garden/i;
const ENERGY = /core|ring|energy|glow|beacon|field|portal|emissive/i;
const SPACECRAFT = /ship|spacecraft|vessel|hull|thruster/i;

/** Coarse editor category for filtering/grouping. Component data wins
 *  over name heuristics; geometry-less entities are groups. */
export function entityCategory(entity) {
  const c = entity.components || {};
  if (c.figure || c.character) return 'character';
  if (c.agent) return 'agent';
  const name = entity.name || '';
  if (SPACECRAFT.test(name)) return 'spacecraft';
  if (ENERGY.test(name)) return 'energy';
  if (NATURE.test(name)) return 'nature';
  if (ARCHITECTURE.test(name)) return 'architecture';
  return entity.geometry ? 'mesh' : 'group';
}

/**
 * Flatten the scene tree into display rows honouring search text,
 * category filter and collapsed groups. A row is shown when it matches
 * the filters or has a shown descendant (ancestors stay visible as
 * context). While searching/filtering, collapsed groups are forced open
 * so matches are never hidden. Rows: { entity, depth, category,
 * hasChildren, collapsed, matches }.
 */
export function hierarchyRows(root, opts = {}) {
  const search = (opts.search || '').trim().toLowerCase();
  const category = ENTITY_CATEGORIES.includes(opts.category)
    ? opts.category : 'all';
  const collapsedIds = opts.collapsedIds || new Set();
  const filtering = !!search || category !== 'all';
  const matches = (entity) =>
    (!search || entity.name.toLowerCase().includes(search)) &&
    (category === 'all' || entityCategory(entity) === category);
  const walk = (entity, depth) => {
    const hasChildren = entity.children.length > 0;
    const collapsed = !filtering && collapsedIds.has(entity.id);
    const childRows = collapsed ? []
      : entity.children.flatMap((child) => walk(child, depth + 1));
    const self = matches(entity);
    if (!self && !childRows.length) return [];
    return [{
      entity, depth, category: entityCategory(entity),
      hasChildren, collapsed, matches: self,
    }, ...childRows];
  };
  return root.children.flatMap((child) => walk(child, 0));
}
/** Ids of every entity with children (for expand/collapse-all). */
export function collapsibleIds(root) {
  const ids = new Set();
  const walk = (entity) => {
    if (entity.children.length) ids.add(entity.id);
    entity.children.forEach(walk);
  };
  root.children.forEach(walk);
  return ids;
}

// ---------------------------------------------------------- shortcuts
// Single source of truth: the key handler and the in-UI reference both
// read this table, so documentation cannot drift from behaviour.
export const SHORTCUTS = Object.freeze([
  { action: 'play-pause', keys: 'Space', label: 'Play / pause simulation',
    code: 'Space' },
  { action: 'stop', keys: 'Shift+Space', label: 'Stop, restore pre-play scene',
    code: 'Space', shift: true },
  { action: 'undo', keys: 'Ctrl+Z', label: 'Undo', code: 'KeyZ', ctrl: true },
  { action: 'redo', keys: 'Ctrl+Shift+Z / Ctrl+Y', label: 'Redo',
    code: 'KeyZ', ctrl: true, shift: true },
  { action: 'redo-alt', keys: 'Ctrl+Y', label: 'Redo (alternate)',
    code: 'KeyY', ctrl: true, hidden: true },
  { action: 'duplicate', keys: 'Ctrl+D', label: 'Duplicate selected',
    code: 'KeyD', ctrl: true },
  { action: 'save', keys: 'Ctrl+S', label: 'Save project',
    code: 'KeyS', ctrl: true },
  { action: 'open', keys: 'Ctrl+O', label: 'Open project',
    code: 'KeyO', ctrl: true },
  { action: 'delete', keys: 'Del', label: 'Delete selected', code: 'Delete' },
  { action: 'tool-view', keys: 'V', label: 'View (orbit) tool', code: 'KeyV' },
  { action: 'tool-translate', keys: 'G', label: 'Move tool', code: 'KeyG' },
  { action: 'tool-rotate', keys: 'R', label: 'Rotate tool', code: 'KeyR' },
  { action: 'tool-scale', keys: 'F', label: 'Scale tool', code: 'KeyF' },
  { action: 'frame', keys: 'Home', label: 'Frame selected', code: 'Home' },
  { action: 'axis-x', keys: 'X (hold)', label: 'Constrain drag to X axis',
    code: 'KeyX', hold: true },
  { action: 'axis-y', keys: 'Y (hold)', label: 'Constrain drag to Y axis',
    code: 'KeyY', hold: true },
  { action: 'axis-z', keys: 'Z (hold)', label: 'Constrain drag to Z axis',
    code: 'KeyZ', hold: true },
  { action: 'pan', keys: 'W A S D Q E', label: 'Pan camera focus',
    code: 'KeyW', hold: true },
  { action: 'shortcuts', keys: '?', label: 'Keyboard shortcut reference',
    code: 'Slash', shift: true },
  { action: 'escape', keys: 'Esc', label: 'Close menu / dialog, clear selection',
    code: 'Escape' },
]);
/** Map a keyboard event shape to an action id, or null. */
export function shortcutForEvent(event) {
  const ctrl = !!(event.ctrlKey || event.metaKey);
  for (const entry of SHORTCUTS) {
    if (entry.code !== event.code) continue;
    if (!!entry.ctrl !== ctrl) continue;
    if (!!entry.shift !== !!event.shiftKey) continue;
    return entry.action;
  }
  return null;
}
export const visibleShortcuts = () => SHORTCUTS.filter((s) => !s.hidden);

// ------------------------------------------------------- context menu
/**
 * Context-menu model. context: { hasSelection, isFigure, canUndo,
 * canRedo, mode }. Items carry the action id studio.js dispatches.
 */
export function contextMenuItems(context = {}) {
  const sel = !!context.hasSelection;
  const items = [
    { id: 'frame', label: 'Frame selected', shortcut: 'Home', enabled: sel },
    { id: 'duplicate', label: 'Duplicate', shortcut: 'Ctrl+D', enabled: sel },
    { id: 'rename', label: 'Rename…', enabled: sel },
    { id: 'toggle-visible', label: 'Toggle visibility', enabled: sel },
    { separator: true },
    { id: 'tool-translate', label: 'Move tool', shortcut: 'G', enabled: true },
    { id: 'tool-rotate', label: 'Rotate tool', shortcut: 'R', enabled: true },
    { id: 'tool-scale', label: 'Scale tool', shortcut: 'F', enabled: true },
  ];
  if (context.isFigure) {
    items.push({ separator: true },
      { id: 'edit-rig', label: 'Edit character rig', enabled: true },
      { id: 'preview-animation', label: 'Preview animation', enabled: true });
  }
  items.push({ separator: true },
    { id: 'delete', label: 'Delete', shortcut: 'Del', enabled: sel,
      danger: true });
  return items;
}

// ----------------------------------------------------- recent projects
export const RECENTS_STORAGE_KEY = 'trigame-studio-recents-v1';
export const MAX_RECENTS = 8;
/** Prepend a recent-project entry, de-duplicated by name, capped. */
export function addRecent(recents, entry, max = MAX_RECENTS) {
  const clean = {
    name: String(entry?.name || 'Untitled').slice(0, 80),
    savedAt: Number.isFinite(entry?.savedAt) ? entry.savedAt : Date.now(),
    entities: Number.isFinite(entry?.entities) ? entry.entities : 0,
    // Full project JSON is kept only when small enough for localStorage;
    // oversized entries stay listed but cannot be reopened from here.
    project: typeof entry?.project === 'string' &&
      entry.project.length <= 1_500_000 ? entry.project : null,
  };
  return [clean,
    ...(Array.isArray(recents) ? recents : [])
      .filter((r) => r && r.name !== clean.name),
  ].slice(0, max);
}
export function parseRecents(text) {
  try {
    const list = JSON.parse(text);
    if (!Array.isArray(list)) return [];
    return list.filter((r) => r && typeof r.name === 'string')
      .slice(0, MAX_RECENTS);
  } catch { return []; }
}
export const projectFileName = (name) =>
  `${String(name || 'project').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project'}.json`;

// ------------------------------------------------------------ timeline
/** Animation timeline state. Duration in seconds; looping clips wrap,
 *  one-shots clamp and stop at the end. */
export function createTimeline({ duration = 1, loop = true } = {}) {
  return {
    duration: Math.max(0.01, duration), loop: !!loop,
    time: 0, playing: false, speed: 1,
  };
}
export function setTimelineClip(timeline, { duration, loop }) {
  timeline.duration = Math.max(0.01, duration);
  timeline.loop = !!loop;
  timeline.time = clamp(timeline.time, 0, timeline.duration);
  return timeline;
}
export function scrubTimeline(timeline, fraction) {
  timeline.time = clamp(fraction, 0, 1) * timeline.duration;
  return timeline.time;
}
export function advanceTimeline(timeline, dt) {
  if (!timeline.playing) return timeline.time;
  timeline.time += dt * timeline.speed;
  if (timeline.loop) {
    timeline.time %= timeline.duration;
    if (timeline.time < 0) timeline.time += timeline.duration;
  } else if (timeline.time >= timeline.duration) {
    timeline.time = timeline.duration;
    timeline.playing = false;
  }
  return timeline.time;
}
export const timelineFraction = (timeline) =>
  clamp(timeline.time / timeline.duration, 0, 1);
export const formatTime = (seconds) =>
  `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(2).padStart(5, '0')}`;
/** Ruler tick fractions for the timeline scrubber. */
export function timelineTicks(duration, targetTicks = 10) {
  const steps = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60];
  const step = steps.find((s) => duration / s <= targetTicks) || 60;
  const ticks = [];
  for (let t = 0; t <= duration + 1e-9; t += step) {
    ticks.push({ time: Math.min(t, duration),
      fraction: Math.min(t, duration) / duration,
      label: formatTime(Math.min(t, duration)) });
  }
  return ticks;
}

// --------------------------------------------------------------- gizmo
export const GIZMO_AXES = Object.freeze([
  { axis: 'x', dir: [1, 0, 0], color: [0.85, 0.25, 0.30] },
  { axis: 'y', dir: [0, 1, 0], color: [0.30, 0.80, 0.85] },
  { axis: 'z', dir: [0, 0, 1], color: [0.95, 0.75, 0.25] },
]);
/**
 * Gizmo handle descriptors for a tool at a world origin.
 * translate: 3 arrows + centre (free move); rotate: 3 rings;
 * scale: 3 axis cubes + centre (uniform). Length scales with camera
 * distance so handles stay a usable screen size.
 */
export function gizmoHandles(tool, origin, cameraDistance = 24) {
  const len = clamp(cameraDistance * 0.16, 1.2, 6);
  const handles = [];
  for (const { axis, dir, color } of GIZMO_AXES) {
    handles.push({
      id: `${tool}-${axis}`, tool, axis, color,
      kind: tool === 'rotate' ? 'ring' : tool === 'scale' ? 'cube' : 'arrow',
      origin: [...origin], dir: [...dir], length: len,
      tip: add(origin, scale(dir, len)),
    });
  }
  if (tool !== 'rotate') {
    handles.push({
      id: `${tool}-center`, tool, axis: null, kind: 'center',
      color: [0.92, 0.92, 0.96], origin: [...origin], dir: [0, 0, 0],
      length: len, tip: [...origin],
    });
  }
  return handles;
}
/**
 * Pick the gizmo handle nearest a ray, or null. Arrows/cubes/centre are
 * spheres at the tip (centre at origin); rings use closest approach of
 * the ray to the ring circle in its plane. Tolerance scales with handle
 * length so picking matches the drawn size.
 */
export function pickGizmoHandle(handles, ray) {
  let best = null, bestScore = Infinity;
  for (const handle of handles) {
    const tolerance = handle.length * 0.22;
    let score = null;
    if (handle.kind === 'ring') {
      const denom = dot(ray.dir, handle.dir);
      if (Math.abs(denom) > 1e-6) {
        const t = dot(sub(handle.origin, ray.origin), handle.dir) / denom;
        if (t > 0) {
          const point = add(ray.origin, scale(ray.dir, t));
          const radial = sub(point, handle.origin);
          score = Math.abs(length(radial) - handle.length);
          if (score > tolerance) score = null;
        }
      }
    } else {
      const center = handle.kind === 'center' ? handle.origin : handle.tip;
      const toCenter = sub(center, ray.origin);
      const t = dot(toCenter, ray.dir);
      if (t > 0) {
        const closest = add(ray.origin, scale(ray.dir, t));
        score = length(sub(closest, center));
        if (score > tolerance) score = null;
      }
    }
    if (score !== null && score < bestScore) {
      bestScore = score; best = handle;
    }
  }
  return best;
}

// ----------------------------------------------------------- telemetry
/** Rolling frame-time history with average / p95 / sparkline points. */
export class FrameHistory {
  constructor(capacity = 120) {
    this.capacity = capacity;
    this.samples = [];
  }
  push(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return;
    this.samples.push(ms);
    if (this.samples.length > this.capacity) this.samples.shift();
  }
  get average() {
    return this.samples.length
      ? this.samples.reduce((a, b) => a + b, 0) / this.samples.length : 0;
  }
  get p95() {
    if (!this.samples.length) return 0;
    const sorted = [...this.samples].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1,
      Math.floor(sorted.length * 0.95))];
  }
  /** Normalized [x, y] points (y 0..1, 1 = slowest) for a sparkline. */
  sparkline() {
    const max = Math.max(33.4, ...this.samples);
    return this.samples.map((ms, i) => [
      this.samples.length > 1 ? i / (this.samples.length - 1) : 0,
      clamp(ms / max, 0, 1),
    ]);
  }
}
/** One-line telemetry summary from renderer stats. */
export function telemetrySummary(stats, frameMs) {
  if (!stats) return 'no frames yet';
  return `${(1000 / Math.max(0.01, frameMs)).toFixed(0)} fps · ` +
    `${frameMs.toFixed(1)} ms · ${stats.drawCalls} draws · ` +
    `${stats.triangles.toLocaleString()} tris`;
}

// ------------------------------------------------------------ rig editor
// Field schema mirrors normalizeRig's clamps in characters.js; applying
// a field always re-normalizes so the editor can never produce an
// invalid rig.
export const RIG_FIELDS = Object.freeze([
  { key: 'heightScale', label: 'Height scale', min: 0.6, max: 1.6, step: 0.01 },
  { key: 'legLength', label: 'Leg length', min: 0.45, max: 1.3, step: 0.01 },
  { key: 'torsoLength', label: 'Torso length', min: 0.35, max: 1.0, step: 0.01 },
  { key: 'armLength', label: 'Arm length', min: 0.35, max: 1.1, step: 0.01 },
  { key: 'shoulderWidth', label: 'Shoulder width', min: 0.26, max: 0.85, step: 0.01 },
  { key: 'hipWidth', label: 'Hip width', min: 0.16, max: 0.6, step: 0.01 },
  { key: 'headScale', label: 'Head scale', min: 0.6, max: 1.5, step: 0.01 },
  { key: 'bulk', label: 'Bulk', min: 0.6, max: 1.7, step: 0.01 },
  { key: 'stanceWidth', label: 'Stance width', min: 0.14, max: 0.7, step: 0.01 },
]);
export const RIG_COLOR_FIELDS = Object.freeze([
  { key: 'primaryColor', label: 'Primary' },
  { key: 'secondaryColor', label: 'Secondary' },
  { key: 'accentColor', label: 'Accent' },
  { key: 'skinColor', label: 'Skin' },
  { key: 'hairColor', label: 'Hair' },
  { key: 'emissiveColor', label: 'Emissive' },
]);
export const RIG_TOGGLES = Object.freeze([
  { key: 'crest', label: 'Crest' },
  { key: 'cape', label: 'Cape' },
  { key: 'staff', label: 'Staff' },
]);
export const rigPresetIds = () => Object.keys(CHARACTER_RIG_PRESETS);
export function applyRigField(rig, key, value) {
  return normalizeRig({ ...normalizeRig(rig), [key]: value });
}

// ------------------------------------------------------ asset thumbnails
// Deterministic 2D thumbnail descriptors for procedural prefabs: a
// simple original glyph (shape + palette) drawn on a small canvas by
// studio.js. No external artwork.
const THUMB_SHAPES = {
  box: 'square', sphere: 'circle', cylinder: 'column', cone: 'triangle',
  octahedron: 'diamond', torus: 'ring', prism: 'wedge', tower: 'tower',
  tree: 'tree', figure: 'figure', robot: 'robot', 'ship-pad': 'pad',
  crystal: 'crystal', pylon: 'pylon', dwelling: 'house',
};
const THUMB_COLORS = {
  box: ['#8d94a6', '#565d70'], sphere: ['#a8b4cc', '#5d6a8a'],
  cylinder: ['#9aa3b8', '#5a6278'], cone: ['#b08d5a', '#6e5636'],
  octahedron: ['#6fd3e0', '#2e7d8c'], torus: ['#e3b341', '#8a6a20'],
  prism: ['#c96a72', '#7c3a40'], tower: ['#8d94c9', '#4c4f7d'],
  tree: ['#4f9e6e', '#2c5c40'], figure: ['#8b7fd8', '#4c3f8a'],
  robot: ['#aab4c8', '#5d6a80'], 'ship-pad': ['#7d8aa8', '#454f66'],
  crystal: ['#6fe0d8', '#2e8c84'], pylon: ['#f0b84a', '#8a6420'],
  dwelling: ['#c9856a', '#7c4a38'],
};
export function prefabThumbnail(prefabId) {
  return {
    shape: THUMB_SHAPES[prefabId] || 'square',
    colors: THUMB_COLORS[prefabId] || ['#8d94a6', '#565d70'],
  };
}

// ------------------------------------------------------------- error log
/** Bounded visible-problem log (Problems dock + status-bar count). */
export class ErrorLog {
  constructor(capacity = 100) {
    this.capacity = capacity;
    this.entries = [];
    this.listeners = new Set();
  }
  add(message, source = 'studio') {
    const entry = {
      message: String(message).slice(0, 500), source,
      at: Date.now(),
    };
    this.entries.push(entry);
    if (this.entries.length > this.capacity) this.entries.shift();
    this.listeners.forEach((fn) => fn(entry));
    return entry;
  }
  clear() {
    this.entries = [];
    this.listeners.forEach((fn) => fn(null));
  }
  get count() { return this.entries.length; }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
}
