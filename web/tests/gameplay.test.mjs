// Gameplay framework tests (Wave 4, child B).
// Run: node --test web/tests/gameplay.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../engine/gameplay.js';

const OPEN = [
  '#########',
  '#.......#',
  '#.......#',
  '#.......#',
  '#########',
];
// Centre cell [3,3] is fully enclosed by walls.
const ENCLOSED = [
  '#######',
  '#.....#',
  '#.###.#',
  '#.#.#.#',
  '#.###.#',
  '#.....#',
  '#######',
];
// Wall at [2,2] blocks the row-2 sight line.
const WALLED = [
  '#####',
  '#...#',
  '#.#.#',
  '#...#',
  '#####',
];

test('createGameState: defaults and system overrides', () => {
  const s = G.createGameState();
  assert.equal(s.version, 1);
  for (const name of G.SYSTEM_NAMES) assert.equal(s.systems[name], true, name);
  assert.equal(s.player.level, 1);
  assert.deepEqual(s.inventory, { items: {}, equipment: {} });
  assert.ok(s.resources.alloy > 0 && s.resources.crystal > 0 && s.resources.energyCells > 0);
  assert.ok(s.population.cap > 0);
  assert.deepEqual(s.buildings, []);
  assert.deepEqual(s.squad, []);
  const s2 = G.createGameState({ systems: { combat: false }, playerName: 'Ash' });
  assert.equal(s2.systems.combat, false);
  assert.equal(s2.systems.quests, true);
  assert.equal(s2.player.name, 'Ash');
});

test('catalogs are well-formed', () => {
  for (const [id, item] of Object.entries(G.ITEMS)) {
    assert.equal(item.id, id);
    assert.ok(item.name && item.effects && typeof item.price === 'number');
  }
  for (const recipe of Object.values(G.RECIPES)) {
    assert.ok(Object.keys(recipe.inputs).length > 0);
    assert.ok(Object.keys(recipe.outputs).length > 0);
  }
  for (const b of Object.values(G.BUILDINGS)) {
    assert.ok(b.cost && typeof b.popCapDelta === 'number');
  }
  for (const sk of Object.values(G.SKILLS)) {
    assert.ok(sk.maxRank > 0 && sk.cost > 0);
  }
});

test('XP curve, level-up grants skill points, spending respects rank/cost', () => {
  const s = G.createGameState();
  assert.equal(G.xpForLevel(1), 0);
  assert.equal(G.xpForLevel(2), 100);
  assert.equal(G.xpForLevel(3), 300);
  let r = G.gainXP(s, 99);
  assert.equal(r.leveled, false);
  assert.equal(r.level, 1);
  r = G.gainXP(s, 1);
  assert.deepEqual([r.leveled, r.level, r.skillPoints], [true, 2, 1]);
  // Multi-level jump: 300 total is level 3, 600 is level 4.
  r = G.gainXP(s, 500);
  assert.deepEqual([r.level, r.skillPoints], [4, 3]);
  // marksmanship costs 2 per rank.
  assert.equal(G.spendSkillPoint(s, 'marksmanship').ok, true);
  assert.equal(s.player.skills.marksmanship, 1);
  assert.equal(s.player.skillPoints, 1);
  assert.equal(G.spendSkillPoint(s, 'marksmanship').ok, false); // insufficient
  // vitality raises max health.
  const before = s.player.maxHealth;
  assert.equal(G.spendSkillPoint(s, 'vitality').ok, true);
  assert.equal(s.player.maxHealth, before + 10);
  assert.equal(G.spendSkillPoint(s, 'nope').ok, false);
  // Max rank.
  const s2 = G.createGameState();
  s2.player.skillPoints = 99;
  for (let i = 0; i < G.SKILLS.vitality.maxRank; i++) {
    assert.equal(G.spendSkillPoint(s2, 'vitality').ok, true);
  }
  assert.equal(G.spendSkillPoint(s2, 'vitality').ok, false);
  assert.equal(G.gainXP(s2, -5).ok, false);
});

