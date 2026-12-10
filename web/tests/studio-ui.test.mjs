// Wave 4 Studio UI logic tests: layout persistence, hierarchy
// grouping/filtering, shortcut mapping, context menus, recent
// projects, timeline state, gizmo picking, telemetry history, rig
// editor schema, thumbnails and the error log.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_LAYOUT, normalizeLayout, serializeLayout, deserializeLayout,
  layoutGrid, entityCategory, hierarchyRows, collapsibleIds,
  SHORTCUTS, visibleShortcuts, shortcutForEvent, contextMenuItems,
  addRecent, parseRecents, projectFileName, createTimeline,
  setTimelineClip, scrubTimeline, advanceTimeline, timelineFraction,
  formatTime, timelineTicks, gizmoHandles, pickGizmoHandle,
  FrameHistory, telemetrySummary, RIG_FIELDS, RIG_COLOR_FIELDS,
  rigPresetIds, applyRigField, prefabThumbnail, ErrorLog,
} from '../engine/studio-ui.js';
import { buildSanctumWorld } from '../engine/world.js';
import { normalizeRig } from '../engine/characters.js';

test('layout: normalize clamps, defaults, round-trips', () => {
  assert.deepEqual(normalizeLayout(null), { ...DEFAULT_LAYOUT });
  const clamped = normalizeLayout({ leftWidth: 9999, bottomHeight: 10,
    bottomTab: 'bogus', leftOpen: false });
  assert.equal(clamped.leftWidth, 560);
  assert.equal(clamped.bottomHeight, 110);
  assert.equal(clamped.bottomTab, 'console');
  assert.equal(clamped.leftOpen, false);
  const layout = { ...DEFAULT_LAYOUT, rightWidth: 420, bottomTab: 'problems' };
  assert.deepEqual(deserializeLayout(serializeLayout(layout)), layout);
  assert.deepEqual(deserializeLayout('{corrupt'), { ...DEFAULT_LAYOUT });
  const grid = layoutGrid({ ...layout, leftOpen: false });
  assert.match(grid.columns, /^0px 6px 1fr 6px 420px$/);
});

test('hierarchy: categories from components and names', () => {
  const { world } = buildSanctumWorld();
  const cats = new Set();
  for (const e of world.entities.values()) cats.add(entityCategory(e));
  assert.ok(cats.has('character'), [...cats].join(','));
  assert.ok(cats.has('architecture') || cats.has('mesh'));
  assert.equal(entityCategory({ name: 'x', components: { agent: {} } }),
    'agent');
  assert.equal(entityCategory({ name: 'ship-hull', components: {},
    geometry: {} }), 'spacecraft');
  assert.equal(entityCategory({ name: 'plain-group', components: {} }),
    'group');
});

test('hierarchy: collapse hides descendants, search forces open', () => {
  const { world } = buildSanctumWorld();
  const all = hierarchyRows(world.root);
  assert.ok(all.length > 100);
  const collapsed = hierarchyRows(world.root,
    { collapsedIds: collapsibleIds(world.root) });
  assert.ok(collapsed.length < all.length);
  assert.ok(collapsed.every((r) => r.depth === 0));
  // Searching while collapsed still finds deep matches with ancestors.
  const found = hierarchyRows(world.root, {
    search: 'chest-core', collapsedIds: collapsibleIds(world.root),
  });
  assert.ok(found.some((r) => r.matches && r.entity.name === 'chest-core'));
  assert.ok(found.length > 1, 'ancestors kept as context');
});

test('hierarchy: category filter narrows and keeps ancestors', () => {
  const { world } = buildSanctumWorld();
  const all = hierarchyRows(world.root);
  const chars = hierarchyRows(world.root, { category: 'character' });
  assert.ok(chars.length > 0 && chars.length < all.length);
  assert.ok(chars.some((r) => r.matches && r.category === 'character'));
  const bogus = hierarchyRows(world.root, { category: 'nope' });
  assert.equal(bogus.length, all.length);
});

test('shortcuts: mapping matches the documented table', () => {
  assert.equal(shortcutForEvent({ code: 'KeyZ', ctrlKey: true }), 'undo');
  assert.equal(shortcutForEvent({ code: 'KeyZ', ctrlKey: true,
    shiftKey: true }), 'redo');
  assert.equal(shortcutForEvent({ code: 'KeyY', ctrlKey: true }), 'redo-alt');
  assert.equal(shortcutForEvent({ code: 'KeyG' }), 'tool-translate');
  assert.equal(shortcutForEvent({ code: 'Space' }), 'play-pause');
  assert.equal(shortcutForEvent({ code: 'Space', shiftKey: true }), 'stop');
  assert.equal(shortcutForEvent({ code: 'Slash', shiftKey: true }),
    'shortcuts');
  assert.equal(shortcutForEvent({ code: 'Slash' }), null);
  assert.equal(shortcutForEvent({ code: 'KeyZ', ctrlKey: false }), 'axis-z');
  assert.equal(shortcutForEvent({ code: 'F1' }), null);
  const visible = visibleShortcuts();
  assert.ok(visible.length >= 14);
  assert.ok(visible.every((s) => s.keys && s.label));
  assert.equal(new Set(SHORTCUTS.map((s) => s.action)).size,
    SHORTCUTS.length, 'actions unique');
});

