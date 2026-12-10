// Ascendant Studio — Wave 4 professional workspace redesign.
// Graphite dockable/resizable panels, collapsible + filterable hierarchy,
// asset thumbnails, context menus, visual transform gizmos, documented
// shortcuts, project management with recents, animation timeline,
// telemetry + Problems surfaces, and the character rig editor.
// DOM-free logic lives in studio-core.js + studio-ui.js (Node-tested).
// Every visible control is wired, or disabled and labelled planned.

import { Renderer, CEL_FRAGMENT_SOURCE } from './renderer.js';
import { buildSanctumWorld, updateSanctum, SANCTUM_GRID, cellToWorld, worldToCell } from './world.js';
import { World, material, cloneMaterial, serializeMaterial } from './scene.js';
import {
  TEXTURE_SLOTS, PROCEDURAL_TEXTURE_KINDS, normalizeTextureRef, textureRefKey,
  proceduralTextureRef, proceduralTexturePngDataUrl, prepareImageTexture,
  formatBytes,
} from './textures.js';
import { MATERIAL_PRESETS, createMaterialPreset } from './materials.js';
import { LAB_LIGHTING } from './material-lab.js';
import {
  sphere as sphereGeometry, box as boxGeometry,
  beveledBox as beveledBoxGeometry,
} from './geometry.js';
import { astar, isBlocked } from './nav.js';
import {
  clamp, add, sub, scale, length, qAxisAngle, qMul, mFromTRS, mLookAt,
  mPerspective, mTransformPoint,
} from './math.js';
import {
  History, snapValue, snapVec, qToEulerDeg, eulerDegToQ, rayFromOrbit,
  pickEntity, rayGroundPlane, geometryForKind, geometryKind, geometryBounds,
  PREFABS, spawnPrefab, flattenHierarchy, findByName, descendants,
  serializeEntity, deserializeEntity, cloneSubtree, removeEntity, restoreEntity,
  serializeProject, validateProject, worldFromProject, evaluateTriggers,
  parseConsoleCommand, rgbToHex, hexToRgb, applyGait, figureJoints,
  DEFAULT_ENVIRONMENT, defaultGameplay, lightDirection, mInvert,
} from './studio-core.js';
import {
  BUNDLED_PACKAGE_PATHS, validateManifest, instantiatePackage,
  parseOBJ, parseGLTF, parseGLB, inspectPNG, inspectJPEG, inspectWebP,
  inspectWAV, exportMaterialPackage, importMaterialPackage,
} from './worldkit.js';
import {
  instantiateGLTF, updateSkinMatrices, buildCharacter,
  getCharacterController, attachCharacterController, CHARACTER_CLIPS,
  CHARACTER_RIG_PRESETS, characterRigPreset, normalizeRig, serializeRig,
} from './characters.js';
import {
  DEFAULT_LAYOUT, LAYOUT_STORAGE_KEY, RECENTS_STORAGE_KEY,
  normalizeLayout, serializeLayout, deserializeLayout, hierarchyRows,
  collapsibleIds, entityCategory, visibleShortcuts, shortcutForEvent,
  contextMenuItems, addRecent, parseRecents, projectFileName,
  createTimeline, setTimelineClip, scrubTimeline, advanceTimeline,
  timelineFraction, formatTime, timelineTicks, gizmoHandles,
  pickGizmoHandle, FrameHistory, telemetrySummary, RIG_FIELDS,
  RIG_COLOR_FIELDS, RIG_TOGGLES, rigPresetIds, applyRigField,
  prefabThumbnail, ErrorLog,
} from './studio-ui.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

// ---------------------------------------------------------------- state
let sim = buildSanctumWorld();
let world = sim.world;
let environment = JSON.parse(JSON.stringify(DEFAULT_ENVIRONMENT));
let gameplay = defaultGameplay();
let history = new History(100);
let selected = null;
let tool = 'translate';
let mode = 'edit'; // 'edit' | 'play'
let paused = false;
let playSnapshot = null;
let triggerState = { fired: new Set() };
const orbit = { target: [0, 2.6, 0], yaw: 0.42, pitch: 0.34, dist: 24 };
const preview = { playing: false, phase: 0, figureId: null };
let lastStats = null;
let frameMsEma = 16.7;
// Wave 4 workspace state.
let layout = deserializeLayout(
  localStorage.getItem(LAYOUT_STORAGE_KEY) || '');
const collapsedIds = new Set();
const errorLog = new ErrorLog(100);
const frameHistory = new FrameHistory(120);
const timeline = createTimeline({ duration: 1, loop: true });
let timelineClip = { kind: 'character', name: 'walk' };
let projectDirty = false;
let recents = parseRecents(localStorage.getItem(RECENTS_STORAGE_KEY) || '[]');
let hoveredGizmo = null;
const gltfInstances = []; // imported glTF skins/animations (Wave 3)

const PROFILES = {
  low: { scale: 0.65, dprCap: 1.0, shadowSize: 512, bloom: false, msaaSamples: 2, shadowRadius: 1.2, maxTextureDimension: 512, textureBudgetBytes: 32 * 1024 * 1024 },
  balanced: { scale: 0.85, dprCap: 1.25, shadowSize: 1024, bloom: true, msaaSamples: 4, shadowRadius: 1.6, maxTextureDimension: 1024, textureBudgetBytes: 128 * 1024 * 1024 },
  high: { scale: 1.0, dprCap: 1.5, shadowSize: 2048, bloom: true, msaaSamples: 4, shadowRadius: 1.9, maxTextureDimension: 2048, textureBudgetBytes: 256 * 1024 * 1024 },
  cinematic: { scale: 1.15, dprCap: 2.0, shadowSize: 2048, bloom: true, msaaSamples: 4, shadowRadius: 2.2, maxTextureDimension: 4096, textureBudgetBytes: 512 * 1024 * 1024 },
};
let profileName = PROFILES[params.get('profile')] ? params.get('profile') : 'balanced';

let renderer;
try {
  renderer = new Renderer($('gl'));
} catch (err) {
  $('perf').textContent = `WebGL2 unavailable: ${err.message}`;
  throw err;
}

// ---------------------------------------------------------------- console
function log(message, cls = '') {
  if (cls === 'err') errorLog.add(message, 'studio');
  const el = $('console-log');
  const line = document.createElement('div');
  if (cls) line.className = cls;
  line.textContent = message;
  el.appendChild(line);
  while (el.children.length > 300) el.removeChild(el.firstChild);
  el.scrollTop = el.scrollHeight;
}

// ------------------------------------------------- Wave 4 workspace chrome
function markDirty(dirty = true) {
  projectDirty = dirty;
  const el = $('status-dirty');
  if (el) {
    el.textContent = dirty ? '● unsaved changes' : '';
    el.className = dirty ? 'dirty' : '';
  }
  $('status-project').textContent = $('project-name').value || 'Untitled';
}
function reportError(message, source = 'studio') {
  log(message, 'err'); // also records into the Problems dock
  const toast = document.createElement('div');
  toast.className = 'toast';
  const close = document.createElement('button');
  close.textContent = '✕';
  close.title = 'Dismiss';
  close.addEventListener('click', () => toast.remove());
  toast.append(close, document.createTextNode(message));
  $('toasts').appendChild(toast);
  setTimeout(() => toast.remove(), 9000);
  refreshProblems();
}
function refreshProblems() {
  const list = $('problems-list');
  if (!list) return;
  list.textContent = '';
  if (!errorLog.count) {
    list.innerHTML = '<div class="muted">No problems reported.</div>';
  }
  for (const entry of [...errorLog.entries].reverse()) {
    const row = document.createElement('div');
    row.className = 'prob';
    row.textContent = `[${new Date(entry.at).toLocaleTimeString()}] ` +
      `${entry.source}: ${entry.message}`;
    list.appendChild(row);
  }
  $('problems-count').textContent =
    errorLog.count ? `(${errorLog.count})` : '';
  const status = $('status-problems');
  status.textContent = `Problems: ${errorLog.count}`;
  status.className = errorLog.count ? 'has-errors' : '';
}
function applyLayout() {
  layout = normalizeLayout(layout);
  const body = document.body;
  body.style.setProperty('--left-w', `${layout.leftWidth}px`);
  body.style.setProperty('--right-w', `${layout.rightWidth}px`);
  body.style.setProperty('--bottom-h', `${layout.bottomHeight}px`);
  body.classList.toggle('left-closed', !layout.leftOpen);
  body.classList.toggle('right-closed', !layout.rightOpen);
  body.classList.toggle('bottom-closed', !layout.bottomOpen);
  document.querySelectorAll('[data-dock-tab]').forEach((button) => {
    button.classList.toggle('active',
      button.dataset.dockTab === layout.bottomTab);
  });
  for (const tab of ['console', 'animation', 'telemetry', 'problems']) {
    $(`${tab === 'animation' ? 'anim' : tab}-pane`)
      ?.classList.toggle('active', tab === layout.bottomTab);
  }
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, serializeLayout(layout));
  } catch { /* storage unavailable: layout still applies */ }
}
function setLayout(patch) {
  layout = normalizeLayout({ ...layout, ...patch });
  applyLayout();
  return layout;
}
function bindSplitter(id, onDrag) {
  const el = $(id);
  el.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    el.setPointerCapture(event.pointerId);
    el.classList.add('dragging');
    const startX = event.clientX, startY = event.clientY;
    const start = { ...layout };
    const move = (e) => onDrag(start, e.clientX - startX, e.clientY - startY);
    const up = () => {
      el.classList.remove('dragging');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  });
}
function showContextMenu(x, y, entity) {
  if (entity) select(entity);
  const menu = $('context-menu');
  menu.textContent = '';
  const items = contextMenuItems({
    hasSelection: !!selected,
    isFigure: !!selected?.components?.figure,
  });
  for (const item of items) {
    if (item.separator) {
      const sep = document.createElement('div');
      sep.className = 'menu-sep';
      menu.appendChild(sep);
      continue;
    }
    const button = document.createElement('button');
    button.disabled = !item.enabled;
    if (item.danger) button.className = 'danger';
    const label = document.createElement('span');
    label.textContent = item.label;
    const keys = document.createElement('span');
    keys.className = 'menu-keys';
    keys.textContent = item.shortcut || '';
    button.append(label, keys);
    button.addEventListener('click', () => {
      hideContextMenu();
      runContextAction(item.id);
    });
    menu.appendChild(button);
  }
  menu.hidden = false;
  menu.style.left = `${Math.min(x, innerWidth - 230)}px`;
  menu.style.top = `${Math.min(y, innerHeight - menu.offsetHeight - 10)}px`;
}
function hideContextMenu() { $('context-menu').hidden = true; }
function runContextAction(id) {
  if (id === 'frame') frameEntity(selected);
  else if (id === 'duplicate') duplicateSelected();
  else if (id === 'delete') deleteSelected();
  else if (id === 'rename' && selected) {
    const name = prompt('Rename entity', selected.name);
    if (name && name !== selected.name) {
      const before = selected.name, entity = selected;
      history.execute({
        label: `rename ${before}`,
        redo() { entity.name = name; refreshHierarchy(); refreshInspector(); },
        undo() { entity.name = before; refreshHierarchy(); refreshInspector(); },
      });
      markDirty();
    }
  } else if (id === 'toggle-visible' && selected) {
    const entity = selected, before = entity.visible !== false;
    history.execute({
      label: `${before ? 'hide' : 'show'} ${entity.name}`,
      redo() { entity.visible = !before; refreshHierarchy(); refreshInspector(); },
      undo() { entity.visible = before; refreshHierarchy(); refreshInspector(); },
    });
    markDirty();
  } else if (id.startsWith('tool-')) setTool(id.slice(5));
  else if (id === 'edit-rig') {
    if (selected?.components?.figure) {
      $('rig-figure').value = selected.id;
      refreshRigEditor();
    }
    $('rig-editor').open = true;
    $('rig-editor').scrollIntoView({ behavior: 'smooth' });
  } else if (id === 'preview-animation') {
    setLayout({ bottomOpen: true, bottomTab: 'animation' });
    timeline.playing = true;
    refreshTimelineUi();
  }
}
function bindWorkspace() {
  bindSplitter('splitter-left', (start, dx) =>
    setLayout({ leftWidth: start.leftWidth + dx, leftOpen: true }));
  bindSplitter('splitter-right', (start, dx) =>
    setLayout({ rightWidth: start.rightWidth - dx, rightOpen: true }));
  bindSplitter('splitter-bottom', (start, dx, dy) =>
    setLayout({ bottomHeight: start.bottomHeight - dy, bottomOpen: true }));
  document.querySelectorAll('[data-dock-tab]').forEach((button) => {
    button.addEventListener('click', () =>
      setLayout({ bottomTab: button.dataset.dockTab, bottomOpen: true }));
  });
  $('btn-toggle-left').addEventListener('click', () =>
    setLayout({ leftOpen: !layout.leftOpen }));
  $('btn-toggle-right').addEventListener('click', () =>
    setLayout({ rightOpen: !layout.rightOpen }));
  $('btn-toggle-bottom').addEventListener('click', () =>
    setLayout({ bottomOpen: !layout.bottomOpen }));
  $('btn-layout-reset').addEventListener('click', () => {
    layout = { ...DEFAULT_LAYOUT };
    applyLayout();
    log('Workspace layout reset to defaults.');
  });
  // Shortcuts reference built from the same table the key handler uses.
  const table = $('shortcuts-table');
  for (const entry of visibleShortcuts()) {
    const row = document.createElement('tr');
    const keys = document.createElement('td');
    keys.className = 'keys';
    keys.textContent = entry.keys;
    const label = document.createElement('td');
    label.textContent = entry.label;
    row.append(keys, label);
    table.appendChild(row);
  }
  $('btn-shortcuts').addEventListener('click', () => {
    $('shortcuts-dialog').hidden = false;
  });
  $('btn-shortcuts-close').addEventListener('click', () => {
    $('shortcuts-dialog').hidden = true;
  });
  $('shortcuts-dialog').addEventListener('pointerdown', (event) => {
    if (event.target === $('shortcuts-dialog')) {
      $('shortcuts-dialog').hidden = true;
    }
  });
  $('btn-problems-clear').addEventListener('click', () => {
    errorLog.clear();
    refreshProblems();
  });
  $('status-problems').addEventListener('click', () =>
    setLayout({ bottomOpen: true, bottomTab: 'problems' }));
  addEventListener('pointerdown', (event) => {
    if (!$('context-menu').contains(event.target)) hideContextMenu();
  });
  addEventListener('error', (event) =>
    reportError(event.message || 'Uncaught error', 'window'));
  addEventListener('unhandledrejection', (event) =>
    reportError(`Unhandled rejection: ${event.reason?.message || event.reason}`,
      'window'));
  errorLog.onChange(refreshProblems);
  applyLayout();
  refreshProblems();
}

// ---------------------------------------------------------------- sim binding
function nearestFreeCell(cell) {
  if (!isBlocked(SANCTUM_GRID, cell[0], cell[1])) return cell;
  for (let r = 1; r < 8; r++) {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const c = [cell[0] + dx, cell[1] + dy];
      if (!isBlocked(SANCTUM_GRID, c[0], c[1])) return c;
    }
  }
  return [1, 1];
}
/** Re-derive sim references (core, rings, figures, agents, ship) from the
 *  current world after load/delete/duplicate/undo. */
function rebindSim() {
  sim.world = world;
  sim.core = findByName(world.root, 'core');
  sim.ringA = findByName(world.root, 'core-ring-a');
  sim.ringB = findByName(world.root, 'core-ring-b');
  sim.ship = findByName(world.root, 'spacecraft');
  sim.figures = descendants(world.root).filter((e) => e.components.figure);
  for (const figure of sim.figures) {
    figure.components.figure.joints = figureJoints(figure);
    if (figure.components.figure.baseY === undefined) {
      figure.components.figure.baseY = figure.position[1];
    }
  }
  const previous = new Map(sim.agents.map((a) => [a.entity.id, a]));
  sim.agents = descendants(world.root)
    .filter((e) => e.components.agent)
    .map((e) => {
      if (typeof e.components.agent !== 'object') {
        e.components.agent = { speed: 1.5, state: 'seek' };
      }
      return e;
    })
    .map((entity) => {
      const existing = previous.get(entity.id);
      if (existing && existing.entity === entity) return existing;
      const agent = {
        entity,
        cell: nearestFreeCell(worldToCell(entity.position[0], entity.position[2])),
        path: [], pathIndex: 0, goalCell: [1, 1],
        speed: entity.components.agent.speed ?? 1.5, state: 'seek',
      };
      sim.assignRoute(agent);
      return agent;
    });
}
function watchedPoints() {
  const points = [];
  for (const agent of sim.agents) {
    points.push({ name: agent.entity.name, kind: 'agent',
      position: agent.entity.worldPosition || agent.entity.position });
  }
  for (const figure of sim.figures) {
    points.push({ name: figure.name, kind: 'figure',
      position: figure.worldPosition || figure.position });
  }
  if (sim.ship) points.push({ name: sim.ship.name, kind: 'ship',
    position: sim.ship.worldPosition || sim.ship.position });
  return points;
}
function runTriggers() {
  const events = evaluateTriggers(gameplay.triggers, watchedPoints(), triggerState);
  for (const { trigger, point } of events) {
    const objective = gameplay.objectives.find((o) => o.id === trigger.objectiveId);
    if (objective && objective.status !== 'complete') {
      objective.status = 'complete';
      log(`Objective complete: ${objective.name} (trigger "${trigger.name}" ` +
        `fired by ${point.name})`, 'gold');
      const banner = $('objective-banner');
      banner.textContent = `✔ Objective complete: ${objective.name}`;
      banner.style.display = 'block';
      setTimeout(() => { banner.style.display = 'none'; }, 6000);
      refreshGameplay();
    } else {
      log(`Trigger "${trigger.name}" fired by ${point.name}`, 'ok');
    }
  }
  return events;
}