test('inventory: add/remove/equip/unequip/use', () => {
  const s = G.createGameState();
  assert.equal(G.equipItem(s, 'pulse-blade').ok, false); // not owned
  G.addItem(s, 'pulse-blade', 1);
  G.addItem(s, 'arc-lance', 1);
  G.addItem(s, 'ember-tonic', 2);
  assert.equal(G.getItemCount(s, 'ember-tonic'), 2);
  let r = G.equipItem(s, 'pulse-blade');
  assert.deepEqual([r.ok, r.slot], [true, 'weapon']);
  r = G.equipItem(s, 'arc-lance'); // replaces in slot
  assert.equal(r.previous, 'pulse-blade');
  assert.equal(s.inventory.equipment.weapon, 'arc-lance');
  assert.equal(G.equipItem(s, 'ember-tonic').ok, false); // no slot
  assert.equal(G.unequipItem(s, 'weapon').ok, true);
  assert.equal(s.inventory.equipment.weapon, undefined);
  assert.equal(G.unequipItem(s, 'weapon').ok, false);
  // Consumable heals and is consumed.
  s.player.health = 50;
  r = G.useItem(s, 'ember-tonic');
  assert.equal(r.ok, true);
  assert.equal(s.player.health, 90);
  assert.equal(G.getItemCount(s, 'ember-tonic'), 1);
  // Heal clamps at max.
  r = G.useItem(s, 'ember-tonic');
  assert.equal(s.player.health, s.player.maxHealth);
  assert.equal(r.effects.heal, 10);
  assert.equal(G.useItem(s, 'ember-tonic').ok, false); // none left
  assert.equal(G.useItem(s, 'pulse-blade').ok, false); // not consumable
  // Energy consumable.
  G.addItem(s, 'focus-draught', 1);
  s.player.energy = 10;
  G.useItem(s, 'focus-draught');
  assert.equal(s.player.energy, 40);
  // Remove: insufficient is a clean refusal, exact removal deletes key.
  assert.equal(G.removeItem(s, 'pulse-blade', 2).ok, false);
  assert.equal(G.getItemCount(s, 'pulse-blade'), 1);
  assert.equal(G.removeItem(s, 'pulse-blade', 1).ok, true);
  assert.equal('pulse-blade' in s.inventory.items, false);
});

test('damage: shield absorbs before health; heal clamps', () => {
  const s = G.createGameState(); // health 100, shield 25
  let r = G.applyDamage(s, 10);
  assert.deepEqual([r.shieldDamage, r.healthDamage, s.player.shield, s.player.health],
    [10, 0, 15, 100]);
  r = G.applyDamage(s, 40);
  assert.deepEqual([r.shieldDamage, r.healthDamage, s.player.shield, s.player.health],
    [15, 25, 0, 75]);
  // Plain target object form.
  const foe = { health: 30, maxHealth: 30, shield: 5, maxShield: 5 };
  G.applyDamage(foe, 100);
  assert.equal(foe.health, 0);
  // Bypass shield.
  const foe2 = { health: 30, maxHealth: 30, shield: 5, maxShield: 5 };
  G.applyDamage(foe2, 10, { bypassShield: true });
  assert.deepEqual([foe2.shield, foe2.health], [5, 20]);
  // Heal.
  r = G.heal(s, 1000);
  assert.equal(s.player.health, 100);
  assert.equal(r.healed, 25);
});

test('status effects: tick damage, regen, expiry, refresh', () => {
  const s = G.createGameState();
  s.player.shield = 25;
  G.applyStatusEffect(s, { id: 'venom', duration: 3, tickDamage: 2 });
  let r = G.tickStatusEffects(s, 1);
  assert.equal(s.player.health, 98); // bypasses shield
  assert.equal(s.player.shield, 25);
  assert.deepEqual(r.expired, []);
  // Overshooting dt only ticks for the remaining duration (2s * 2 = 4).
  r = G.tickStatusEffects(s, 10);
  assert.equal(s.player.health, 94);
  assert.deepEqual(r.expired, ['venom']);
  assert.equal(s.player.statusEffects.length, 0);
  // Regen clamps at max health.
  G.applyStatusEffect(s, { id: 'renewal', duration: 5, regen: 10 });
  G.tickStatusEffects(s, 1);
  assert.equal(s.player.health, 100);
  // Re-applying the same id refreshes instead of stacking.
  G.applyStatusEffect(s, { id: 'renewal', duration: 5, regen: 10 });
  assert.equal(s.player.statusEffects.length, 1);
  assert.equal(G.applyStatusEffect(s, { id: 'x', duration: 0 }).ok, false);
});

