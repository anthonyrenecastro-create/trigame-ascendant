// TriGame Ascendant — gameplay framework (Wave 4, child B).
//
// DOM-free pure logic: no document/window, no Math.random, no dependencies
// beyond the engine's own nav/math conventions. Persistence goes through an
// injected storage adapter ({ getItem, setItem }); nothing here touches
// localStorage directly.
//
// Conventions (shared with nav.js):
//   - Grids are arrays of strings; '#' is blocked, anything else is free.
//   - Cells are [x, y] (x = column, y = row). Positions are continuous
//     cell coordinates where integer coordinates are cell centres, so a
//     unit at cell [3, 2] has position [3, 2].
//   - Movement always follows astar() paths; unreachable orders fail clean
//     ({ ok: false }) and never route through walls.
//   - Every system can be disabled independently via state.systems; core
//     functions then refuse with { ok: false, reason: 'system disabled: X' }.
//     Functions that take no game state (createProjectile, stepProjectiles,
//     canShoot, orderSquad, stepSquad, door helpers) are pure mechanics and
//     cannot consult state.systems, so they always run.
//
// All names, items, recipes, buildings and skills below are original.

import { astar, lineOfSight, castRayDDA, isBlocked } from './nav.js';
import { clamp } from './math.js';

export const SYSTEM_NAMES = [
  'progression', 'inventory', 'combat', 'squad', 'dialogue',
  'quests', 'factions', 'economy', 'construction', 'crafting',
];

const disabledReason = (state, system) =>
  state && state.systems && state.systems[system] === false
    ? `system disabled: ${system}` : null;
const refuse = (reason, extra = {}) => ({ ok: false, reason, ...extra });
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clone = (v) => JSON.parse(JSON.stringify(v));

// ---------------------------------------------------------------- catalogs

/** Items. `slot` is the equipment slot (null = not equippable);
 *  `effects` may carry heal / energy / shield (consumables) or stat
 *  bonuses (equipment). `price` is in alloy (see buyItem/sellItem). */
export const ITEMS = {
  'ember-tonic':    { id: 'ember-tonic',    name: 'Ember Tonic',    type: 'consumable', slot: null,     effects: { heal: 40 },                        price: 15 },
  'focus-draught':  { id: 'focus-draught',  name: 'Focus Draught',  type: 'consumable', slot: null,     effects: { energy: 30 },                      price: 12 },
  'shield-cell':    { id: 'shield-cell',    name: 'Shield Cell',    type: 'consumable', slot: null,     effects: { shield: 25 },                      price: 18 },
  'repair-kit':     { id: 'repair-kit',     name: 'Repair Kit',     type: 'consumable', slot: null,     effects: { heal: 60 },                        price: 30 },
  'pulse-blade':    { id: 'pulse-blade',    name: 'Pulse Blade',    type: 'weapon',     slot: 'weapon', effects: { damage: 12 },                      price: 80 },
  'arc-lance':      { id: 'arc-lance',      name: 'Arc Lance',      type: 'weapon',     slot: 'weapon', effects: { damage: 20 },                      price: 160 },
  'aegis-vest':     { id: 'aegis-vest',     name: 'Aegis Vest',     type: 'armor',      slot: 'armor',  effects: { maxShield: 20, armor: 3 },         price: 110 },
  'swift-boots':    { id: 'swift-boots',    name: 'Swift Boots',    type: 'armor',      slot: 'boots',  effects: { speed: 1 },                        price: 60 },
  'alloy-ingot':    { id: 'alloy-ingot',    name: 'Alloy Ingot',    type: 'material',   slot: null,     effects: {},                                  price: 10 },
  'crystal-shard':  { id: 'crystal-shard',  name: 'Crystal Shard',  type: 'material',   slot: null,     effects: {},                                  price: 25 },
  'energy-cell':    { id: 'energy-cell',    name: 'Energy Cell',    type: 'material',   slot: null,     effects: {},                                  price: 8 },
};

/** Recipes: inputs/outputs are item-id -> quantity maps (a key naming a
 *  state resource instead of an item is treated as that resource). */
export const RECIPES = {
  'repair-kit':  { id: 'repair-kit',  name: 'Repair Kit',  inputs: { 'alloy-ingot': 2, 'crystal-shard': 1 },  outputs: { 'repair-kit': 1 } },
  'ember-tonic': { id: 'ember-tonic', name: 'Ember Tonic', inputs: { 'crystal-shard': 1 },                    outputs: { 'ember-tonic': 2 } },
  'shield-cell': { id: 'shield-cell', name: 'Shield Cell', inputs: { 'energy-cell': 2, 'alloy-ingot': 1 },    outputs: { 'shield-cell': 1 } },
  'pulse-blade': { id: 'pulse-blade', name: 'Pulse Blade', inputs: { 'alloy-ingot': 3, 'crystal-shard': 2 },  outputs: { 'pulse-blade': 1 } },
};

/** Buildings: `cost` is a resource map, `popCapDelta` raises the
 *  population cap when constructed. */
export const BUILDINGS = {
  'habitat-pod':      { id: 'habitat-pod',      name: 'Habitat Pod',      cost: { alloy: 50 },                popCapDelta: 5 },
  'crystal-refinery': { id: 'crystal-refinery', name: 'Crystal Refinery', cost: { alloy: 80, crystal: 10 },   popCapDelta: 0 },
  'training-yard':    { id: 'training-yard',    name: 'Training Yard',    cost: { alloy: 60, energyCells: 5 }, popCapDelta: 2 },
  'shield-pylon':     { id: 'shield-pylon',     name: 'Shield Pylon',     cost: { alloy: 40, crystal: 15 },   popCapDelta: 0 },
};

/** Skills: `cost` skill points per rank, `maxRank` caps ranks. Stat
 *  effects (maxHealth/maxEnergy/maxShield) are applied on purchase. */
export const SKILLS = {
  'vitality':       { id: 'vitality',       name: 'Vitality',       maxRank: 5, cost: 1, effects: { maxHealth: 10 } },
  'shield-weaving': { id: 'shield-weaving', name: 'Shield Weaving', maxRank: 5, cost: 1, effects: { maxShield: 8 } },
  'deep-reserve':   { id: 'deep-reserve',   name: 'Deep Reserve',   maxRank: 3, cost: 1, effects: { maxEnergy: 10 } },
  'marksmanship':   { id: 'marksmanship',   name: 'Marksmanship',   maxRank: 5, cost: 2, effects: { damage: 2 } },
  'engineering':    { id: 'engineering',    name: 'Engineering',    maxRank: 3, cost: 2, effects: {} },
  'field-medicine': { id: 'field-medicine', name: 'Field Medicine', maxRank: 3, cost: 1, effects: {} },
};

/** Reference prices in alloy, used by buyItem/sellItem and reported by
 *  trade() as valueGive/valueReceive. */
export const PRICES = {
  alloy: 1, crystal: 5, energyCells: 3,
  ...Object.fromEntries(Object.values(ITEMS).map((i) => [i.id, i.price])),
};

// ------------------------------------------------------------------- state