// ---------------------------------------------------------------- project io
function serializeCurrent() {
  return serializeProject({ name: $('project-name').value || 'Untitled',
    world, environment, gameplay, textures: textureLibrary });
}
function loadProject(project, sourceLabel) {
  const errors = validateProject(project);
  if (errors.length) {
    reportError(`Open failed (${sourceLabel}): ` +
      `${errors.length} validation error(s) — ${errors[0]}`, 'project');
    errors.slice(1, 12).forEach((e) => log(`  • ${e}`, 'err'));
    return false;
  }
  world = worldFromProject(project);
  environment = { ...JSON.parse(JSON.stringify(DEFAULT_ENVIRONMENT)),
    ...(project.environment || {}) };
  gameplay = {
    triggers: project.triggers || [], objectives: project.objectives || [],
    factions: project.factions || [], resources: project.resources || [],
    assets: project.assets || [],
  };
  textureLibrary = (project.textures || [])
    .map((ref) => normalizeTextureRef(ref)).filter(Boolean);
  if (project.name) $('project-name').value = project.name;
  selected = null;
  triggerState = { fired: new Set() };
  rebindSim();
  refreshAll();
  markDirty(false);
  log(`Loaded project "${project.name || sourceLabel}" — ` +
    `${world.entities.size} entities, ${gameplay.triggers.length} triggers, ` +
    `${gameplay.objectives.length} objectives.`, 'ok');
  return true;
}
function download(filename, text) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project';

// ---------------------------------------------------------------- history helpers
function refreshToolbar() {
  $('btn-undo').disabled = !history.canUndo;
  $('btn-redo').disabled = !history.canRedo;
  $('mode-badge').textContent = mode === 'play'
    ? (paused ? '▶ PLAY · PAUSED' : '▶ PLAY') : 'EDIT';
  $('btn-pause').textContent = paused ? '▶ Resume' : '⏸ Pause';
}
function afterStructuralChange(selectEntity = selected) {
  markDirty();
  rebindSim();
  if (selectEntity && world.entities.has(selectEntity.id)) selected = selectEntity;
  else if (selected && !world.entities.has(selected.id)) selected = null;
  refreshAll();
}
/** Command that adds a subtree (spawn/duplicate/import) with undo/redo. */
function addSubtreeCommand(label, createFn) {
  let entity = null, removed = null;
  return {
    label,
    redo() {
      if (removed) entity = restoreEntity(world, removed);
      else entity = createFn();
      removed = null;
      afterStructuralChange(entity);
    },
    undo() {
      removed = removeEntity(world, entity);
      afterStructuralChange(null);
    },
  };
}
function deleteSelected() {
  if (!selected) { log('Delete: nothing selected.', 'err'); return; }
  if (selected === world.root) return;
  const target = selected;
  let removed = null;
  history.execute({
    label: `delete ${target.name}`,
    redo() { removed = removeEntity(world, target); afterStructuralChange(null); },
    undo() { afterStructuralChange(restoreEntity(world, removed)); },
  });
  log(`Deleted ${target.name} (undo available).`);
}
function duplicateSelected() {
  if (!selected) { log('Duplicate: nothing selected.', 'err'); return; }
  const source = selected;
  history.execute(addSubtreeCommand(`duplicate ${source.name}`,
    () => cloneSubtree(world, source)));
  log(`Duplicated ${source.name}.`);
}
function spawnAtFocus(prefabId) {
  const pos = [orbit.target[0], 0, orbit.target[2]];
  if ($('snap-toggle').checked) {
    const size = parseFloat($('snap-size').value) || 0.5;
    pos[0] = snapValue(pos[0], size, true);
    pos[2] = snapValue(pos[2], size, true);
  }
  history.execute(addSubtreeCommand(`spawn ${prefabId}`,
    () => spawnPrefab(world, prefabId, pos)));
  log(`Spawned ${prefabId} at (${pos[0].toFixed(1)}, 0, ${pos[2].toFixed(1)}).`, 'ok');
}
/** History command for a JSON slice (gameplay / environment). */
function sliceCommand(label, get, set, mutate) {
  const before = JSON.stringify(get());
  mutate();
  const after = JSON.stringify(get());
  if (before === after) return;
  history.record({
    label,
    undo() { set(JSON.parse(before)); refreshAll(); },
    redo() { set(JSON.parse(after)); refreshAll(); },
  });
  refreshToolbar();
}

// ---------------------------------------------------------------- selection
function select(entity, { logIt = false } = {}) {
  selected = entity || null;
  refreshHierarchy();
  refreshInspector();
  refreshMaterial();
  if (selected && logIt) log(`Selected ${selected.name} (#${selected.id}).`);
  if (selected?.components?.figure && $('rig-figure')) {
    $('rig-figure').value = selected.id;
    refreshRigEditor();
  }
  $('status-selection').textContent = selected
    ? `${selected.name} (#${selected.id})` : 'No selection';
  $('selection-label').textContent = selected
    ? `Selected: ${selected.name} (#${selected.id})` +
      `${selected.geometry ? ` · ${geometryKind(selected.geometry) || 'geometry'}` : ' · group'}` +
      ` · axes X red / Y cyan / Z gold`
    : 'No selection — click an entity';
}
function frameEntity(entity) {
  if (!entity) return;
  world.updateTransforms();
  orbit.target = [...(entity.worldPosition || entity.position)];
  orbit.dist = clamp((entity.worldRadius || 2) * 6, 9, 48);
}

// ---------------------------------------------------------------- hierarchy
const CATEGORY_COLORS = {
  character: '#8b7fd8', agent: '#6fb7c9', architecture: '#9aa3b8',
  nature: '#4f9e6e', energy: '#e3b341', spacecraft: '#c9856a',
  group: '#6a7080', mesh: '#a8b4cc',
};
function refreshHierarchy() {
  const search = $('hierarchy-search').value;
  const category = $('hierarchy-filter').value;
  const rows = hierarchyRows(world.root,
    { search, category, collapsedIds });
  $('hierarchy-count').textContent =
    `(${world.entities.size - 1} entities` +
    `${search || category !== 'all' ? `, ${rows.length} shown` : ''})`;
  const container = $('hierarchy');
  container.textContent = '';
  for (const row of rows) {
    const { entity, depth } = row;
    const el = document.createElement('div');
    el.className = 'hrow' + (entity === selected ? ' selected' : '') +
      (row.matches ? '' : ' context-dim');
    el.style.paddingLeft = `${5 + depth * 14}px`;
    el.title = `${entity.name} (#${entity.id}) · ${row.category}` +
      ' — click select, double-click frame, right-click menu';
    const twisty = document.createElement('button');
    twisty.className = 'twisty';
    twisty.textContent = row.hasChildren ? (row.collapsed ? '▸' : '▾') : '·';
    twisty.title = row.hasChildren
      ? (row.collapsed ? 'Expand group' : 'Collapse group') : '';
    twisty.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!row.hasChildren) return;
      if (collapsedIds.has(entity.id)) collapsedIds.delete(entity.id);
      else collapsedIds.add(entity.id);
      refreshHierarchy();
    });
    const dot = document.createElement('span');
    dot.className = 'cat-dot';
    dot.style.background = CATEGORY_COLORS[row.category] || '#888';
    dot.title = row.category;
    const eye = document.createElement('button');
    eye.className = 'eye' + (entity.visible === false ? ' off' : '');
    eye.textContent = entity.visible === false ? 'hidden' : '👁';
    eye.title = 'Toggle visibility';
    eye.addEventListener('click', (e) => {
      e.stopPropagation();
      const before = entity.visible !== false;
      history.execute({
        label: `${before ? 'hide' : 'show'} ${entity.name}`,
        redo() { entity.visible = !before; refreshHierarchy(); refreshInspector(); },
        undo() { entity.visible = before; refreshHierarchy(); refreshInspector(); },
      });
      refreshToolbar();
      markDirty();
    });
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = entity.name;
    const kind = document.createElement('span');
    kind.className = 'kind';
    kind.textContent = entity.geometry
      ? (geometryKind(entity.geometry) || 'mesh')
      : (entity.components.figure ? 'figure'
        : entity.components.agent ? 'agent' : 'group');
    el.append(twisty, dot, eye, name, kind);
    el.addEventListener('click', () => select(entity));
    el.addEventListener('dblclick', () => { select(entity); frameEntity(entity); });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showContextMenu(e.clientX, e.clientY, entity);
    });
    container.appendChild(el);
  }
}
function bindHierarchy() {
  $('hierarchy-filter').addEventListener('change', refreshHierarchy);
  $('btn-expand-all').addEventListener('click', () => {
    collapsedIds.clear();
    refreshHierarchy();
  });
  $('btn-collapse-all').addEventListener('click', () => {
    for (const id of collapsibleIds(world.root)) collapsedIds.add(id);
    refreshHierarchy();
  });
}

// ---------------------------------------------------------------- inspector
const num = (id) => parseFloat($(id).value);
function setField(id, value) {
  const el = $(id);
  if (document.activeElement !== el) el.value = value;
}
function refreshInspector() {
  const e = selected;
  const fields = ['insp-name', 'pos-x', 'pos-y', 'pos-z', 'rot-x', 'rot-y', 'rot-z',
    'scl-x', 'scl-y', 'scl-z', 'insp-visible', 'insp-shadow', 'insp-instanced',
    'btn-select-parent', 'btn-focus'];
  fields.forEach((id) => { $(id).disabled = !e; });
  if (!e) {
    $('insp-meta').textContent = 'Nothing selected.';
    return;
  }
  setField('insp-name', e.name);
  const euler = qToEulerDeg(e.quaternion);
  setField('pos-x', e.position[0].toFixed(3));
  setField('pos-y', e.position[1].toFixed(3));
  setField('pos-z', e.position[2].toFixed(3));
  setField('rot-x', euler[0].toFixed(2));
  setField('rot-y', euler[1].toFixed(2));
  setField('rot-z', euler[2].toFixed(2));
  setField('scl-x', e.scale[0].toFixed(3));
  setField('scl-y', e.scale[1].toFixed(3));
  setField('scl-z', e.scale[2].toFixed(3));
  $('insp-visible').checked = e.visible !== false;
  $('insp-shadow').checked = e.castShadow !== false;
  $('insp-instanced').checked = !!e.instanced;
  $('insp-meta').textContent =
    `#${e.id} · parent ${e.parent ? e.parent.name : '—'} · ` +
    `${e.geometry ? `geometry ${geometryKind(e.geometry) || 'custom'} ` +
      `(${e.geometry.triangleCount} tris)` : 'group (no geometry)'} · ` +
    `${e.children.length} children` +
    `${e.components.figure ? ' · figure' : ''}${e.components.agent ? ' · agent' : ''}` +
    `${e.components.prefab ? ` · prefab ${e.components.prefab}` : ''}` +
    (e.components.figure?.rig
      ? ` · rig ${e.components.figure.rig.style}` +
        `${e.components.figure.role ? `/${e.components.figure.role}` : ''}` +
        ` height×${e.components.figure.rig.heightScale}` +
        ` bulk×${e.components.figure.rig.bulk}` +
        ` (serializable; edit via project JSON / console)`
      : '') +
    (e.skin ? ` · skinned (${e.skin.joints?.length || 0} joints)` : '');
}
/** Bind a numeric/text inspector field: live on input, history on change. */
function bindInspectorField(id, read, write, label) {
  const el = $(id);
  let before = null;
  el.addEventListener('focus', () => { if (selected) before = read(selected); });
  el.addEventListener('pointerdown', () => { if (selected) before = read(selected); });
  el.addEventListener('input', () => {
    if (!selected) return;
    if (before === null) before = read(selected); // capture pre-edit value
    const value = el.type === 'number' ? parseFloat(el.value) : el.value;
    if (el.type === 'number' && !Number.isFinite(value)) return;
    write(selected, value);
  });
  el.addEventListener('change', () => {
    if (!selected || before === null) return;
    const entity = selected, after = read(entity), start = before;
    before = null;
    if (JSON.stringify(start) === JSON.stringify(after)) return;
    history.record({
      label: `${label} ${entity.name}`,
      undo() { const t = world.entities.get(entity.id) || entity; write(t, start); refreshAll(); },
      redo() { const t = world.entities.get(entity.id) || entity; write(t, after); refreshAll(); },
    });
    refreshToolbar();
    refreshHierarchy();
  });
}
function bindInspector() {
  bindInspectorField('insp-name', (e) => e.name, (e, v) => { e.name = v || e.name; }, 'rename');
  const axes = [0, 1, 2];
  for (const [prefix, get, set, label] of [
    ['pos', (e) => [...e.position], (e, v) => { e.position = [...v]; }, 'move'],
    ['scl', (e) => [...e.scale], (e, v) => { e.scale = v.map((x) => Math.max(0.01, x)); }, 'scale'],
  ]) {
    for (const axis of axes) {
      bindInspectorField(`${prefix}-${'xyz'[axis]}`,
        (e) => get(e)[axis],
        (e, v) => { const cur = get(e); cur[axis] = v; set(e, cur); },
        label);
    }
  }
  for (const axis of axes) {
    bindInspectorField(`rot-${'xyz'[axis]}`,
      (e) => qToEulerDeg(e.quaternion)[axis],
      (e, v) => { const cur = qToEulerDeg(e.quaternion); cur[axis] = v; e.quaternion = eulerDegToQ(cur); },
      'rotate');
  }
  for (const [id, field] of [['insp-visible', 'visible'],
      ['insp-shadow', 'castShadow'], ['insp-instanced', 'instanced']]) {
    $(id).addEventListener('change', () => {
      if (!selected) return;
      const entity = selected, before = !!entity[field], after = $(id).checked;
      history.execute({
        label: `${field} ${entity.name}`,
        redo() { entity[field] = after; refreshAll(); },
        undo() { entity[field] = before; refreshAll(); },
      });
      refreshToolbar();
    });
  }
  $('btn-select-parent').addEventListener('click', () => {
    if (selected?.parent && selected.parent !== world.root) select(selected.parent);
    else if (selected) log(`${selected.name} is at the scene root.`);
  });
  $('btn-focus').addEventListener('click', () => frameEntity(selected));
}

// ---------------------------------------------------------------- material workspace (Wave 2)
let textureLibrary = [];
let activeMapSlot = 'albedo';
let uploadSlot = 'albedo';
let previewRenderer = null;
let previewAngle = 0.6;
const previewGeometries = {
  sphere: sphereGeometry(0.5, 36, 24),
  cube: beveledBoxGeometry(0.08),
  plane: boxGeometry(),
};
const previewGroundMaterial = material({
  name: 'preview-ground', surfaceStyle: 'stone',
  baseColor: [0.34, 0.32, 0.46], secondaryColor: [0.18, 0.17, 0.30],
  checkerStrength: 0.1, checkerScale: 6, roughness: 0.85,
});
const thumbCache = new Map();

function ensureOwnMaterial(entity) {
  if (!entity.material) return null;
  let refs = 0;
  for (const e of world.entities.values()) if (e.material === entity.material) refs++;
  if (refs > 1) {
    entity.material = cloneMaterial(entity.material,
      { name: `${entity.material.name} (${entity.name})` });
  }
  return entity.material;
}

/** Undoable whole-material replacement (preset apply, import, map edits). */
function materialCommand(label, entity, mutate) {
  if (!entity?.material) return false;
  const before = serializeMaterial(entity.material);
  ensureOwnMaterial(entity);
  mutate(entity.material);
  const after = serializeMaterial(entity.material);
  if (JSON.stringify(before) === JSON.stringify(after)) return false;
  history.record({
    label,
    undo() {
      const t = world.entities.get(entity.id);
      if (t) t.material = material(JSON.parse(JSON.stringify(before)));
      refreshMaterial();
    },
    redo() {
      const t = world.entities.get(entity.id);
      if (t) t.material = material(JSON.parse(JSON.stringify(after)));
      refreshMaterial();
    },
  });
  refreshMaterial();
  refreshToolbar();
  return true;
}

const MAT_RANGES = [
  ['mat-bands', 'diffuseBands', (v) => `${v}`],
  ['mat-roughness', 'roughness', (v) => v.toFixed(2)],
  ['mat-metalness', 'metalness', (v) => v.toFixed(2)],
  ['mat-reflection', 'reflectionStrength', (v) => v.toFixed(2)],
  ['mat-fresnel', 'fresnelStrength', (v) => v.toFixed(2)],
  ['mat-detail', 'detailStrength', (v) => v.toFixed(2)],
  ['mat-detail-scale', 'detailScale', (v) => v.toFixed(2)],
  ['mat-rim', 'rimStrength', (v) => v.toFixed(2)],
  ['mat-emissive', 'emissiveStrength', (v) => v.toFixed(2)],
  ['mat-pulse', 'emissivePulse', (v) => v.toFixed(2)],
  ['mat-checker', 'checkerStrength', (v) => v.toFixed(2)],
  ['mat-checker-scale', 'checkerScale', (v) => v.toFixed(1)],
  ['mat-spec', 'specularStrength', (v) => v.toFixed(2)],
  ['mat-shadow-strength', 'shadowStrength', (v) => v.toFixed(2)],
  ['mat-opacity', 'opacity', (v) => v.toFixed(2)],
  ['mat-alpha-cutoff', 'alphaCutoff', (v) => v.toFixed(2)],
  ['mat-parallax', 'parallaxSteps', (v) => `${v}`],
  ['mat-height-scale', 'heightScale', (v) => v.toFixed(3)],
  ['mat-outline-width', 'outlineWidth', (v) => v.toFixed(3)],
  ['mat-outline-pixels', 'outlinePixels', (v) => v.toFixed(1)],
];
const MAT_COLORS = [
  ['mat-base', 'baseColor'], ['mat-secondary', 'secondaryColor'],
  ['mat-rim-color', 'rimColor'], ['mat-emissive-color', 'emissiveColor'],
  ['mat-shadow-color', 'shadowColor'], ['mat-outline-color', 'outlineColor'],
];

function textureThumbUrl(ref, slot) {
  if (!ref) return '';
  const normalized = normalizeTextureRef(ref, slot);
  if (!normalized) return '';
  if (normalized.dataUrl) return normalized.dataUrl;
  const key = textureRefKey(normalized, slot) + '|thumb';
  if (thumbCache.has(key)) return thumbCache.get(key);
  let url = '';
  try {
    if (normalized.source === 'procedural') {
      url = proceduralTexturePngDataUrl({ ...normalized.procedural,
        width: 72, height: 72 });
    } else if (normalized.source === 'atlas') {
      const tile = normalized.atlas.tiles.find((t) => t.id === normalized.region?.id) ||
        normalized.atlas.tiles[0];
      if (tile?.kind) {
        url = proceduralTexturePngDataUrl({ kind: tile.kind,
          channel: tile.channel || slot, seed: tile.seed,
          scale: tile.scale, width: 72, height: 72 });
      }
    } else if (normalized.source === 'array') {
      const layer = normalized.array.layers[normalized.layer];
      if (layer?.kind) {
        url = proceduralTexturePngDataUrl({ kind: layer.kind,
          channel: layer.channel || slot, seed: layer.seed,
          width: 72, height: 72 });
      }
    }
  } catch { url = ''; }
  thumbCache.set(key, url);
  return url;
}