test('combat: LOS blocked vs clear, range, weapon damage', () => {
  const s = G.createGameState();
  assert.equal(G.canShoot(WALLED, [1, 2], [3, 2]), false); // wall between
  assert.equal(G.canShoot(WALLED, [1, 1], [3, 1]), true);
  assert.equal(G.canShoot(null, [0, 0], [9, 9]), true);
  assert.equal(G.canShoot(OPEN, [1, 1], [7, 1], 3), false); // out of range
  const foe = { cell: [3, 2], health: 50, maxHealth: 50, shield: 0, faction: 'enemy' };
  const atk = { cell: [1, 2], damage: 12, range: 6, faction: 'player' };
  let r = G.resolveAttack(s, atk, foe, WALLED);
  assert.deepEqual([r.ok, r.hit, r.damage, foe.health], [false, false, 0, 50]);
  assert.match(r.reason, /line of sight/);
  foe.cell = [3, 1]; atk.cell = [1, 1];
  r = G.resolveAttack(s, atk, foe, WALLED);
  assert.deepEqual([r.ok, r.hit, r.damage, foe.health], [true, true, 12, 38]);
  foe.cell = [3, 3];
  r = G.resolveAttack(s, atk, foe, OPEN);
  assert.equal(r.ok, true);
  // Out of range.
  const far = { cell: [7, 3], health: 50, maxHealth: 50, faction: 'enemy' };
  r = G.resolveAttack(s, { cell: [1, 1], damage: 5, range: 3 }, far, OPEN);
  assert.deepEqual([r.ok, r.hit], [false, false]);
  assert.match(r.reason, /range/);
  // Player as attacker uses equipped weapon damage.
  G.addItem(s, 'arc-lance', 1);
  G.equipItem(s, 'arc-lance');
  s.player.cell = [1, 1];
  const foe2 = { cell: [3, 1], health: 50, maxHealth: 50, shield: 10, maxShield: 10, faction: 'enemy' };
  r = G.resolveAttack(s, s, foe2, OPEN);
  assert.equal(r.damage, 20);
  assert.deepEqual([foe2.shield, foe2.health], [0, 40]);
});

test('projectiles: step hits target, wall stops, friendly fire off, expiry', () => {
  const foe = { cell: [4, 1], health: 50, maxHealth: 50, shield: 10, maxShield: 10, faction: 'enemy' };
  const list = [G.createProjectile({ from: [1, 1], to: [7, 1], speed: 10, damage: 15, faction: 'player' })];
  let hits = G.stepProjectiles(list, 0.5, [foe], OPEN);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].target, foe);
  assert.deepEqual([foe.shield, foe.health], [0, 45]); // shield first
  assert.equal(list.length, 0); // consumed
  // Wall blocks: target behind the [2,2] wall is never hit.
  const behind = { cell: [3, 2], health: 50, maxHealth: 50, faction: 'enemy' };
  const list2 = [G.createProjectile({ from: [1, 2], to: [3, 2], speed: 10, damage: 15, faction: 'player' })];
  hits = G.stepProjectiles(list2, 1, [behind], WALLED);
  assert.equal(hits.length, 0);
  assert.equal(behind.health, 50);
  assert.equal(list2.length, 0); // died on the wall
  // Same faction is not hit; projectile expires at its aim point.
  const ally = { cell: [3, 1], health: 50, maxHealth: 50, faction: 'player' };
  const list3 = [G.createProjectile({ from: [1, 1], to: [5, 1], speed: 10, damage: 15, faction: 'player' })];
  hits = G.stepProjectiles(list3, 1, [ally], OPEN);
  assert.equal(hits.length, 0);
  assert.equal(ally.health, 50);
  assert.equal(list3.length, 0);
  // Slow projectile travels incrementally.
  const list4 = [G.createProjectile({ from: [1, 1], to: [7, 1], speed: 2, damage: 5 })];
  G.stepProjectiles(list4, 0.5, [], OPEN);
  assert.equal(list4.length, 1);
  assert.deepEqual(list4[0].position, [2, 1]);
});