export function createGameState(config = {}) {
  const systems = Object.fromEntries(SYSTEM_NAMES.map((s) => [s, true]));
  Object.assign(systems, config.systems || {});
  const state = {
    version: 1,
    systems,
    player: {
      name: config.playerName || config.name || 'Wanderer',
      level: 1, xp: 0, skillPoints: 0, skills: {},
      health: 100, maxHealth: 100,
      energy: 50, maxEnergy: 50,
      shield: 25, maxShield: 25,
      statusEffects: [],
      cell: [0, 0], faction: 'player',
    },
    inventory: { items: {}, equipment: {} },
    resources: { alloy: 100, crystal: 20, energyCells: 10 },
    population: { current: 0, cap: 10 },
    factions: {
      wardens: { name: 'Sanctum Wardens', relation: 0 },
      drifters: { name: 'Drifter Compact', relation: 0 },
    },
    quests: {},
    flags: {},
    buildings: [],
    squad: [],
    time: 0,
  };
  if (config.player) Object.assign(state.player, config.player);
  if (config.resources) Object.assign(state.resources, config.resources);
  if (config.population) Object.assign(state.population, config.population);
  if (config.factions) {
    for (const [id, f] of Object.entries(config.factions)) {
      state.factions[id] = typeof f === 'number'
        ? { name: id, relation: f } : { name: id, relation: 0, ...f };
    }
  }
  if (config.inventory) {
    Object.assign(state.inventory.items, config.inventory.items || {});
    Object.assign(state.inventory.equipment, config.inventory.equipment || {});
  }
  if (config.flags) Object.assign(state.flags, config.flags);
  return state;
}

// ------------------------------------------------------------- progression

/** Cumulative XP required to *reach* `level`: 100 * (level-1) * level / 2
 *  (level 2 at 100 XP, 3 at 300, 4 at 600, ...). Each level gained grants
 *  1 skill point. */
export const xpForLevel = (level) => 100 * (level - 1) * level / 2;

export function gainXP(state, amount) {
  const p = state.player;
  const off = disabledReason(state, 'progression');
  if (off) return refuse(off, { leveled: false, level: p.level, skillPoints: p.skillPoints });
  if (!isNum(amount) || amount < 0) {
    return refuse('invalid xp amount', { leveled: false, level: p.level, skillPoints: p.skillPoints });
  }
  p.xp += amount;
  let leveled = false;
  while (p.xp >= xpForLevel(p.level + 1)) {
    p.level += 1;
    p.skillPoints += 1;
    leveled = true;
  }
  return { ok: true, leveled, level: p.level, skillPoints: p.skillPoints, xp: p.xp };
}

export function spendSkillPoint(state, skillId) {
  const off = disabledReason(state, 'progression');
  if (off) return refuse(off);
  const skill = SKILLS[skillId];
  if (!skill) return refuse(`unknown skill: ${skillId}`);
  const p = state.player;
  const rank = p.skills[skillId] || 0;
  if (rank >= skill.maxRank) return refuse(`skill at max rank: ${skillId}`);
  if (p.skillPoints < skill.cost) return refuse('insufficient skill points');
  p.skillPoints -= skill.cost;
  p.skills[skillId] = rank + 1;
  for (const [stat, delta] of Object.entries(skill.effects || {})) {
    if (stat === 'maxHealth') { p.maxHealth += delta; p.health += delta; }
    else if (stat === 'maxEnergy') { p.maxEnergy += delta; p.energy += delta; }
    else if (stat === 'maxShield') { p.maxShield += delta; p.shield += delta; }
  }
  return { ok: true, skill: skillId, rank: rank + 1, skillPoints: p.skillPoints };
}

// --------------------------------------------------------------- inventory

export const getItemCount = (state, id) => state.inventory.items[id] || 0;

/** Any item id may be held (quest keys etc.); only catalog items can be
 *  equipped or used. */
export function addItem(state, id, qty = 1) {
  const off = disabledReason(state, 'inventory');
  if (off) return refuse(off);
  if (!isNum(qty) || qty <= 0) return refuse('invalid quantity');
  state.inventory.items[id] = getItemCount(state, id) + qty;
  return { ok: true, id, qty: state.inventory.items[id] };
}

export function removeItem(state, id, qty = 1) {
  const off = disabledReason(state, 'inventory');
  if (off) return refuse(off);
  if (!isNum(qty) || qty <= 0) return refuse('invalid quantity');
  const have = getItemCount(state, id);
  if (have < qty) return refuse(`insufficient item: ${id}`);
  if (have === qty) delete state.inventory.items[id];
  else state.inventory.items[id] = have - qty;
  return { ok: true, id, qty: getItemCount(state, id) };
}

export function equipItem(state, id) {
  const off = disabledReason(state, 'inventory');
  if (off) return refuse(off);
  const item = ITEMS[id];
  if (!item) return refuse(`unknown item: ${id}`);
  if (!item.slot) return refuse(`item is not equippable: ${id}`);
  if (getItemCount(state, id) < 1) return refuse(`item not owned: ${id}`);
  const previous = state.inventory.equipment[item.slot] || null;
  state.inventory.equipment[item.slot] = id;
  return { ok: true, id, slot: item.slot, previous };
}

/** Accepts an equipment slot name or an equipped item id. */
export function unequipItem(state, slotOrId) {
  const off = disabledReason(state, 'inventory');
  if (off) return refuse(off);
  const eq = state.inventory.equipment;
  const slot = slotOrId in eq ? slotOrId
    : Object.keys(eq).find((s) => eq[s] === slotOrId);
  if (!slot) return refuse(`nothing equipped: ${slotOrId}`);
  const id = eq[slot];
  delete eq[slot];
  return { ok: true, id, slot };
}

export function useItem(state, id) {
  const off = disabledReason(state, 'inventory');
  if (off) return refuse(off);
  const item = ITEMS[id];
  if (!item) return refuse(`unknown item: ${id}`);
  if (item.type !== 'consumable') return refuse(`item is not consumable: ${id}`);
  if (getItemCount(state, id) < 1) return refuse(`item not owned: ${id}`);
  const p = state.player, fx = item.effects || {}, applied = {};
  if (fx.heal) {
    applied.heal = Math.min(fx.heal, p.maxHealth - p.health);
    p.health += applied.heal;
  }
  if (fx.energy) {
    applied.energy = Math.min(fx.energy, p.maxEnergy - p.energy);
    p.energy += applied.energy;
  }
  if (fx.shield) {
    applied.shield = Math.min(fx.shield, p.maxShield - p.shield);
    p.shield += applied.shield;
  }
  removeItem(state, id, 1);
  return { ok: true, id, effects: applied, health: p.health, energy: p.energy, shield: p.shield };
}

// ------------------------------------------------- damage / heal / status

/** Accepts a game state (acts on state.player) or a plain target object
 *  with health/maxHealth and optionally shield/maxShield/statusEffects. */
const asTarget = (stateOrTarget) =>
  stateOrTarget && stateOrTarget.player ? stateOrTarget.player : stateOrTarget;
const isState = (v) => !!(v && v.player && v.systems);

/** Shield absorbs damage before health (opts.bypassShield skips it;
 *  opts.armor subtracts flat armor first). Health clamps at 0. */
