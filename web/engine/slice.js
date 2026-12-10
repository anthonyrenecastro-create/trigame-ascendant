// Ascendant Sanctum vertical slice (Wave 4): one quest chain tying the
// gameplay framework to the persistent world — dialogue with the Warden,
// resource gathering + construction at the settlement, a tactical
// encounter, and boarding the spacecraft into 6DOF. Every system here is
// the tested gameplay.js logic; this module is the world/HUD glue.

import * as geo from './geometry.js';
import { material } from './scene.js';
import { SANCTUM_GRID, cellToWorld, worldToCell } from './world.js';
import { clamp, qAxisAngle } from './math.js';
import {
  buildCharacter, characterRigPreset,
} from './characters.js';
import {
  createGameState, defineQuest, startQuest, advanceQuest, questState,
  startDialogue, currentNode, chooseDialogue, addItem, equipItem, useItem,
  gainXP, applyDamage, tickStatusEffects, createDoor, toggleDoor, stepDoor,
  doorBlocksMovement, createGatherer, assignGather, stepGatherer,
  construct, canBuild, createSquadMember, orderSquad, stepSquad,
  createProjectile, stepProjectiles, saveToStorage, loadFromStorage,
  setFactionRelation, factionStanding,
} from './gameplay.js';

export const QUEST_ID = 'first-meridian-relay';
export const OBJECTIVES = [
  'Speak with the Warden by the energy core (E).',
  'Gather crystal at the settlement (E at the crystal field, west).',
  'Construct a Habitat Pod at the settlement (B).',
  'Defeat the hostile sentinels (F to fire).',
  'Board the spacecraft on the landing platform (E, east).',
  'Quest complete — the Meridian Relay is yours. Free flight unlocked.',
];

const DIALOGUE = {
  start: 'greeting',
  nodes: {
    greeting: {
      speaker: 'WARDEN OF THE SANCTUM',
      text: 'Traveller. The Meridian Relay sleeps, and the settlement ' +
        'cannot wake it alone. Will you gather crystal, raise a habitat, ' +
        'and clear the sentinels from the landing platform?',
      choices: [
        { text: 'I will. Give me the task.', next: 'accept',
          effects: { setFlag: { 'quest-accepted': true }, giveItem: 'pulse-blade', xp: 25 } },
        { text: 'What are the sentinels?', next: 'sentinels' },
        { text: 'Not now.', next: null },
      ],
    },
    sentinels: {
      speaker: 'WARDEN OF THE SANCTUM',
      text: 'Old guard constructs, gone feral. Your pulse blade and a ' +
        'clear line of sight will serve — walls stop their fire and yours.',
      choices: [
        { text: 'Then I accept.', next: 'accept',
          effects: { setFlag: { 'quest-accepted': true }, giveItem: 'pulse-blade', xp: 25 } },
        { text: 'I need to think.', next: null },
      ],
    },
    accept: {
      speaker: 'WARDEN OF THE SANCTUM',
      text: 'Take this pulse blade and tonic. Crystal grows west, at the ' +
        'settlement field. Return the relay to the sky.',
      choices: [
        { text: 'On my way.', next: null,
          effects: { giveItem: 'ember-tonic' } },
      ],
    },
  },
};

