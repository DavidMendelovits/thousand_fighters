// Duplex: a sponsor fighter written as data from a one-paragraph description.
//
// The pipeline this shows: description in, spec out, fighter on stage. The spec below is what a language model would
// write against the RigSpec type in rig.ts (body plan, parts, poses, moves, strings). For this demo I wrote it by hand
// standing in for that step; no model was called. The checks in check.ts then grade it the same way they would grade
// a generated one: frame data, hitboxes that exist, the standard layout filled, and every combo played in the sim.
//
// The name and colours are placeholders for a real sponsor's. No logos.
import type { RigSpec } from './rig'

const shell = '#e9e8e2', shell2 = '#cfcec7', dark = '#3b3e46', accent = '#1f6fd1'

export const DESCRIPTION =
  'A sponsor fighter: an office laser printer that transforms into a robot built from its own parts. The paper drawers become ' +
  'its legs, the trays its arms, the scanner its head. It fights with lasers (a visor and a fuser cannon) and with paper: ' +
  'pages, paper airplanes, a wall of reams, and a paper jam grab. Heavy, slow to start, strong at range. Its little screen ' +
  'shows what it is doing. It can fold back into a printer to shell up, and its super folds it back to print both sides at once.'

export const DUPLEX: RigSpec = {
  name: 'Duplex',
  description: DESCRIPTION,
  plan: 'biped',
  body: { height: 1.12, bulk: 1.25, arms: 1.12, legs: 0.95, torso: 1.0 },
  palette: { shell, shell2, dark, accent, laser: '#ff2a3a', lcd: '#62f0d2' },
  // Back to front. `pk` is where the part sits when folded into a printer.
  parts: [
    { id: 'padB', bone: 'uaB', at: 0.12, w: 22, h: 36, shape: 'box', col: accent, pk: [-66, 86, 90, 48, 8], delay: 0.5 },
    { id: 'uaB', bone: 'uaB', w: 32, h: 22, shape: 'box', col: shell2, hurt: true, pk: [-30, 86, 90, 0, 0], delay: 0.5 },
    { id: 'faB', bone: 'faB', at: 0.55, w: 40, h: 26, shape: 'pill', col: dark, deco: ['barrel', 'vents'], hurt: true, pk: [-30, 86, 90, 0, 0], delay: 0.55 },
    { id: 'thB', bone: 'thB', w: 50, h: 26, shape: 'box', col: shell2, hurt: true, pk: [0, 70, 90, 0, 0], delay: 0.1 },
    { id: 'shinB', bone: 'shinB', w: 50, h: 30, shape: 'box', col: shell, deco: ['drawer'], hurt: true, pk: [0, 20, -90, 26, 132], delay: 0 },
    { id: 'footB', bone: 'footB', at: 0.25, off: -6, w: 36, h: 12, shape: 'box', col: dark, pk: [-52, 4, 0, 24, 8] },
    { id: 'pelvis', bone: 'torso', at: 0.02, w: 16, h: 56, shape: 'box', col: dark, pk: [0, 59, 90, 6, 136], delay: 0.2 },
    { id: 'chassis', bone: 'torso', at: 0.56, w: 66, h: 66, shape: 'box', col: shell, deco: ['panel', 'slot', 'lcd'], hurt: true, pk: [0, 86, 90, 50, 136], delay: 0.25 },
    { id: 'lid', bone: 'torso', at: 1.02, w: 10, h: 72, shape: 'box', col: shell2, deco: ['stripe'], pk: [0, 116, 90, 8, 138], delay: 0.4 },
    { id: 'head', bone: 'head', at: 0.5, w: 34, h: 38, shape: 'box', col: shell, deco: ['visor'], hurt: true, pk: [0, 126, 90, 10, 128], delay: 0.65 },
    { id: 'thF', bone: 'thF', w: 50, h: 26, shape: 'box', col: shell2, hurt: true, pk: [0, 70, 90, 0, 0], delay: 0.1 },
    { id: 'shinF', bone: 'shinF', w: 50, h: 30, shape: 'box', col: shell, deco: ['drawer'], hurt: true, pk: [0, 45, -90, 24, 132], delay: 0.05 },
    { id: 'footF', bone: 'footF', at: 0.25, off: -6, w: 36, h: 12, shape: 'box', col: dark, pk: [52, 4, 0, 24, 8] },
    { id: 'uaF', bone: 'uaF', w: 32, h: 22, shape: 'box', col: shell2, hurt: true, pk: [30, 86, 90, 0, 0], delay: 0.5 },
    { id: 'padF', bone: 'uaF', at: 0.12, w: 22, h: 36, shape: 'box', col: accent, pk: [66, 86, 90, 48, 8], delay: 0.5 },
    { id: 'faF', bone: 'faF', at: 0.5, w: 36, h: 24, shape: 'box', col: shell, deco: ['tray'], hurt: true, pk: [80, 100, 8, 46, 6], delay: 0.55 },
    { id: 'fistF', bone: 'faF', at: 1.05, w: 20, h: 28, shape: 'pill', col: dark, deco: ['roller'], hurt: true, pk: [62, 96, 90, 8, 22], delay: 0.6 },
  ],
  // Named poses. Each is an override of `guard`; moves blend between them.
  poses: {
    guard: { lean: 6, head: 0, aFu: 50, aFl: 135, aBu: 30, aBl: 110, lFu: 24, lFl: -6, lBu: -20, lBl: -22, dx: 0, dy: 0, form: 1, visor: 0.15, heat: 0 },
    crouch: { lean: 14, lFu: 85, lFl: -5, lBu: 30, lBl: -55, aFu: 70, aFl: 140 },
    air: { lFu: 70, lFl: -20, lBu: 40, lBl: -50, aFu: 70, aFl: 150 },
    jabCock: { aFu: 35, aFl: 150, lean: 4 },
    jab: { aFu: 92, aFl: 92, lean: 14, dx: 6, aBu: 10, aBl: 90 },
    poke: { aFu: 95, aFl: 95, lean: 22, dx: 14, lFu: 40, lBu: -30 },
    elbow: { aBu: 82, aBl: 140, lean: 18, aFu: 30, aFl: 120 },
    upJab: { aFu: 150, aFl: 172, lean: -4, dy: 6, head: 10 },
    lowKick: { lean: 14, lFu: 92, lFl: 92, lBu: 30, lBl: -55, aFu: 70, aFl: 140 },
    crossCock: { aBu: -10, aBl: 40, lean: -6 },
    cross: { aBu: 92, aBl: 90, aFu: 30, aFl: 130, lean: 24, dx: 12, lBu: -34 },
    kickCham: { lFu: 100, lFl: 10, lean: -6, aFu: 40 },
    kick: { lFu: 98, lFl: 96, lean: -14, aFu: 30, aFl: 120, aBu: -20 },
    slamUp: { aFu: 175, aFl: 185, aBu: 170, aBl: 180, lean: -10, dy: 6 },
    slam: { aFu: 95, aFl: 60, aBu: 90, aBl: 50, lean: 30, dx: 10 },
    launchCock: { lean: 14, lFu: 85, lFl: -5, lBu: 30, lBl: -55, aFu: 60, aFl: 20 },
    launch: { aFu: 138, aFl: 158, lean: -2, dx: 10, dy: 12, lFu: 14, lBu: -14, head: 10 },
    sweep: { lean: 36, lFu: 95, lFl: 100, lBu: 30, lBl: -55, aFu: 120, aBu: -30 },
    chargeHold: { aBu: -40, aBl: -10, lean: -14, heat: 1, visor: 1, lBu: -30 },
    fire: { aBu: 92, aBl: 90, aFu: 30, aFl: 130, lean: 26, dx: 18, lBu: -36, heat: 1 },
    airJab: { aFu: 105, aFl: 105, lFu: 70, lFl: -20, lBu: 40, lBl: -50 },
    airKick: { lFu: 125, lFl: 125, lBu: 20, lBl: -40, lean: -10, aFu: 40, aFl: 120 },
    stomp: { lFu: 20, lFl: 10, lBu: 5, lBl: -10, aFu: 170, aFl: 175, aBu: 165, aBl: 175, lean: -10 },
    hammer: { lFu: 40, lFl: 20, lBu: -10, lBl: -30, aFu: 108, aFl: 100, aBu: 104, aBl: 98, lean: 12, head: 10 },
    block: { aFu: 120, aFl: 175, aBu: 110, aBl: 170, lean: -2, lFu: 30, lBu: -26 },
    reach: { aFu: 88, aFl: 88, aBu: 84, aBl: 84, lean: 20, dx: 8 },
    hold: { aFu: 100, aFl: 125, aBu: 95, aBl: 118, lean: 8 },
    throwF: { aFu: 125, aFl: 125, aBu: 118, aBl: 118, lean: 30, dx: 14 },
    throwB: { aFu: -50, aFl: -60, aBu: -40, aBl: -50, lean: -30 },
    liftUp: { aFu: 170, aFl: 180, aBu: 165, aBl: 178, lean: -6, dy: 8, visor: 1 },
    aim: { aFu: 70, aFl: 120, head: 0, visor: 1, lean: 10 },
    aimUp: { head: 34, lean: -14, visor: 1, aFu: 140, aFl: 170 },
    aimLow: { lean: 22, lFu: 85, lFl: -5, lBu: 30, lBl: -55, head: -26, visor: 1 },
    cannon: { aBu: 92, aBl: 92, heat: 1, lean: 10, aFu: 40, aFl: 120 },
    toss: { aFu: 100, aFl: 100, lean: 12 },
    tossCock: { aFu: 20, aFl: 60, lean: -6 },
    tossUp: { aFu: 145, aFl: 150, lean: -4 },
    wall: { aFu: 70, aFl: 60, aBu: 60, aBl: 50, lean: 4, lFu: 40, lBu: -30 },
    slide: { lean: 40, lFu: 100, lFl: 100, lBu: 30, lBl: -55, aFu: 160, aBu: 150 },
    hurt: { lean: -18, head: -16, aFu: 20, aFl: 60, aBu: -10, aBl: 20, dx: -6, visor: 0 },
    tumble: { lean: -40, head: -20, lFu: 60, lFl: 20, lBu: -60, lBl: -80, aFu: 150, aBu: 170, visor: 0 },
    down: { lean: -60, lFu: 100, lFl: 70, lBu: 80, lBl: 40, head: -20, aFu: 160, aBu: 160, visor: 0 },
    packed: { form: 0, lFu: 80, lFl: -10, lBu: 60, lBl: -40, aFu: 0, aFl: 0, aBu: 0, aBl: 0, lean: 0, visor: 0 },
  },
  moves: [
    // ---- movement
    { id: 'idle', name: 'Idle', input: '', su: 0, ac: 0, rc: 0, loop: true, group: 'Movement', kind: 'move', anim: [] },
    { id: 'walk', name: 'Walk', input: '6 / 4', su: 0, ac: 0, rc: 0, loop: true, group: 'Movement', kind: 'move', anim: [] },
    { id: 'backdash', name: 'Backdash', input: '44', su: 0, ac: 0, rc: 20, group: 'Movement', kind: 'move', go: [-9, 0], anim: [[0, 'guard'], [4, { lean: -14, lFu: 10, lBu: -40 }, 'out'], [20, 'guard']] },
    { id: 'jump', name: 'Jump', input: '8', su: 3, ac: 0, rc: 1, group: 'Movement', kind: 'move', go: [2, 13], anim: [[0, 'crouch'], [3, 'air']] },
    { id: 'block', name: 'Block', input: 'hold 4', su: 0, ac: 0, rc: 30, group: 'Movement', kind: 'move', anim: [[0, 'block'], [30, 'block']], note: 'Hold back. Blocks highs and lows.' },
    { id: 'standby', name: 'Printer Mode', input: '22', su: 18, ac: 40, rc: 22, group: 'Movement', kind: 'move', shell: true, lcd: 'STANDBY', anim: [[0, 'guard'], [18, 'packed', 'io'], [58, 'packed'], [80, 'guard', 'io']], note: 'Folds back into a printer. A closed box blocks everything.' },
    // ---- normals: light and heavy, five directions each
    { id: 'jab', name: 'Jab', input: '5L', su: 4, ac: 2, rc: 8, group: 'Normals', kind: 'normal', role: 'starter', next: ['jab', 'cross'], anim: [[0, 'guard'], [2, 'jabCock', 'out'], [4, 'jab', 'snap'], [6, 'jab'], [14, 'guard']], hit: { part: 'fistF', r: 13, dmg: 30, adv: [4, 1], kb: 1.5 } },
    { id: 'poke', name: 'Tray Poke', input: '6L', su: 7, ac: 3, rc: 12, group: 'Normals', kind: 'normal', role: 'starter', next: ['kick'], go: [3, 0], anim: [[0, 'guard'], [4, 'jabCock', 'out'], [7, 'poke', 'snap'], [10, 'poke'], [22, 'guard']], hit: { part: 'fistF', r: 14, dmg: 40, adv: [3, -2], kb: 1.5 } },
    { id: 'elbow', name: 'Sheet Feeder', input: '4L', su: 5, ac: 3, rc: 10, group: 'Normals', kind: 'normal', next: ['cross'], anim: [[0, 'guard'], [5, 'elbow', 'snap'], [8, 'elbow'], [18, 'guard']], hit: { part: 'faB', r: 14, dmg: 35, adv: [3, 0], kb: 1.2 } },
    { id: 'upjab', name: 'Lid Pop', input: '8L', su: 5, ac: 3, rc: 11, group: 'Normals', kind: 'normal', anim: [[0, 'crouch'], [5, 'upJab', 'snap'], [8, 'upJab'], [19, 'guard']], hit: { part: 'fistF', r: 14, dmg: 35, adv: [2, -3], kb: 1, lift: 5 }, note: 'Anti-air.' },
    { id: 'lowkick', name: 'Drawer Kick', input: '2L', su: 5, ac: 3, rc: 9, group: 'Normals', kind: 'normal', role: 'starter', next: ['lowkick', 'sweep'], anim: [[0, 'crouch'], [5, 'lowKick', 'snap'], [8, 'lowKick'], [17, 'crouch']], hit: { part: 'footF', r: 12, dmg: 30, adv: [3, 1], kb: 1.2, low: true } },
    { id: 'cross', name: 'Fuser Punch', input: '5H', su: 9, ac: 3, rc: 16, group: 'Normals', kind: 'normal', role: 'linker', anim: [[0, 'guard'], [6, 'crossCock', 'out'], [9, 'cross', 'snap'], [12, 'cross'], [28, 'guard']], hit: { part: 'faB', r: 17, dmg: 70, adv: [3, -4], kb: 3 } },
    { id: 'kick', name: 'Roller Kick', input: '6H', su: 12, ac: 4, rc: 18, group: 'Normals', kind: 'normal', role: 'linker', go: [4, 0], anim: [[0, 'guard'], [8, 'kickCham', 'out'], [12, 'kick', 'snap'], [16, 'kick'], [34, 'guard']], hit: { part: 'shinF', r: 16, dmg: 80, adv: [2, -6], kb: 3 } },
    { id: 'slam', name: 'Tray Slam', input: '4H', su: 15, ac: 4, rc: 20, group: 'Normals', kind: 'normal', anim: [[0, 'guard'], [11, 'slamUp', 'out'], [15, 'slam', 'snap'], [19, 'slam'], [39, 'guard']], hit: { part: 'faF', r: 20, dmg: 90, adv: [6, -2], kb: 2 }, ev: [{ t: 16, shake: 6 }], note: 'Overhead.' },
    { id: 'launch', name: 'Feed Launcher', input: '8H', su: 8, ac: 4, rc: 22, group: 'Normals', kind: 'normal', role: 'launcher', jc: true, anim: [[0, 'guard'], [5, 'launchCock', 'out'], [8, 'launch', 'snap'], [12, 'launch'], [34, 'guard']], hit: { part: 'fistF', r: 22, dmg: 60, adv: [20, -8], kb: 0.6, lift: 13 }, note: 'Launches. Jump cancels on hit.' },
    { id: 'sweep', name: 'Paper Cut Sweep', input: '2H', su: 9, ac: 4, rc: 20, group: 'Normals', kind: 'normal', role: 'ender', anim: [[0, 'crouch'], [9, 'sweep', 'snap'], [13, 'sweep'], [33, 'crouch']], hit: { part: 'shinF', r: 16, dmg: 60, kb: 3, lift: 4, low: true } },
    { id: 'charge', name: 'Warm-Up Fuser', input: '[5H] hold', su: 34, ac: 5, rc: 24, group: 'Normals', kind: 'normal', role: 'ender', lcd: 'WARMING UP', anim: [[0, 'guard'], [26, 'chargeHold', 'out'], [34, 'fire', 'snap'], [39, 'fire'], [63, 'guard']], hit: { part: 'faB', r: 24, dmg: 140, kb: 12, lift: 3, adv: [10, 2], col: '#ff8a2a' }, ev: [{ t: 34, shake: 12 }], note: 'Charged heavy.' },
    // ---- aerials
    { id: 'jL', name: 'Air Jab', input: 'j.L', su: 4, ac: 5, rc: 8, air: true, group: 'Aerials', kind: 'normal', next: ['jH'], anim: [[0, 'air'], [4, 'airJab', 'snap'], [9, 'airJab'], [17, 'air']], hit: { part: 'fistF', r: 15, dmg: 30, kb: 0.8 } },
    { id: 'jH', name: 'Air Drive Kick', input: 'j.H', su: 6, ac: 5, rc: 10, air: true, group: 'Aerials', kind: 'normal', next: ['j2H'], anim: [[0, 'air'], [6, 'airKick', 'snap'], [11, 'airKick'], [21, 'air']], hit: { part: 'shinF', r: 17, dmg: 50, kb: 1.2 } },
    { id: 'j2H', name: 'Toner Hammer', input: 'j.2H', su: 6, ac: 6, rc: 10, air: true, group: 'Aerials', kind: 'normal', role: 'ender', anim: [[0, 'air'], [4, 'stomp', 'out'], [7, 'hammer', 'snap'], [12, 'hammer'], [22, 'air']], hit: { part: 'fistF', r: 22, dmg: 70, kb: 1.5, lift: -9 }, note: 'Both fists down. Spikes.' },
    // ---- grabs
    { id: 'grab', name: 'Paper Jam', input: 'L+H', su: 5, ac: 3, rc: 26, group: 'Grabs', kind: 'grab', lcd: 'PAPER JAM', anim: [[0, 'guard'], [5, 'reach', 'snap'], [8, 'hold'], [20, 'throwF', 'out'], [34, 'guard']], hit: { part: 'fistF', r: 20, dmg: 0, unblockable: true }, grab: { hold: 30, how: 'fwd', hit: { dmg: 100, kb: 9, lift: 6, stun: 30 } } },
    { id: 'grabB', name: 'Reverse Feed', input: '4 L+H', su: 5, ac: 3, rc: 26, group: 'Grabs', kind: 'grab', anim: [[0, 'guard'], [5, 'reach', 'snap'], [8, 'hold'], [22, 'throwB', 'out'], [34, 'guard']], hit: { part: 'fistF', r: 20, dmg: 0, unblockable: true }, grab: { hold: 26, how: 'back', hit: { dmg: 110, kb: 8, lift: 7, stun: 30 } }, note: 'Throws behind.' },
    { id: 'grabU', name: 'Scan Up', input: '8 L+H', su: 5, ac: 3, rc: 26, group: 'Grabs', kind: 'grab', lcd: 'SCANNING', anim: [[0, 'guard'], [5, 'reach', 'snap'], [8, 'hold'], [24, 'liftUp', 'out'], [34, 'guard']], hit: { part: 'fistF', r: 20, dmg: 0, unblockable: true }, grab: { hold: 30, how: 'up', hit: { dmg: 80, lift: 15, kb: 0.5, stun: 40 } }, note: 'Throws up. Juggles.' },
    // ---- special 1: lasers
    { id: 'eye', name: 'Eye Laser', input: '5S1', su: 12, ac: 18, rc: 16, group: 'Special 1', kind: 'special', lcd: 'SCANNING', anim: [[0, 'guard'], [10, 'aim', 'out'], [30, 'aim'], [46, 'guard']], ev: [{ t: 12, beam: { from: 'head', o: [0.15, -1], ang: 0, len: 560, dur: 18, w: 9, hit: { dmg: 22, rehit: 6, stun: 18, kb: 1.5 } } }] },
    { id: 'sweep1', name: 'Laser Sweep', input: '6S1', su: 14, ac: 16, rc: 20, group: 'Special 1', kind: 'special', role: 'ender', lcd: 'SCANNING', anim: [[0, 'guard'], [12, 'aimUp', 'out'], [30, 'aimLow', 'io'], [50, 'guard']], ev: [{ t: 14, beam: { from: 'head', o: [0.15, -1], ang: 30, sweep: -42, len: 620, dur: 16, w: 10, hit: { dmg: 26, rehit: 5, stun: 20, kb: 2 } } }] },
    { id: 'toner', name: 'Toner Cloud', input: '4S1', su: 10, ac: 2, rc: 16, group: 'Special 1', kind: 'special', lcd: 'LOW TONER', go: [-6, 0], anim: [[0, 'guard'], [10, 'wall'], [28, 'guard']], ev: [{ t: 10, shot: { kind: 'cloud', from: 'chassis', v: [0, 0], life: 90, hit: { dmg: 10, stun: 24, rehit: 30, kb: 0.5, col: '#202028' } } }], note: 'Leaves a cloud that blinds.' },
    { id: 'aa', name: 'Anti-Air Scan', input: '8S1', su: 8, ac: 12, rc: 22, group: 'Special 1', kind: 'special', anim: [[0, 'guard'], [8, 'aimUp', 'snap'], [20, 'aimUp'], [42, 'guard']], ev: [{ t: 8, beam: { from: 'head', o: [0.15, -1], ang: 55, len: 420, dur: 12, w: 10, hit: { dmg: 30, rehit: 6, lift: 8, kb: 1 } } }] },
    { id: 'floor', name: 'Floor Scan', input: '2S1', su: 10, ac: 14, rc: 18, group: 'Special 1', kind: 'special', anim: [[0, 'crouch'], [10, 'aimLow', 'snap'], [24, 'aimLow'], [42, 'crouch']], ev: [{ t: 10, beam: { from: 'head', o: [0.15, -1], ang: -9, len: 560, dur: 14, w: 9, hit: { dmg: 24, rehit: 7, lift: 3, kb: 2, low: true } } }] },
    // ---- special 2: paper
    { id: 'shot', name: 'Paper Shot', input: '5S2', su: 11, ac: 2, rc: 20, group: 'Special 2', kind: 'special', lcd: 'PRINTING', anim: [[0, 'guard'], [8, 'tossCock', 'out'], [11, 'toss', 'snap'], [33, 'guard']], ev: [{ t: 11, shot: { kind: 'page', from: 'fistF', v: [11, 0], life: 70, hit: { dmg: 40, stun: 20, kb: 2 } } }] },
    { id: 'printjob', name: 'Print Job', input: '6S2', su: 13, ac: 12, rc: 24, group: 'Special 2', kind: 'special', lcd: 'PRINTING', anim: [[0, 'guard'], [10, 'tossCock', 'out'], [13, 'toss', 'snap'], [18, 'tossCock'], [20, 'toss', 'snap'], [24, 'tossCock'], [26, 'toss', 'snap'], [49, 'guard']], ev: [13, 19, 25].map((t, i) => ({ t, shot: { kind: 'page' as const, from: 'fistF', v: [10, i - 1] as [number, number], life: 70, hit: { dmg: 25, stun: 16, kb: 1.5 } } })) },
    { id: 'wall', name: 'Paper Wall', input: '4S2', su: 6, ac: 24, rc: 12, group: 'Special 2', kind: 'special', anim: [[0, 'guard'], [6, 'wall', 'snap'], [42, 'guard']], ev: [{ t: 6, shot: { kind: 'wall', from: 'chassis', v: [0, 0], life: 120, hit: { dmg: 30, kb: 6, stun: 16 } } }], note: 'A ream stands up in front.' },
    { id: 'plane', name: 'Paper Airplane', input: '8S2', su: 12, ac: 2, rc: 22, group: 'Special 2', kind: 'special', anim: [[0, 'guard'], [9, 'tossCock', 'out'], [12, 'tossUp', 'snap'], [36, 'guard']], ev: [{ t: 12, shot: { kind: 'plane', from: 'fistF', v: [6, 7], life: 120, home: true, hit: { dmg: 50, stun: 24, lift: 6 } } }], note: 'Homes in.' },
    { id: 'slide', name: 'Tray Slide', input: '2S2', su: 8, ac: 14, rc: 16, group: 'Special 2', kind: 'special', go: [11, 0], anim: [[0, 'crouch'], [8, 'slide', 'snap'], [22, 'slide'], [38, 'guard']], hit: { part: 'shinF', r: 17, dmg: 60, kb: 3, lift: 4, low: true } },
    // ---- super
    { id: 'duplex', name: 'Full Duplex', input: '236236 S1+S2', su: 30, ac: 40, rc: 28, group: 'Super', kind: 'super', role: 'ender', lcd: 'DUPLEX', shell: true,
      anim: [[0, 'guard'], [22, 'packed', 'io'], [70, 'packed'], [98, 'guard', 'io']],
      ev: [{ t: 30, shake: 10, beam: { from: 'chassis', o: [0.1, -1], ang: 4, len: 700, dur: 40, w: 16, hit: { dmg: 30, rehit: 5, stun: 22, kb: 1 } } },
        ...[34, 40, 46, 52, 58, 64].map((t, i) => ({ t, shot: { kind: 'page' as const, from: 'faF', o: [1, 0] as [number, number], v: [12, (i % 3) - 1] as [number, number], life: 70, hit: { dmg: 20, stun: 22, kb: 1 } } }))],
      note: 'Folds into a printer and prints both sides at once.' },
  ],
  strings: [
    { name: 'Office Hours', input: '5L 5L 5H > 6S1', route: ['jab', 'jab', 'cross', 'sweep1'] },
    { name: 'Low Toner', input: '2L 2L 2H', route: ['lowkick', 'lowkick', 'sweep'] },
    { name: 'Print Run', input: '6L 6H > 5S2', route: ['poke', 'kick', 'shot'] },
    { name: 'Air Mail', input: '8H > jump, j.L j.H j.2H', route: ['launch', 'jump', 'wait:6', 'jL', 'jH', 'j2H'] },
    { name: 'Scan and Shoot', input: '8 L+H, 8S1', route: ['grabU', 'wait:24', 'aa'] },
    { name: 'Both Sides', input: '5L 5H > Super', route: ['jab', 'cross', 'duplex'] },
  ],
  reel: ['standby', 'jab', 'cross', 'eye', 'printjob', 'launch', 'plane', 'sweep1', 'grab', 'duplex'],
}