export function applyDamage(stateOrTarget, amount, opts = {}) {
  if (isState(stateOrTarget)) {
    const off = disabledReason(stateOrTarget, 'combat');
    if (off) return refuse(off, { damage: 0 });
  }
  const t = asTarget(stateOrTarget);
  if (!t || !isNum(t.health)) return refuse('invalid target', { damage: 0 });
  if (!isNum(amount) || amount < 0) return refuse('invalid damage amount', { damage: 0 });
  let remaining = Math.max(0, amount - (opts.armor || 0));
  let shieldDamage = 0;
  if (!opts.bypassShield && isNum(t.shield) && t.shield > 0) {
    shieldDamage = Math.min(t.shield, remaining);
    t.shield -= shieldDamage;
    remaining -= shieldDamage;
  }
  const healthDamage = Math.min(t.health, remaining);
  t.health -= healthDamage;
  return {
    ok: true, damage: shieldDamage + healthDamage,
    shieldDamage, healthDamage,
    shield: t.shield ?? 0, health: t.health, dead: t.health <= 0,
  };
}

export function heal(stateOrTarget, amount) {
  if (isState(stateOrTarget)) {
    const off = disabledReason(stateOrTarget, 'combat');
    if (off) return refuse(off, { healed: 0 });
  }
  const t = asTarget(stateOrTarget);
  if (!t || !isNum(t.health)) return refuse('invalid target', { healed: 0 });
  if (!isNum(amount) || amount < 0) return refuse('invalid heal amount', { healed: 0 });
  const healed = Math.min(amount, (t.maxHealth ?? t.health) - t.health);
  t.health += healed;
  return { ok: true, healed, health: t.health };
}

export function restoreEnergy(stateOrTarget, amount) {
  const t = asTarget(stateOrTarget);
  if (!t || !isNum(t.energy) || !isNum(amount) || amount < 0) {
    return refuse('invalid energy restore', { restored: 0 });
  }
  const restored = Math.min(amount, (t.maxEnergy ?? t.energy) - t.energy);
  t.energy += restored;
  return { ok: true, restored, energy: t.energy };
}

/** Adds (or refreshes, same id) a status effect:
 *  { id, duration (seconds), tickDamage? (per second, bypasses shield),
 *    regen? (health per second) }. */
export function applyStatusEffect(stateOrTarget, effect) {
  if (isState(stateOrTarget)) {
    const off = disabledReason(stateOrTarget, 'combat');
    if (off) return refuse(off);
  }
  const t = asTarget(stateOrTarget);
  if (!t) return refuse('invalid target');
  if (!effect || !effect.id || !isNum(effect.duration) || effect.duration <= 0) {
    return refuse('invalid status effect');
  }
  t.statusEffects = t.statusEffects || [];
  const entry = {
    id: effect.id, duration: effect.duration,
    tickDamage: effect.tickDamage || 0, regen: effect.regen || 0,
  };
  const existing = t.statusEffects.findIndex((e) => e.id === entry.id);
  if (existing >= 0) t.statusEffects[existing] = entry;
  else t.statusEffects.push(entry);
  return { ok: true, effect: entry };
}

/** Advances status effects by dt seconds: applies tick damage / regen
 *  (only for the portion of dt the effect is still alive), expires
 *  effects whose duration runs out. Accepts a state or a target object. */
export function tickStatusEffects(stateOrTarget, dt) {
  if (isState(stateOrTarget)) {
    const off = disabledReason(stateOrTarget, 'combat');
    if (off) return refuse(off, { expired: [] });
  }
  const t = asTarget(stateOrTarget);
  if (!t || !isNum(dt) || dt < 0) return refuse('invalid tick', { expired: [] });
  t.statusEffects = t.statusEffects || [];
  const expired = [];
  for (const e of [...t.statusEffects]) {
    const active = Math.min(dt, e.duration);
    if (e.tickDamage) {
      t.health = Math.max(0, t.health - e.tickDamage * active);
    }
    if (e.regen) {
      t.health = Math.min(t.maxHealth ?? t.health, t.health + e.regen * active);
    }
    e.duration -= dt;
    if (e.duration <= 0) {
      expired.push(e.id);
      t.statusEffects.splice(t.statusEffects.indexOf(e), 1);
    }
  }
  return { ok: true, expired, health: t.health, statusEffects: t.statusEffects };
}

// ------------------------------------------------------------------ combat

/** Projectile in cell coordinates, travelling from `from` toward `to`.
 *  opts: speed (cells/sec, default 10), damage (default 10), faction,
 *  range (cells; default = distance to `to`, so it expires at the aim
 *  point), radius (hit radius, default 0.5). */
export function createProjectile({ from, to, speed = 10, damage = 10, faction = 'player', range, radius = 0.5 } = {}) {
  const dx = to[0] - from[0], dy = to[1] - from[1];
  const dist = Math.hypot(dx, dy) || 1;
  return {
    from: [...from], to: [...to], position: [...from],
    direction: [dx / dist, dy / dist],
    speed, damage, faction, radius,
    range: range ?? dist, traveled: 0, alive: true,
  };
}

const targetPoint = (t) => {
  const o = asTarget(t);
  return o.position || o.cell || t.position || t.cell || null;
};

/** Advances projectiles by dt, applying damage (shield first) to the
 *  first target struck along each projectile's segment. Targets are
 *  objects with cell/position, health, optional shield/faction/radius;
 *  same-faction targets are not hit. A grid, if given, stops projectiles
 *  at walls (exact DDA). Hit/expired projectiles are removed from `list`
 *  in place. Returns hits: [{ projectile, target, damage, ... }]. */
export function stepProjectiles(list, dt, targets = [], grid = null) {
  const hits = [];
  for (const proj of [...list]) {
    if (!proj.alive) continue;
    let stepLen = Math.min(proj.speed * dt, proj.range - proj.traveled);
    if (stepLen <= 0) { proj.alive = false; continue; }
    // Wall collision: DDA from the cell-centre convention (+0.5 offset).
    if (grid) {
      const wall = castRayDDA(grid,
        [proj.position[0] + 0.5, proj.position[1] + 0.5],
        proj.direction, stepLen);
      if (wall.hit) stepLen = Math.min(stepLen, Math.max(0, wall.distance));
    }
    const end = [
      proj.position[0] + proj.direction[0] * stepLen,
      proj.position[1] + proj.direction[1] * stepLen,
    ];
    // Nearest target whose centre is within radius of the segment.
    let best = null;
    for (const target of targets) {
      const o = asTarget(target);
      if (proj.faction && o.faction && o.faction === proj.faction) continue;
      if (isNum(o.health) && o.health <= 0) continue;
      const pt = targetPoint(target);
      if (!pt) continue;
      const vx = pt[0] - proj.position[0], vy = pt[1] - proj.position[1];
      const along = clamp(vx * proj.direction[0] + vy * proj.direction[1], 0, stepLen);
      const closest = [
        proj.position[0] + proj.direction[0] * along,
        proj.position[1] + proj.direction[1] * along,
      ];
      const dist = Math.hypot(pt[0] - closest[0], pt[1] - closest[1]);
      if (dist <= proj.radius + (o.radius || 0) && (!best || along < best.along)) {
        best = { target, along, point: closest };
      }
    }
    if (best) {
      proj.position = best.point;
      proj.traveled += best.along;
      proj.alive = false;
      const result = applyDamage(best.target, proj.damage);
      hits.push({ projectile: proj, target: best.target, ...result });
    } else {
      proj.position = end;
      proj.traveled += stepLen;
      if (proj.traveled >= proj.range - 1e-9) proj.alive = false;
      // Stopped by a wall short of its range: also dead.
      if (grid && stepLen < proj.speed * dt - 1e-9) proj.alive = false;
    }
  }
  for (let i = list.length - 1; i >= 0; i--) {
    if (!list[i].alive) list.splice(i, 1);
  }
  return hits;
}