test('context menu: selection and figure items gate correctly', () => {
  const none = contextMenuItems({});
  assert.equal(none.find((i) => i.id === 'delete').enabled, false);
  assert.equal(none.find((i) => i.id === 'tool-rotate').enabled, true);
  assert.ok(!none.some((i) => i.id === 'edit-rig'));
  const fig = contextMenuItems({ hasSelection: true, isFigure: true });
  assert.equal(fig.find((i) => i.id === 'delete').enabled, true);
  assert.ok(fig.some((i) => i.id === 'edit-rig'));
});

test('recents: dedupe, cap, oversized project dropped but listed', () => {
  let recents = [];
  recents = addRecent(recents, { name: 'A', project: '{}', entities: 3 });
  recents = addRecent(recents, { name: 'B', project: 'x'.repeat(2_000_000) });
  recents = addRecent(recents, { name: 'A', project: '{"v":2}' });
  assert.deepEqual(recents.map((r) => r.name), ['A', 'B']);
  assert.equal(recents[1].project, null);
  for (let i = 0; i < 12; i++) recents = addRecent(recents, { name: `P${i}` });
  assert.equal(recents.length, 8);
  assert.deepEqual(parseRecents('not json'), []);
  assert.equal(parseRecents(JSON.stringify(recents)).length, 8);
  assert.equal(projectFileName('My Sanctum!'), 'my-sanctum.json');
  assert.equal(projectFileName(''), 'project.json');
});

test('timeline: scrub, loop wrap, one-shot stop, ticks', () => {
  const tl = createTimeline({ duration: 2, loop: true });
  scrubTimeline(tl, 0.25);
  assert.equal(tl.time, 0.5);
  tl.playing = true;
  advanceTimeline(tl, 1.75);
  assert.ok(Math.abs(tl.time - 0.25) < 1e-9, 'wrapped');
  setTimelineClip(tl, { duration: 0.62, loop: false });
  scrubTimeline(tl, 0.9);
  advanceTimeline(tl, 1);
  assert.equal(tl.time, 0.62);
  assert.equal(tl.playing, false);
  assert.equal(timelineFraction(tl), 1);
  assert.equal(formatTime(65.5), '1:05.50');
  const ticks = timelineTicks(2);
  assert.ok(ticks.length >= 5 && ticks[0].fraction === 0 &&
    ticks.at(-1).fraction === 1);
});

test('gizmo: handles per tool and ray picking', () => {
  const origin = [0, 1, 0];
  assert.equal(gizmoHandles('translate', origin, 24).length, 4);
  assert.equal(gizmoHandles('rotate', origin, 24).length, 3);
  assert.equal(gizmoHandles('scale', origin, 24).length, 4);
  const handles = gizmoHandles('translate', origin, 24);
  const xTip = handles.find((h) => h.axis === 'x').tip;
  // Ray straight at the X tip from +Z.
  const hit = pickGizmoHandle(handles,
    { origin: [xTip[0], xTip[1], xTip[2] + 10], dir: [0, 0, -1] });
  assert.equal(hit.axis, 'x');
  const miss = pickGizmoHandle(handles,
    { origin: [50, 50, 50], dir: [0, 1, 0] });
  assert.equal(miss, null);
  // Ring picking: ray through the Y ring (XZ plane) at radius = length.
  const rings = gizmoHandles('rotate', origin, 24);
  const len = rings[0].length;
  const ringHit = pickGizmoHandle(rings,
    { origin: [len, 11, 0], dir: [0, -1, 0] });
  assert.equal(ringHit.axis, 'y');
});

test('telemetry: frame history average, p95, sparkline', () => {
  const history = new FrameHistory(10);
  for (let i = 1; i <= 20; i++) history.push(i);
  assert.equal(history.samples.length, 10);
  assert.equal(history.average, 15.5);
  assert.ok(history.p95 >= 19);
  const points = history.sparkline();
  assert.equal(points.length, 10);
  assert.equal(points[0][0], 0);
  assert.equal(points.at(-1)[0], 1);
  assert.match(telemetrySummary(
    { drawCalls: 42, triangles: 12345 }, 16.7), /60 fps/);
});

test('rig editor schema: fields clamp through normalizeRig', () => {
  assert.equal(RIG_FIELDS.length, 9);
  assert.equal(RIG_COLOR_FIELDS.length, 6);
  assert.equal(rigPresetIds().length, 6);
  const rig = applyRigField({}, 'bulk', 99);
  assert.equal(rig.bulk, 1.7);
  assert.deepEqual(applyRigField(rig, 'crest', true),
    normalizeRig({ ...rig, crest: true }));
  for (const field of RIG_FIELDS) {
    const applied = applyRigField({}, field.key, field.max);
    assert.equal(applied[field.key], field.max, field.key);
  }
});

test('thumbnails + error log', () => {
  assert.equal(prefabThumbnail('tower').shape, 'tower');
  assert.equal(prefabThumbnail('unknown').shape, 'square');
  const log = new ErrorLog(3);
  let notified = 0;
  log.onChange(() => notified++);
  log.add('a'); log.add('b'); log.add('c'); log.add('d');
  assert.equal(log.count, 3);
  assert.equal(log.entries[0].message, 'b');
  assert.equal(notified, 4);
  log.clear();
  assert.equal(log.count, 0);
});