test('squad: move order paths and arrives; enclosed order fails clean', () => {
  const a = G.createSquadMember('a', [1, 1]);
  const b = G.createSquadMember('b', [1, 5]);
  let results = G.orderSquad([a, b], { type: 'move', cell: [5, 1] }, ENCLOSED);
  assert.equal(results[0].ok, true);
  assert.ok(a.path.length > 1);
  for (const [x, y] of a.path) assert.notEqual(ENCLOSED[y][x], '#');
  for (let i = 0; i < 200 && a.state === 'moving'; i++) G.stepSquad([a], 0.1, ENCLOSED);
  assert.deepEqual(a.cell, [5, 1]);
  assert.equal(a.state, 'idle');
  // Enclosed destination: fail clean — previous path/order untouched,
  // and no movement through walls.
  const priorPath = b.path;
  assert.ok(priorPath.length > 0);
  results = G.orderSquad([b], { type: 'move', cell: [3, 3] }, ENCLOSED);
  assert.equal(results[0].ok, false);
  assert.equal(b.path, priorPath);
  G.orderSquad([b], { type: 'hold' }, ENCLOSED);
  G.stepSquad([b], 1, ENCLOSED);
  assert.deepEqual(b.cell, [1, 5]);
  // Attack order on the enclosed cell also fails clean.
  results = G.orderSquad([b], { type: 'attack', targetCell: [3, 3] }, ENCLOSED);
  assert.equal(results[0].ok, false);
  // Attack order paths adjacent to a blocked target cell.
  const c = G.createSquadMember('c', [1, 1]);
  results = G.orderSquad([c], { type: 'attack', targetCell: [2, 2] }, ENCLOSED);
  assert.equal(results[0].ok, true);
  for (let i = 0; i < 200 && c.state === 'moving'; i++) G.stepSquad([c], 0.1, ENCLOSED);
  assert.equal(c.state, 'attacking');
  assert.notEqual(ENCLOSED[c.cell[1]][c.cell[0]], '#');
  // Hold clears path.
  G.orderSquad([c], { type: 'move', cell: [5, 5] }, ENCLOSED);
  G.orderSquad([c], { type: 'hold' }, ENCLOSED);
  assert.equal(c.path.length, 0);
  assert.equal(c.state, 'idle');
});

const DIALOGUE = {
  start: 'greet',
  nodes: {
    greet: {
      speaker: 'Keeper', text: 'The gate remembers you.',
      choices: [
        { text: 'Ask about the key', next: 'key' },
        { text: 'Show the sigil', next: 'vault',
          condition: { flag: 'hasSigil', equals: true } },
        { text: 'Leave', next: null },
      ],
    },
    key: {
      speaker: 'Keeper', text: 'Take this tonic, and mind the wardens.',
      choices: [
        { text: 'Accept', next: null,
          effects: { setFlag: { metKeeper: true }, giveItem: { 'ember-tonic': 1 },
                     xp: 50, quest: { id: 'gate-quest', action: 'start' } } },
      ],
    },
    vault: { speaker: 'Keeper', text: 'The vault opens.', choices: [
      { text: 'Enter', next: null, effects: { setFlag: 'enteredVault' } },
    ] },
  },
};

test('dialogue: validation, branch, condition gate, effects', () => {
  assert.throws(() => G.createDialogue({ start: 'x', nodes: {} }), /start/);
  assert.throws(() => G.createDialogue({
    start: 'a', nodes: { a: { text: 'hi', choices: [{ text: 'go', next: 'ghost' }] } },
  }), /unknown node/);
  const s = G.createGameState();
  G.defineQuest(s, 'gate-quest', { title: 'The Gate', stages: ['Enter'] });
  const runner = G.startDialogue(s, DIALOGUE);
  let node = G.currentNode(s, runner);
  assert.equal(node.id, 'greet');
  assert.equal(node.choices[1].available, false); // no sigil yet
  // Condition-gated choice refuses without moving.
  let r = G.chooseDialogue(s, runner, 1);
  assert.equal(r.ok, false);
  assert.equal(G.currentNode(s, runner).id, 'greet');
  // Branch to key, accept: all effects applied.
  r = G.chooseDialogue(s, runner, 0);
  assert.equal(r.ok, true);
  assert.equal(r.node.id, 'key');
  r = G.chooseDialogue(s, runner, 0);
  assert.equal(r.ok, true);
  assert.equal(r.ended, true);
  assert.equal(s.flags.metKeeper, true);
  assert.equal(G.getItemCount(s, 'ember-tonic'), 1);
  assert.equal(s.player.xp, 50);
  assert.equal(G.questState(s, 'gate-quest'), 'active');
  assert.equal(G.currentNode(s, runner), null);
  assert.equal(G.chooseDialogue(s, runner, 0).ok, false);
  // With the flag set, the gated branch opens.
  s.flags.hasSigil = true;
  const runner2 = G.startDialogue(s, DIALOGUE);
  assert.equal(G.currentNode(s, runner2).choices[1].available, true);
  r = G.chooseDialogue(s, runner2, 1);
  assert.equal(r.node.id, 'vault');
  r = G.chooseDialogue(s, runner2, 0);
  assert.equal(r.ended, true);
  assert.equal(s.flags.enteredVault, true);
  // Bad index refuses.
  const runner3 = G.startDialogue(s, DIALOGUE);
  assert.equal(G.chooseDialogue(s, runner3, 99).ok, false);
});