/** True when line of sight between two cells is clear (and, if `range`
 *  is given, the cells are within range). No grid = always clear. */
export function canShoot(grid, fromCell, toCell, range) {
  if (range !== undefined &&
      Math.hypot(toCell[0] - fromCell[0], toCell[1] - fromCell[1]) > range) {
    return false;
  }
  if (!grid) return true;
  return lineOfSight(grid, fromCell, toCell);
}

/** Deterministic hitscan attack: hits iff the target is within range
 *  (attacker.range / opts.range, default 6) and line of sight is clear.
 *  Attacker/target are objects with cell/position (+ damage on the
 *  attacker, health/shield on the target); either may be the game state
 *  (its player, using the equipped weapon's damage if any). */
export function resolveAttack(state, attacker, target, grid = null, opts = {}) {
  const off = disabledReason(state, 'combat');
  if (off) return refuse(off, { hit: false, damage: 0 });
  const atk = asTarget(attacker), tgt = asTarget(target);
  const from = targetPoint(attacker), to = targetPoint(target);
  if (!from || !to) return refuse('missing attacker/target position', { hit: false, damage: 0 });
  const range = opts.range ?? atk.range ?? 6;
  const dist = Math.hypot(to[0] - from[0], to[1] - from[1]);
  if (dist > range) return refuse('out of range', { hit: false, damage: 0 });
  if (grid && !lineOfSight(grid, [Math.round(from[0]), Math.round(from[1])],
                              [Math.round(to[0]), Math.round(to[1])])) {
    return refuse('line of sight blocked', { hit: false, damage: 0 });
  }
  let damage = opts.damage ?? atk.damage;
  if (damage === undefined) {
    const weaponId = isState(attacker) && attacker.inventory.equipment.weapon;
    damage = (weaponId && ITEMS[weaponId]?.effects.damage) || 10;
    const rank = isState(attacker) ? (attacker.player.skills.marksmanship || 0) : 0;
    damage += rank * (SKILLS.marksmanship.effects.damage || 0);
  }
  const result = applyDamage(target, damage, opts);
  return { ok: true, hit: true, reason: null, ...result };
}

// ------------------------------------------------------------------- squad

export function createSquadMember(id, cell = [0, 0], opts = {}) {
  return {
    id, cell: [...cell], position: [...cell],
    path: [], order: { type: 'hold' }, state: 'idle',
    speed: opts.speed ?? 3, faction: opts.faction || 'player',
    health: opts.health ?? 50, maxHealth: opts.maxHealth ?? 50,
    shield: opts.shield ?? 0, maxShield: opts.maxShield ?? 0,
    damage: opts.damage ?? 8, range: opts.range ?? 5,
    statusEffects: [],
  };
}

const memberCell = (m) => [Math.round(m.position[0]), Math.round(m.position[1])];

/** Orders: { type:'move', cell } | { type:'attack', targetCell } |
 *  { type:'hold' }. Paths come from astar; an unreachable destination
 *  fails clean for that member (previous path/order untouched, never a
 *  route through walls). Attack orders path to the target cell, or to
 *  the nearest reachable adjacent cell when the target cell itself is
 *  blocked/unreachable. Returns one result per member:
 *  [{ id, ok, reason, path }]. */
export function orderSquad(members, order, grid) {
  return members.map((m) => {
    if (!order || !order.type) return { id: m.id, ok: false, reason: 'invalid order', path: m.path };
    if (order.type === 'hold') {
      m.path = []; m.order = { type: 'hold' }; m.state = 'idle';
      return { id: m.id, ok: true, reason: null, path: m.path };
    }
    const dest = order.type === 'move' ? order.cell
      : order.type === 'attack' ? order.targetCell : null;
    if (!dest) return { id: m.id, ok: false, reason: `unknown order: ${order.type}`, path: m.path };
    let path = grid ? astar(grid, memberCell(m), dest) : [memberCell(m), [...dest]];
    if (grid && path.length === 0 && order.type === 'attack') {
      const candidates = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]
        .map(([dx, dy]) => [dest[0] + dx, dest[1] + dy])
        .filter(([x, y]) => !isBlocked(grid, x, y));
      for (const c of candidates) {
        const p = astar(grid, memberCell(m), c);
        if (p.length && (!path.length || p.length < path.length)) path = p;
      }
    }
    if (!path.length) {
      return { id: m.id, ok: false, reason: 'unreachable', path: m.path };
    }
    m.path = path;
    m.order = clone(order);
    m.state = 'moving';
    return { id: m.id, ok: true, reason: null, path: m.path };
  });
}

/** Moves an entity along its path at entity.speed cells/sec.
 *  Returns leftover dt once the path is exhausted (0 while moving). */
function moveAlongPath(entity, dt, grid) {
  let budget = entity.speed * dt;
  while (budget > 0 && entity.path.length) {
    const [wx, wy] = entity.path[0];
    const dx = wx - entity.position[0], dy = wy - entity.position[1];
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-9) { entity.path.shift(); continue; }
    if (grid && isBlocked(grid, wx, wy)) return { leftover: 0, blocked: true };
    if (dist <= budget) {
      entity.position = [wx, wy];
      entity.path.shift();
      budget -= dist;
    } else {
      entity.position = [
        entity.position[0] + dx / dist * budget,
        entity.position[1] + dy / dist * budget,
      ];
      budget = 0;
    }
  }
  entity.cell = memberCell(entity);
  return { leftover: entity.speed > 0 ? budget / entity.speed : 0, blocked: false };
}

/** Advances squad members along their paths; members whose next waypoint
 *  became blocked stop (state 'blocked') instead of entering a wall.
 *  Returns the members array (mutated in place). */
export function stepSquad(members, dt, grid = null) {
  for (const m of members) {
    if (!m.path.length) {
      if (m.state === 'moving') m.state = m.order.type === 'attack' ? 'attacking' : 'idle';
      continue;
    }
    const { blocked } = moveAlongPath(m, dt, grid);
    if (blocked) { m.state = 'blocked'; m.path = []; }
    else if (!m.path.length) m.state = m.order.type === 'attack' ? 'attacking' : 'idle';
    else m.state = 'moving';
  }
  return members;
}

// ---------------------------------------------------------------- dialogue