function describeTextureRef(ref, slot) {
  if (!ref) return 'empty';
  const n = normalizeTextureRef(ref, slot);
  if (!n) return 'invalid';
  const dims = n.width && n.height ? `${n.width}×${n.height}` : 'auto';
  if (n.source === 'procedural') {
    return `${n.procedural.kind} · ${n.procedural.channel} · seed ${n.procedural.seed} · ${dims}`;
  }
  if (n.source === 'atlas') return `atlas tile "${n.region?.id || 'tile'}" · ${dims}`;
  if (n.source === 'array') return `texture array layer ${n.layer} · ${dims}`;
  if (n.source === 'embedded') return `${n.format || 'image'} upload · ${dims} · ${n.colorSpace}`;
  if (n.source === 'external') return `external ${n.uri} · ${n.colorSpace}`;
  return `${n.source} · ${dims}`;
}

function buildMapSlots() {
  const host = $('mat-map-slots');
  host.innerHTML = '';
  for (const slot of TEXTURE_SLOTS) {
    const row = document.createElement('div');
    row.className = 'list-item';
    row.dataset.slot = slot;
    row.style.alignItems = 'stretch';
    row.innerHTML = `
      <img alt="${slot} thumbnail" width="44" height="44"
        style="border:1px solid var(--line2);border-radius:5px;object-fit:cover;background:#100d22">
      <div class="grow" style="display:grid;gap:3px">
        <div class="row" style="justify-content:space-between">
          <b style="text-transform:capitalize">${slot}</b>
          <span class="muted small" data-role="status">empty</span>
        </div>
        <div class="muted small" data-role="desc"
          style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">—</div>
        <div class="row">
          <label class="small">Strength</label>
          <input type="range" data-role="strength" min="0" max="2" step="0.01"
            value="1" style="flex:1">
          <span class="small" data-role="strength-v">1.00</span>
        </div>
        <div class="row wrap">
          <button data-role="upload">Upload</button>
          <button data-role="clear">Clear</button>
          <button data-role="select">Sampling</button>
        </div>
      </div>`;
    row.addEventListener('click', () => {
      activeMapSlot = slot;
      refreshMapSlots();
      refreshSampling();
    });
    row.querySelector('[data-role="upload"]').addEventListener('click', (e) => {
      e.stopPropagation();
      uploadSlot = slot;
      activeMapSlot = slot;
      $('file-texture').click();
    });
    row.querySelector('[data-role="clear"]').addEventListener('click', (e) => {
      e.stopPropagation();
      if (!selected?.material) return;
      materialCommand(`clear ${slot} map`, selected, (mat) => {
        mat.maps[slot] = null;
      });
      log(`Cleared ${slot} map on ${selected.name}.`);
    });
    row.querySelector('[data-role="select"]').addEventListener('click', (e) => {
      e.stopPropagation();
      activeMapSlot = slot;
      refreshMapSlots();
      refreshSampling();
    });
    const strength = row.querySelector('[data-role="strength"]');
    let beforeStrength = null;
    strength.addEventListener('pointerdown', () => {
      beforeStrength = selected?.material
        ? serializeMaterial(selected.material) : null;
    });
    strength.addEventListener('input', () => {
      if (!selected?.material) return;
      ensureOwnMaterial(selected).mapStrengths[slot] =
        parseFloat(strength.value);
      row.querySelector('[data-role="strength-v"]').textContent =
        parseFloat(strength.value).toFixed(2);
    });
    strength.addEventListener('change', () => {
      if (!beforeStrength || !selected?.material) return;
      const entity = selected;
      const before = beforeStrength;
      const after = serializeMaterial(entity.material);
      beforeStrength = null;
      history.record({
        label: `${slot} strength ${entity.name}`,
        undo() {
          const t = world.entities.get(entity.id);
          if (t) t.material = material(JSON.parse(JSON.stringify(before)));
          refreshMaterial();
        },
        redo() {
          const t = world.entities.get(entity.id);
          if (t) t.material = material(JSON.parse(JSON.stringify(after)));
          refreshMaterial();
        },
      });
      refreshToolbar();
    });
    row.addEventListener('dragover', (e) => {
      e.preventDefault();
      row.style.outline = '1px solid var(--gold)';
    });
    row.addEventListener('dragleave', () => { row.style.outline = ''; });
    row.addEventListener('drop', async (e) => {
      e.preventDefault();
      row.style.outline = '';
      const file = [...(e.dataTransfer?.files || [])][0];
      if (file) await importTextureFile(file, slot);
    });
    host.appendChild(row);
  }
}

function refreshMapSlots() {
  const mat = selected?.material;
  for (const row of $('mat-map-slots').children) {
    const slot = row.dataset.slot;
    const ref = mat?.maps?.[slot] || null;
    row.style.outline = slot === activeMapSlot
      ? '1px solid var(--gold)' : '';
    const img = row.querySelector('img');
    const url = textureThumbUrl(ref, slot);
    if (url) { img.src = url; img.style.visibility = 'visible'; }
    else { img.removeAttribute('src'); img.style.visibility = 'hidden'; }
    row.querySelector('[data-role="desc"]').textContent =
      describeTextureRef(ref, slot);
    const status = ref ? renderer.textureStatus(ref, slot) : 'empty';
    row.querySelector('[data-role="status"]').textContent = status;
    const strength = mat?.mapStrengths?.[slot] ?? 1;
    row.querySelector('[data-role="strength"]').value = strength;
    row.querySelector('[data-role="strength-v"]').textContent =
      Number(strength).toFixed(2);
    row.querySelectorAll('button,input').forEach((el) => {
      el.disabled = !mat;
    });
  }
}

function refreshSampling() {
  const ref = selected?.material?.maps?.[activeMapSlot];
  const n = ref ? normalizeTextureRef(ref, activeMapSlot) : null;
  const ids = ['mat-sample-filter', 'mat-sample-wrap-s', 'mat-sample-wrap-t',
    'mat-sample-colorspace', 'mat-sample-aniso', 'mat-sample-mipmaps'];
  ids.forEach((id) => { $(id).disabled = !n; });
  if (!n) return;
  $('mat-sample-filter').value = n.filter;
  $('mat-sample-wrap-s').value = n.wrapS;
  $('mat-sample-wrap-t').value = n.wrapT;
  $('mat-sample-colorspace').value = n.colorSpace;
  $('mat-sample-aniso').value = n.anisotropy;
  $('mat-sample-aniso-v').textContent = `${n.anisotropy}×`;
  $('mat-sample-mipmaps').checked = n.generateMipmaps;
}

function refreshPresetList() {
  const query = ($('mat-preset-search').value || '').toLowerCase();
  const list = $('mat-preset-list');
  const previous = list.value;
  list.innerHTML = '';
  for (const preset of MATERIAL_PRESETS) {
    if (query && !`${preset.name} ${preset.category}`.toLowerCase()
      .includes(query)) continue;
    const option = document.createElement('option');
    option.value = preset.id;
    option.textContent = `${preset.name} — ${preset.category}`;
    option.draggable = true;
    list.appendChild(option);
  }
  if ([...list.options].some((o) => o.value === previous)) {
    list.value = previous;
  } else if (list.options.length) {
    list.selectedIndex = 0;
  }
}

function refreshTextureLibrary() {
  const host = $('texture-library');
  host.innerHTML = '';
  if (!textureLibrary.length) {
    host.innerHTML = '<div class="muted small">No imported textures yet. ' +
      'Import PNG/JPEG/WebP or drop files on a channel.</div>';
  }
  textureLibrary.forEach((ref, index) => {
    const item = document.createElement('div');
    item.className = 'list-item';
    const img = document.createElement('img');
    img.width = 36; img.height = 36;
    img.alt = ref.name || 'texture';
    img.style.cssText = 'border:1px solid var(--line2);border-radius:5px;object-fit:cover';
    const url = textureThumbUrl(ref, 'albedo');
    if (url) img.src = url;
    const label = document.createElement('span');
    label.className = 'grow small';
    label.textContent = `${ref.name || 'texture'} · ` +
      describeTextureRef(ref, 'albedo');
    const assign = document.createElement('button');
    assign.textContent = `→ ${activeMapSlot}`;
    assign.title = `Assign to the ${activeMapSlot} channel`;
    assign.addEventListener('click', () => assignTextureToSlot(ref, activeMapSlot));
    const remove = document.createElement('button');
    remove.textContent = '✕';
    remove.title = 'Remove from library (materials keep their copy)';
    remove.addEventListener('click', () => {
      textureLibrary.splice(index, 1);
      refreshTextureLibrary();
    });
    item.append(img, label, assign, remove);
    host.appendChild(item);
  });
  refreshTextureDiagnostics();
}

function refreshTextureDiagnostics() {
  const stats = renderer.textureStats();
  $('texture-diagnostics').textContent =
    `${stats.count} GPU textures · estimated ${formatBytes(stats.totalBytes)} ` +
    `of ${formatBytes(stats.budgetBytes)} budget` +
    (stats.overBudget ? ' · OVER BUDGET (active set protected)' : '') +
    ` · ${stats.pending} loading · ${stats.failed} failed · ` +
    `${stats.evictions} evictions · anisotropy ≤${stats.maxAnisotropy}× · ` +
    `context restores ${stats.contextRestores}`;
}

function assignTextureToSlot(ref, slot) {
  if (!selected?.material) {
    log('Select an entity with a material before assigning a texture.', 'err');
    return false;
  }
  const descriptor = normalizeTextureRef(ref, slot);
  materialCommand(`assign ${slot} map`, selected, (mat) => {
    mat.maps[slot] = descriptor;
  });
  log(`Assigned ${descriptor.name} to ${slot} on ${selected.name}.`, 'ok');
  return true;
}

async function importTextureFile(file, slot = null) {
  try {
    const descriptor = await prepareImageTexture(file, {
      slot: slot || 'albedo',
      maxDimension: PROFILES[profileName].maxTextureDimension,
      licensing: {
        license: 'User-imported asset — verify rights before distribution',
        provenance: `Imported in Ascendant Studio from ${file.name}`,
      },
    });
    textureLibrary.push(descriptor);
    refreshTextureLibrary();
    if (slot) assignTextureToSlot(descriptor, slot);
    log(`Imported texture ${file.name}: ${descriptor.format.toUpperCase()} ` +
      `${descriptor.width}×${descriptor.height} → library` +
      (slot ? ` + ${slot} channel.` : '.'), 'ok');
    return descriptor;
  } catch (err) {
    log(`Texture import rejected (${file.name}): ${err.message}`, 'err');
    return null;
  }
}

function refreshMaterial() {
  const e = selected;
  const mat = e?.material;
  const ids = [...MAT_RANGES.map(([id]) => id), ...MAT_COLORS.map(([id]) => id),
    'mat-outline', 'mat-double-sided', 'mat-name', 'mat-surface-style',
    'mat-alpha-mode', 'mat-uv-repeat-x', 'mat-uv-repeat-y',
    'mat-uv-offset-x', 'mat-uv-offset-y', 'mat-uv-rotation',
    'btn-mat-apply-preset', 'btn-mat-duplicate-preset', 'btn-mat-duplicate',
    'btn-mat-drag', 'btn-mat-export', 'btn-proc-assign'];
  ids.forEach((id) => { if ($(id)) $(id).disabled = !mat; });
  $('mat-meta').textContent = !e
    ? 'Select an entity with a material.'
    : !mat ? `${e.name} has no material (group entity).`
    : `Material "${mat.name}" on ${e.name}. Editing clones shared materials. ` +
      'Preview and scene update immediately.';
  if (mat) {
    for (const [id, field, fmt] of MAT_RANGES) {
      setField(id, mat[field]);
      $(`${id}-v`).textContent = fmt(mat[field]);
    }
    for (const [id, field] of MAT_COLORS) setField(id, rgbToHex(mat[field]));
    $('mat-outline').checked = mat.outline !== false;
    $('mat-double-sided').checked = !!mat.doubleSided;
    setField('mat-name', mat.name);
    $('mat-surface-style').value = mat.surfaceStyle;
    $('mat-alpha-mode').value = mat.alphaMode || 'opaque';
    setField('mat-uv-repeat-x', mat.uvTransform.repeat[0]);
    setField('mat-uv-repeat-y', mat.uvTransform.repeat[1]);
    setField('mat-uv-offset-x', mat.uvTransform.offset[0]);
    setField('mat-uv-offset-y', mat.uvTransform.offset[1]);
    const deg = Math.round(mat.uvTransform.rotation * 180 / Math.PI);
    setField('mat-uv-rotation', deg);
    $('mat-uv-rotation-v').textContent = `${deg}°`;
  }
  refreshMapSlots();
  refreshSampling();
  refreshTextureDiagnostics();
}