test('quests: lifecycle, stage advance, rewards granted once', () => {
  const s = G.createGameState();
  assert.equal(G.questState(s, 'missing'), null);
  assert.equal(G.startQuest(s, 'missing').ok, false);
  G.defineQuest(s, 'q1', {
    title: 'First Steps', stages: ['Go', 'Return'],
    rewards: { xp: 100, items: { 'shield-cell': 2 }, resources: { alloy: 25 } },
  });
  assert.equal(G.questState(s, 'q1'), 'inactive');
  assert.equal(G.advanceQuest(s, 'q1').ok, false); // not active
  assert.equal(G.startQuest(s, 'q1').ok, true);
  assert.equal(G.startQuest(s, 'q1').ok, false); // already active
  let r = G.advanceQuest(s, 'q1');
  assert.deepEqual([r.state, r.stage, r.completed], ['active', 1, false]);
  const alloyBefore = s.resources.alloy;
  r = G.advanceQuest(s, 'q1'); // past final stage -> complete + rewards
  assert.deepEqual([r.state, r.completed], ['complete', true]);
  assert.equal(s.player.level, 2); // 100 XP
  assert.equal(G.getItemCount(s, 'shield-cell'), 2);
  assert.equal(s.resources.alloy, alloyBefore + 25);
  // No double rewards.
  assert.equal(G.completeQuest(s, 'q1').ok, false);
  assert.equal(G.advanceQuest(s, 'q1').ok, false);
  assert.equal(G.getItemCount(s, 'shield-cell'), 2);
  // Direct completion and failure paths.
  G.defineQuest(s, 'q2', { title: 'Second', stages: ['Only'] });
  G.startQuest(s, 'q2');
  assert.equal(G.completeQuest(s, 'q2').ok, true);
  G.defineQuest(s, 'q3', { title: 'Third', stages: ['Only'] });
  G.startQuest(s, 'q3');
  assert.equal(G.failQuest(s, 'q3').ok, true);
  assert.equal(G.questState(s, 'q3'), 'failed');
});

test('factions: delta/set, clamping, standing thresholds', () => {
  const s = G.createGameState();
  assert.equal(G.factionStanding(s, 'wardens'), 'neutral');
  assert.equal(G.factionStanding(s, 'unknown'), 'neutral');
  G.setFactionRelation(s, 'wardens', 30); // delta
  assert.equal(s.factions.wardens.relation, 30);
  assert.equal(G.factionStanding(s, 'wardens'), 'friendly');
  G.setFactionRelation(s, 'wardens', -10);
  assert.equal(s.factions.wardens.relation, 20);
  assert.equal(G.factionStanding(s, 'wardens'), 'neutral');
  G.setFactionRelation(s, 'wardens', 80, { mode: 'set' });
  assert.equal(G.factionStanding(s, 'wardens'), 'allied');
  G.setFactionRelation(s, 'wardens', 999); // clamps
  assert.equal(s.factions.wardens.relation, 100);
  // Boundaries.
  const bands = [[-100, 'hostile'], [-26, 'hostile'], [-25, 'neutral'],
    [24, 'neutral'], [25, 'friendly'], [74, 'friendly'], [75, 'allied']];
  for (const [value, standing] of bands) {
    G.setFactionRelation(s, 'drifters', value, 'set');
    assert.equal(G.factionStanding(s, 'drifters'), standing, `${value}`);
  }
  // New factions are created on use.
  G.setFactionRelation(s, 'newcomers', -60);
  assert.equal(G.factionStanding(s, 'newcomers'), 'hostile');
});

test('gatherer: full loop deposits and credits resources', () => {
  const s = G.createGameState();
  const alloyBefore = s.resources.alloy;
  const node = { cell: [5, 2], type: 'alloy', amount: 10 };
  const g = G.createGatherer('g1', [1, 2]);
  const r = G.assignGather(g, node, [1, 2], OPEN);
  assert.equal(r.ok, true);
  assert.equal(g.state, 'toResource');
  const seen = [g.state];
  for (let i = 0; i < 500 && g.state !== 'idle'; i++) {
    G.stepGatherer(g, 0.1, OPEN, s);
    if (seen[seen.length - 1] !== g.state) seen.push(g.state);
    assert.notEqual(OPEN[g.cell[1]][g.cell[0]], '#', 'never in a wall');
  }
  assert.deepEqual(seen, ['toResource', 'gathering', 'toDepot', 'depositing', 'idle']);
  assert.equal(s.resources.alloy, alloyBefore + 10); // deposit actually credits
  assert.equal(node.amount, 0);
  assert.equal(g.carrying.amount, 0);
  assert.deepEqual(g.cell, [1, 2]); // back at the depot
});