/** Validates and normalizes a dialogue tree:
 *  { start, nodes: { id: { speaker, text, choices: [
 *      { text, next, condition?: { flag, equals },
 *        effects?: { setFlag, giveItem, xp, quest } } ] } } }
 *  `next: null` ends the dialogue. Throws on dangling references. */
export function createDialogue(tree) {
  if (!tree || typeof tree !== 'object' || !tree.nodes || typeof tree.nodes !== 'object') {
    throw new Error('invalid dialogue tree: missing nodes');
  }
  if (!tree.start || !tree.nodes[tree.start]) {
    throw new Error(`invalid dialogue tree: unknown start node: ${tree.start}`);
  }
  for (const [id, node] of Object.entries(tree.nodes)) {
    if (!node || typeof node.text !== 'string') {
      throw new Error(`invalid dialogue node: ${id}`);
    }
    for (const choice of node.choices || []) {
      if (choice.next != null && !tree.nodes[choice.next]) {
        throw new Error(`invalid dialogue tree: node ${id} choice points to unknown node: ${choice.next}`);
      }
    }
  }
  return clone({ start: tree.start, nodes: tree.nodes });
}

const conditionMet = (state, condition) => {
  if (!condition) return true;
  const equals = condition.equals !== undefined ? condition.equals
    : condition.value !== undefined ? condition.value : true;
  return state.flags[condition.flag] === equals;
};

/** Starts a dialogue, returning a runner { tree, nodeId, ended } (or a
 *  refusal if the dialogue system is disabled). Throws on invalid trees. */
export function startDialogue(state, tree) {
  const off = disabledReason(state, 'dialogue');
  if (off) return refuse(off, { ended: true });
  const validated = createDialogue(tree);
  return { ok: true, tree: validated, nodeId: validated.start, ended: false };
}

/** Current node as { id, speaker, text, choices } where each choice
 *  carries `available` (its condition evaluated against state). Accepts
 *  currentNode(state, runner) or currentNode(runner) — the latter cannot
 *  evaluate flag conditions, so choices report available: true.
 *  Returns null once the dialogue has ended. */
export function currentNode(stateOrRunner, maybeRunner) {
  const runner = maybeRunner || stateOrRunner;
  const state = maybeRunner ? stateOrRunner : null;
  if (!runner || runner.ended || !runner.tree) return null;
  const node = runner.tree.nodes[runner.nodeId];
  if (!node) return null;
  return {
    id: runner.nodeId, speaker: node.speaker || null, text: node.text,
    choices: (node.choices || []).map((c) => ({
      ...c, available: state ? conditionMet(state, c.condition) : true,
    })),
  };
}

function applyDialogueEffects(state, effects) {
  const applied = {};
  if (!effects) return applied;
  const list = Array.isArray(effects) ? effects : [effects];
  for (const fx of list) {
    if (fx.setFlag !== undefined) {
      if (typeof fx.setFlag === 'string') state.flags[fx.setFlag] = true;
      else if (Array.isArray(fx.setFlag)) state.flags[fx.setFlag[0]] = fx.setFlag[1];
      else Object.assign(state.flags, fx.setFlag);
      applied.setFlag = fx.setFlag;
    }
    if (fx.giveItem !== undefined) {
      const items = typeof fx.giveItem === 'string' ? { [fx.giveItem]: 1 }
        : fx.giveItem.id ? { [fx.giveItem.id]: fx.giveItem.qty || 1 } : fx.giveItem;
      applied.giveItem = {};
      for (const [id, qty] of Object.entries(items)) {
        applied.giveItem[id] = addItem(state, id, qty).ok ? qty : 0;
      }
    }
    if (fx.xp !== undefined) applied.xp = gainXP(state, fx.xp);
    if (fx.quest !== undefined) {
      const q = typeof fx.quest === 'string' ? { id: fx.quest, action: 'start' } : fx.quest;
      if (!state.quests[q.id]) defineQuest(state, q.id, { title: q.id, stages: [''] });
      const action = q.action || 'start';
      applied.quest = action === 'advance' ? advanceQuest(state, q.id)
        : action === 'complete' ? completeQuest(state, q.id)
        : startQuest(state, q.id);
    }
  }
  return applied;
}

/** Picks choice `index` of the current node (index into the node's full
 *  choice list, as returned by currentNode). Refuses choices whose
 *  condition is unmet. Applies the choice's effects, then moves to its
 *  `next` node (null/absent ends the dialogue).
 *  Returns { ok, ended, node, effects }. */
export function chooseDialogue(state, runner, index) {
  const off = disabledReason(state, 'dialogue');
  if (off) return refuse(off, { ended: true, effects: {} });
  if (!runner || runner.ended || !runner.tree) {
    return refuse('dialogue already ended', { ended: true, effects: {} });
  }
  const node = runner.tree.nodes[runner.nodeId];
  const choices = node.choices || [];
  if (!Number.isInteger(index) || index < 0 || index >= choices.length) {
    return refuse(`invalid choice index: ${index}`, { ended: false, effects: {} });
  }
  const choice = choices[index];
  if (!conditionMet(state, choice.condition)) {
    return refuse('condition not met', { ended: false, effects: {} });
  }
  const effects = applyDialogueEffects(state, choice.effects);
  if (choice.next == null) {
    runner.ended = true;
    runner.nodeId = null;
  } else {
    runner.nodeId = choice.next;
  }
  return { ok: true, ended: runner.ended, node: currentNode(state, runner), effects };
}

// ------------------------------------------------------------------ quests

/** Defines a quest: def = { title, stages: [...],
 *  rewards?: { xp, items: {id:qty}, resources: {key:qty} } }
 *  (def.reward / def.xp / def.items are accepted as aliases). The quest
 *  entry in state.quests carries title/stages/rewards alongside
 *  { state, stage } so saves preserve the definition. */
export function defineQuest(state, id, def = {}) {
  const off = disabledReason(state, 'quests');
  if (off) return refuse(off);
  if (state.quests[id]) return refuse(`quest already defined: ${id}`);
  const rewards = def.rewards || def.reward || {};
  state.quests[id] = {
    state: 'inactive', stage: 0,
    title: def.title || id,
    stages: def.stages && def.stages.length ? [...def.stages] : [''],
    rewards: {
      xp: rewards.xp ?? def.xp ?? 0,
      items: { ...(rewards.items || def.items || {}) },
      resources: { ...(rewards.resources || {}) },
    },
  };
  return { ok: true, quest: state.quests[id] };
}

export function startQuest(state, id) {
  const off = disabledReason(state, 'quests');
  if (off) return refuse(off);
  const q = state.quests[id];
  if (!q) return refuse(`unknown quest: ${id}`);
  if (q.state !== 'inactive') return refuse(`quest not inactive: ${id} (${q.state})`);
  q.state = 'active';
  q.stage = 0;
  return { ok: true, id, state: q.state, stage: q.stage };
}

function grantQuestRewards(state, q) {
  const granted = { xp: 0, items: {}, resources: {} };
  const r = q.rewards || {};
  if (r.xp) granted.xp = gainXP(state, r.xp).ok ? r.xp : 0;
  for (const [id, qty] of Object.entries(r.items || {})) {
    granted.items[id] = addItem(state, id, qty).ok ? qty : 0;
  }
  for (const [key, qty] of Object.entries(r.resources || {})) {
    state.resources[key] = (state.resources[key] || 0) + qty;
    granted.resources[key] = qty;
  }
  return granted;
}