function bindMaterial() {
  buildMapSlots();
  refreshPresetList();
  // Procedural editor options.
  const kindSelect = $('proc-kind');
  for (const kind of PROCEDURAL_TEXTURE_KINDS) {
    const option = document.createElement('option');
    option.value = kind;
    option.textContent = kind;
    kindSelect.appendChild(option);
  }
  kindSelect.value = 'carved-stone';
  const channelSelect = $('proc-channel');
  for (const slot of TEXTURE_SLOTS) {
    const option = document.createElement('option');
    option.value = slot;
    option.textContent = slot;
    channelSelect.appendChild(option);
  }
  const proceduralOptions = () => ({
    kind: kindSelect.value,
    channel: channelSelect.value,
    seed: parseInt($('proc-seed').value, 10) || 0,
    scale: parseFloat($('proc-scale').value),
    contrast: parseFloat($('proc-contrast').value),
    detail: parseFloat($('proc-detail').value),
    width: parseInt($('proc-size').value, 10),
    height: parseInt($('proc-size').value, 10),
  });
  const refreshProceduralPreview = () => {
    $('proc-scale-v').textContent = parseFloat($('proc-scale').value).toFixed(2);
    $('proc-contrast-v').textContent =
      parseFloat($('proc-contrast').value).toFixed(2);
    $('proc-detail-v').textContent = parseFloat($('proc-detail').value).toFixed(2);
    try {
      $('proc-preview').src = proceduralTexturePngDataUrl({
        ...proceduralOptions(), width: 96, height: 96 });
    } catch (err) {
      log(`Procedural preview failed: ${err.message}`, 'err');
    }
  };
  for (const id of ['proc-kind', 'proc-channel', 'proc-size', 'proc-seed',
      'proc-scale', 'proc-contrast', 'proc-detail']) {
    $(id).addEventListener('input', refreshProceduralPreview);
    $(id).addEventListener('change', refreshProceduralPreview);
  }
  refreshProceduralPreview();
  $('btn-proc-assign').addEventListener('click', () => {
    const opts = proceduralOptions();
    assignTextureToSlot(proceduralTextureRef(opts.kind, opts.channel, opts),
      activeMapSlot);
  });
  $('btn-proc-export').addEventListener('click', () => {
    const opts = proceduralOptions();
    const a = document.createElement('a');
    a.href = proceduralTexturePngDataUrl(opts);
    a.download = `${opts.kind}-${opts.channel}-seed${opts.seed}.png`;
    document.body.appendChild(a); a.click(); a.remove();
    log(`Exported procedural texture ${a.download}.`, 'ok');
  });

  // Ranges + colours (immediate scene feedback, undo on release).
  for (const [id, field, fmt] of MAT_RANGES) {
    const el = $(id);
    let before = null;
    const capture = () => {
      if (selected?.material) before = { entity: selected, value: selected.material[field] };
    };
    el.addEventListener('pointerdown', capture);
    el.addEventListener('focus', capture);
    el.addEventListener('input', () => {
      if (!selected?.material) return;
      if (!before) capture();
      ensureOwnMaterial(selected)[field] = parseFloat(el.value);
      $(`${id}-v`).textContent = fmt(parseFloat(el.value));
    });
    el.addEventListener('change', () => {
      if (!before || !selected?.material) return;
      const { entity, value: start } = before;
      const after = entity.material[field];
      before = null;
      if (start === after) return;
      history.record({
        label: `material ${field} ${entity.name}`,
        undo() { const t = world.entities.get(entity.id); if (t?.material) ensureOwnMaterial(t)[field] = start; refreshMaterial(); },
        redo() { const t = world.entities.get(entity.id); if (t?.material) ensureOwnMaterial(t)[field] = after; refreshMaterial(); },
      });
      refreshToolbar();
    });
  }
  for (const [id, field] of MAT_COLORS) {
    const el = $(id);
    let before = null;
    el.addEventListener('focus', () => {
      if (selected?.material) before = { entity: selected, value: [...selected.material[field]] };
    });
    el.addEventListener('input', () => {
      if (!selected?.material) return;
      if (!before) before = { entity: selected, value: [...selected.material[field]] };
      const rgb = hexToRgb(el.value);
      if (rgb) ensureOwnMaterial(selected)[field] = rgb;
    });
    el.addEventListener('change', () => {
      if (!before || !selected?.material) return;
      const { entity, value: start } = before;
      const after = [...entity.material[field]];
      before = null;
      history.record({
        label: `material ${field} ${entity.name}`,
        undo() { const t = world.entities.get(entity.id); if (t?.material) ensureOwnMaterial(t)[field] = [...start]; refreshMaterial(); },
        redo() { const t = world.entities.get(entity.id); if (t?.material) ensureOwnMaterial(t)[field] = [...after]; refreshMaterial(); },
      });
      refreshToolbar();
    });
  }
  const bindToggle = (id, field, invert = false) => {
    $(id).addEventListener('change', () => {
      if (!selected?.material) return;
      const entity = selected;
      const after = invert ? !$(id).checked : $(id).checked;
      materialCommand(`material ${field} ${entity.name}`, entity,
        (mat) => { mat[field] = after; });
    });
  };
  bindToggle('mat-outline', 'outline');
  bindToggle('mat-double-sided', 'doubleSided');
  $('mat-surface-style').addEventListener('change', () => {
    if (!selected?.material) return;
    materialCommand('surface style', selected,
      (mat) => { mat.surfaceStyle = $('mat-surface-style').value; });
  });
  $('mat-alpha-mode').addEventListener('change', () => {
    if (!selected?.material) return;
    materialCommand('alpha mode', selected,
      (mat) => { mat.alphaMode = $('mat-alpha-mode').value; });
  });
  $('mat-name').addEventListener('change', () => {
    if (!selected?.material) return;
    materialCommand('rename material', selected,
      (mat) => { mat.name = $('mat-name').value || mat.name; });
  });
  // UV transform numbers.
  const uvFields = [
    ['mat-uv-repeat-x', (t, v) => { t.repeat[0] = Math.max(0.01, v); }],
    ['mat-uv-repeat-y', (t, v) => { t.repeat[1] = Math.max(0.01, v); }],
    ['mat-uv-offset-x', (t, v) => { t.offset[0] = v; }],
    ['mat-uv-offset-y', (t, v) => { t.offset[1] = v; }],
  ];
  for (const [id, write] of uvFields) {
    $(id).addEventListener('input', () => {
      if (!selected?.material) return;
      const value = parseFloat($(id).value);
      if (Number.isFinite(value)) {
        write(ensureOwnMaterial(selected).uvTransform, value);
      }
    });
    $(id).addEventListener('change', () => refreshMaterial());
  }
  $('mat-uv-rotation').addEventListener('input', () => {
    if (!selected?.material) return;
    const deg = parseFloat($('mat-uv-rotation').value);
    ensureOwnMaterial(selected).uvTransform.rotation = deg * Math.PI / 180;
    $('mat-uv-rotation-v').textContent = `${deg}°`;
  });

  // Sampling controls edit the active channel descriptor.
  const samplingEdit = (mutate) => {
    if (!selected?.material?.maps?.[activeMapSlot]) return;
    materialCommand(`sampling ${activeMapSlot}`, selected, (mat) => {
      const ref = normalizeTextureRef(mat.maps[activeMapSlot], activeMapSlot);
      mutate(ref);
      mat.maps[activeMapSlot] = ref;
    });
  };
  $('mat-sample-filter').addEventListener('change', () =>
    samplingEdit((ref) => { ref.filter = $('mat-sample-filter').value; }));
  $('mat-sample-wrap-s').addEventListener('change', () =>
    samplingEdit((ref) => { ref.wrapS = $('mat-sample-wrap-s').value; }));
  $('mat-sample-wrap-t').addEventListener('change', () =>
    samplingEdit((ref) => { ref.wrapT = $('mat-sample-wrap-t').value; }));
  $('mat-sample-colorspace').addEventListener('change', () =>
    samplingEdit((ref) => { ref.colorSpace = $('mat-sample-colorspace').value; }));
  $('mat-sample-mipmaps').addEventListener('change', () =>
    samplingEdit((ref) => { ref.generateMipmaps = $('mat-sample-mipmaps').checked; }));
  $('mat-sample-aniso').addEventListener('input', () => {
    $('mat-sample-aniso-v').textContent = `${$('mat-sample-aniso').value}×`;
    if (!selected?.material?.maps?.[activeMapSlot]) return;
    const mat = ensureOwnMaterial(selected);
    const ref = normalizeTextureRef(mat.maps[activeMapSlot], activeMapSlot);
    ref.anisotropy = parseInt($('mat-sample-aniso').value, 10);
    mat.maps[activeMapSlot] = ref;
  });

  // Presets.
  $('mat-preset-search').addEventListener('input', refreshPresetList);
  const applyPreset = (presetId, duplicate = false) => {
    if (!selected?.material || !presetId) return;
    materialCommand(`${duplicate ? 'duplicate' : 'apply'} preset ${presetId}`,
      selected, (mat) => {
        const preset = createMaterialPreset(presetId);
        const name = duplicate ? `${preset.name} copy` : preset.name;
        Object.assign(mat, serializeMaterial(preset), { name });
        mat.maps = preset.maps;
        mat.mapStrengths = preset.mapStrengths;
        mat.uvTransform = preset.uvTransform;
      });
    log(`${duplicate ? 'Duplicated' : 'Applied'} preset ${presetId} ` +
      `on ${selected.name}.`, 'ok');
  };
  $('btn-mat-apply-preset').addEventListener('click', () =>
    applyPreset($('mat-preset-list').value));
  $('btn-mat-duplicate-preset').addEventListener('click', () =>
    applyPreset($('mat-preset-list').value, true));
  $('mat-preset-list').addEventListener('dblclick', () =>
    applyPreset($('mat-preset-list').value));
  $('mat-preset-list').addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('text/trigame-preset', $('mat-preset-list').value);
    e.dataTransfer.effectAllowed = 'copy';
  });
  $('btn-mat-duplicate').addEventListener('click', () => {
    if (!selected?.material) return;
    materialCommand('duplicate material', selected, (mat) => {
      mat.name = `${mat.name} copy`;
    });
    log(`Material duplicated as "${selected.material.name}".`, 'ok');
  });
  $('btn-mat-drag').addEventListener('dragstart', (e) => {
    if (!selected?.material) return;
    e.dataTransfer.setData('text/trigame-material',
      JSON.stringify(serializeMaterial(selected.material)));
    e.dataTransfer.effectAllowed = 'copy';
  });
  $('btn-mat-export').addEventListener('click', () => {
    if (!selected?.material) return;
    const pkg = exportMaterialPackage(selected.material);
    download(`${pkg.id}.json`, JSON.stringify(pkg, null, 2));
    log(`Exported material package ${pkg.id} ` +
      `(${Object.keys(pkg.contents.textures).length} texture assets).`, 'ok');
  });
  $('btn-mat-import').addEventListener('click', () => $('file-material').click());
  $('file-material').addEventListener('change', async () => {
    const file = $('file-material').files[0];
    $('file-material').value = '';
    if (!file) return;
    try {
      const json = JSON.parse(await file.text());
      let imported;
      if (json.schema === 'trigame-ascendant-package') {
        imported = importMaterialPackage(json).material;
      } else if (json.baseColor || json.maps) {
        imported = material(json);
      } else {
        throw new Error('not a material package or material definition');
      }
      if (!selected?.material) {
        log('Material imported but no entity selected to receive it.', 'err');
        return;
      }
      materialCommand(`import material ${imported.name}`, selected, (mat) => {
        Object.assign(mat, serializeMaterial(imported));
        mat.maps = imported.maps;
        mat.mapStrengths = imported.mapStrengths;
        mat.uvTransform = imported.uvTransform;
      });
      log(`Imported material "${imported.name}" onto ${selected.name}.`, 'ok');
    } catch (err) {
      log(`Material import rejected: ${err.message}`, 'err');
    }
  });

  // Texture uploads / library / budget.
  $('file-texture').addEventListener('change', async () => {
    const file = $('file-texture').files[0];
    $('file-texture').value = '';
    if (file) await importTextureFile(file, uploadSlot);
  });
  $('btn-texture-import').addEventListener('click', () =>
    $('file-texture-library').click());
  $('file-texture-library').addEventListener('change', async () => {
    const files = [...$('file-texture-library').files];
    $('file-texture-library').value = '';
    for (const file of files) await importTextureFile(file, null);
  });
  $('texture-budget').addEventListener('change', () => {
    renderer.setTextureBudget(parseInt($('texture-budget').value, 10));
    log(`Texture budget set to ${formatBytes(renderer.textureStats().budgetBytes)}.`);
    refreshTextureDiagnostics();
  });
  $('btn-texture-evict').addEventListener('click', () => {
    const evicted = renderer.disposeTextures({ onlyUnreferenced: true });
    log(`Evicted ${evicted} unused GPU texture(s).`, 'ok');
    refreshTextureDiagnostics();
    refreshMapSlots();
  });
  const editor = $('material-editor');
  editor.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
  });
  editor.addEventListener('drop', async (e) => {
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return;
    e.preventDefault();
    for (const file of files) await importTextureFile(file, activeMapSlot);
  });
  // Drag-and-drop assignment onto the viewport.
  const viewport = $('viewport-wrap');
  viewport.addEventListener('dragover', (e) => {
    const types = e.dataTransfer?.types || [];
    if (types.includes('text/trigame-preset') ||
        types.includes('text/trigame-material') || types.includes('Files')) {
      e.preventDefault();
    }
  });
  viewport.addEventListener('drop', async (e) => {
    const presetId = e.dataTransfer.getData('text/trigame-preset');
    const materialJson = e.dataTransfer.getData('text/trigame-material');
    const files = [...(e.dataTransfer?.files || [])];
    if (!presetId && !materialJson && !files.length) return;
    e.preventDefault();
    if (!selected?.material) {
      log('Drop ignored: select an entity with a material first.', 'err');
      return;
    }
    if (presetId) applyPreset(presetId);
    else if (materialJson) {
      const imported = material(JSON.parse(materialJson));
      materialCommand(`assign material ${imported.name}`, selected, (mat) => {
        Object.assign(mat, serializeMaterial(imported));
        mat.maps = imported.maps;
        mat.mapStrengths = imported.mapStrengths;
        mat.uvTransform = imported.uvTransform;
      });
      log(`Assigned material "${imported.name}" to ${selected.name}.`, 'ok');
    } else if (files.length) {
      await importTextureFile(files[0], 'albedo');
    }
  });
  refreshTextureLibrary();
}

/** Live material preview: second renderer, same shader/material objects. */
function renderMaterialPreview(now) {
  const canvas = $('mat-preview');
  if (!canvas) return;
  if (!previewRenderer) {
    try {
      previewRenderer = new Renderer(canvas,
        { textureBudgetBytes: 64 * 1024 * 1024 });
    } catch {
      return;
    }
  }
  const mat = selected?.material || createMaterialPreset('violet-carved-stone');
  const kind = $('mat-preview-geometry').value;
  let geometry = previewGeometries[kind] || previewGeometries.sphere;
  let scaleVec = [1.55, 1.55, 1.55];
  let y = 0.95;
  if (kind === 'plane') { scaleVec = [1.9, 1.9, 0.08]; y = 1.05; }
  if (kind === 'selected' && selected?.geometry) {
    geometry = selected.geometry;
    const bounds = geometryBounds(geometry);
    const size = Math.max(bounds.size[0], bounds.size[1], bounds.size[2], 0.001);
    const k = 1.7 / size;
    scaleVec = [k, k, k];
    y = 0.25 + (bounds.size[1] * k) / 2 - bounds.center[1] * k;
  }
  if ($('mat-preview-spin').checked) previewAngle += 0.008;
  const light = LAB_LIGHTING[$('mat-preview-lighting').value] || LAB_LIGHTING.dusk;
  const previewWorld = new World();
  previewWorld.createEntity('preview-ground', {
    geometry: previewGeometries.plane, material: previewGroundMaterial,
    position: [0, -0.06, 0], scale: [7, 0.12, 7], castShadow: false,
  });
  previewWorld.createEntity('preview-subject', {
    geometry, material: mat, position: [0, y, 0], scale: scaleVec,
    quaternion: qAxisAngle([0, 1, 0], previewAngle),
  });
  previewRenderer.resize(canvas.width, canvas.height);
  const eye = [2.6, 1.9, 3.6];
  previewRenderer.render(previewWorld.updateTransforms(), {
    pos: eye,
    view: mLookAt(eye, [0, 0.85, 0], [0, 1, 0]),
    proj: mPerspective(0.9, canvas.width / canvas.height, 0.1, 60),
  }, {
    time: now / 1000,
    lightDir: light.lightDir, fogColor: light.fogColor, fogDensity: 0.004,
    exposure: light.exposure, skyZenith: light.skyZenith,
    skyHorizon: light.skyHorizon, skyColor: light.skyColor,
    groundColor: light.groundColor, fillColor: light.fillColor,
    shadows: true, shadowSize: 512, shadowExtent: 4, shadowRadius: 1.4,
    shadowFocus: [0, 0.5, 0], outlines: true, bloom: true,
    bloomStrength: 0.4, msaaSamples: 4,
    pointLights: [{ position: [2, 2.4, 2], color: [0.3, 0.7, 0.9],
      radius: 8, intensity: 0.8 }],
  });
}

// ---------------------------------------------------------------- environment
function refreshEnvironment() {
  setField('env-azimuth', environment.lightAzimuth);
  $('env-azimuth-v').textContent = `${environment.lightAzimuth}°`;
  setField('env-elevation', environment.lightElevation);
  $('env-elevation-v').textContent = `${environment.lightElevation}°`;
  setField('env-fog-color', rgbToHex(environment.fogColor));
  setField('env-fog', environment.fogDensity);
  $('env-fog-v').textContent = environment.fogDensity.toFixed(3);
  setField('env-exposure', environment.exposure);
  $('env-exposure-v').textContent = environment.exposure.toFixed(2);
  $('env-outlines').checked = environment.outlines;
  $('env-shadows').checked = environment.shadows;
  $('env-bloom').checked = environment.bloom;
  $('env-profile').value = profileName;
}
function bindEnvironment() {
  const range = (id, field, fmt) => {
    const el = $(id);
    let before = null;
    el.addEventListener('pointerdown', () => { before = environment[field]; });
    el.addEventListener('focus', () => { before = environment[field]; });
    el.addEventListener('input', () => {
      if (before === null) before = environment[field];
      environment[field] = parseFloat(el.value);
      $(`${id}-v`).textContent = fmt(environment[field]);
    });
    el.addEventListener('change', () => {
      if (before === null || before === environment[field]) return;
      const start = before, after = environment[field];
      before = null;
      history.record({
        label: `environment ${field}`,
        undo() { environment[field] = start; refreshEnvironment(); },
        redo() { environment[field] = after; refreshEnvironment(); },
      });
      refreshToolbar();
    });
  };
  range('env-azimuth', 'lightAzimuth', (v) => `${v}°`);
  range('env-elevation', 'lightElevation', (v) => `${v}°`);
  range('env-fog', 'fogDensity', (v) => v.toFixed(3));
  range('env-exposure', 'exposure', (v) => v.toFixed(2));
  $('env-fog-color').addEventListener('input', () => {
    const rgb = hexToRgb($('env-fog-color').value);
    if (rgb) environment.fogColor = rgb;
  });
  for (const [id, field] of [['env-outlines', 'outlines'],
      ['env-shadows', 'shadows'], ['env-bloom', 'bloom']]) {
    $(id).addEventListener('change', () => { environment[field] = $(id).checked; });
  }
  $('env-profile').addEventListener('change', () => {
    profileName = $('env-profile').value;
    log(`Quality profile: ${profileName}.`);
  });
}

