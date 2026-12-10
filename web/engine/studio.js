// Ascendant Studio — functional editor slice (Wave 3, priorities 6-7).
// Reuses the Wave 2 WebGL2 renderer and the persistent Sanctum world; all
// editor logic that can be DOM-free lives in studio-core.js (Node-tested).
// Every visible control is wired, or disabled and labelled planned.

import { Renderer, CEL_FRAGMENT_SOURCE } from './renderer.js';
import { buildSanctumWorld, updateSanctum, SANCTUM_GRID, cellToWorld, worldToCell } from './world.js';
import { World, material } from './scene.js';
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
  parseOBJ, parseGLTF, parseGLB, inspectPNG, inspectJPEG, inspectWAV,
} from './worldkit.js';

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

const PROFILES = {
  low: { scale: 0.65, dprCap: 1.0, shadowSize: 512, bloom: false },
  balanced: { scale: 0.85, dprCap: 1.25, shadowSize: 1024, bloom: true },
  high: { scale: 1.0, dprCap: 1.5, shadowSize: 2048, bloom: true },
  cinematic: { scale: 1.15, dprCap: 2.0, shadowSize: 2048, bloom: true },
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
  const el = $('console-log');
  const line = document.createElement('div');
  if (cls) line.className = cls;
  line.textContent = message;
  el.appendChild(line);
  while (el.children.length > 300) el.removeChild(el.firstChild);
  el.scrollTop = el.scrollHeight;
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
    world, environment, gameplay });
}
function loadProject(project, sourceLabel) {
  const errors = validateProject(project);
  if (errors.length) {
    log(`Open failed (${sourceLabel}): ${errors.length} validation error(s)`, 'err');
    errors.slice(0, 12).forEach((e) => log(`  • ${e}`, 'err'));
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
  if (project.name) $('project-name').value = project.name;
  selected = null;
  triggerState = { fired: new Set() };
  rebindSim();
  refreshAll();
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
function refreshHierarchy() {
  const search = $('hierarchy-search').value;
  const rows = flattenHierarchy(world.root, search);
  $('hierarchy-count').textContent =
    `(${world.entities.size - 1} entities${search ? `, ${rows.length} shown` : ''})`;
  const container = $('hierarchy');
  container.textContent = '';
  for (const { entity, depth } of rows) {
    const row = document.createElement('div');
    row.className = 'hrow' + (entity === selected ? ' selected' : '');
    row.style.paddingLeft = `${5 + depth * 14}px`;
    row.title = `${entity.name} (#${entity.id})`;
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
    row.append(eye, name, kind);
    row.addEventListener('click', () => select(entity));
    container.appendChild(row);
  }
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
    `${e.components.prefab ? ` · prefab ${e.components.prefab}` : ''}`;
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

// ---------------------------------------------------------------- material editor
function ensureOwnMaterial(entity) {
  if (!entity.material) return null;
  let refs = 0;
  for (const e of world.entities.values()) if (e.material === entity.material) refs++;
  if (refs > 1) {
    entity.material = { ...entity.material,
      baseColor: [...entity.material.baseColor], rimColor: [...entity.material.rimColor],
      emissiveColor: [...entity.material.emissiveColor],
      outlineColor: [...entity.material.outlineColor],
      name: `${entity.material.name} (${entity.name})` };
  }
  return entity.material;
}
const MAT_RANGES = [
  ['mat-bands', 'diffuseBands', (v) => `${v}`],
  ['mat-rim', 'rimStrength', (v) => v.toFixed(2)],
  ['mat-emissive', 'emissiveStrength', (v) => v.toFixed(2)],
  ['mat-pulse', 'emissivePulse', (v) => v.toFixed(2)],
  ['mat-checker', 'checkerStrength', (v) => v.toFixed(2)],
  ['mat-checker-scale', 'checkerScale', (v) => v.toFixed(1)],
  ['mat-spec', 'specularStrength', (v) => v.toFixed(2)],
  ['mat-opacity', 'opacity', (v) => v.toFixed(2)],
  ['mat-outline-width', 'outlineWidth', (v) => v.toFixed(3)],
];
const MAT_COLORS = [
  ['mat-base', 'baseColor'], ['mat-rim-color', 'rimColor'],
  ['mat-emissive-color', 'emissiveColor'],
];
function refreshMaterial() {
  const e = selected;
  const mat = e?.material;
  const ids = [...MAT_RANGES.map(([id]) => id), ...MAT_COLORS.map(([id]) => id),
    'mat-outline'];
  ids.forEach((id) => { $(id).disabled = !mat; });
  $('mat-meta').textContent = !e
    ? 'Select an entity with a material.'
    : !mat ? `${e.name} has no material (group entity).`
    : `Material "${mat.name}" on ${e.name}. Editing clones shared materials.`;
  if (!mat) return;
  for (const [id, field, fmt] of MAT_RANGES) {
    setField(id, mat[field]);
    $(`${id}-v`).textContent = fmt(mat[field]);
  }
  for (const [id, field] of MAT_COLORS) setField(id, rgbToHex(mat[field]));
  $('mat-outline').checked = mat.outline !== false;
}
function bindMaterial() {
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
  $('mat-outline').addEventListener('change', () => {
    if (!selected?.material) return;
    const entity = selected, after = $('mat-outline').checked;
    const before = entity.material.outline !== false;
    history.execute({
      label: `outline ${entity.name}`,
      redo() { ensureOwnMaterial(entity).outline = after; refreshMaterial(); },
      undo() { ensureOwnMaterial(entity).outline = before; refreshMaterial(); },
    });
    refreshToolbar();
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
      const axisLen = Math.max(1.8, Math.max(...size) * 0.75);
      const origin = selected.worldPosition || center;
      out.push(transient('box', overlayMats.axisX,
        [origin[0] + axisLen / 2, origin[1], origin[2]], [axisLen, 0.055, 0.055]));
      out.push(transient('box', overlayMats.axisY,
        [origin[0], origin[1] + axisLen / 2, origin[2]], [0.055, axisLen, 0.055]));
      out.push(transient('box', overlayMats.axisZ,
        [origin[0], origin[1], origin[2] + axisLen / 2], [0.055, 0.055, axisLen]));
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
  const selectEl = $('anim-figure');
  const previous = selectEl.value;
  selectEl.textContent = '';
  for (const figure of sim.figures) {
    const opt = document.createElement('option');
    opt.value = figure.id;
    opt.textContent = figure.name;
    selectEl.appendChild(opt);
  }
  if ([...selectEl.options].some((o) => o.value === previous)) selectEl.value = previous;
  const figure = currentFigure();
  if (figure) {
    const speed = figure.components.figure.gaitSpeed ?? 1;
    setField('anim-speed', speed);
    $('anim-speed-v').textContent = `${speed.toFixed(2)}×`;
  }
}
function bindAnimation() {
  $('anim-figure').addEventListener('change', () => {
    const figure = currentFigure();
    if (figure) { select(figure); applyGait(figure, preview.phase); }
    refreshFigures();
  });
  $('btn-anim-play').addEventListener('click', () => {
    preview.playing = !preview.playing;
    $('btn-anim-play').textContent = preview.playing ? '⏸ Preview' : '▶ Preview';
    if (preview.playing && mode === 'play') {
      log('Animation preview drives the figure in edit mode; play mode ' +
        'animates all figures via the simulation.');
    }
  });
  $('anim-scrub').addEventListener('input', () => {
    preview.phase = parseFloat($('anim-scrub').value);
    const figure = currentFigure();
    if (figure && mode === 'edit') applyGait(figure, preview.phase);
    $('anim-phase-v').textContent = `phase ${preview.phase.toFixed(2)}`;
  });
  const speed = $('anim-speed');
  let before = null;
  speed.addEventListener('pointerdown', () => {
    before = currentFigure()?.components.figure.gaitSpeed ?? 1;
  });
  speed.addEventListener('input', () => {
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
function bindAssets() {
  const container = $('prefabs');
  for (const prefab of PREFABS) {
    const button = document.createElement('button');
    button.innerHTML = `${esc(prefab.label)}<small>${esc(prefab.description)}</small>`;
    button.addEventListener('click', () => spawnAtFocus(prefab.id));
    container.appendChild(button);
  }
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
        const parsed = parseGLB(await file.arrayBuffer());
        parsed.geometries.forEach((g, i) =>
          spawnMeshGeometry(g, parsed.materials[g.materialIndex], `${file.name}#${i}`));
        log(`Imported GLB ${file.name}: ${parsed.geometries.length} static mesh(es).`, 'ok');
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
          const parsed = parseGLTF(json);
          parsed.geometries.forEach((g, i) =>
            spawnMeshGeometry(g, parsed.materials[g.materialIndex], `${file.name}#${i}`));
          log(`Imported glTF ${file.name}: ${parsed.geometries.length} static mesh(es).`, 'ok');
        }
      } else if (ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'wav') {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const info = ext === 'png' ? inspectPNG(bytes)
          : ext === 'wav' ? inspectWAV(bytes) : inspectJPEG(bytes);
        log(`Inspected ${file.name}: ${JSON.stringify(info)} — texture/audio ` +
          'playback not yet wired; header validated only.', 'ok');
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
  history.clear();
  selected = null;
  mode = 'edit'; paused = false; playSnapshot = null;
  triggerState = { fired: new Set() };
  $('project-name').value = 'Ascendant Sanctum';
  rebindSim();
  refreshAll();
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
  history.clear();
  selected = null;
  mode = 'edit'; paused = false; playSnapshot = null;
  triggerState = { fired: new Set() };
  $('project-name').value = 'Untitled project';
  rebindSim();
  refreshAll();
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
  $('btn-save').addEventListener('click', () => {
    const project = serializeCurrent();
    download(`${slug(project.name)}.trigame.json`, JSON.stringify(project, null, 2));
    log(`Saved project "${project.name}" (${world.entities.size} entities).`, 'ok');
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
      log(`Open failed: ${err.message}`, 'err');
    }
  });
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
function bindViewport() {
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (event) => {
    canvas.setPointerCapture(event.pointerId);
    const orbiting = event.button === 2 || event.button === 1 || event.altKey ||
      tool === 'view';
    const hit = orbiting ? null : pickAt(event);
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
    };
    if (hit && tool === 'translate') {
      world.updateTransforms();
      const planeY = hit.entity.worldPosition?.[1] ?? hit.entity.position[1];
      drag.startGround = rayGroundPlane(pointerRay(event), planeY);
      drag.planeY = planeY;
    }
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!drag) return;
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
      entity.quaternion = qMul(qAxisAngle([0, 1, 0], angle), start.quaternion);
    } else if (tool === 'scale') {
      const factor = Math.exp(dx * 0.005);
      entity.scale = start.scale.map((v) => {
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
      log(`${tool === 'translate' ? 'Moved' : tool === 'rotate' ? 'Rotated' : 'Scaled'} ` +
        `${entity.name} → pos (${entity.position.map((v) => v.toFixed(2)).join(', ')}).`);
    }
  });
  canvas.addEventListener('wheel', (event) => {
    event.preventDefault();
    orbit.dist = clamp(orbit.dist * (1 + Math.sign(event.deltaY) * 0.09), 4, 80);
  }, { passive: false });

  addEventListener('keydown', (event) => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '');
    if ((event.ctrlKey || event.metaKey) && event.code === 'KeyZ') {
      event.preventDefault();
      const label = event.shiftKey ? history.redo() : history.undo();
      log(label ? `${event.shiftKey ? 'Redid' : 'Undid'}: ${label}` : 'Nothing to undo/redo.');
      refreshToolbar();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.code === 'KeyY') {
      event.preventDefault();
      const label = history.redo();
      log(label ? `Redid: ${label}` : 'Nothing to redo.');
      refreshToolbar();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.code === 'KeyD') {
      event.preventDefault();
      duplicateSelected();
      return;
    }
    if (typing) return;
    keys.add(event.code);
    if (event.code === 'Delete' || event.code === 'Backspace') deleteSelected();
    if (event.code === 'KeyV') setTool('view');
    if (event.code === 'KeyG') setTool('translate');
    if (event.code === 'KeyR') setTool('rotate');
    if (event.code === 'KeyF') setTool('scale');
    if (['KeyX', 'KeyY', 'KeyZ'].includes(event.code)) {
      axisConstraint = event.code.slice(3).toLowerCase();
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
  refreshGameplay();
  refreshAssets();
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
  if (dtMs > 0 && dtMs < 2000) frameMsEma = frameMsEma * 0.92 + dtMs * 0.08;

  panCamera(dt);
  if (mode === 'play' && !paused) {
    updateSanctum(sim, dt);
    world.updateTransforms();
    runTriggers();
  } else if (mode === 'edit' && preview.playing) {
    const figure = currentFigure();
    if (figure) {
      const speed = figure.components.figure.gaitSpeed ?? 1;
      preview.phase = (preview.phase + dt * 0.55 * speed) % 1;
      applyGait(figure, preview.phase);
      $('anim-scrub').value = preview.phase;
      $('anim-phase-v').textContent = `phase ${preview.phase.toFixed(2)}`;
    }
  }

  const profile = PROFILES[profileName];
  const scaleFactor = profile.scale *
    Math.min(devicePixelRatio || 1, profile.dprCap);
  const width = Math.max(160, Math.floor(canvas.clientWidth * scaleFactor));
  const height = Math.max(120, Math.floor(canvas.clientHeight * scaleFactor));
  renderer.resize(width, height);
  const drawables = world.updateTransforms();
  const all = [...drawables, ...overlayDrawables(drawables)];
  lastStats = renderer.render(all, cameraFor(width / height), {
    time: sim.time,
    lightDir: lightDirection(environment),
    fogColor: environment.fogColor,
    fogDensity: environment.fogDensity,
    shadows: environment.shadows,
    shadowSize: profile.shadowSize,
    outlines: environment.outlines,
    bloom: environment.bloom && profile.bloom,
    bloomStrength: 0.55,
    exposure: environment.exposure,
    particles: sim.particles,
  });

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
      ` · sim t=${sim.time.toFixed(1)}s`;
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
  bindInspector();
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
  setTransform(name, position) {
    const entity = findByName(world.root, name);
    if (!entity) return false;
    entity.position = [...position];
    refreshInspector();
    return true;
  },
};