test('gatherer: multiple trips until node depleted; crystal type', () => {
  const s = G.createGameState();
  const crystalBefore = s.resources.crystal;
  const node = { cell: [3, 2], type: 'crystal', amount: 25 }; // capacity 10
  const g = G.createGatherer('g1', [1, 2]);
  G.assignGather(g, node, [1, 2], OPEN);
  for (let i = 0; i < 2000 && g.state !== 'idle'; i++) {
    G.stepGatherer(g, 0.1, OPEN, s);
  }
  assert.equal(g.state, 'idle');
  assert.equal(s.resources.crystal, crystalBefore + 25);
  assert.equal(node.amount, 0);
});

test('gatherer: unreachable resource or depot blocks, never walks', () => {
  const s = G.createGameState();
  // Resource inside the enclosed cell.
  const g = G.createGatherer('g1', [1, 1]);
  let r = G.assignGather(g, { cell: [3, 3], type: 'alloy', amount: 10 }, [1, 1], ENCLOSED);
  assert.equal(r.ok, false);
  assert.equal(g.state, 'blocked');
  assert.match(g.reason, /resource unreachable/);
  G.stepGatherer(g, 1, ENCLOSED, s);
  assert.deepEqual(g.cell, [1, 1]); // did not move
  // Depot inside the enclosed cell.
  const g2 = G.createGatherer('g2', [1, 1]);
  r = G.assignGather(g2, { cell: [5, 1], type: 'alloy', amount: 10 }, [3, 3], ENCLOSED);
  assert.equal(r.ok, false);
  assert.equal(g2.state, 'blocked');
  assert.match(g2.reason, /depot unreachable/);
  G.stepGatherer(g2, 1, ENCLOSED, s);
  assert.deepEqual(g2.cell, [1, 1]);
});

test('economy: trade atomicity, buy/sell with alloy', () => {
  const s = G.createGameState();
  G.addItem(s, 'crystal-shard', 2);
  const alloyBefore = s.resources.alloy;
  // Insufficient give: nothing changes on either side.
  let r = G.trade(s, { give: { 'crystal-shard': 5 }, receive: { alloy: 50 } });
  assert.equal(r.ok, false);
  assert.equal(G.getItemCount(s, 'crystal-shard'), 2);
  assert.equal(s.resources.alloy, alloyBefore);
  // Successful barter across items and resources.
  r = G.trade(s, { give: { 'crystal-shard': 2 }, receive: { alloy: 40, 'ember-tonic': 1 } });
  assert.equal(r.ok, true);
  assert.equal(G.getItemCount(s, 'crystal-shard'), 0);
  assert.equal(G.getItemCount(s, 'ember-tonic'), 1);
  assert.equal(s.resources.alloy, alloyBefore + 40);
  assert.equal(r.valueGive, 2 * G.PRICES['crystal-shard']);
  // Buy / sell.
  const alloy2 = s.resources.alloy;
  r = G.buyItem(s, 'pulse-blade', 1);
  assert.equal(r.ok, true);
  assert.equal(s.resources.alloy, alloy2 - G.ITEMS['pulse-blade'].price);
  assert.equal(G.getItemCount(s, 'pulse-blade'), 1);
  r = G.sellItem(s, 'pulse-blade', 1);
  assert.equal(r.ok, true);
  assert.equal(r.proceeds, Math.floor(G.ITEMS['pulse-blade'].price / 2));
  assert.equal(G.getItemCount(s, 'pulse-blade'), 0);
  assert.equal(G.sellItem(s, 'pulse-blade', 1).ok, false);
  s.resources.alloy = 0;
  assert.equal(G.buyItem(s, 'arc-lance', 1).ok, false);
  assert.equal(G.getItemCount(s, 'arc-lance'), 0);
});