// ---------------------------------------------------------------- overlays
const overlayMats = {
  highlight: material({ name: 'ov-highlight', baseColor: [0.95, 0.75, 0.25],
    diffuseBands: 0, emissiveColor: [0.9, 0.65, 0.15], emissiveStrength: 0.7,
    opacity: 0.16, outline: false }),
  axisX: material({ name: 'ov-x', baseColor: [0.85, 0.25, 0.3], diffuseBands: 0,
    emissiveColor: [0.8, 0.2, 0.25], emissiveStrength: 0.8, outline: false }),
  axisY: material({ name: 'ov-y', baseColor: [0.3, 0.8, 0.85], diffuseBands: 0,
    emissiveColor: [0.2, 0.7, 0.8], emissiveStrength: 0.8, outline: false }),
  axisZ: material({ name: 'ov-z', baseColor: [0.95, 0.75, 0.25], diffuseBands: 0,
    emissiveColor: [0.9, 0.65, 0.15], emissiveStrength: 0.8, outline: false }),
  'gizmo-x': material({ name: 'ov-gx', baseColor: [0.85, 0.25, 0.3],
    diffuseBands: 0, emissiveColor: [0.8, 0.2, 0.25],
    emissiveStrength: 0.9, outline: false }),
  'gizmo-y': material({ name: 'ov-gy', baseColor: [0.3, 0.8, 0.85],
    diffuseBands: 0, emissiveColor: [0.2, 0.7, 0.8],
    emissiveStrength: 0.9, outline: false }),
  'gizmo-z': material({ name: 'ov-gz', baseColor: [0.95, 0.75, 0.25],
    diffuseBands: 0, emissiveColor: [0.9, 0.65, 0.15],
    emissiveStrength: 0.9, outline: false }),
  'gizmo-center': material({ name: 'ov-gc', baseColor: [0.92, 0.92, 0.96],
    diffuseBands: 0, emissiveColor: [0.7, 0.7, 0.75],
    emissiveStrength: 0.7, outline: false }),
  gizmoHover: material({ name: 'ov-ghover', baseColor: [1, 1, 1],
    diffuseBands: 0, emissiveColor: [1, 0.95, 0.8],
    emissiveStrength: 1.6, outline: false }),
  grid: material({ name: 'ov-grid', baseColor: [0.35, 0.3, 0.55], diffuseBands: 0,
    opacity: 0.4, outline: false }),
  navBlocked: material({ name: 'ov-nav', baseColor: [0.8, 0.25, 0.3],
    diffuseBands: 0, emissiveColor: [0.7, 0.15, 0.2], emissiveStrength: 0.5,
    opacity: 0.45, outline: false }),
  navPath: material({ name: 'ov-path', baseColor: [0.95, 0.75, 0.25],
    diffuseBands: 0, emissiveColor: [0.9, 0.65, 0.15], emissiveStrength: 0.9,
    outline: false }),
  collision: material({ name: 'ov-collision', baseColor: [0.3, 0.8, 0.85],
    diffuseBands: 0, opacity: 0.10, outline: false }),
  trigger: material({ name: 'ov-trigger', baseColor: [0.95, 0.75, 0.25],
    diffuseBands: 0, emissiveColor: [0.9, 0.65, 0.15], emissiveStrength: 0.45,
    opacity: 0.18, outline: false }),
};
function transient(kind, mat, position, scaleVec, quaternion = [0, 0, 0, 1]) {
  return {
    geometry: geometryForKind(kind), material: mat, instanced: true,
    castShadow: false, visible: true,
    worldMatrix: mFromTRS(position, quaternion, scaleVec),
    worldPosition: [...position],
    worldRadius: length(scaleVec) / 2 + 0.5,
  };
}
function subtreeWorldAabb(entity) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let found = false;
  for (const e of descendants(entity)) {
    if (!e.geometry || !e.worldMatrix || e.visible === false) continue;
    found = true;
    const { min: lo, max: hi } = geometryBounds(e.geometry);
    for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]])
      for (const z of [lo[2], hi[2]]) {
        const p = mTransformPoint(e.worldMatrix, [x, y, z]);
        for (let a = 0; a < 3; a++) {
          min[a] = Math.min(min[a], p[a]);
          max[a] = Math.max(max[a], p[a]);
        }
      }
  }
  return found ? { min, max } : null;
}
function overlayDrawables(drawables) {
  const out = [];
  if ($('ov-grid').checked) {
    for (let i = -20; i <= 20; i += 2) {
      out.push(transient('box', overlayMats.grid, [i, 0.03, 0], [0.04, 0.04, 40]));
      out.push(transient('box', overlayMats.grid, [0, 0.03, i], [40, 0.04, 0.04]));
    }
  }
  if ($('ov-nav').checked) {
    SANCTUM_GRID.forEach((row, y) => {
      [...row].forEach((cell, x) => {
        if (cell !== '#') return;
        const [wx, , wz] = cellToWorld([x, y]);
        out.push(transient('box', overlayMats.navBlocked, [wx, 0.35, wz], [1.02, 0.7, 1.02]));
      });
    });
    for (const agent of sim.agents) {
      for (let i = agent.pathIndex; i < agent.path.length; i++) {
        const p = agent.path[i];
        out.push(transient('octahedron', overlayMats.navPath,
          [p[0], 0.95, p[2]], [0.28, 0.42, 0.28]));
      }
      const goal = cellToWorld(agent.goalCell);
      out.push(transient('torus', overlayMats.axisY, [goal[0], 0.25, goal[2]], [1.1, 1.1, 1.1]));
    }
  }
  if ($('ov-collision').checked) {
    for (const e of drawables.slice(0, 400)) {
      const aabb = subtreeWorldAabb(e);
      if (!aabb) continue;
      const size = sub(aabb.max, aabb.min).map((v) => Math.max(v, 0.02));
      const center = add(aabb.min, scale(size, 0.5));
      out.push(transient('box', overlayMats.collision, center, size));
    }
  }
  if ($('ov-triggers').checked) {
    for (const trigger of gameplay.triggers) {
      if (trigger.enabled === false) continue;
      out.push(transient('cylinder', overlayMats.trigger,
        [trigger.center[0], 0.25, trigger.center[2]],
        [trigger.radius * 2, 0.5, trigger.radius * 2]));
      out.push(transient('octahedron', overlayMats.navPath,
        [...trigger.center], [0.35, 0.6, 0.35]));
    }
  }
  if (selected && world.entities.has(selected.id)) {
    const aabb = subtreeWorldAabb(selected);
    if (aabb) {
      const size = sub(aabb.max, aabb.min).map((v) => Math.max(v + 0.12, 0.15));
      const center = add(aabb.min, scale(sub(aabb.max, aabb.min), 0.5));
      out.push(transient('box', overlayMats.highlight, center, size));
      // Selection edge frame (12 bars) — clearer than the fill alone.
      const t = 0.045;
      for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
        out.push(transient('box', overlayMats.axisZ,
          [center[0], center[1] + sy * size[1] / 2,
            center[2] + sz * size[2] / 2], [size[0], t, t]));
        out.push(transient('box', overlayMats.axisZ,
          [center[0] + sy * size[0] / 2, center[1],
            center[2] + sz * size[2] / 2], [t, size[1], t]));
        out.push(transient('box', overlayMats.axisZ,
          [center[0] + sy * size[0] / 2,
            center[1] + sz * size[1] / 2, center[2]], [t, t, size[2]]));
      }
      // Visual transform gizmo for the active tool. Handles are real
      // pick targets (see bindViewport); hover brightens the handle.
      if (tool !== 'view' && mode === 'edit') {
        const origin = selected.worldPosition || center;
        for (const handle of gizmoHandles(tool, origin, gizmoDistance())) {
          const mat = overlayMats[`gizmo-${handle.axis || 'center'}`] ||
            overlayMats.axisZ;
          const bright = hoveredGizmo === handle.id
            ? overlayMats.gizmoHover : mat;
          const len = handle.length;
          if (handle.kind === 'ring') {
            const quat = handle.axis === 'x'
              ? qAxisAngle([0, 1, 0], Math.PI / 2)
              : handle.axis === 'z'
                ? qAxisAngle([1, 0, 0], Math.PI / 2)
                : [0, 0, 0, 1];
            // Torus geometry lies in XZ (ring around Y) at radius 0.5.
            out.push(transient('torus', bright, origin,
              [len * 2, len * 2, len * 2], quat));
          } else if (handle.kind === 'center') {
            out.push(transient('octahedron', bright, origin,
              [0.34, 0.34, 0.34]));
          } else {
            const mid = add(origin, scale(handle.dir, len / 2));
            const shaftScale = handle.axis === 'x' ? [len, 0.06, 0.06]
              : handle.axis === 'y' ? [0.06, len, 0.06] : [0.06, 0.06, len];
            out.push(transient('box', mat, mid, shaftScale));
            if (handle.kind === 'arrow') {
              const quat = handle.axis === 'x'
                ? qAxisAngle([0, 0, 1], -Math.PI / 2)
                : handle.axis === 'z'
                  ? qAxisAngle([1, 0, 0], Math.PI / 2)
                  : [0, 0, 0, 1];
              out.push(transient('cone', bright, handle.tip,
                [0.34, 0.62, 0.34], quat));
            } else {
              out.push(transient('box', bright, handle.tip,
                [0.34, 0.34, 0.34]));
            }
          }
        }
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- agents + animation
const AGENT_WAYPOINTS = [[1, 1], [13, 1], [13, 7], [1, 7], [7, 3], [7, 5], [3, 4], [11, 4]];
function currentAgent() {
  const id = parseInt($('agent-select').value, 10);
  return sim.agents.find((a) => a.entity.id === id) || sim.agents[0] || null;
}
function refreshAgents() {
  const selectEl = $('agent-select');
  const previous = selectEl.value;
  selectEl.textContent = '';
  for (const agent of sim.agents) {
    const opt = document.createElement('option');
    opt.value = agent.entity.id;
    opt.textContent = agent.entity.name;
    selectEl.appendChild(opt);
  }
  if ([...selectEl.options].some((o) => o.value === previous)) selectEl.value = previous;
  const target = $('agent-target');
  if (!target.options.length) {
    AGENT_WAYPOINTS.forEach((cell, i) => {
      const opt = document.createElement('option');
      opt.value = i;
      opt.textContent = `waypoint ${i + 1} — cell (${cell[0]}, ${cell[1]})`;
      target.appendChild(opt);
    });
  }
  refreshAgentMeta();
}
function refreshAgentMeta() {
  const agent = currentAgent();
  if (!agent) { $('agent-meta').textContent = 'No agents in this scene.'; return; }
  $('agent-meta').textContent =
    `${agent.entity.name} · FSM state: ${agent.state || 'seek'} · ` +
    `target cell (${agent.goalCell[0]}, ${agent.goalCell[1]}) · ` +
    `path ${Math.max(0, agent.path.length - agent.pathIndex)} steps left · ` +
    `position (${agent.entity.position.map((v) => v.toFixed(1)).join(', ')})`;
  setField('agent-speed', agent.speed);
  $('agent-speed-v').textContent = `${agent.speed.toFixed(2)} m/s`;
}
function bindAgents() {
  $('agent-select').addEventListener('change', () => {
    const agent = currentAgent();
    if (agent) select(agent.entity);
    refreshAgentMeta();
  });
  const speed = $('agent-speed');
  let before = null;
  speed.addEventListener('pointerdown', () => { before = currentAgent()?.speed; });
  speed.addEventListener('input', () => {
    const agent = currentAgent();
    if (!agent) return;
    if (before === null) before = agent.speed;
    agent.speed = parseFloat(speed.value);
    agent.entity.components.agent.speed = agent.speed;
    $('agent-speed-v').textContent = `${agent.speed.toFixed(2)} m/s`;
  });
  speed.addEventListener('change', () => {
    const agent = currentAgent();
    if (!agent || before === null || before === agent.speed) return;
    const start = before, after = agent.speed;
    before = null;
    history.record({
      label: `agent speed ${agent.entity.name}`,
      undo() { agent.speed = start; agent.entity.components.agent.speed = start; refreshAgentMeta(); },
      redo() { agent.speed = after; agent.entity.components.agent.speed = after; refreshAgentMeta(); },
    });
    refreshToolbar();
  });
  $('btn-agent-retarget').addEventListener('click', () => {
    const agent = currentAgent();
    if (!agent) return;
    const goal = AGENT_WAYPOINTS[parseInt($('agent-target').value, 10)];
    const from = nearestFreeCell(worldToCell(
      agent.entity.position[0], agent.entity.position[2]));
    const path = astar(SANCTUM_GRID, from, goal);
    if (!path.length) {
      log(`Retarget refused: no A* path from (${from}) to (${goal}).`, 'err');
      return;
    }
    agent.cell = from;
    agent.goalCell = [...goal];
    agent.path = path.slice(1).map(cellToWorld);
    agent.pathIndex = 0;
    agent.state = 'seek';
    log(`${agent.entity.name} retargeted to cell (${goal[0]}, ${goal[1]}) — ` +
      `${agent.path.length} steps.`, 'ok');
    refreshAgentMeta();
  });
}
function currentFigure() {
  const id = parseInt($('anim-figure').value, 10);
  return sim.figures.find((f) => f.id === id) || sim.figures[0] || null;
}
function refreshFigures() {
  for (const selectId of ['anim-figure', 'rig-figure']) {
    const selectEl = $(selectId);
    if (!selectEl) continue;
    const previous = selectEl.value;
    const previousName = selectEl.selectedOptions[0]?.textContent;
    selectEl.textContent = '';
    for (const figure of sim.figures) {
      const opt = document.createElement('option');
      opt.value = figure.id;
      opt.textContent = figure.name;
      selectEl.appendChild(opt);
    }
    if ([...selectEl.options].some((o) => o.value === previous)) {
      selectEl.value = previous;
    } else {
      // Rig rebuilds replace the entity (new id, same name): follow it.
      const sameName = sim.figures.find((f) => f.name === previousName);
      if (sameName) selectEl.value = sameName.id;
    }
  }
  const figure = currentFigure();
  if (figure) {
    const speed = figure.components.figure.gaitSpeed ?? 1;
    setField('anim-speed', speed);
    $('anim-speed-v').textContent = `${speed.toFixed(2)}×`;
  }
  refreshClipOptions();
  refreshRigEditor();
}

// ------------------------------------------------------- animation timeline
const CHARACTER_CLIP_UI = {
  idle: { duration: 4, loop: true, arg: 'time' },
  walk: { duration: 1, loop: true, arg: 'phase' },
  run: { duration: 0.8, loop: true, arg: 'phase' },
  turn: { duration: 1.2, loop: true, arg: 'phase' },
  interact: { duration: 1.6, loop: false, arg: 'time' },
  talk: { duration: 1.6, loop: false, arg: 'time' },
  attack: { duration: 0.62, loop: false, arg: 'time' },
  block: { duration: 0.85, loop: false, arg: 'time' },
  hit: { duration: 0.7, loop: false, arg: 'time' },
};
function refreshClipOptions() {
  const selectEl = $('anim-clip');
  if (!selectEl) return;
  const previous = selectEl.value;
  selectEl.textContent = '';
  for (const name of Object.keys(CHARACTER_CLIP_UI)) {
    const opt = document.createElement('option');
    opt.value = `character:${name}`;
    opt.textContent = `Character · ${name}`;
    selectEl.appendChild(opt);
  }
  gltfInstances.forEach((instance, index) => {
    for (const clip of instance.animator.clips) {
      const opt = document.createElement('option');
      opt.value = `gltf:${index}:${clip.name}`;
      opt.textContent = `glTF · ${instance.root.name} · ${clip.name}`;
      selectEl.appendChild(opt);
    }
  });
  const wanted = timelineClip.kind === 'gltf'
    ? `gltf:${timelineClip.instance}:${timelineClip.name}`
    : `character:${timelineClip.name}`;
  selectEl.value = [...selectEl.options].some((o) => o.value === wanted)
    ? wanted : (previous || 'character:walk');
}
function setTimelineClipByValue(value) {
  const parts = value.split(':');
  if (parts[0] === 'gltf') {
    const instance = gltfInstances[Number(parts[1])];
    const clip = instance?.animator.clips
      .find((c) => c.name === parts.slice(2).join(':'));
    if (!instance || !clip) return false;
    timelineClip = { kind: 'gltf', instance: Number(parts[1]),
      name: clip.name };
    setTimelineClip(timeline,
      { duration: clip.duration || 1, loop: $('anim-loop').checked });
    instance.animator.play(clip.name,
      { loop: timeline.loop, speed: 1, fade: 0 });
  } else {
    const name = parts[1] || 'walk';
    const ui = CHARACTER_CLIP_UI[name];
    if (!ui) return false;
    timelineClip = { kind: 'character', name };
    setTimelineClip(timeline, { duration: ui.duration, loop: ui.loop });
    $('anim-loop').checked = ui.loop;
  }
  timeline.time = 0;
  applyTimelinePose();
  refreshTimelineUi();
  return true;
}
function applyTimelinePose() {
  if (timelineClip.kind === 'gltf') {
    const instance = gltfInstances[timelineClip.instance];
    if (!instance?.animator.current) return;
    instance.animator.current.time = timeline.time;
    instance.animator.current.loop = timeline.loop;
    instance.update(0, { updateTransforms: false });
    return;
  }
  const figure = currentFigure();
  if (!figure || mode !== 'edit') return;
  const name = timelineClip.name;
  if (name === 'walk') {
    applyGait(figure, timelineFraction(timeline));
    return;
  }
  const controller = getCharacterController(figure) ||
    attachCharacterController(figure);
  if (!controller) { applyGait(figure, timelineFraction(timeline)); return; }
  const ui = CHARACTER_CLIP_UI[name];
  const arg = ui.arg === 'phase' ? timelineFraction(timeline) : timeline.time;
  controller.applyPose(CHARACTER_CLIPS[name].sample(arg, controller.rig));
}
function drawTimelineRuler() {
  const canvasEl = $('anim-ruler');
  if (!canvasEl) return;
  const ctx = canvasEl.getContext('2d');
  const w = canvasEl.width, h = canvasEl.height;
  ctx.fillStyle = '#191b21';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#343743';
  ctx.fillStyle = '#9aa0b0';
  ctx.font = '9px system-ui';
  for (const tick of timelineTicks(timeline.duration)) {
    const x = tick.fraction * w;
    ctx.beginPath(); ctx.moveTo(x, h - 7); ctx.lineTo(x, h); ctx.stroke();
    ctx.fillText(tick.label, Math.min(x + 2, w - 34), 9);
  }
  const playhead = timelineFraction(timeline) * w;
  ctx.strokeStyle = '#c9a45c';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(playhead, 0); ctx.lineTo(playhead, h);
  ctx.stroke();
  ctx.lineWidth = 1;
}
function refreshTimelineUi() {
  $('anim-scrub').value = timelineFraction(timeline);
  $('anim-phase-v').textContent =
    `phase ${timelineFraction(timeline).toFixed(2)}`;
  $('anim-time-v').textContent =
    `${formatTime(timeline.time)} / ${formatTime(timeline.duration)}`;
  $('btn-anim-play').textContent = timeline.playing ? '⏸ Pause' : '▶ Play';
  drawTimelineRuler();
}
function bindAnimation() {
  $('anim-figure').addEventListener('change', () => {
    const figure = currentFigure();
    if (figure) { select(figure); applyTimelinePose(); }
    refreshFigures();
  });
  $('anim-clip').addEventListener('change', () =>
    setTimelineClipByValue($('anim-clip').value));
  $('btn-anim-play').addEventListener('click', () => {
    timeline.playing = !timeline.playing;
    if (timeline.playing && mode === 'play') {
      log('Timeline poses figures in edit mode; play mode animates ' +
        'via the simulation.');
    }
    refreshTimelineUi();
  });
  $('btn-anim-stop').addEventListener('click', () => {
    timeline.playing = false;
    timeline.time = 0;
    applyTimelinePose();
    refreshTimelineUi();
  });
  $('anim-loop').addEventListener('change', () => {
    timeline.loop = $('anim-loop').checked;
  });
  $('anim-scrub').addEventListener('input', () => {
    scrubTimeline(timeline, parseFloat($('anim-scrub').value));
    applyTimelinePose();
    refreshTimelineUi();
  });
  $('anim-ruler').addEventListener('pointerdown', (event) => {
    const rect = event.target.getBoundingClientRect();
    scrubTimeline(timeline,
      (event.clientX - rect.left) / rect.width);
    applyTimelinePose();
    refreshTimelineUi();
  });
  const speed = $('anim-speed');
  let before = null;
  speed.addEventListener('pointerdown', () => {
    before = currentFigure()?.components.figure.gaitSpeed ?? 1;
  });
  speed.addEventListener('input', () => {
    timeline.speed = parseFloat(speed.value);
    const figure = currentFigure();
    if (!figure) return;
    if (before === null) before = figure.components.figure.gaitSpeed ?? 1;
    figure.components.figure.gaitSpeed = parseFloat(speed.value);
    $('anim-speed-v').textContent = `${parseFloat(speed.value).toFixed(2)}×`;
  });
  speed.addEventListener('change', () => {
    const figure = currentFigure();
    if (!figure || before === null) return;
    const start = before, after = figure.components.figure.gaitSpeed;
    before = null;
    if (start === after) return;
    history.record({
      label: `gait speed ${figure.name}`,
      undo() { figure.components.figure.gaitSpeed = start; refreshFigures(); },
      redo() { figure.components.figure.gaitSpeed = after; refreshFigures(); },
    });
    refreshToolbar();
    markDirty();
  });
  setTimelineClipByValue('character:walk');
}

// ------------------------------------------------------------- rig editor
function currentRigFigure() {
  const id = parseInt($('rig-figure')?.value, 10);
  return sim.figures.find((f) => f.id === id) ||
    (selected?.components?.figure ? selected : null) ||
    sim.figures[0] || null;
}
/** Rebuild a character in place with a new rig, preserving identity
 *  (name, parent, transform, figure component fields, agent body). */
function rebuildFigure(figure, rigInput) {
  const rig = normalizeRig(rigInput);
  const parent = figure.parent || world.root;
  const index = parent.children.indexOf(figure);
  const oldFigure = { ...figure.components.figure };
  const controller = buildCharacter(world, {
    name: figure.name, rig, position: [...figure.position],
    phase: oldFigure.phase || 0, role: oldFigure.role || rig.style,
  });
  const root = controller.root;
  world.attach(root, parent);
  parent.children.splice(parent.children.indexOf(root), 1);
  parent.children.splice(Math.max(0, index), 0, root);
  root.quaternion = [...figure.quaternion];
  root.scale = [...figure.scale];
  root.visible = figure.visible;
  root.components.figure = { ...oldFigure, rig: serializeRig(rig) };
  controller.baseY = oldFigure.baseY ?? root.position[1];
  for (const agent of sim.agents) {
    if (agent.body?.root === figure) agent.body = controller;
  }
  removeEntity(world, figure);
  if (selected === figure) selected = root;
  rebindSim();
  refreshHierarchy();
  refreshInspector();
  refreshFigures();
  select(root);
  return root;
}
function applyRigChange(newRig, label, { record = true } = {}) {
  const figure = currentRigFigure();
  if (!figure) { reportError('Rig editor: no character in the scene.'); return null; }
  const before = normalizeRig(figure.components.figure.rig || {});
  const holder = { entity: figure };
  holder.entity = rebuildFigure(figure, newRig);
  const after = normalizeRig(newRig);
  if (record && JSON.stringify(before) !== JSON.stringify(after)) {
    history.record({
      label,
      undo() { holder.entity = rebuildFigure(holder.entity, before); },
      redo() { holder.entity = rebuildFigure(holder.entity, after); },
    });
    refreshToolbar();
  }
  markDirty();
  return holder.entity;
}
function refreshRigEditor() {
  const figure = currentRigFigure();
  const meta = $('rig-meta');
  if (!meta) return;
  if (!figure) {
    meta.textContent = 'No character in the scene — spawn a Character ' +
      'or Robot prefab to edit its rig.';
    return;
  }
  if ($('rig-figure').value !== String(figure.id)) {
    $('rig-figure').value = figure.id;
  }
  const rig = normalizeRig(figure.components.figure.rig || {});
  meta.textContent = `${figure.name} · ${rig.style} · rig v${rig.version} · ` +
    'edits rebuild live and are undoable.';
  if (document.activeElement !== $('rig-style')) {
    $('rig-style').value = rig.style;
  }
  document.querySelectorAll('#rig-sliders input[type=range]')
    .forEach((input) => {
      if (document.activeElement !== input) input.value = rig[input.dataset.key];
      input.nextElementSibling.textContent =
        Number(rig[input.dataset.key]).toFixed(2);
    });
  document.querySelectorAll('#rig-colors input[type=color]')
    .forEach((input) => {
      if (document.activeElement !== input) {
        input.value = rgbToHex(rig[input.dataset.key]);
      }
    });
  document.querySelectorAll('#rig-toggles input[type=checkbox]')
    .forEach((input) => { input.checked = !!rig[input.dataset.key]; });
}
function bindRigEditor() {
  const presetSelect = $('rig-preset');
  for (const id of rigPresetIds()) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = CHARACTER_RIG_PRESETS[id].label;
    presetSelect.appendChild(opt);
  }
  const sliders = $('rig-sliders');
  for (const field of RIG_FIELDS) {
    const row = document.createElement('div');
    row.className = 'field';
    const label = document.createElement('label');
    label.textContent = field.label;
    const input = document.createElement('input');
    input.type = 'range';
    input.min = field.min; input.max = field.max; input.step = field.step;
    input.dataset.key = field.key;
    input.title = `${field.label} (${field.min}–${field.max})`;
    const value = document.createElement('span');
    let before = null;
    input.addEventListener('pointerdown', () => {
      before = normalizeRig(currentRigFigure()?.components.figure.rig || {});
    });
    input.addEventListener('input', () => {
      const figure = currentRigFigure();
      if (!figure) return;
      if (!before) before = normalizeRig(figure.components.figure.rig || {});
      value.textContent = Number(input.value).toFixed(2);
      // Live rebuild without history; recorded once on release.
      rebuildFigure(figure, applyRigField(
        figure.components.figure.rig, field.key, parseFloat(input.value)));
    });
    input.addEventListener('change', () => {
      const figure = currentRigFigure();
      if (!figure || !before) return;
      const start = before;
      const after = normalizeRig(figure.components.figure.rig || {});
      before = null;
      if (JSON.stringify(start) === JSON.stringify(after)) return;
      const holder = { entity: figure };
      history.record({
        label: `rig ${field.label} ${figure.name}`,
        undo() { holder.entity = rebuildFigure(holder.entity, start); },
        redo() { holder.entity = rebuildFigure(holder.entity, after); },
      });
      refreshToolbar();
      markDirty();
    });
    row.append(label, input, value);
    sliders.appendChild(row);
  }
  const colors = $('rig-colors');
  for (const field of RIG_COLOR_FIELDS) {
    const row = document.createElement('div');
    row.className = 'field';
    const label = document.createElement('label');
    label.textContent = field.label;
    const input = document.createElement('input');
    input.type = 'color';
    input.dataset.key = field.key;
    input.title = `${field.label} colour`;
    input.addEventListener('change', () => {
      const figure = currentRigFigure();
      if (!figure) return;
      applyRigChange(applyRigField(figure.components.figure.rig,
        field.key, hexToRgb(input.value)), `rig ${field.label} colour`);
    });
    row.append(label, input, document.createElement('span'));
    colors.appendChild(row);
  }
  const toggles = $('rig-toggles');
  for (const field of RIG_TOGGLES) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.dataset.key = field.key;
    input.addEventListener('change', () => {
      const figure = currentRigFigure();
      if (!figure) return;
      applyRigChange(applyRigField(figure.components.figure.rig,
        field.key, input.checked), `rig ${field.label}`);
    });
    label.append(input, document.createTextNode(` ${field.label}`));
    toggles.appendChild(label);
  }
  $('rig-figure').addEventListener('change', () => {
    const figure = currentRigFigure();
    if (figure) select(figure);
    refreshRigEditor();
  });
  $('rig-style').addEventListener('change', () => {
    const figure = currentRigFigure();
    if (!figure) return;
    applyRigChange(applyRigField(figure.components.figure.rig,
      'style', $('rig-style').value), 'rig style');
  });
  $('btn-rig-apply-preset').addEventListener('click', () => {
    applyRigChange(characterRigPreset(presetSelect.value),
      `rig preset ${presetSelect.value}`);
    log(`Applied rig preset ${presetSelect.value}.`, 'ok');
  });
  $('btn-rig-export').addEventListener('click', () => {
    const figure = currentRigFigure();
    if (!figure) return;
    download(`${slug(figure.name)}-rig.json`,
      JSON.stringify(serializeRig(figure.components.figure.rig), null, 2));
    log(`Exported rig for ${figure.name}.`, 'ok');
  });
  $('btn-rig-import').addEventListener('click', () => $('file-rig').click());
  $('file-rig').addEventListener('change', async () => {
    const file = $('file-rig').files[0];
    $('file-rig').value = '';
    if (!file) return;
    try {
      const rig = normalizeRig(JSON.parse(await file.text()));
      applyRigChange(rig, `import rig ${file.name}`);
      log(`Imported rig from ${file.name}.`, 'ok');
    } catch (err) {
      reportError(`Rig import failed: ${err.message}`, 'rig');
    }
  });
}

// ---------------------------------------------------------------- gameplay panels
let gameplayCounter = 0;
function listItem(text, buttons) {
  const div = document.createElement('div');
  div.className = 'list-item';
  const span = document.createElement('span');
  span.className = 'grow';
  span.innerHTML = text;
  div.appendChild(span);
  for (const [label, fn, title] of buttons) {
    const button = document.createElement('button');
    button.textContent = label;
    if (title) button.title = title;
    button.addEventListener('click', fn);
    div.appendChild(button);
  }
  return div;
}
const esc = (s) => String(s).replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function gameplaySlice(label, mutate) {
  sliceCommand(label, () => gameplay, (v) => { gameplay = v; }, mutate);
  refreshGameplay();
}
function refreshGameplay() {
  const triggerList = $('trigger-list');
  triggerList.textContent = '';
  for (const trigger of gameplay.triggers) {
    const objective = gameplay.objectives.find((o) => o.id === trigger.objectiveId);
    triggerList.appendChild(listItem(
      `<b>${esc(trigger.name)}</b> <span class="muted">r=${trigger.radius} · ` +
      `watch ${esc(trigger.watch)} · → ${esc(objective?.name || 'no objective')}` +
      `${triggerState.fired.has(trigger.id) ? ' · <span class="done">fired</span>' : ''}</span>`,
      [
        [trigger.enabled === false ? 'Enable' : 'Disable', () =>
          gameplaySlice(`toggle trigger ${trigger.name}`,
            () => { trigger.enabled = trigger.enabled === false; })],
        ['Go', () => { orbit.target = [...trigger.center]; orbit.dist = 12; }],
        ['✕', () => gameplaySlice(`delete trigger ${trigger.name}`,
          () => { gameplay.triggers = gameplay.triggers.filter((t) => t !== trigger); })],
      ]));
  }
  if (!gameplay.triggers.length) {
    triggerList.innerHTML = '<div class="muted small">No triggers yet.</div>';
  }
  const objectiveSelect = $('trigger-objective');
  const previousObjective = objectiveSelect.value;
  objectiveSelect.textContent = '';
  for (const objective of gameplay.objectives) {
    const opt = document.createElement('option');
    opt.value = objective.id;
    opt.textContent = objective.name;
    objectiveSelect.appendChild(opt);
  }
  if ([...objectiveSelect.options].some((o) => o.value === previousObjective)) {
    objectiveSelect.value = previousObjective;
  }
  const objectiveList = $('objective-list');
  objectiveList.textContent = '';
  for (const objective of gameplay.objectives) {
    objectiveList.appendChild(listItem(
      `${objective.status === 'complete' ? '<span class="done">✔</span>' : '○'} ` +
      `<b>${esc(objective.name)}</b> <span class="muted">${esc(objective.status)}</span>`,
      [
        ['Reset', () => gameplaySlice(`reset objective ${objective.name}`, () => {
          objective.status = 'active';
          for (const t of gameplay.triggers) {
            if (t.objectiveId === objective.id) triggerState.fired.delete(t.id);
          }
        })],
        ['✕', () => gameplaySlice(`delete objective ${objective.name}`,
          () => { gameplay.objectives = gameplay.objectives.filter((o) => o !== objective); })],
      ]));
  }
  const factionList = $('faction-list');
  factionList.textContent = '';
  for (const faction of gameplay.factions) {
    factionList.appendChild(listItem(
      `<span style="color:${esc(faction.color)}">■</span> <b>${esc(faction.name)}</b>`,
      [['✕', () => gameplaySlice(`delete faction ${faction.name}`,
        () => { gameplay.factions = gameplay.factions.filter((f) => f !== faction); })]]));
  }
  const resourceList = $('resource-list');
  resourceList.textContent = '';
  for (const resource of gameplay.resources) {
    resourceList.appendChild(listItem(
      `<b>${esc(resource.name)}</b> <span class="muted">${resource.amount}</span>`,
      [
        ['−10', () => gameplaySlice(`spend ${resource.name}`,
          () => { resource.amount = Math.max(0, resource.amount - 10); })],
        ['+10', () => gameplaySlice(`gain ${resource.name}`,
          () => { resource.amount += 10; })],
        ['✕', () => gameplaySlice(`delete resource ${resource.name}`,
          () => { gameplay.resources = gameplay.resources.filter((r) => r !== resource); })],
      ]));
  }
}
function bindGameplay() {
  $('btn-add-objective').addEventListener('click', () => {
    const name = $('objective-name').value.trim();
    if (!name) { log('Objective needs a name.', 'err'); return; }
    gameplaySlice(`add objective ${name}`, () => {
      gameplay.objectives.push({ id: `objective-${Date.now()}-${++gameplayCounter}`,
        name, description: '', status: 'active' });
    });
    $('objective-name').value = '';
    log(`Objective added: ${name}.`, 'ok');
  });
  $('btn-add-trigger').addEventListener('click', () => {
    const name = $('trigger-name').value.trim() || `Trigger ${gameplay.triggers.length + 1}`;
    world.updateTransforms();
    const center = selected
      ? [...(selected.worldPosition || selected.position)]
      : [orbit.target[0], 1, orbit.target[2]];
    const trigger = {
      id: `trigger-${Date.now()}-${++gameplayCounter}`,
      name,
      center: center.map((v) => Math.round(v * 10) / 10),
      radius: Math.max(0.5, parseFloat($('trigger-radius').value) || 2.5),
      watch: $('trigger-watch').value,
      objectiveId: $('trigger-objective').value || null,
      enabled: true, once: true,
    };
    gameplaySlice(`add trigger ${name}`, () => { gameplay.triggers.push(trigger); });
    $('trigger-name').value = '';
    log(`Trigger "${name}" at (${trigger.center.join(', ')}), r=${trigger.radius}, ` +
      `watching ${trigger.watch}. Press Play to evaluate.`, 'ok');
  });
  $('btn-add-faction').addEventListener('click', () => {
    const name = $('faction-name').value.trim();
    if (!name) { log('Faction needs a name.', 'err'); return; }
    gameplaySlice(`add faction ${name}`, () => {
      gameplay.factions.push({ id: `faction-${Date.now()}-${++gameplayCounter}`,
        name, color: $('faction-color').value });
    });
    $('faction-name').value = '';
  });
  $('btn-add-resource').addEventListener('click', () => {
    const name = $('resource-name').value.trim();
    if (!name) { log('Resource needs a name.', 'err'); return; }
    gameplaySlice(`add resource ${name}`, () => {
      gameplay.resources.push({ id: `resource-${Date.now()}-${++gameplayCounter}`,
        name, amount: parseFloat($('resource-amount').value) || 0 });
    });
    $('resource-name').value = '';
  });
}

// ---------------------------------------------------------------- assets
function refreshAssets() {
  const container = $('imported-assets');
  container.textContent = '';
  gameplay.assets.forEach((asset, index) => {
    container.appendChild(listItem(
      `<b>${esc(asset.name)}</b> <span class="muted">imported JSON</span>`,
      [
        ['Spawn', () => spawnImportedAsset(index)],
        ['✕', () => gameplaySlice(`remove asset ${asset.name}`,
          () => { gameplay.assets.splice(index, 1); refreshAssets(); })],
      ]));
  });
}
function spawnImportedAsset(index) {
  const asset = gameplay.assets[index];
  if (!asset) return;
  history.execute(addSubtreeCommand(`spawn asset ${asset.name}`, () => {
    const data = JSON.parse(JSON.stringify(asset.entity));
    data.position = [orbit.target[0], Math.max(0, data.position?.[1] ?? 0), orbit.target[2]];
    return deserializeEntity(world, data, world.root);
  }));
  log(`Spawned imported asset ${asset.name}.`, 'ok');
}
function drawPrefabThumb(canvas, prefabId) {
  const { shape, colors } = prefabThumbnail(prefabId);
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  ctx.fillStyle = '#191b21';
  ctx.fillRect(0, 0, w, h);
  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, colors[0]);
  grad.addColorStop(1, colors[1]);
  ctx.fillStyle = grad;
  ctx.strokeStyle = colors[0];
  ctx.lineWidth = 3;
  const cx = w / 2, cy = h / 2;
  ctx.beginPath();
  if (shape === 'circle') ctx.arc(cx, cy, 20, 0, Math.PI * 2);
  else if (shape === 'ring' || shape === 'pad') {
    ctx.arc(cx, cy, 20, 0, Math.PI * 2);
    ctx.moveTo(cx + 11, cy);
    ctx.arc(cx, cy, 11, 0, Math.PI * 2, true);
  } else if (shape === 'triangle' || shape === 'tree') {
    ctx.moveTo(cx, 10); ctx.lineTo(cx + 20, 52); ctx.lineTo(cx - 20, 52);
    ctx.closePath();
  } else if (shape === 'diamond' || shape === 'crystal') {
    ctx.moveTo(cx, 6); ctx.lineTo(cx + 16, cy); ctx.lineTo(cx, h - 6);
    ctx.lineTo(cx - 16, cy); ctx.closePath();
  } else if (shape === 'column' || shape === 'pylon') {
    ctx.rect(cx - 9, 10, 18, 48);
  } else if (shape === 'wedge' || shape === 'house') {
    ctx.moveTo(10, 52); ctx.lineTo(cx, 14); ctx.lineTo(w - 10, 52);
    ctx.closePath();
  } else if (shape === 'tower') {
    ctx.rect(cx - 11, 16, 22, 42);
    ctx.moveTo(cx - 16, 16); ctx.lineTo(cx, 4); ctx.lineTo(cx + 16, 16);
    ctx.closePath();
  } else if (shape === 'figure' || shape === 'robot') {
    ctx.arc(cx, 16, 9, 0, Math.PI * 2);
    ctx.moveTo(cx - 12, 60); ctx.lineTo(cx - 8, 30); ctx.lineTo(cx + 8, 30);
    ctx.lineTo(cx + 12, 60); ctx.closePath();
  } else ctx.rect(14, 14, w - 28, h - 28);
  ctx.fill();
  ctx.stroke();
}
function bindAssets() {
  const container = $('prefabs');
  for (const prefab of PREFABS) {
    const button = document.createElement('button');
    button.dataset.search = `${prefab.label} ${prefab.description}`.toLowerCase();
    button.title = `Spawn ${prefab.label} at the camera focus`;
    const thumb = document.createElement('canvas');
    thumb.className = 'thumb';
    thumb.width = 68; thumb.height = 68;
    drawPrefabThumb(thumb, prefab.id);
    const text = document.createElement('span');
    text.innerHTML = `${esc(prefab.label)}<small>${esc(prefab.description)}</small>`;
    button.append(thumb, text);
    button.addEventListener('click', () => spawnAtFocus(prefab.id));
    container.appendChild(button);
  }
  $('asset-search').addEventListener('input', () => {
    const needle = $('asset-search').value.trim().toLowerCase();
    container.querySelectorAll('button').forEach((button) => {
      button.style.display =
        !needle || button.dataset.search.includes(needle) ? '' : 'none';
    });
  });
  $('btn-import-asset').addEventListener('click', () => $('file-asset').click());
  $('file-asset').addEventListener('change', async () => {
    const file = $('file-asset').files[0];
    $('file-asset').value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const entity = parsed.entity || parsed;
      const errors = validateProject({ schema: 'trigame-ascendant-project',
        version: 1, entities: [entity] });
      if (errors.length) {
        log(`Asset import rejected: ${errors.join('; ')}`, 'err');
        return;
      }
      gameplaySlice(`import asset ${entity.name}`, () => {
        gameplay.assets.push({ name: entity.name, entity });
      });
      refreshAssets();
      log(`Imported asset "${entity.name}" — Spawn it from the asset browser.`, 'ok');
    } catch (err) {
      log(`Asset import failed: ${err.message}`, 'err');
    }
  });
  bindWorldKit();
}