/** Advances an active quest one stage; advancing past the final stage
 *  completes it and grants rewards (exactly once). */
export function advanceQuest(state, id) {
  const off = disabledReason(state, 'quests');
  if (off) return refuse(off);
  const q = state.quests[id];
  if (!q) return refuse(`unknown quest: ${id}`);
  if (q.state !== 'active') return refuse(`quest not active: ${id} (${q.state})`);
  q.stage += 1;
  if (q.stage >= q.stages.length) {
    q.state = 'complete';
    const rewards = grantQuestRewards(state, q);
    return { ok: true, id, state: q.state, stage: q.stage, completed: true, rewards };
  }
  return { ok: true, id, state: q.state, stage: q.stage, completed: false };
}

export function completeQuest(state, id) {
  const off = disabledReason(state, 'quests');
  if (off) return refuse(off);
  const q = state.quests[id];
  if (!q) return refuse(`unknown quest: ${id}`);
  if (q.state === 'complete') return refuse(`quest already complete: ${id}`);
  if (q.state !== 'active') return refuse(`quest not active: ${id} (${q.state})`);
  q.state = 'complete';
  q.stage = q.stages.length;
  const rewards = grantQuestRewards(state, q);
  return { ok: true, id, state: q.state, stage: q.stage, completed: true, rewards };
}

export function failQuest(state, id) {
  const off = disabledReason(state, 'quests');
  if (off) return refuse(off);
  const q = state.quests[id];
  if (!q) return refuse(`unknown quest: ${id}`);
  if (q.state === 'complete' || q.state === 'failed') {
    return refuse(`quest already ${q.state}: ${id}`);
  }
  q.state = 'failed';
  return { ok: true, id, state: q.state, stage: q.stage };
}

/** The quest's state string ('inactive'|'active'|'complete'|'failed'),
 *  or null for an unknown quest. The full entry lives in state.quests. */
export function questState(state, id) {
  return state.quests[id] ? state.quests[id].state : null;
}

// ---------------------------------------------------------------- factions

/** Relation is clamped to [-100, 100]. By default `amount` is a delta;
 *  pass opts { mode: 'set' } (or 'set') to set an absolute value.
 *  Unknown factions are created on first use. */
export function setFactionRelation(state, id, amount, opts = {}) {
  const off = disabledReason(state, 'factions');
  if (off) return refuse(off);
  if (!isNum(amount)) return refuse('invalid relation amount');
  const mode = typeof opts === 'string' ? opts : opts.mode;
  if (!state.factions[id]) state.factions[id] = { name: id, relation: 0 };
  const f = state.factions[id];
  f.relation = clamp(mode === 'set' ? amount : f.relation + amount, -100, 100);
  return { ok: true, id, relation: f.relation, standing: factionStanding(state, id) };
}

export const getFactionRelation = (state, id) =>
  state.factions[id] ? state.factions[id].relation : 0;

/** Standing bands: relation < -25 hostile, -25..24 neutral,
 *  25..74 friendly, >= 75 allied. Unknown factions are neutral. */
export function factionStanding(state, id) {
  const r = getFactionRelation(state, id);
  if (r < -25) return 'hostile';
  if (r < 25) return 'neutral';
  if (r < 75) return 'friendly';
  return 'allied';
}

// ------------------------------------------------------- gather / deliver
//
// State machine: idle -> toResource -> gathering -> toDepot ->
// depositing -> (toResource again while the node has amount left, else
// idle). This fixes the audited foundation bug where the deposit state
// was unreachable and resources were never credited: depositing actually
// credits state.resources, and the full loop is covered by tests.
// Unreachable resource/depot -> state 'blocked' with a reason; paths are
// astar routes, so a gatherer never walks through walls.

export function createGatherer(id, cellOrOpts = [0, 0]) {
  const opts = Array.isArray(cellOrOpts) ? { cell: cellOrOpts } : cellOrOpts;
  const cell = opts.cell || [0, 0];
  return {
    id, cell: [...cell], position: [...cell],
    state: 'idle', path: [], reason: null,
    speed: opts.speed ?? 3, capacity: opts.capacity ?? 10,
    gatherTime: opts.gatherTime ?? 1, depositTime: opts.depositTime ?? 0.5,
    timer: 0, carrying: { type: null, amount: 0 },
    resourceNode: null, depotCell: null,
    faction: opts.faction || 'player',
    health: opts.health ?? 40, maxHealth: opts.maxHealth ?? 40,
    shield: 0, maxShield: 0, statusEffects: [],
  };
}

/** Assigns a gather job. resourceNode = { cell, type, amount } where
 *  `type` is a state.resources key (alloy/crystal/energyCells/...).
 *  Both legs (gatherer->resource, resource->depot) are path-checked up
 *  front; if either is unreachable the gatherer enters 'blocked' with a
 *  reason and does not move. */
export function assignGather(gatherer, resourceNode, depotCell, grid) {
  if (!resourceNode || !resourceNode.cell || !resourceNode.type) {
    gatherer.state = 'blocked';
    gatherer.reason = 'invalid resource node';
    return refuse(gatherer.reason, { state: gatherer.state });
  }
  const toResource = grid
    ? astar(grid, memberCell(gatherer), resourceNode.cell)
    : [memberCell(gatherer), [...resourceNode.cell]];
  if (!toResource.length) {
    gatherer.state = 'blocked';
    gatherer.reason = 'resource unreachable';
    gatherer.path = [];
    return refuse(gatherer.reason, { state: gatherer.state });
  }
  const toDepot = grid
    ? astar(grid, resourceNode.cell, depotCell)
    : [[...resourceNode.cell], [...depotCell]];
  if (!toDepot.length) {
    gatherer.state = 'blocked';
    gatherer.reason = 'depot unreachable';
    gatherer.path = [];
    return refuse(gatherer.reason, { state: gatherer.state });
  }
  gatherer.resourceNode = resourceNode;
  gatherer.depotCell = [...depotCell];
  gatherer.path = toResource;
  gatherer.state = 'toResource';
  gatherer.reason = null;
  gatherer.timer = 0;
  return { ok: true, state: gatherer.state, path: gatherer.path };
}

/** Advances the gatherer by dt seconds, consuming leftover time across
 *  state transitions within the step (a large dt can complete a loop).
 *  Depositing credits state.resources[carrying.type]. Returns the
 *  gatherer (mutated in place); check gatherer.state / .reason. */