test('construction: cost deduction, pop cap, train cap enforced', () => {
  const s = G.createGameState();
  assert.equal(G.canBuild(s, 'habitat-pod'), true);
  assert.equal(G.canBuild(s, 'nope'), false);
  const alloyBefore = s.resources.alloy, capBefore = s.population.cap;
  let r = G.construct(s, 'habitat-pod', [2, 2]);
  assert.equal(r.ok, true);
  assert.equal(s.resources.alloy, alloyBefore - G.BUILDINGS['habitat-pod'].cost.alloy);
  assert.equal(s.population.cap, capBefore + G.BUILDINGS['habitat-pod'].popCapDelta);
  assert.equal(s.buildings.length, 1);
  assert.deepEqual(s.buildings[0].cell, [2, 2]);
  // Insufficient resources: atomic refusal.
  s.resources.alloy = 10;
  assert.equal(G.canBuild(s, 'crystal-refinery'), false);
  assert.equal(G.construct(s, 'crystal-refinery', [3, 3]).ok, false);
  assert.equal(s.resources.alloy, 10);
  assert.equal(s.buildings.length, 1);
  // Train up to the cap, then refusal.
  s.resources.alloy = 1000;
  s.population.current = s.population.cap - 1;
  assert.equal(G.trainUnit(s, { alloy: 20 }).ok, true);
  assert.equal(s.population.current, s.population.cap);
  assert.equal(s.resources.alloy, 980);
  r = G.trainUnit(s, { alloy: 20 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /population cap/);
  assert.equal(s.resources.alloy, 980); // not charged
  // Numeric cost form + population cost.
  s.population.cap += 5;
  assert.equal(G.trainUnit(s, 30).ok, true);
  assert.equal(G.trainUnit(s, { alloy: 10, population: 2 }).ok, true);
});

test('crafting: atomic inputs to output', () => {
  const s = G.createGameState();
  assert.equal(G.canCraft(s, 'repair-kit'), false);
  let r = G.craft(s, 'repair-kit');
  assert.equal(r.ok, false);
  G.addItem(s, 'alloy-ingot', 2);
  // Still missing crystal-shard: nothing consumed.
  assert.equal(G.craft(s, 'repair-kit').ok, false);
  assert.equal(G.getItemCount(s, 'alloy-ingot'), 2);
  G.addItem(s, 'crystal-shard', 1);
  assert.equal(G.canCraft(s, 'repair-kit'), true);
  r = G.craft(s, 'repair-kit');
  assert.equal(r.ok, true);
  assert.deepEqual(r.outputs, { 'repair-kit': 1 });
  assert.equal(G.getItemCount(s, 'alloy-ingot'), 0);
  assert.equal(G.getItemCount(s, 'crystal-shard'), 0);
  assert.equal(G.getItemCount(s, 'repair-kit'), 1);
  assert.equal(G.craft(s, 'nope').ok, false);
});

test('door: locked refuses, unlock, openness thresholds block consistently', () => {
  const door = G.createDoor('d1', { locked: true });
  assert.equal(door.state, 'locked');
  assert.equal(G.doorBlocksMovement(door), true);
  assert.equal(G.doorBlocksLOS(door), true);
  assert.equal(G.toggleDoor(door).ok, false);
  G.stepDoor(door, 5);
  assert.equal(door.openness, 0);
  assert.equal(G.unlockDoor(door).ok, true);
  assert.equal(door.state, 'closed');
  assert.equal(G.toggleDoor(door).ok, true);
  assert.equal(door.state, 'opening');
  G.stepDoor(door, 0.5);
  assert.equal(door.openness, 0.5);
  assert.equal(G.doorBlocksMovement(door), true); // <= 0.8 still solid
  assert.equal(G.doorBlocksLOS(door), true);
  G.stepDoor(door, 0.31);
  assert.ok(door.openness > 0.8);
  assert.equal(G.doorBlocksMovement(door), false);
  assert.equal(G.doorBlocksLOS(door), false);
  G.stepDoor(door, 1);
  assert.deepEqual([door.state, door.openness], ['open', 1]);
  // Close again; crossing back below 0.8 blocks again.
  G.toggleDoor(door);
  assert.equal(door.state, 'closing');
  G.stepDoor(door, 0.5);
  assert.equal(G.doorBlocksMovement(door), true);
  G.stepDoor(door, 1);
  assert.deepEqual([door.state, door.openness], ['closed', 0]);
  // Relock only when closed.
  assert.equal(G.lockDoor(door).ok, true);
  assert.equal(door.state, 'locked');
});

test('save/load: round-trip preserves everything; invalid saves throw', () => {
  const s = G.createGameState({ systems: { squad: false } });
  G.gainXP(s, 350);
  G.spendSkillPoint(s, 'vitality');
  G.addItem(s, 'pulse-blade', 1);
  G.equipItem(s, 'pulse-blade');
  G.addItem(s, 'ember-tonic', 3);
  G.defineQuest(s, 'q1', { title: 'T', stages: ['a', 'b'], rewards: { xp: 10 } });
  G.startQuest(s, 'q1');
  G.setFactionRelation(s, 'wardens', 40);
  s.flags.metKeeper = true;
  s.squad.push('a', 'b');
  G.construct(s, 'habitat-pod', [2, 2]);
  G.trainUnit(s, { alloy: 5 });
  G.applyStatusEffect(s, { id: 'venom', duration: 2, tickDamage: 1 });
  s.time = 123.5;

  const envelope = G.serializeGame(s, { savedAt: null });
  assert.equal(envelope.schema, 'trigame-ascendant-save');
  assert.equal(envelope.version, 1);
  const restored = G.deserializeGame(JSON.parse(JSON.stringify(envelope)));
  assert.deepEqual(restored, s);
  // String form also accepted.
  assert.deepEqual(G.deserializeGame(JSON.stringify(envelope)), s);

  assert.throws(() => G.deserializeGame(null), /invalid save/);
  assert.throws(() => G.deserializeGame('not json'), /invalid save/);
  assert.throws(() => G.deserializeGame({ schema: 'other', version: 1, state: s }), /schema/);
  assert.throws(() => G.deserializeGame({ schema: envelope.schema, version: 99, state: s }), /version/);
  assert.throws(() => G.deserializeGame({ schema: envelope.schema, version: 1 }), /state/);
  assert.throws(() => G.deserializeGame({
    schema: envelope.schema, version: 1, state: { player: { level: 'x' } },
  }), /player/);

  // Injected storage adapter round-trip.
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, v),
  };
  assert.equal(G.loadFromStorage(storage, 'slot1'), null);
  G.saveToStorage(storage, 'slot1', s);
  assert.deepEqual(G.loadFromStorage(storage, 'slot1'), s);
  store.set('slot1', '{"schema":"bogus"}');
  assert.throws(() => G.loadFromStorage(storage, 'slot1'), /invalid save/);
});