// ---------------------------------------------------------------- WorldKit
function spawnGLTF(parsed, name) {
  let instance = null;
  history.execute(addSubtreeCommand(`import ${name}`, () => {
    instance = instantiateGLTF(world, parsed, {
      name, position: [orbit.target[0], 0, orbit.target[2]],
    });
    gltfInstances.push(instance);
    return instance.root;
  }));
  refreshAll();
  refreshClipOptions();
  (parsed.warnings || []).forEach((w) => log(`  ⚠ ${w}`, 'err'));
  log(`Imported ${name}: ${parsed.geometries.length} mesh(es), ` +
    `${parsed.materials.length} textured material(s), ` +
    `${(parsed.skins || []).length} skin(s), ` +
    `${(parsed.animations || []).length} animation clip(s)` +
    (parsed.animations?.length
      ? ` (${parsed.animations.map((a) => a.name).join(', ')})` : '') +
    '.', 'ok');
  return instance;
}
function spawnMeshGeometry(geometry, mat, name) {
  history.execute(addSubtreeCommand(`import ${name}`, () =>
    world.createEntity(name, {
      geometry, material: mat || material({ name: 'imported' }),
      position: [orbit.target[0], 1, orbit.target[2]],
    })));
  refreshAll();
}
function bindWorldKit() {
  const select = $('bundled-package');
  for (const path of BUNDLED_PACKAGE_PATHS) {
    const option = document.createElement('option');
    option.value = path;
    option.textContent = path.split('/')[1];
    select.appendChild(option);
  }
  $('btn-spawn-package').addEventListener('click', async () => {
    try {
      const response = await fetch('../' + select.value);
      if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${select.value}`);
      const manifest = await response.json();
      const check = validateManifest(manifest);
      if (!check.ok) throw new Error(check.errors.join('; '));
      history.execute(addSubtreeCommand(`spawn package ${manifest.id}`, () =>
        instantiatePackage(world, manifest,
          { position: [orbit.target[0], 0, orbit.target[2]] })));
      refreshAll();
      log(`Spawned WorldKit package ${manifest.id} (${manifest.kind}).`, 'ok');
    } catch (err) {
      log(`Bundled package failed: ${err.message}`, 'err');
    }
  });
  const openPicker = () => $('file-package').click();
  $('btn-import-package').addEventListener('click', openPicker);
  $('btn-import-package-2')?.addEventListener('click', openPicker);
  $('file-package').addEventListener('change', async () => {
    const file = $('file-package').files[0];
    $('file-package').value = '';
    if (!file) return;
    const ext = file.name.split('.').pop().toLowerCase();
    try {
      if (ext === 'obj') {
        spawnMeshGeometry(parseOBJ(await file.text()), null, file.name);
        log(`Imported OBJ mesh ${file.name}.`, 'ok');
      } else if (ext === 'glb') {
        spawnGLTF(parseGLB(await file.arrayBuffer()), file.name);
      } else if (ext === 'gltf' || ext === 'json') {
        const json = JSON.parse(await file.text());
        if (json.schema === 'trigame-ascendant-package') {
          const check = validateManifest(json);
          if (!check.ok) throw new Error(check.errors.join('; '));
          history.execute(addSubtreeCommand(`import package ${json.id}`, () =>
            instantiatePackage(world, json,
              { position: [orbit.target[0], 0, orbit.target[2]] })));
          refreshAll();
          log(`Imported WorldKit package ${json.id}.`, 'ok');
        } else {
          spawnGLTF(parseGLTF(json), file.name);
        }
      } else if (ext === 'png' || ext === 'jpg' || ext === 'jpeg' ||
          ext === 'webp') {
        await importTextureFile(file, selected?.material ? 'albedo' : null);
      } else if (ext === 'wav') {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const info = inspectWAV(bytes);
        log(`Inspected ${file.name}: ${JSON.stringify(info)} — audio ` +
          'playback not wired; header validated only.', 'ok');
      } else {
        throw new Error(`unsupported file type .${ext}`);
      }
    } catch (err) {
      log(`WorldKit import rejected: ${err.message}`, 'err');
    }
  });
}

// ---------------------------------------------------------------- runtime controls
function enterPlay(startPaused = false) {
  if (mode !== 'play') {
    playSnapshot = serializeCurrent();
    triggerState = { fired: new Set() };
    mode = 'play';
    log('Play mode — scene snapshot taken; Stop restores it. ' +
      'Triggers evaluate live.', 'ok');
  }
  paused = startPaused;
  refreshToolbar();
}
function stopPlay() {
  if (mode !== 'play') { log('Stop: not in play mode.'); return; }
  mode = 'edit';
  paused = false;
  if (playSnapshot) loadProject(playSnapshot, 'pre-play snapshot');
  playSnapshot = null;
  refreshToolbar();
  log('Stopped — pre-play scene restored.');
}
function stepSimulation() {
  if (mode !== 'play') enterPlay(true);
  paused = true;
  updateSanctum(sim, 1 / 60);
  world.updateTransforms();
  runTriggers();
  refreshToolbar();
  refreshAgentMeta();
}
function resetScene() {
  sim = buildSanctumWorld();
  world = sim.world;
  environment = JSON.parse(JSON.stringify(DEFAULT_ENVIRONMENT));
  gameplay = defaultGameplay();
  textureLibrary = [];
  history.clear();
  selected = null;
  mode = 'edit'; paused = false; playSnapshot = null;
  triggerState = { fired: new Set() };
  $('project-name').value = 'Ascendant Sanctum';
  rebindSim();
  refreshAll();
  markDirty(false);
  log('Scene reset to the Ascendant Sanctum.', 'ok');
}
function newBlankScene() {
  world = new World();
  world.createEntity('ground', {
    geometry: geometryForKind('box'),
    material: material({ name: 'ground', baseColor: [0.27, 0.26, 0.38],
      checkerStrength: 0.12, checkerScale: 5 }),
    position: [0, -0.25, 0], scale: [36, 0.5, 28], castShadow: false,
  });
  environment = JSON.parse(JSON.stringify(DEFAULT_ENVIRONMENT));
  gameplay = { triggers: [], objectives: [], factions: [], resources: [], assets: [] };
  textureLibrary = [];
  history.clear();
  selected = null;
  mode = 'edit'; paused = false; playSnapshot = null;
  triggerState = { fired: new Set() };
  $('project-name').value = 'Untitled project';
  rebindSim();
  refreshAll();
  markDirty(false);
  log('New blank scene — spawn prefabs from the asset browser.', 'ok');
}
function bindRuntime() {
  $('btn-play').addEventListener('click', () => enterPlay(false));
  $('btn-pause').addEventListener('click', () => {
    if (mode !== 'play') enterPlay(true);
    else { paused = !paused; refreshToolbar(); }
    log(paused ? 'Simulation paused.' : 'Simulation resumed.');
  });
  $('btn-stop').addEventListener('click', stopPlay);
  $('btn-step').addEventListener('click', stepSimulation);
  $('btn-reset').addEventListener('click', resetScene);
  $('btn-new').addEventListener('click', newBlankScene);
  $('btn-undo').addEventListener('click', () => {
    const label = history.undo();
    log(label ? `Undid: ${label}` : 'Nothing to undo.');
    refreshToolbar();
  });
  $('btn-redo').addEventListener('click', () => {
    const label = history.redo();
    log(label ? `Redid: ${label}` : 'Nothing to redo.');
    refreshToolbar();
  });
  $('btn-duplicate').addEventListener('click', duplicateSelected);
  $('btn-delete').addEventListener('click', deleteSelected);
  $('btn-frame').addEventListener('click', () => frameEntity(selected));
  document.querySelectorAll('[data-tool]').forEach((button) => {
    button.addEventListener('click', () => setTool(button.dataset.tool));
  });
  $('btn-save').addEventListener('click', () => saveProject());
  $('btn-save-as').addEventListener('click', () => saveProjectAs());
  $('btn-project-save').addEventListener('click', () => saveProject());
  $('btn-project-save-as').addEventListener('click', () => saveProjectAs());
  $('btn-project-open').addEventListener('click', () =>
    $('file-project').click());
  $('btn-project-new').addEventListener('click', () => {
    const choice = confirm('New blank scene? Cancel keeps the current ' +
      'scene; use Reset scene for a fresh Sanctum template.');
    if (choice) newBlankScene();
  });
  $('recent-projects').addEventListener('change', () => {
    const index = Number($('recent-projects').value);
    $('recent-projects').value = '';
    if (Number.isInteger(index)) openRecent(index);
  });
  $('btn-export-scene').addEventListener('click', () => {
    const project = serializeCurrent();
    download(`${slug(project.name)}.scene.json`, JSON.stringify({
      schema: 'trigame-ascendant-scene', version: 1, name: project.name,
      environment: project.environment, entities: project.entities,
    }, null, 2));
    log('Exported scene JSON (entities + environment).', 'ok');
  });
  $('btn-open').addEventListener('click', () => $('file-project').click());
  $('file-project').addEventListener('change', async () => {
    const file = $('file-project').files[0];
    $('file-project').value = '';
    if (!file) return;
    try {
      const project = JSON.parse(await file.text());
      if (loadProject(project, file.name)) {
        history.clear();
        mode = 'edit'; paused = false; playSnapshot = null;
        refreshToolbar();
      }
    } catch (err) {
      reportError(`Open failed: ${err.message}`, 'project');
    }
  });
}
function refreshRecents() {
  const selectEl = $('recent-projects');
  selectEl.innerHTML = '<option value="">Recent…</option>';
  recents.forEach((recent, index) => {
    const opt = document.createElement('option');
    opt.value = index;
    opt.textContent = recent.name +
      (recent.project ? '' : ' (too large to reopen)');
    opt.disabled = !recent.project;
    selectEl.appendChild(opt);
  });
  const list = $('recent-list');
  list.textContent = '';
  recents.forEach((recent, index) => {
    list.appendChild(listItem(
      `<b>${esc(recent.name)}</b> <span class="muted">` +
      `${recent.entities} entities · ` +
      `${new Date(recent.savedAt).toLocaleString()}</span>`,
      recent.project ? [['Open', () => openRecent(index)]] : []));
  });
}
function saveProject(nameOverride) {
  if (nameOverride) $('project-name').value = nameOverride;
  const project = serializeCurrent();
  const text = JSON.stringify(project, null, 2);
  download(`${slug(project.name)}.trigame.json`, text);
  recents = addRecent(recents, {
    name: project.name, savedAt: Date.now(),
    entities: world.entities.size, project: text,
  });
  try {
    localStorage.setItem(RECENTS_STORAGE_KEY, JSON.stringify(recents));
  } catch { /* recents are best-effort */ }
  refreshRecents();
  markDirty(false);
  log(`Saved project "${project.name}" (${world.entities.size} entities).`,
    'ok');
  return project;
}
function saveProjectAs() {
  const name = prompt('Save project as',
    $('project-name').value || 'Untitled project');
  if (name) saveProject(name);
}
function openRecent(index) {
  const recent = recents[index];
  if (!recent?.project) {
    reportError(`Recent "${recent?.name}" has no stored copy ` +
      '(project too large for browser storage).', 'project');
    return false;
  }
  try {
    if (loadProject(JSON.parse(recent.project), `recent ${recent.name}`)) {
      history.clear();
      mode = 'edit'; paused = false; playSnapshot = null;
      refreshToolbar();
      markDirty(false);
      return true;
    }
  } catch (err) {
    reportError(`Open recent failed: ${err.message}`, 'project');
  }
  return false;
}
function setTool(next) {
  tool = next;
  document.querySelectorAll('[data-tool]').forEach((button) =>
    button.classList.toggle('active', button.dataset.tool === tool));
}

// ---------------------------------------------------------------- viewport input
const canvas = $('gl');
const keys = new Set();
let axisConstraint = null;
function pointerRay(event) {
  const rect = canvas.getBoundingClientRect();
  const ndcX = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  const ndcY = 1 - ((event.clientY - rect.top) / rect.height) * 2;
  return rayFromOrbit(orbit, ndcX, ndcY, rect.width / rect.height);
}
function pickAt(event) {
  const drawables = world.updateTransforms();
  return pickEntity(drawables, pointerRay(event));
}
function worldDeltaToLocal(entity, delta) {
  const parent = entity.parent;
  if (!parent || parent === world.root || !parent.worldMatrix) return delta;
  const inv = mInvert(parent.worldMatrix);
  if (!inv) return delta;
  const origin = mTransformPoint(inv, [0, 0, 0]);
  const moved = mTransformPoint(inv, delta);
  return sub(moved, origin);
}
let drag = null;
function gizmoDistance() {
  const aabb = selected ? subtreeWorldAabb(selected) : null;
  const extent = aabb
    ? Math.max(...sub(aabb.max, aabb.min)) : 0;
  return Math.max(orbit.dist, extent * 4.5);
}
function currentGizmoHandles() {
  if (!selected || tool === 'view' || mode !== 'edit') return [];
  world.updateTransforms();
  return gizmoHandles(tool, selected.worldPosition || selected.position,
    gizmoDistance());
}
function bindViewport() {
  let rightDownAt = null;
  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    // Right-click (not right-drag orbit) opens the context menu.
    if (rightDownAt &&
        Math.hypot(e.clientX - rightDownAt[0],
          e.clientY - rightDownAt[1]) < 5) {
      const hit = pickAt(e);
      showContextMenu(e.clientX, e.clientY, hit?.entity || selected);
    }
    rightDownAt = null;
  });
  canvas.addEventListener('pointerdown', (event) => {
    canvas.setPointerCapture(event.pointerId);
    if (event.button === 2) rightDownAt = [event.clientX, event.clientY];
    const orbiting = event.button === 2 || event.button === 1 || event.altKey ||
      tool === 'view';
    // Gizmo handles win over entity picking.
    let gizmoHit = null;
    if (!orbiting && event.button === 0 && selected) {
      gizmoHit = pickGizmoHandle(currentGizmoHandles(), pointerRay(event));
    }
    const hit = orbiting ? null
      : gizmoHit ? { entity: selected } : pickAt(event);
    if (hit) select(hit.entity);
    drag = {
      startX: event.clientX, startY: event.clientY, moved: false,
      orbiting: orbiting || !hit,
      hitEntity: hit?.entity || null,
      entity: hit?.entity || null,
      startTransform: hit ? {
        position: [...hit.entity.position],
        quaternion: [...hit.entity.quaternion],
        scale: [...hit.entity.scale],
      } : null,
      startGround: null,
      gizmoAxis: gizmoHit ? gizmoHit.axis : null,
      gizmoKind: gizmoHit ? gizmoHit.kind : null,
    };
    if (gizmoHit && gizmoHit.axis && tool === 'translate') {
      axisConstraint = gizmoHit.axis;
    }
    if (hit && tool === 'translate') {
      world.updateTransforms();
      const planeY = hit.entity.worldPosition?.[1] ?? hit.entity.position[1];
      drag.startGround = rayGroundPlane(pointerRay(event), planeY);
      drag.planeY = planeY;
    }
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!drag) {
      // Gizmo hover highlight.
      if (selected && tool !== 'view' && mode === 'edit') {
        const hit = pickGizmoHandle(currentGizmoHandles(),
          pointerRay(event));
        hoveredGizmo = hit ? hit.id : null;
        canvas.style.cursor = hit ? 'grab' : 'crosshair';
      } else hoveredGizmo = null;
      return;
    }
    const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY;
    if (Math.hypot(dx, dy) > 4) drag.moved = true;
    if (!drag.moved) return;
    if (drag.orbiting) {
      orbit.yaw -= (event.movementX || 0) * 0.005;
      orbit.pitch = clamp(orbit.pitch + (event.movementY || 0) * 0.005, -0.1, 1.4);
      return;
    }
    const entity = drag.entity;
    if (!entity) return;
    const start = drag.startTransform;
    if (tool === 'translate' && drag.startGround) {
      const ground = rayGroundPlane(pointerRay(event), drag.planeY);
      if (!ground) return;
      let delta = sub(ground, drag.startGround);
      if (axisConstraint === 'x') delta = [delta[0], 0, 0];
      if (axisConstraint === 'z') delta = [0, 0, delta[2]];
      if (axisConstraint === 'y') delta = [0, -dy * 0.03, 0];
      let next = add(start.position, worldDeltaToLocal(entity, delta));
      if ($('snap-toggle').checked && !axisConstraint) {
        const size = parseFloat($('snap-size').value) || 0.5;
        next = snapVec(next, size, true);
      } else if ($('snap-toggle').checked && axisConstraint) {
        const size = parseFloat($('snap-size').value) || 0.5;
        const axis = { x: 0, y: 1, z: 2 }[axisConstraint];
        next[axis] = snapValue(next[axis], size, true);
      }
      entity.position = next;
    } else if (tool === 'rotate') {
      const angle = dx * 0.01;
      const axisVec = drag.gizmoAxis === 'x' ? [1, 0, 0]
        : drag.gizmoAxis === 'z' ? [0, 0, 1] : [0, 1, 0];
      entity.quaternion = qMul(qAxisAngle(axisVec, angle), start.quaternion);
    } else if (tool === 'scale') {
      const factor = Math.exp(dx * 0.005);
      const axisIndex = { x: 0, y: 1, z: 2 }[drag.gizmoAxis];
      entity.scale = start.scale.map((v, i) => {
        if (axisIndex !== undefined && i !== axisIndex) return v;
        const next = Math.max(0.01, v * factor);
        return $('snap-toggle').checked
          ? Math.max(0.1, snapValue(next, 0.1, true)) : next;
      });
    }
    refreshInspector();
  });
  canvas.addEventListener('pointerup', (event) => {
    if (!drag) return;
    const wasDrag = drag;
    drag = null;
    if (wasDrag.gizmoKind) axisConstraint = null;
    if (!wasDrag.moved) {
      if (!wasDrag.hitEntity && event.button === 0 && tool !== 'view') select(null);
      return;
    }
    if (wasDrag.entity && !wasDrag.orbiting) {
      const entity = wasDrag.entity;
      const start = wasDrag.startTransform;
      const after = { position: [...entity.position],
        quaternion: [...entity.quaternion], scale: [...entity.scale] };
      history.record({
        label: `${tool} ${entity.name}`,
        undo() { Object.assign(entity, JSON.parse(JSON.stringify(start))); refreshInspector(); },
        redo() { Object.assign(entity, JSON.parse(JSON.stringify(after))); refreshInspector(); },
      });
      refreshToolbar();
      refreshInspector();
      markDirty();
      log(`${tool === 'translate' ? 'Moved' : tool === 'rotate' ? 'Rotated' : 'Scaled'} ` +
        `${entity.name} → pos (${entity.position.map((v) => v.toFixed(2)).join(', ')}).`);
    }
  });
  canvas.addEventListener('wheel', (event) => {
    event.preventDefault();
    orbit.dist = clamp(orbit.dist * (1 + Math.sign(event.deltaY) * 0.09), 4, 80);
  }, { passive: false });

  addEventListener('keydown', (event) => {
    const typing = /INPUT|TEXTAREA|SELECT/
      .test(document.activeElement?.tagName || '');
    const action = shortcutForEvent(event);
    // Global actions work even while typing in a field.
    if (action === 'undo' || action === 'redo' || action === 'redo-alt') {
      event.preventDefault();
      const label = action === 'undo' ? history.undo() : history.redo();
      log(label ? `${action === 'undo' ? 'Undid' : 'Redid'}: ${label}`
        : 'Nothing to undo/redo.');
      refreshToolbar();
      markDirty();
      return;
    }
    if (action === 'save') { event.preventDefault(); saveProject(); return; }
    if (action === 'open') {
      event.preventDefault();
      $('file-project').click();
      return;
    }
    if (action === 'escape') {
      hideContextMenu();
      $('shortcuts-dialog').hidden = true;
      if (!typing) select(null);
      return;
    }
    if (typing) return;
    keys.add(event.code);
    if (action === 'duplicate') { event.preventDefault(); duplicateSelected(); }
    else if (action === 'delete' || event.code === 'Backspace') {
      deleteSelected();
    } else if (action === 'play-pause') {
      event.preventDefault();
      if (mode !== 'play') enterPlay(false);
      else { paused = !paused; refreshToolbar(); }
    } else if (action === 'stop') { event.preventDefault(); stopPlay(); }
    else if (action === 'frame') frameEntity(selected);
    else if (action === 'shortcuts') $('shortcuts-dialog').hidden = false;
    else if (action?.startsWith('tool-')) setTool(action.slice(5));
    else if (action?.startsWith('axis-')) {
      axisConstraint = action.slice(5);
    }
  });
  addEventListener('keyup', (event) => {
    keys.delete(event.code);
    if (['KeyX', 'KeyY', 'KeyZ'].includes(event.code) &&
        axisConstraint === event.code.slice(3).toLowerCase()) {
      axisConstraint = null;
    }
  });
  $('hierarchy-search').addEventListener('input', refreshHierarchy);
}
function panCamera(dt) {
  const speed = orbit.dist * 0.55 * dt;
  const fwd = [-Math.sin(orbit.yaw), 0, -Math.cos(orbit.yaw)];
  const right = [Math.cos(orbit.yaw), 0, -Math.sin(orbit.yaw)];
  if (keys.has('KeyW')) orbit.target = add(orbit.target, scale(fwd, speed));
  if (keys.has('KeyS')) orbit.target = add(orbit.target, scale(fwd, -speed));
  if (keys.has('KeyD')) orbit.target = add(orbit.target, scale(right, speed));
  if (keys.has('KeyA')) orbit.target = add(orbit.target, scale(right, -speed));
  if (keys.has('KeyE')) orbit.target[1] += speed;
  if (keys.has('KeyQ')) orbit.target[1] -= speed;
}

// ---------------------------------------------------------------- console commands
function runConsoleCommand(input) {
  const { cmd, args } = parseConsoleCommand(input);
  if (!cmd) return;
  log(`> ${input}`);
  const byNameOrId = (token) => {
    const id = parseInt(token, 10);
    if (Number.isFinite(id) && world.entities.has(id)) return world.entities.get(id);
    return findByName(world.root, token) ||
      descendants(world.root).find((e) =>
        e.name.toLowerCase().includes(String(token).toLowerCase()));
  };
  switch (cmd) {
    case 'help':
      log('Commands: help · list [filter] · select <name|id> · spawn <prefab> · ' +
        'duplicate · delete · focus · play · pause · stop · step · undo · redo · ' +
        'save · stats · clear');
      log(`Prefabs: ${PREFABS.map((p) => p.id).join(', ')}`);
      break;
    case 'list': {
      const filter = (args[0] || '').toLowerCase();
      const names = descendants(world.root)
        .filter((e) => e !== world.root && e.name.toLowerCase().includes(filter))
        .map((e) => `${e.name}#${e.id}`);
      log(`${names.length} entities${filter ? ` matching "${filter}"` : ''}: ` +
        names.slice(0, 60).join(', ') + (names.length > 60 ? ', …' : ''));
      break;
    }
    case 'select': {
      const entity = byNameOrId(args.join(' '));
      if (entity) { select(entity, { logIt: true }); frameEntity(entity); }
      else log(`No entity matching "${args.join(' ')}".`, 'err');
      break;
    }
    case 'spawn':
      if (PREFABS.some((p) => p.id === args[0])) spawnAtFocus(args[0]);
      else log(`Unknown prefab "${args[0] || ''}". Try: ${PREFABS.map((p) => p.id).join(', ')}`, 'err');
      break;
    case 'duplicate': duplicateSelected(); break;
    case 'delete': deleteSelected(); break;
    case 'focus': frameEntity(selected); break;
    case 'play': enterPlay(false); break;
    case 'pause': $('btn-pause').click(); break;
    case 'stop': stopPlay(); break;
    case 'step': stepSimulation(); break;
    case 'undo': $('btn-undo').click(); break;
    case 'redo': $('btn-redo').click(); break;
    case 'save': $('btn-save').click(); break;
    case 'stats':
      log(lastStats
        ? `${(1000 / frameMsEma).toFixed(0)} fps · ${frameMsEma.toFixed(1)} ms · ` +
          `${lastStats.drawCalls} draws · ${lastStats.triangles.toLocaleString()} tris · ` +
          `${world.entities.size} entities · mode ${mode}${paused ? ' (paused)' : ''}`
        : 'No frame rendered yet.');
      break;
    case 'clear': $('console-log').textContent = ''; break;
    default:
      log(`Unknown command "${cmd}" — type help.`, 'err');
  }
}
function bindConsole() {
  $('console-input').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    runConsoleCommand($('console-input').value);
    $('console-input').value = '';
  });
}