export function stepGatherer(gatherer, dt, grid, state) {
  if (state) {
    const off = disabledReason(state, 'economy');
    if (off) { gatherer.reason = off; return gatherer; }
  }
  let remaining = dt;
  for (let guard = 0; guard < 32 && remaining > 0; guard++) {
    switch (gatherer.state) {
      case 'idle':
      case 'blocked':
        return gatherer;
      case 'toResource':
      case 'toDepot': {
        const { leftover, blocked } = moveAlongPath(gatherer, remaining, grid);
        if (blocked) {
          gatherer.state = 'blocked';
          gatherer.reason = 'path blocked';
          gatherer.path = [];
          return gatherer;
        }
        remaining = leftover;
        if (gatherer.path.length) return gatherer; // still travelling
        if (gatherer.state === 'toResource') {
          gatherer.state = 'gathering';
          gatherer.timer = gatherer.gatherTime;
        } else {
          gatherer.state = 'depositing';
          gatherer.timer = gatherer.depositTime;
        }
        break;
      }
      case 'gathering': {
        const used = Math.min(remaining, gatherer.timer);
        gatherer.timer -= used;
        remaining -= used;
        if (gatherer.timer > 0) return gatherer;
        const node = gatherer.resourceNode;
        const take = Math.min(gatherer.capacity, node.amount || 0);
        if (take <= 0) {
          gatherer.state = 'idle';
          gatherer.reason = 'resource depleted';
          return gatherer;
        }
        node.amount -= take;
        gatherer.carrying = { type: node.type, amount: take };
        const path = grid ? astar(grid, memberCell(gatherer), gatherer.depotCell)
          : [memberCell(gatherer), [...gatherer.depotCell]];
        if (!path.length) {
          gatherer.state = 'blocked';
          gatherer.reason = 'depot unreachable';
          return gatherer;
        }
        gatherer.path = path;
        gatherer.state = 'toDepot';
        break;
      }
      case 'depositing': {
        const used = Math.min(remaining, gatherer.timer);
        gatherer.timer -= used;
        remaining -= used;
        if (gatherer.timer > 0) return gatherer;
        if (!state) {
          gatherer.state = 'blocked';
          gatherer.reason = 'no game state to credit';
          return gatherer;
        }
        const { type, amount } = gatherer.carrying;
        if (type && amount > 0) {
          state.resources[type] = (state.resources[type] || 0) + amount;
        }
        gatherer.carrying = { type: null, amount: 0 };
        const node = gatherer.resourceNode;
        if (node && node.amount > 0) {
          const path = grid ? astar(grid, memberCell(gatherer), node.cell)
            : [memberCell(gatherer), [...node.cell]];
          if (!path.length) {
            gatherer.state = 'blocked';
            gatherer.reason = 'resource unreachable';
            return gatherer;
          }
          gatherer.path = path;
          gatherer.state = 'toResource';
        } else {
          gatherer.state = 'idle';
          gatherer.reason = null;
          return gatherer;
        }
        break;
      }
      default:
        gatherer.state = 'blocked';
        gatherer.reason = `unknown gatherer state: ${gatherer.state}`;
        return gatherer;
    }
  }
  return gatherer;
}

// ----------------------------------------------------------------- economy

const isResourceKey = (state, key) => key in state.resources;
const heldAmount = (state, key) =>
  isResourceKey(state, key) ? state.resources[key] : getItemCount(state, key);
function adjustHeld(state, key, delta) {
  if (isResourceKey(state, key)) state.resources[key] += delta;
  else if (delta >= 0) {
    state.inventory.items[key] = getItemCount(state, key) + delta;
  } else {
    const left = getItemCount(state, key) + delta;
    if (left <= 0) delete state.inventory.items[key];
    else state.inventory.items[key] = left;
  }
}

/** Atomic barter: give/receive are { resourceOrItem: qty } maps (a key
 *  naming a state resource moves resources, anything else moves items).
 *  If anything given is insufficient, nothing changes. `prices`
 *  (default PRICES) only values the trade for the report fields
 *  valueGive/valueReceive; it does not gate the exchange. */
export function trade(state, { give = {}, receive = {} } = {}, prices = PRICES) {
  const off = disabledReason(state, 'economy');
  if (off) return refuse(off);
  for (const [key, qty] of [...Object.entries(give), ...Object.entries(receive)]) {
    if (!isNum(qty) || qty <= 0) return refuse(`invalid trade quantity: ${key}`);
  }
  for (const [key, qty] of Object.entries(give)) {
    if (heldAmount(state, key) < qty) return refuse(`insufficient: ${key}`);
  }
  for (const [key, qty] of Object.entries(give)) adjustHeld(state, key, -qty);
  for (const [key, qty] of Object.entries(receive)) adjustHeld(state, key, qty);
  const value = (map) => Object.entries(map)
    .reduce((sum, [key, qty]) => sum + (prices[key] || 0) * qty, 0);
  return { ok: true, give: { ...give }, receive: { ...receive },
           valueGive: value(give), valueReceive: value(receive) };
}

/** Buys a catalog item with alloy at its catalog price. */
export function buyItem(state, id, qty = 1) {
  const off = disabledReason(state, 'economy') || disabledReason(state, 'inventory');
  if (off) return refuse(off);
  const item = ITEMS[id];
  if (!item) return refuse(`unknown item: ${id}`);
  if (!isNum(qty) || qty <= 0) return refuse('invalid quantity');
  const cost = item.price * qty;
  if (state.resources.alloy < cost) return refuse('insufficient alloy');
  state.resources.alloy -= cost;
  addItem(state, id, qty);
  return { ok: true, id, qty, cost, alloy: state.resources.alloy };
}

/** Sells a catalog item for half its catalog price in alloy (min 1 each). */
export function sellItem(state, id, qty = 1) {
  const off = disabledReason(state, 'economy') || disabledReason(state, 'inventory');
  if (off) return refuse(off);
  const item = ITEMS[id];
  if (!item) return refuse(`unknown item: ${id}`);
  if (!isNum(qty) || qty <= 0) return refuse('invalid quantity');
  if (getItemCount(state, id) < qty) return refuse(`item not owned: ${id}`);
  const proceeds = Math.max(1, Math.floor(item.price / 2)) * qty;
  removeItem(state, id, qty);
  state.resources.alloy += proceeds;
  return { ok: true, id, qty, proceeds, alloy: state.resources.alloy };
}

// ------------------------------------------------------------ construction

export function canBuild(state, buildingId) {
  if (disabledReason(state, 'construction')) return false;
  const building = BUILDINGS[buildingId];
  if (!building) return false;
  return Object.entries(building.cost)
    .every(([key, qty]) => (state.resources[key] || 0) >= qty);
}

/** Deducts the building cost, records the building, and raises the
 *  population cap by popCapDelta. Atomic on insufficient resources. */
export function construct(state, buildingId, cell = [0, 0]) {
  const off = disabledReason(state, 'construction');
  if (off) return refuse(off);
  const building = BUILDINGS[buildingId];
  if (!building) return refuse(`unknown building: ${buildingId}`);
  for (const [key, qty] of Object.entries(building.cost)) {
    if ((state.resources[key] || 0) < qty) return refuse(`insufficient: ${key}`);
  }
  for (const [key, qty] of Object.entries(building.cost)) {
    state.resources[key] -= qty;
  }
  const instance = state.buildings.filter((b) => b.buildingId === buildingId).length + 1;
  const placed = { id: buildingId, buildingId, instance, cell: [...cell] };
  state.buildings.push(placed);
  state.population.cap += building.popCapDelta || 0;
  return { ok: true, building: placed, population: { ...state.population } };
}