test('disabled systems refuse with system disabled reason', () => {
  const cases = [
    ['progression', (s) => G.gainXP(s, 100)],
    ['progression', (s) => G.spendSkillPoint(s, 'vitality')],
    ['inventory', (s) => G.addItem(s, 'ember-tonic', 1)],
    ['inventory', (s) => G.equipItem(s, 'pulse-blade')],
    ['inventory', (s) => G.useItem(s, 'ember-tonic')],
    ['combat', (s) => G.applyDamage(s, 10)],
    ['combat', (s) => G.resolveAttack(s, { cell: [1, 1] }, { cell: [2, 1], health: 10 }, OPEN)],
    ['combat', (s) => G.tickStatusEffects(s, 1)],
    ['dialogue', (s) => G.startDialogue(s, DIALOGUE)],
    ['quests', (s) => G.defineQuest(s, 'q', { stages: ['a'] })],
    ['quests', (s) => G.startQuest(s, 'q')],
    ['factions', (s) => G.setFactionRelation(s, 'wardens', 10)],
    ['economy', (s) => G.trade(s, { give: { alloy: 1 }, receive: { crystal: 1 } })],
    ['economy', (s) => G.buyItem(s, 'ember-tonic', 1)],
    ['construction', (s) => G.construct(s, 'habitat-pod', [1, 1])],
    ['construction', (s) => G.trainUnit(s, { alloy: 1 })],
    ['crafting', (s) => G.craft(s, 'repair-kit')],
  ];
  for (const [system, fn] of cases) {
    const s = G.createGameState({ systems: { [system]: false } });
    s.player.skillPoints = 5;
    const r = fn(s);
    assert.equal(r.ok, false, `${system} should refuse`);
    assert.equal(r.reason, `system disabled: ${system}`);
  }
  // Boolean probes report false when disabled.
  const s = G.createGameState({ systems: { construction: false, crafting: false } });
  assert.equal(G.canBuild(s, 'habitat-pod'), false);
  G.addItem(s, 'alloy-ingot', 5);
  G.addItem(s, 'crystal-shard', 5);
  assert.equal(G.canCraft(s, 'repair-kit'), false);
  // Disabled economy freezes the gatherer.
  const s2 = G.createGameState({ systems: { economy: false } });
  const g = G.createGatherer('g1', [1, 2]);
  G.assignGather(g, { cell: [5, 2], type: 'alloy', amount: 10 }, [1, 2], OPEN);
  G.stepGatherer(g, 1, OPEN, s2);
  assert.deepEqual(g.cell, [1, 2]);
  assert.match(g.reason, /system disabled: economy/);
  // Other systems keep working when one is disabled.
  const s3 = G.createGameState({ systems: { combat: false } });
  assert.equal(G.gainXP(s3, 100).ok, true);
  assert.equal(G.addItem(s3, 'ember-tonic', 1).ok, true);
});