// ---------------------------------------------------------------- refresh + loop
function refreshAll() {
  refreshHierarchy();
  refreshInspector();
  refreshMaterial();
  refreshEnvironment();
  refreshAgents();
  refreshFigures();
  refreshRigEditor();
  refreshGameplay();
  refreshAssets();
  refreshTextureLibrary();
  refreshToolbar();
  select(selected);
}
function cameraFor(aspect) {
  const eye = [
    orbit.target[0] + Math.sin(orbit.yaw) * Math.cos(orbit.pitch) * orbit.dist,
    orbit.target[1] + Math.sin(orbit.pitch) * orbit.dist,
    orbit.target[2] + Math.cos(orbit.yaw) * Math.cos(orbit.pitch) * orbit.dist,
  ];
  return { pos: eye, view: mLookAt(eye, orbit.target, [0, 1, 0]),
    proj: mPerspective(1.02, aspect, 0.1, 280) };
}
function refreshTelemetry(width, height) {
  const grid = $('telemetry-grid');
  if (!grid || !lastStats) return;
  const rows = [
    ['Frame', `<b>${frameMsEma.toFixed(1)} ms</b> avg ` +
      `${frameHistory.average.toFixed(1)} · p95 ${frameHistory.p95.toFixed(1)}`],
    ['FPS', `<b>${(1000 / Math.max(0.01, frameMsEma)).toFixed(0)}</b>`],
    ['Draw calls', `<b>${lastStats.drawCalls}</b>`],
    ['Triangles', `<b>${lastStats.triangles.toLocaleString()}</b>`],
    ['Entities', `<b>${world.entities.size}</b> drawn ${lastStats.drawn} · ` +
      `culled ${lastStats.culled} · instanced ${lastStats.instances}`],
    ['Render size', `<b>${width}×${height}</b> ${profileName}`],
    ['Textures', `<b>${lastStats.textureCount}</b> · GPU est. ` +
      `<b>${formatBytes(lastStats.textureBytes)}</b> / ` +
      formatBytes(lastStats.textureBudgetBytes || 0)],
    ['Sim time', `<b>${sim.time.toFixed(1)}s</b> · ${mode}`],
  ];
  grid.innerHTML = rows.map(([k, v]) =>
    `<div><span class="muted">${k}</span><br>${v}</div>`).join('');
  const spark = $('frame-spark');
  const ctx = spark.getContext('2d');
  ctx.fillStyle = '#191b21';
  ctx.fillRect(0, 0, spark.width, spark.height);
  const budgetY = spark.height - (33.4 / Math.max(33.4,
    ...frameHistory.samples)) * spark.height;
  ctx.strokeStyle = '#c9a45c';
  ctx.beginPath(); ctx.moveTo(0, budgetY); ctx.lineTo(spark.width, budgetY);
  ctx.stroke();
  ctx.strokeStyle = '#6fb7c9';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  frameHistory.sparkline().forEach(([x, y], i) => {
    const px = x * spark.width, py = spark.height - y * spark.height;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  });
  ctx.stroke();
  ctx.lineWidth = 1;
}
let lastTime = performance.now();
let statsTimer = 1;
const frameBudget = parseInt(params.get('frames') || '0', 10);
let framesRendered = 0;
function frame(now) {
  if (!frameBudget || framesRendered < frameBudget) requestAnimationFrame(frame);
  framesRendered++;
  const dtMs = now - lastTime;
  lastTime = now;
  const dt = clamp(dtMs / 1000, 0, 0.05);
  if (dtMs > 0 && dtMs < 2000) {
    frameMsEma = frameMsEma * 0.92 + dtMs * 0.08;
    frameHistory.push(dtMs);
  }

  panCamera(dt);
  if (mode === 'play' && !paused) {
    updateSanctum(sim, dt);
    world.updateTransforms();
    runTriggers();
  } else if (mode === 'edit' && timeline.playing) {
    advanceTimeline(timeline, clamp(dtMs / 1000, 0, 0.25));
    applyTimelinePose();
    refreshTimelineUi();
  }

  // Imported glTF clips play in edit and play mode (preview-friendly);
  // skin matrices refresh after world transforms below.
  gltfInstances.forEach((instance, index) => {
    // The timeline owns the selected glTF clip while it is playing.
    if (timeline.playing && timelineClip.kind === 'gltf' &&
        timelineClip.instance === index) return;
    if (world.entities.has(instance.root.id)) {
      instance.update(dt, { updateTransforms: false });
    }
  });

  const profile = PROFILES[profileName];
  const scaleFactor = profile.scale *
    Math.min(devicePixelRatio || 1, profile.dprCap);
  const width = Math.max(160, Math.floor(canvas.clientWidth * scaleFactor));
  const height = Math.max(120, Math.floor(canvas.clientHeight * scaleFactor));
  renderer.resize(width, height);
  const drawables = world.updateTransforms();
  updateSkinMatrices(world.root);
  const all = [...drawables, ...overlayDrawables(drawables)];
  lastStats = renderer.render(all, cameraFor(width / height), {
    time: sim.time,
    lightDir: lightDirection(environment),
    fillColor: [0.30, 0.38, 0.64],
    skyColor: [0.38, 0.44, 0.68],
    groundColor: [0.22, 0.17, 0.26],
    skyZenith: [0.035, 0.05, 0.17],
    skyHorizon: [0.56, 0.33, 0.43],
    fogColor: environment.fogColor,
    fogDensity: environment.fogDensity,
    shadows: environment.shadows,
    shadowSize: profile.shadowSize,
    shadowExtent: 27,
    shadowRadius: profile.shadowRadius,
    shadowFocus: [0, 2, 0],
    outlines: environment.outlines,
    bloom: environment.bloom && profile.bloom,
    bloomStrength: 0.48,
    bloomThreshold: 0.74,
    msaaSamples: profile.msaaSamples,
    grainStrength: 0.010,
    maxTextureDimension: profile.maxTextureDimension,
    textureBudgetBytes: profile.textureBudgetBytes,
    saturation: 1.15,
    contrast: 1.045,
    pointLights: [
      { position: [0, 3.6, 0], color: [1.0, 0.55, 0.18], radius: 13, intensity: 1.7 },
      { position: [0, 2.3, 7.6], color: [1.0, 0.50, 0.20], radius: 10, intensity: 0.55 },
    ],
    exposure: environment.exposure,
    particles: sim.particles,
  });

  renderMaterialPreview(now);
  statsTimer += dt;
  if (statsTimer > 0.3) {
    statsTimer = 0;
    $('perf').innerHTML =
      `<b>${mode}${paused ? ' · paused' : ''}</b> · ` +
      `${(1000 / Math.max(0.01, frameMsEma)).toFixed(0)} fps · ` +
      `${frameMsEma.toFixed(1)} ms/frame<br>` +
      `draws <b>${lastStats.drawCalls}</b> · tris <b>${lastStats.triangles.toLocaleString()}</b> · ` +
      `entities <b>${world.entities.size}</b><br>` +
      `drawn ${lastStats.drawn} · culled ${lastStats.culled} · ` +
      `instanced ${lastStats.instances} · ${width}×${height} ${profileName}` +
      ` · sim t=${sim.time.toFixed(1)}s<br>` +
      `textures <b>${lastStats.textureCount}</b> · GPU est. ` +
      `<b>${formatBytes(lastStats.textureBytes)}</b> / ` +
      `${formatBytes(lastStats.textureBudgetBytes || 0)}` +
      (lastStats.texturesPending ? ` · ${lastStats.texturesPending} loading` : '') +
      (lastStats.texturesFailed ? ` · ${lastStats.texturesFailed} failed` : '');
    refreshTextureDiagnostics();
    refreshTelemetry(width, height);
    $('status-mode').textContent = mode === 'play'
      ? (paused ? '▶ PLAY · PAUSED' : '▶ PLAY') : 'EDIT';
    $('status-telemetry').textContent =
      telemetrySummary(lastStats, frameMsEma);
    if (selected?.material) refreshMapSlots();
    if (mode === 'play') {
      refreshAgentMeta();
      if (selected && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) {
        refreshInspector();
      }
    }
  }
}