/** Trains one unit (cost.population units if given). `cost` is either a
 *  number (alloy) or a resource map, optionally with `population`.
 *  Refuses when the population cap would be exceeded; atomic. */
export function trainUnit(state, cost = {}) {
  const off = disabledReason(state, 'construction');
  if (off) return refuse(off);
  const map = isNum(cost) ? { alloy: cost } : { ...cost };
  const popCost = map.population ?? 1;
  delete map.population;
  if (state.population.current + popCost > state.population.cap) {
    return refuse('population cap reached');
  }
  for (const [key, qty] of Object.entries(map)) {
    if ((state.resources[key] || 0) < qty) return refuse(`insufficient: ${key}`);
  }
  for (const [key, qty] of Object.entries(map)) state.resources[key] -= qty;
  state.population.current += popCost;
  return { ok: true, population: { ...state.population } };
}

// ---------------------------------------------------------------- crafting

export function canCraft(state, recipeId) {
  if (disabledReason(state, 'crafting')) return false;
  const recipe = RECIPES[recipeId];
  if (!recipe) return false;
  return Object.entries(recipe.inputs)
    .every(([key, qty]) => heldAmount(state, key) >= qty);
}

/** Atomic: all inputs are checked before any are consumed. */
export function craft(state, recipeId) {
  const off = disabledReason(state, 'crafting');
  if (off) return refuse(off);
  const recipe = RECIPES[recipeId];
  if (!recipe) return refuse(`unknown recipe: ${recipeId}`);
  for (const [key, qty] of Object.entries(recipe.inputs)) {
    if (heldAmount(state, key) < qty) return refuse(`insufficient: ${key}`);
  }
  for (const [key, qty] of Object.entries(recipe.inputs)) adjustHeld(state, key, -qty);
  for (const [key, qty] of Object.entries(recipe.outputs)) adjustHeld(state, key, qty);
  return { ok: true, recipe: recipeId, outputs: { ...recipe.outputs } };
}

// -------------------------------------------------------------------- door
//
// One consistent solid definition: a door blocks movement and line of
// sight unless openness > 0.8 (so a mostly-open door is passable/see-
// through, a half-open one is not).

export function createDoor(id, { locked = false, cell = null, openTime = 1 } = {}) {
  return {
    id, cell: cell ? [...cell] : null,
    state: locked ? 'locked' : 'closed',
    locked: !!locked, openness: 0, openTime,
  };
}

export function toggleDoor(door) {
  if (door.state === 'locked' || door.locked) {
    return refuse('door is locked', { state: door.state });
  }
  door.state = (door.state === 'open' || door.state === 'opening')
    ? 'closing' : 'opening';
  return { ok: true, state: door.state };
}

export function unlockDoor(door) {
  door.locked = false;
  if (door.state === 'locked') door.state = 'closed';
  return { ok: true, state: door.state };
}

export function lockDoor(door) {
  if (door.state !== 'closed') return refuse('door must be closed to lock', { state: door.state });
  door.locked = true;
  door.state = 'locked';
  return { ok: true, state: door.state };
}

/** Animates openness toward 1 (opening) or 0 (closing) over openTime
 *  seconds. Returns the door. */
export function stepDoor(door, dt) {
  const rate = dt / (door.openTime || 1);
  if (door.state === 'opening') {
    door.openness = clamp(door.openness + rate, 0, 1);
    if (door.openness >= 1) door.state = 'open';
  } else if (door.state === 'closing') {
    door.openness = clamp(door.openness - rate, 0, 1);
    if (door.openness <= 0) door.state = 'closed';
  }
  return door;
}

export const doorBlocksMovement = (door) => door.openness <= 0.8;
export const doorBlocksLOS = (door) => door.openness <= 0.8;

// --------------------------------------------------------------- save/load

export const SAVE_SCHEMA = 'trigame-ascendant-save';

/** JSON-safe save envelope. opts.savedAt overrides the timestamp
 *  (pass null for a fully deterministic envelope). */
export function serializeGame(state, opts = {}) {
  return {
    schema: SAVE_SCHEMA,
    version: 1,
    savedAt: opts.savedAt !== undefined ? opts.savedAt : new Date().toISOString(),
    state: clone(state),
  };
}

/** Validates a save envelope (object or JSON string) and returns the
 *  game state, with defaults filled for any missing optional fields.
 *  Throws Error on any structural problem. */
export function deserializeGame(data) {
  let parsed = data;
  if (typeof data === 'string') {
    try { parsed = JSON.parse(data); }
    catch { throw new Error('invalid save: not valid JSON'); }
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('invalid save: expected an object');
  }
  if (parsed.schema !== SAVE_SCHEMA) {
    throw new Error(`invalid save: unknown schema: ${parsed.schema}`);
  }
  if (parsed.version !== 1) {
    throw new Error(`invalid save: unsupported version: ${parsed.version}`);
  }
  const s = parsed.state;
  if (!s || typeof s !== 'object') throw new Error('invalid save: missing state');
  if (!s.player || typeof s.player !== 'object') {
    throw new Error('invalid save: missing player');
  }
  for (const field of ['level', 'xp', 'health', 'maxHealth']) {
    if (!isNum(s.player[field])) {
      throw new Error(`invalid save: player.${field} must be a number`);
    }
  }
  for (const field of ['inventory', 'resources', 'population', 'quests', 'flags']) {
    if (s[field] !== undefined && (typeof s[field] !== 'object' || s[field] === null)) {
      throw new Error(`invalid save: ${field} must be an object`);
    }
  }
  if (s.buildings !== undefined && !Array.isArray(s.buildings)) {
    throw new Error('invalid save: buildings must be an array');
  }
  if (s.squad !== undefined && !Array.isArray(s.squad)) {
    throw new Error('invalid save: squad must be an array');
  }
  const state = createGameState();
  const saved = clone(s);
  Object.assign(state, saved);
  state.systems = { ...createGameState().systems, ...(saved.systems || {}) };
  state.player = { ...createGameState().player, ...saved.player };
  state.inventory = {
    items: { ...(saved.inventory?.items || {}) },
    equipment: { ...(saved.inventory?.equipment || {}) },
  };
  state.resources = { ...createGameState().resources, ...(saved.resources || {}) };
  state.population = { ...createGameState().population, ...(saved.population || {}) };
  state.version = 1;
  return state;
}

/** storage is an injected adapter { getItem(key), setItem(key, value) }
 *  (e.g. localStorage in the browser, a Map shim in tests). */
export function saveToStorage(storage, key, state) {
  if (!storage || typeof storage.setItem !== 'function') {
    throw new Error('saveToStorage: storage adapter with setItem required');
  }
  storage.setItem(key, JSON.stringify(serializeGame(state)));
  return { ok: true, key };
}

/** Returns the loaded state, or null when nothing is stored under key.
 *  Throws on corrupt/invalid saves (see deserializeGame). */
export function loadFromStorage(storage, key) {
  if (!storage || typeof storage.getItem !== 'function') {
    throw new Error('loadFromStorage: storage adapter with getItem required');
  }
  const raw = storage.getItem(key);
  if (raw == null) return null;
  return deserializeGame(raw);
}