export function createSlice(ctx) {
  const { world, sim, fp, shipState, setMode, getMode, els } = ctx;
  const state = createGameState({
    playerName: 'Wanderer',
    resources: { alloy: 140, crystal: 0, energyCells: 20 },
    population: { current: 4, cap: 10 },
  });
  defineQuest(state, QUEST_ID, {
    title: 'First Meridian Relay', stages: OBJECTIVES.slice(0, 5),
    rewards: { xp: 120 },
  });
  startQuest(state, QUEST_ID);
  let stage = 0;
  let message = '';
  let dialogueRunner = null;
  let devMode = false;

  const box = geo.box(), bevel = geo.beveledBox(), panel = geo.panel(),
    sphere = geo.sphere(0.5, 18, 12),
    octa = geo.octahedron(0.5), cyl = geo.cylinder(0.5, 1, 14),
    cone = geo.cone(0.5, 1, 10), prism = geo.prism(1, 1, 1);
  const MAT = {
    door: material({ name: 'slice-door', surfaceStyle: 'metal',
      baseColor: [0.58, 0.44, 0.26], secondaryColor: [0.30, 0.20, 0.11],
      detailStrength: 0.65, detailScale: 1.1, roughness: 0.36,
      metalness: 0.88, reflectionStrength: 0.75,
      emissiveColor: [0.9, 0.6, 0.15], emissiveStrength: 0.14,
      emissivePattern: 0.4 }),
    hostile: material({ name: 'hostile', surfaceStyle: 'crystal',
      baseColor: [0.72, 0.18, 0.2], secondaryColor: [0.36, 0.05, 0.10],
      detailStrength: 0.8, detailScale: 1.6, roughness: 0.24,
      reflectionStrength: 0.8, fresnelStrength: 0.9,
      emissiveColor: [0.8, 0.15, 0.15], emissiveStrength: 0.7,
      emissivePattern: 0.6 }),
    player: material({ name: 'player', surfaceStyle: 'metal',
      baseColor: [0.32, 0.56, 0.72], secondaryColor: [0.14, 0.28, 0.44],
      detailStrength: 0.5, detailScale: 2.0, roughness: 0.4,
      metalness: 0.75, reflectionStrength: 0.6,
      emissiveColor: [0.2, 0.5, 0.7], emissiveStrength: 0.3 }),
    gold: material({ name: 'slice-gold', surfaceStyle: 'metal',
      baseColor: [0.92, 0.64, 0.24], secondaryColor: [0.52, 0.30, 0.09],
      detailStrength: 0.45, detailScale: 1.2, roughness: 0.28,
      metalness: 0.92, reflectionStrength: 0.85,
      emissiveColor: [0.9, 0.6, 0.15], emissiveStrength: 0.32,
      emissivePattern: 0.35 }),
    crystal: material({ name: 'slice-crystal', surfaceStyle: 'crystal',
      baseColor: [0.35, 0.8, 0.85], secondaryColor: [0.07, 0.36, 0.54],
      detailStrength: 0.85, detailScale: 1.5, roughness: 0.18,
      reflectionStrength: 0.9, fresnelStrength: 0.92,
      emissiveColor: [0.25, 0.75, 0.85], emissiveStrength: 0.8,
      emissivePattern: 0.75 }),
    debug: material({ name: 'debug', baseColor: [0.2, 0.9, 0.5],
      opacity: 0.25, emissiveColor: [0.1, 0.8, 0.4], emissiveStrength: 0.6,
      outline: false }),
    shot: material({ name: 'shot', baseColor: [1, 0.8, 0.3],
      emissiveColor: [1, 0.7, 0.2], emissiveStrength: 2, outline: false }),
  };
  const add = (name, geometry, mat, position, scale, opts = {}) =>
    world.createEntity(name, { geometry, material: mat, position, scale, ...opts });

  // Animated door on the hall's south approach; one solid definition for
  // movement (doorBlocksMovement) shared with gameplay LOS rules.
  const door = createDoor('sanctum-door', { openTime: 0.9 });
  const doorPos = [0, 0, 7.4];
  add('door-frame-l', bevel, MAT.door, [-1.35, 1.7, 7.4], [0.38, 3.4, 0.44]);
  add('door-frame-r', bevel, MAT.door, [1.35, 1.7, 7.4], [0.38, 3.4, 0.44]);
  add('door-lintel', bevel, MAT.door, [0, 3.55, 7.4], [3.05, 0.38, 0.44]);
  const doorPanel = add('door-panel', panel, MAT.door, [0, 1.65, 7.4],
    [2.35, 3.3, 1.0]);
  add('door-glyph', octa, MAT.gold, [0, 4.15, 7.4], [0.55, 0.9, 0.3]);

  // Player avatar (visible outside first-person): articulated character
  // with locomotion blend, foot IK and combat/interact animation.
  const avatarController = buildCharacter(world, {
    name: 'player-avatar', rig: characterRigPreset('wanderer'),
    position: [fp.pos[0], 0, fp.pos[2]], yaw: fp.yaw + Math.PI,
    role: 'player',
  });
  const avatar = avatarController.root;
  let avatarLastPos = [fp.pos[0], fp.pos[2]];
  let avatarLastYaw = fp.yaw;
  let playerLastHealth = state.player.health;

  // Hostile sentinels near the landing platform / settlement road.
  const hostiles = [[11.5, 10.5], [18.5, 11], [14, 1.5]].map(([x, z], i) => {
    const controller = buildCharacter(world, {
      name: `hostile-${i}`,
      rig: characterRigPreset('sentinel', { heightScale: 1.02 + i * 0.05 }),
      position: [x, 0, z], yaw: Math.PI + i * 0.7, phase: i * 0.31,
      role: 'sentinel',
    });
    const entity = controller.root;
    entity.components.hostile = true;
    return { id: `hostile-${i}`, entity, controller, health: 36,
      maxHealth: 36, lastHealth: 36,
      shield: 10, faction: 'hostile', radius: 0.55, cooldown: 1 + i * 0.4,
      yaw: Math.PI + i * 0.7,
      get cell() { return worldToCell(entity.position[0], entity.position[2]); },
      get position() { return this.cell; } };
  });

  // Gatherer drone + crystal node/depot at the settlement (cell coords
  // mapped onto a local strategic grid west of the hall).
  const STRATEGIC_GRID = [
    '############',
    '#..........#',
    '#..##......#',
    '#..........#',
    '#......##..#',
    '#..........#',
    '############',
  ];
  const gatherer = createGatherer('crystal-drone', [2, 5]);
  const resourceNode = { cell: [9, 1], type: 'crystal', amount: 60 };
  const depotCell = [2, 5];
  const strategicToWorld = ([cx, cy]) => [-24 + cx * 1.35, 0, -2 + cy * 1.35];
  const drone = world.createEntity('crystal-drone', { position: [-21.3, 0.8, 4.75] });
  add('drone-body', octa, MAT.crystal, [0, 0, 0], [0.55, 0.8, 0.55],
    { parent: drone, castShadow: false });
  let gathering = false;

  // Squad = first three Sanctum agents, orderable in isometric view.
  const squad = sim.agents.slice(0, 3).map((agent, i) => {
    agent.manual = true;
    return createSquadMember(`agent-${i}`, [...agent.cell], { speed: 2.2 });
  });

  // Projectile visuals pool.
  const projectiles = [];
  const shotVisuals = [];
  for (let i = 0; i < 16; i++) {
    const e = add('projectile', sphere, MAT.shot, [0, -10, 0], [0.22, 0.22, 0.22],
      { castShadow: false });
    e.visible = false;
    shotVisuals.push(e);
  }
  let fireCooldown = 0;

  // Developer overlay geometry: nav grid + collision volumes.
  const debugGroup = world.createEntity('dev-overlay', {});
  debugGroup.visible = false;
  SANCTUM_GRID.forEach((row, y) => [...row].forEach((c, x) => {
    if (c !== '#') return;
    const [wx, , wz] = cellToWorld([x, y]);
    add('dev-nav-cell', box, MAT.debug, [wx, 0.15, wz], [1.05, 0.3, 1.05],
      { parent: debugGroup, castShadow: false });
  }));
  add('dev-door-volume', box, MAT.debug, [0, 1.65, 7.4], [2.5, 3.4, 0.6],
    { parent: debugGroup, castShadow: false });

  const distTo = (pos) => Math.hypot(fp.pos[0] - pos[0], fp.pos[2] - pos[2]);
  const nearWarden = () => distTo([0, 0, 5.6]) < 3.4;
  const nearDoor = () => distTo(doorPos) < 3.2;
  const nearSettlement = () => distTo([-18.5, 0, 3]) < 10.5;
  const nearShip = () => Math.hypot(fp.pos[0] - shipState.pos[0],
    fp.pos[2] - shipState.pos[2]) < 4.6;

  function setStage(next) {
    stage = next;
    if (next <= 5 && questState(state, QUEST_ID) === 'active') advanceQuest(state, QUEST_ID);
    message = OBJECTIVES[Math.min(next, 5)];
  }

  function openDialogue() {
    dialogueRunner = startDialogue(state, DIALOGUE);
    sim.wardenTalking = true; // Warden talk gesture + avatar interact
    avatarController.play('interact');
    renderDialogue();
  }
  function renderDialogue() {
    const node = dialogueRunner && currentNode(state, dialogueRunner);
    if (!node) {
      els.dialogue.style.display = 'none';
      dialogueRunner = null;
      sim.wardenTalking = false;
      if (stage === 0 && state.flags['quest-accepted']) {
        equipItem(state, 'pulse-blade');
        setFactionRelation(state, 'wardens', 25);
        setStage(1);
      }
      return;
    }
    els.dialogue.style.display = 'block';
    els.dialogue.innerHTML =
      `<div class="speaker">${node.speaker || ''}</div><div>${node.text}</div>` +
      node.choices.map((c, i) =>
        `<button data-choice="${i}" ${c.available ? '' : 'disabled'}>${c.text}</button>`).join('');
    els.dialogue.querySelectorAll('button').forEach((b) =>
      b.addEventListener('click', () => {
        chooseDialogue(state, dialogueRunner, Number(b.dataset.choice));
        renderDialogue();
      }));
  }

  function interact() {
    const mode = getMode();
    if (mode === 'ship') {
      if (Math.hypot(...shipState.vel) < 2.5 && shipState.pos[1] < 3) {
        fp.pos = [shipState.pos[0] - 3.2, 2.1, shipState.pos[2] + 2.5];
        setMode('fp');
        message = 'You step out onto the landing platform.';
      } else message = 'Land and slow down before exiting the spacecraft.';
      return;
    }
    if (nearShip() && stage >= 4) {
      setMode('ship');
      if (stage === 4) {
        setStage(5);
        gainXP(state, 40);
        message = 'Quest complete. The Meridian Relay wakes — fly free (E to exit when landed).';
      } else message = 'Spacecraft controls engaged. E exits when landed.';
      return;
    }
    if (nearWarden() && (mode === 'fp' || mode === 'tp')) { openDialogue(); return; }
    if (nearDoor()) {
      const r = toggleDoor(door);
      message = r.ok ? `Door ${door.state}.` : `Door: ${r.reason}`;
      return;
    }
    if (nearSettlement()) { startGathering(); return; }
    if (nearShip()) { message = 'The spacecraft is sealed until the sentinels fall.'; return; }
    message = 'Nothing to interact with here.';
  }

  function startGathering() {
    if (!state.systems.economy) { message = 'Economy system disabled.'; return; }
    const r = assignGather(gatherer, resourceNode, depotCell, STRATEGIC_GRID);
    gathering = r.ok !== false && gatherer.state !== 'blocked';
    message = gathering
      ? 'Crystal drone dispatched — watch it gather and deposit.'
      : `Gathering blocked: ${gatherer.reason || 'no route'}`;
  }

  function build() {
    if (!nearSettlement()) { message = 'Construction happens at the settlement (west).'; return; }
    if (!canBuild(state, 'habitat-pod')) {
      message = `Cannot build Habitat Pod (alloy ${state.resources.alloy}, need 50).`;
      return;
    }
    const r = construct(state, 'habitat-pod', [3, 3]);
    if (!r.ok) { message = `Build failed: ${r.reason}`; return; }
    const base = [-18.5 + (state.buildings.length - 1) * 3.6, 0, 9.5];
    add('habitat-pod', cyl, MAT.player, [base[0], 1.1, base[2]], [2.6, 2.2, 2.6]);
    add('habitat-roof', cone, MAT.gold, [base[0], 2.8, base[2]], [3.0, 1.3, 3.0]);
    add('habitat-door', box, MAT.door, [base[0], 0.8, base[2] + 1.32], [0.7, 1.6, 0.1]);
    message = `Habitat Pod constructed. Population cap ${state.population.cap}.`;
    if (stage === 2) setStage(3);
  }

  function attack() {
    if (!state.systems.combat) { message = 'Combat system disabled.'; return; }
    if (fireCooldown > 0) return;
    fireCooldown = 0.32;
    const from = worldToCell(fp.pos[0], fp.pos[2]);
    const dir = [-Math.sin(fp.yaw), -Math.cos(fp.yaw)];
    const to = [from[0] + dir[0] * 14, from[1] + dir[1] * 14];
    avatarController.play('attack');
    const weapon = state.inventory.equipment.weapon;
    projectiles.push(createProjectile({
      from, to, speed: 16, damage: weapon ? 18 : 9, faction: 'player', range: 15,
    }));
  }

  function orderSquadAt(worldPos, attackOrder = false) {
    if (!state.systems.squad) { message = 'Squad system disabled.'; return []; }
    const cell = worldToCell(worldPos[0], worldPos[2]);
    cell[0] = clamp(cell[0], 1, SANCTUM_GRID[0].length - 2);
    cell[1] = clamp(cell[1], 1, SANCTUM_GRID.length - 2);
    const results = orderSquad(squad,
      { type: attackOrder ? 'attack' : 'move', cell, targetCell: cell }, SANCTUM_GRID);
    message = results.every((r) => r.ok)
      ? `Squad ${attackOrder ? 'attack' : 'move'} order: cell ${cell.join(',')}.`
      : 'Squad order refused for some members (no clean path).';
    return results;
  }

  function promptText() {
    const mode = getMode();
    if (dialogueRunner) return '';
    if (mode === 'ship') return 'E — exit spacecraft (when landed & slow)';
    if (mode !== 'fp' && mode !== 'tp') return '';
    if (nearWarden()) return 'E — speak with the Warden';
    if (nearDoor()) return `E — ${door.state === 'open' ? 'close' : 'open'} the Sanctum door`;
    if (nearSettlement()) return 'E — dispatch crystal drone · B — construct Habitat Pod';
    if (nearShip()) return stage >= 4 ? 'E — board spacecraft' : 'Spacecraft sealed — defeat the sentinels first';
    return 'F — fire · H — use tonic · V — developer mode';
  }

  function updateHud() {
    const p = state.player;
    els.quest.innerHTML = `<b>Quest — First Meridian Relay</b><br>` +
      `${OBJECTIVES[Math.min(stage, 5)]}<br><span style="color:var(--muted)">${message}</span>`;
    const inv = Object.entries(state.inventory.items)
      .filter(([, q]) => q > 0).map(([id, q]) => `${id}×${q}`).join(' · ') || 'empty';
    els.playerhud.innerHTML =
      `<b>${p.name}</b> Lv ${p.level} · XP ${p.xp} · skill pts ${p.skillPoints}<br>` +
      `Health <b>${Math.ceil(p.health)}/${p.maxHealth}</b> · Shield <b>${Math.ceil(p.shield)}</b>` +
      ` · Energy <b>${Math.ceil(p.energy)}</b><br>` +
      `Alloy <b>${state.resources.alloy}</b> · Crystal <b>${state.resources.crystal}</b>` +
      ` · Cells <b>${state.resources.energyCells}</b> · Pop ${state.population.current}/${state.population.cap}<br>` +
      `Wardens: ${factionStanding(state, 'wardens')} · Inventory: ${inv}`;
    const prompt = promptText();
    els.prompt.style.display = prompt ? 'block' : 'none';
    els.prompt.textContent = prompt;
    els.dev.style.display = devMode ? 'block' : 'none';
    if (devMode) {
      els.dev.innerHTML = `<b>Developer mode</b><br>entities ${world.entities.size}` +
        ` · stage ${stage} · door ${door.state} (${door.openness.toFixed(2)})<br>` +
        `gatherer ${gatherer.state} · node ${resourceNode.amount} crystal<br>` +
        hostiles.map((h) => `${h.id} hp ${Math.max(0, Math.ceil(h.health))} ` +
          `cell ${h.cell.join(',')}`).join('<br>') +
        `<br>squad ${squad.map((m) => `${m.id}:${m.state || 'idle'}`).join(' ')}` +
        `<br>nav grid + collision volumes shown in green`;
    }
  }

  function update(dt) {
    state.time += dt;
    fireCooldown = Math.max(0, fireCooldown - dt);
    tickStatusEffects(state, dt);
    stepDoor(door, dt);
    doorPanel.position[0] = -2.1 * door.openness;
    const avatarDx = fp.pos[0] - avatarLastPos[0];
    const avatarDz = fp.pos[2] - avatarLastPos[1];
    avatarLastPos = [fp.pos[0], fp.pos[2]];
    let yawDelta = fp.yaw - avatarLastYaw;
    avatarLastYaw = fp.yaw;
    if (yawDelta > Math.PI) yawDelta -= Math.PI * 2;
    if (yawDelta < -Math.PI) yawDelta += Math.PI * 2;
    avatarController.update(dt, {
      position: [fp.pos[0], 0, fp.pos[2]],
      yaw: fp.yaw + Math.PI,
      speed: dt > 0 ? Math.hypot(avatarDx, avatarDz) / dt : 0,
      turnRate: dt > 0 ? yawDelta / dt : 0,
      groundHeightAt: () => 0,
    });
    avatar.visible = getMode() !== 'fp' && getMode() !== 'raycast';

    if (gathering) {
      const before = state.resources.crystal;
      stepGatherer(gatherer, dt, STRATEGIC_GRID, state);
      const [wx, , wz] = strategicToWorld(gatherer.position || gatherer.cell);
      drone.position = [wx, 0.8 + Math.sin(state.time * 3) * 0.08, wz];
      if (state.resources.crystal > before) {
        message = `Drone deposited crystal (total ${state.resources.crystal}).`;
        if (stage === 1 && state.resources.crystal >= 10) setStage(2);
      }
      if (gatherer.state === 'idle' && resourceNode.amount <= 0) gathering = false;
    }

    stepSquad(squad, dt, SANCTUM_GRID);
    squad.forEach((member, i) => {
      const agent = sim.agents[i];
      const [wx, , wz] = cellToWorld(member.position || member.cell);
      agent.entity.position[0] = wx;
      agent.entity.position[2] = wz;
      agent.cell = [...(member.cell || worldToCell(wx, wz))];
    });

    // Hostiles engage once the encounter stage begins (or if provoked).
    const engaged = stage >= 3;
    for (const h of hostiles) {
      if (h.health <= 0) { h.entity.visible = false; continue; }
      if (h.health < h.lastHealth) h.controller.play('hit');
      h.lastHealth = h.health;
      const dx = fp.pos[0] - h.entity.position[0];
      const dz = fp.pos[2] - h.entity.position[2];
      const d = Math.hypot(dx, dz);
      let speed = 0;
      if (engaged) {
        h.yaw = Math.atan2(dx, dz);
        if (d > 5.5 && d < 26) {
          h.entity.position[0] += dx / d * 1.5 * dt;
          h.entity.position[2] += dz / d * 1.5 * dt;
          speed = 1.5;
        }
        h.cooldown -= dt;
        if (d < 13 && h.cooldown <= 0 && getMode() !== 'ship') {
          h.cooldown = 1.6;
          h.controller.play('attack');
          const from = h.cell, to = worldToCell(fp.pos[0], fp.pos[2]);
          projectiles.push(createProjectile({
            from, to, speed: 11, damage: 7, faction: 'hostile', range: 16,
          }));
        }
      }
      h.controller.update(dt, {
        position: [h.entity.position[0], 0, h.entity.position[2]],
        yaw: h.yaw, speed, groundHeightAt: () => 0,
      });
    }

    const playerTarget = {
      get cell() { return worldToCell(fp.pos[0], fp.pos[2]); },
      get position() { return this.cell; },
      get health() { return state.player.health; },
      set health(v) { state.player.health = v; },
      get shield() { return state.player.shield; },
      set shield(v) { state.player.shield = v; },
      faction: 'player', radius: 0.5,
    };
    const hits = stepProjectiles(projectiles, dt,
      [...hostiles, playerTarget], SANCTUM_GRID);
    for (const hit of hits) {
      if (hit.target.faction === 'hostile' && hit.target.health <= 0) {
        gainXP(state, 30);
        const alive = hostiles.filter((h) => h.health > 0).length;
        message = `Sentinel destroyed. ${alive} remain.`;
        if (alive === 0 && stage === 3) setStage(4);
      } else if (hit.target === playerTarget) {
        // Shield absorbs -> guard/block pose; health damage -> hit recoil.
        avatarController.play(
          state.player.shield > 0 && state.player.health >= playerLastHealth
            ? 'block' : 'hit');
        message = `Hit! Health ${Math.ceil(state.player.health)}, shield ${Math.ceil(state.player.shield)}.`;
        if (state.player.health <= 0) {
          state.player.health = state.player.maxHealth;
          state.player.shield = state.player.maxShield;
          fp.pos = [0, 2.1, 10.5];
          message = 'The Sanctum restores you at the steps. Try again.';
        }
      }
    }
    playerLastHealth = state.player.health;
    shotVisuals.forEach((visual, i) => {
      const proj = projectiles[i];
      visual.visible = !!proj;
      if (proj) {
        const [wx, , wz] = cellToWorld(proj.position);
        visual.position = [wx, 1.5, wz];
      }
    });
    updateHud();
  }

  function preset(name) {
    if (name === 'dialogue') {
      fp.pos = [2.2, 2.1, 8.9]; fp.yaw = 0.35; setMode('fp'); openDialogue();
    } else if (name === 'door') {
      fp.pos = [0, 2.1, 11.5]; fp.yaw = 0; setMode('tp');
      if (door.state === 'closed') toggleDoor(door);
      for (let i = 0; i < 40; i++) stepDoor(door, 1 / 30);
    } else if (name === 'squad') {
      stage = Math.max(stage, 1);
      orderSquadAt(cellToWorld([11, 5]), false);
      setMode('iso');
    } else if (name === 'settlement') {
      stage = Math.max(stage, 2);
      state.resources.crystal = Math.max(state.resources.crystal, 20);
      fp.pos = [-18.5, 2.1, 10.2]; fp.yaw = 0; setMode('tp');
      startGathering();
      build();
    } else if (name === 'combat') {
      stage = 3;
      fp.pos = [13.5, 2.1, 13.5]; fp.yaw = 0.5; setMode('tp');
      attack();
    } else if (name === 'ship') {
      stage = 4;
      fp.pos = [12.4, 2.1, 9.6]; fp.yaw = -0.7; setMode('tp');
    }
    updateHud();
  }

  return {
    state, door, hostiles, squad, gatherer, resourceNode,
    get stage() { return stage; },
    get message() { return message; },
    get devMode() { return devMode; },
    update, interact, attack, build, startGathering, orderSquadAt, preset,
    openDialogue,
    chooseDialogue: (i) => {
      if (dialogueRunner) { chooseDialogue(state, dialogueRunner, i); renderDialogue(); }
    },
    useTonic: () => {
      const r = useItem(state, 'ember-tonic');
      message = r.ok ? 'Ember tonic used.' : `Tonic: ${r.reason}`;
    },
    toggleDev: () => {
      devMode = !devMode;
      debugGroup.visible = devMode;
      updateHud();
      return devMode;
    },
    setSystem: (name, on) => { state.systems[name] = on; },
    doorBlocksAt: (pos) => doorBlocksMovement(door) &&
      Math.abs(pos[0]) < 1.45 && Math.abs(pos[2] - 7.4) < 0.55,
    save: () => {
      try {
        saveToStorage(localStorage, 'trigame-ascendant-save', state);
        message = 'Game saved to this browser.';
      } catch (err) { message = `Save failed: ${err.message}`; }
    },
    load: () => {
      try {
        const loaded = loadFromStorage(localStorage, 'trigame-ascendant-save');
        if (!loaded) { message = 'No saved game in this browser.'; return; }
        Object.assign(state, loaded);
        message = 'Saved game loaded.';
      } catch (err) { message = `Load failed: ${err.message}`; }
    },
  };
}