// ---------------------------------------------------------------- init
function init() {
  $('shader-source').value = CEL_FRAGMENT_SOURCE;
  $('env-profile').value = profileName;
  bindWorkspace();
  bindHierarchy();
  bindInspector();
  bindRigEditor();
  bindMaterial();
  bindEnvironment();
  bindAgents();
  bindAnimation();
  bindGameplay();
  bindAssets();
  bindRuntime();
  bindViewport();
  bindConsole();
  rebindSim();
  const preAdvance = parseFloat(params.get('simTime') || '0');
  if (preAdvance > 0) {
    for (let t = 0; t < preAdvance; t += 1 / 60) updateSanctum(sim, 1 / 60);
  }
  refreshAll();
  refreshRecents();
  markDirty(false);
  log('Ascendant Studio ready — Sanctum loaded ' +
    `(${world.entities.size} entities). Type "help" in the console.`, 'ok');
  log('Every control is wired; planned features are disabled and labelled.');
  const selectName = params.get('select');
  if (selectName) {
    const entity = findByName(world.root, selectName);
    if (entity) { select(entity, { logIt: true }); frameEntity(entity); }
  }
  if (params.get('tool')) setTool(params.get('tool'));
  if (params.get('play') === '1') enterPlay(params.get('paused') === '1');
  requestAnimationFrame(frame);
}
init();

// Verification hook for headless checks (not a user control).
window.__studio = {
  get mode() { return mode; },
  get paused() { return paused; },
  get selected() { return selected; },
  get stats() { return lastStats; },
  get entityCount() { return world.entities.size; },
  get world() { return world; },
  get sim() { return sim; },
  get history() { return history; },
  get gameplay() { return gameplay; },
  get environment() { return environment; },
  get textureLibrary() { return textureLibrary; },
  get textureStats() { return renderer.textureStats(); },
  importTextureFile,
  assignTextureToSlot,
  selectByName(name) {
    const entity = findByName(world.root, name);
    if (entity) { select(entity); frameEntity(entity); }
    return entity ? entity.id : null;
  },
  spawn: spawnAtFocus,
  duplicate: duplicateSelected,
  deleteSelected,
  undo: () => history.undo(),
  redo: () => history.redo(),
  play: () => enterPlay(false),
  pause: () => { paused = true; refreshToolbar(); },
  stop: stopPlay,
  step: stepSimulation,
  serialize: serializeCurrent,
  loadProject: (project) => loadProject(project, 'hook'),
  runTriggers,
  console: runConsoleCommand,
  get layout() { return layout; },
  setLayout,
  setTool,
  gizmoHandles: currentGizmoHandles,
  get dirty() { return projectDirty; },
  saveProject,
  recents: () => recents,
  reportError,
  problems: () => errorLog.entries,
  rigState() {
    const figure = currentRigFigure();
    return figure ? { name: figure.name,
      rig: normalizeRig(figure.components.figure.rig || {}) } : null;
  },
  setRigField(key, value) {
    const figure = currentRigFigure();
    if (!figure) return null;
    applyRigChange(applyRigField(figure.components.figure.rig, key, value),
      `rig ${key}`);
    return this.rigState();
  },
  timelineState: () => ({ ...timeline, clip: { ...timelineClip } }),
  setClip(name) {
    $('anim-clip').value = `character:${name}`;
    return setTimelineClipByValue(`character:${name}`);
  },
  scrubTimeline(fraction) {
    scrubTimeline(timeline, fraction);
    applyTimelinePose();
    refreshTimelineUi();
  },
  playTimeline(play) {
    timeline.playing = !!play;
    refreshTimelineUi();
  },
  setTransform(name, position) {
    const entity = findByName(world.root, name);
    if (!entity) return false;
    entity.position = [...position];
    refreshInspector();
    return true;
  },
};
