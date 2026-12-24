/*
 * EmberDungeons —— 程序化地牢（纯 JS，无 DOM/THREE 依赖，Node 可直接测）
 *   var d = EmberDungeons.generateDungeon({ seed: 'ember-42', floor: 3 });
 *   var run = EmberDungeons.createExpedition({ seed: 'ember-42', floor: 3 });
 *   EmberDungeons.enterRoom(run, run.dungeon.entranceRoomId);
 *   var report = EmberDungeons.settleExpedition(run, { outcome: 'retreat' });
 * 同种子+同层数+同参数 => 布局/陷阱/宝箱/怪物完全一致。
 * 管线：种子 RNG -> BSP -> 房间图(MST+环路) -> L 形走廊 -> BFS 选入口/
 * 楼梯/Boss -> 按层数难度预算投放陷阱/宝箱/精英词缀怪 -> 连通性校验。
 */
(function (root) {
  'use strict';

  var VERSION = '1.0.0';

  /* 网格瓦片编码；渲染层可直接按编码选地面/墙体/门洞模型。 */
  var TILE = { WALL: 0, FLOOR: 1, CORRIDOR: 2, DOOR: 3, STAIRS: 4, VOID: 5 };
  var TILE_CHARS = ['#', '.', ',', '+', '>', ' '];

  var ROOM_TYPES = [
    'entrance', 'combat', 'elite', 'treasure', 'shrine',
    'trap', 'boss', 'stairs', 'rest', 'vault'
  ];

  var ROOM_LABELS = {
    entrance: '入口', combat: '战斗房', elite: '精英房', treasure: '宝藏房',
    shrine: '神龛房', trap: '陷阱房', boss: '首领房', stairs: '楼梯房',
    rest: '休整房', vault: '金库房'
  };

  /* 主题按层数轮换：影响命名、色板与怪物/陷阱偏好权重，不改生成算法。 */
  var THEMES = [
    { id: 'ashen-crypt', label: '灰烬墓穴', floors: [1, 3],
      palette: { floor: 0x3a3632, wall: 0x211e1c, accent: 0xff7a33, fog: 0x141110 },
      monsterBias: { skeleton: 3, 'ember-wisp': 2, 'cave-rat': 2 },
      trapBias: { spikes: 3, dart: 2, collapse: 1 }, flavor: '石棺缝里渗出未冷的灰。' },
    { id: 'sunken-foundry', label: '沉没铸坊', floors: [4, 6],
      palette: { floor: 0x40342a, wall: 0x28201a, accent: 0xffb03a, fog: 0x1a120c },
      monsterBias: { 'forge-golem': 3, 'slag-hound': 2, skeleton: 1 },
      trapBias: { 'flame-jet': 3, spikes: 1, 'ember-vent': 2 }, flavor: '凝固的铁水地面仍微微发烫。' },
    { id: 'drowned-archive', label: '溺水档案馆', floors: [7, 9],
      palette: { floor: 0x2c3840, wall: 0x1b242a, accent: 0x5fd4c4, fog: 0x0d1518 },
      monsterBias: { 'tide-wraith': 3, 'ink-fiend': 2, 'ember-wisp': 1 },
      trapBias: { flood: 2, dart: 2, 'rune-snare': 2 }, flavor: '墨迹在水面拼出不该读的句子。' },
    { id: 'thorn-hollow', label: '荆棘空洞', floors: [10, 12],
      palette: { floor: 0x33402c, wall: 0x1f2a1c, accent: 0xa8e063, fog: 0x10160e },
      monsterBias: { 'thorn-stalker': 3, 'cave-rat': 1, 'slag-hound': 1 },
      trapBias: { 'thorn-vine': 3, spikes: 2, 'rune-snare': 1 }, flavor: '根须垂落如倒悬的森林。' },
    { id: 'ember-heart', label: '燃烬之心', floors: [13, 999],
      palette: { floor: 0x472a22, wall: 0x2a1712, accent: 0xff4d2e, fog: 0x1c0b08 },
      monsterBias: { 'forge-golem': 2, 'tide-wraith': 1, 'thorn-stalker': 1, 'ember-wisp': 3 },
      trapBias: { 'flame-jet': 3, 'ember-vent': 3, collapse: 2 }, flavor: '墙里的心跳越来越清晰。' }
  ];

  /* 陷阱表：damage 乘层数系数；detect/disarmDc 供感知与拆除判定。 */
  var TRAP_TYPES = {
    spikes: { id: 'spikes', label: '地刺', damage: 8, damageType: 'physical', trigger: 'step',
      detectDc: 10, disarmDc: 11, cooldownTurns: 2, status: null, minFloor: 1, weight: 10 },
    dart: { id: 'dart', label: '毒镖孔', damage: 6, damageType: 'poison', trigger: 'step',
      detectDc: 12, disarmDc: 12, cooldownTurns: 3, minFloor: 1, weight: 8,
      status: { id: 'poison', turns: 3, perTurn: 2 } },
    'flame-jet': { id: 'flame-jet', label: '喷火口', damage: 14, damageType: 'fire', trigger: 'step',
      detectDc: 9, disarmDc: 13, cooldownTurns: 2, minFloor: 3, weight: 7,
      status: { id: 'burn', turns: 2, perTurn: 3 } },
    collapse: { id: 'collapse', label: '塌方石板', damage: 16, damageType: 'physical', trigger: 'step',
      detectDc: 13, disarmDc: 15, cooldownTurns: 99, minFloor: 4, weight: 5,
      status: { id: 'stun', turns: 1, perTurn: 0 } },
    'rune-snare': { id: 'rune-snare', label: '符文缚阵', damage: 5, damageType: 'arcane',
      trigger: 'proximity', detectDc: 14, disarmDc: 14, cooldownTurns: 4, minFloor: 5, weight: 6,
      status: { id: 'root', turns: 2, perTurn: 0 } },
    flood: { id: 'flood', label: '涌水闸', damage: 7, damageType: 'frost', trigger: 'step',
      detectDc: 11, disarmDc: 13, cooldownTurns: 5, minFloor: 6, weight: 5,
      status: { id: 'slow', turns: 3, perTurn: 0 } },
    'thorn-vine': { id: 'thorn-vine', label: '荆棘藤蔓', damage: 9, damageType: 'physical',
      trigger: 'proximity', detectDc: 10, disarmDc: 10, cooldownTurns: 3, minFloor: 7, weight: 6,
      status: { id: 'bleed', turns: 3, perTurn: 2 } },
    'ember-vent': { id: 'ember-vent', label: '余烬喷口', damage: 18, damageType: 'fire',
      trigger: 'timed', detectDc: 8, disarmDc: 16, cooldownTurns: 1, minFloor: 8, weight: 5,
      status: { id: 'burn', turns: 3, perTurn: 4 } }
  };
  /* 宝箱档位：lockDc 开锁难度（0 无锁），lootRolls 掉落掷骰次数。 */
  var CHEST_TIERS = {
    wooden: { id: 'wooden', label: '木宝箱', weight: 50, lockDc: 0, minFloor: 1,
      gold: [8, 30], lootRolls: 1, qualityBonus: 0, trapChance: 0.05 },
    iron: { id: 'iron', label: '铁宝箱', weight: 30, lockDc: 11, minFloor: 2,
      gold: [25, 80], lootRolls: 2, qualityBonus: 0.06, trapChance: 0.12 },
    gilded: { id: 'gilded', label: '鎏金宝箱', weight: 14, lockDc: 14, minFloor: 4,
      gold: [70, 180], lootRolls: 3, qualityBonus: 0.14, trapChance: 0.18 },
    ember: { id: 'ember', label: '燃烬宝箱', weight: 6, lockDc: 16, minFloor: 7,
      gold: [150, 380], lootRolls: 4, qualityBonus: 0.24, trapChance: 0.25 }
  };

  var RARITIES = [
    { id: 'common', label: '普通', weight: 52, statMul: 1, priceMul: 1 },
    { id: 'fine', label: '精良', weight: 27, statMul: 1.35, priceMul: 2.2 },
    { id: 'rare', label: '稀有', weight: 13, statMul: 1.8, priceMul: 5 },
    { id: 'epic', label: '史诗', weight: 6, statMul: 2.5, priceMul: 12 },
    { id: 'legendary', label: '传说', weight: 2, statMul: 3.6, priceMul: 30 }
  ];

  /* 精英词缀：mods 乘区修正，grants 机制标记，conflict 组内互斥。 */
  var ELITE_AFFIXES = {
    swift: { id: 'swift', label: '疾行', minFloor: 1, weight: 10, conflict: 'mobility',
      mods: { hp: 0.9, damage: 1.05, speed: 1.45, armor: 0.95 }, grants: ['double-move'] },
    armored: { id: 'armored', label: '重装', minFloor: 2, weight: 9, conflict: 'mobility',
      mods: { hp: 1.35, damage: 1, speed: 0.8, armor: 1.8 }, grants: ['knockback-immune'] },
    frenzied: { id: 'frenzied', label: '狂怒', minFloor: 2, weight: 9, conflict: 'temper',
      mods: { hp: 1.05, damage: 1.45, speed: 1.15, armor: 0.85 }, grants: ['enrage-below-half'] },
    vampiric: { id: 'vampiric', label: '嗜血', minFloor: 3, weight: 7, conflict: 'sustain',
      mods: { hp: 1.15, damage: 1.15, speed: 1, armor: 1 }, grants: ['lifesteal-25'] },
    regenerating: { id: 'regenerating', label: '再生', minFloor: 3, weight: 7, conflict: 'sustain',
      mods: { hp: 1.3, damage: 0.95, speed: 0.95, armor: 1.05 }, grants: ['regen-3pct'] },
    'flame-touched': { id: 'flame-touched', label: '燃烬附体', minFloor: 4, weight: 8, conflict: 'element',
      mods: { hp: 1.1, damage: 1.25, speed: 1, armor: 1 }, grants: ['fire-aura', 'fire-immune'] },
    'frost-bound': { id: 'frost-bound', label: '寒霜束缚', minFloor: 5, weight: 7, conflict: 'element',
      mods: { hp: 1.15, damage: 1.1, speed: 0.9, armor: 1.15 }, grants: ['chill-on-hit', 'frost-immune'] },
    thorned: { id: 'thorned', label: '荆棘反伤', minFloor: 5, weight: 6, conflict: 'defense',
      mods: { hp: 1.2, damage: 1, speed: 0.95, armor: 1.25 }, grants: ['reflect-20'] },
    shielding: { id: 'shielding', label: '护盾环绕', minFloor: 6, weight: 6, conflict: 'defense',
      mods: { hp: 1.25, damage: 1, speed: 1, armor: 1.1 }, grants: ['shield-30pct'] },
    summoner: { id: 'summoner', label: '唤群者', minFloor: 6, weight: 5, conflict: 'role',
      mods: { hp: 1.1, damage: 0.9, speed: 0.95, armor: 1 }, grants: ['summon-minions'] },
    explosive: { id: 'explosive', label: '自爆', minFloor: 7, weight: 5, conflict: 'temper',
      mods: { hp: 0.95, damage: 1.2, speed: 1.1, armor: 0.9 }, grants: ['explode-on-death'] },
    'phase-walking': { id: 'phase-walking', label: '相位行走', minFloor: 9, weight: 4, conflict: 'mobility',
      mods: { hp: 1.05, damage: 1.2, speed: 1.2, armor: 0.9 }, grants: ['blink', 'dodge-20'] }
  };

  /* 怪物原型：base 为 1 层基准，budget 为投放预算占用（越强越贵）。 */
  var MONSTER_ARCHETYPES = {
    'cave-rat': { id: 'cave-rat', label: '洞穴巨鼠', minFloor: 1, weight: 12, budget: 1,
      base: { hp: 14, damage: 4, speed: 1.2, armor: 0, xp: 6 }, lootTable: 'beast', tags: ['beast', 'swarm'] },
    skeleton: { id: 'skeleton', label: '灰烬骷髅', minFloor: 1, weight: 11, budget: 2,
      base: { hp: 26, damage: 7, speed: 0.9, armor: 2, xp: 12 }, lootTable: 'undead', tags: ['undead'] },
    'ember-wisp': { id: 'ember-wisp', label: '余烬游魂', minFloor: 1, weight: 9, budget: 2,
      base: { hp: 18, damage: 9, speed: 1.1, armor: 0, xp: 14 }, lootTable: 'spirit', tags: ['spirit', 'fire'] },
    'slag-hound': { id: 'slag-hound', label: '熔渣猎犬', minFloor: 3, weight: 9, budget: 3,
      base: { hp: 38, damage: 11, speed: 1.35, armor: 1, xp: 20 }, lootTable: 'beast', tags: ['beast', 'fire'] },
    'forge-golem': { id: 'forge-golem', label: '铸坊魔像', minFloor: 4, weight: 7, budget: 5,
      base: { hp: 95, damage: 15, speed: 0.65, armor: 6, xp: 38 }, lootTable: 'construct', tags: ['construct'] },
    'tide-wraith': { id: 'tide-wraith', label: '潮汐怨灵', minFloor: 6, weight: 7, budget: 4,
      base: { hp: 52, damage: 16, speed: 1.05, armor: 1, xp: 34 }, lootTable: 'spirit', tags: ['spirit', 'frost'] },
    'ink-fiend': { id: 'ink-fiend', label: '墨魔', minFloor: 7, weight: 6, budget: 4,
      base: { hp: 48, damage: 18, speed: 1, armor: 2, xp: 40 }, lootTable: 'arcane', tags: ['fiend', 'arcane'] },
    'thorn-stalker': { id: 'thorn-stalker', label: '荆棘潜伏者', minFloor: 8, weight: 6, budget: 5,
      base: { hp: 70, damage: 20, speed: 1.25, armor: 3, xp: 48 }, lootTable: 'beast', tags: ['beast', 'ambush'] }
  };

  var BOSS_ARCHETYPES = [
    { id: 'ashen-warden', label: '灰烬守望者', base: { hp: 420, damage: 26, speed: 0.85, armor: 8, xp: 300 } },
    { id: 'foundry-heart', label: '铸坊之心', base: { hp: 560, damage: 30, speed: 0.7, armor: 10, xp: 380 } },
    { id: 'drowned-librarian', label: '溺亡馆长', base: { hp: 480, damage: 34, speed: 0.95, armor: 6, xp: 420 } },
    { id: 'thorn-mother', label: '荆棘之母', base: { hp: 620, damage: 32, speed: 0.8, armor: 9, xp: 500 } }
  ];

  /* 掉落表：chance 独立掷骰；gold/material 走数量区间，gear 走品质词条。 */
  var LOOT_TABLES = {
    beast: [{ kind: 'gold', chance: 0.55, amount: [2, 12] },
      { kind: 'material', item: 'beast-hide', label: '兽皮', chance: 0.4, amount: [1, 2] },
      { kind: 'consumable', item: 'jerky', label: '风干肉', chance: 0.18, amount: [1, 1] }],
    undead: [{ kind: 'gold', chance: 0.7, amount: [4, 20] },
      { kind: 'material', item: 'bone-shard', label: '骨片', chance: 0.45, amount: [1, 3] },
      { kind: 'gear', slot: 'weapon', chance: 0.06 }],
    spirit: [{ kind: 'gold', chance: 0.5, amount: [6, 26] },
      { kind: 'material', item: 'ember-essence', label: '余烬精华', chance: 0.5, amount: [1, 2] },
      { kind: 'consumable', item: 'mana-tonic', label: '法力药剂', chance: 0.2, amount: [1, 1] }],
    construct: [{ kind: 'gold', chance: 0.8, amount: [10, 40] },
      { kind: 'material', item: 'iron-scrap', label: '铁屑', chance: 0.65, amount: [2, 5] },
      { kind: 'gear', slot: 'armor', chance: 0.1 }],
    arcane: [{ kind: 'gold', chance: 0.65, amount: [12, 48] },
      { kind: 'material', item: 'rune-ink', label: '符文墨', chance: 0.5, amount: [1, 2] },
      { kind: 'gear', slot: 'trinket', chance: 0.12 }],
    chest: [{ kind: 'gold', chance: 1, amount: [10, 40] }, { kind: 'gear', slot: 'any', chance: 0.45 },
      { kind: 'consumable', item: 'healing-potion', label: '治疗药水', chance: 0.5, amount: [1, 2] },
      { kind: 'material', item: 'ember-essence', label: '余烬精华', chance: 0.35, amount: [1, 3] }],
    elite: [{ kind: 'gold', chance: 1, amount: [30, 90] }, { kind: 'gear', slot: 'any', chance: 0.85 },
      { kind: 'material', item: 'elite-sigil', label: '精英印记', chance: 0.6, amount: [1, 1] }],
    boss: [{ kind: 'gold', chance: 1, amount: [200, 500] }, { kind: 'gear', slot: 'any', chance: 1 },
      { kind: 'gear', slot: 'any', chance: 0.6 },
      { kind: 'material', item: 'heart-ember', label: '心火余烬', chance: 1, amount: [1, 1] }]
  };

  var GEAR_SLOTS = {
    weapon: { label: '武器', names: ['余烬长剑', '灰纹战斧', '沉铁短匕', '铸坊重锤'], stat: 'attack', base: 9 },
    armor: { label: '护甲', names: ['灰烬锁甲', '沉铁胸甲', '荆棘皮甲', '档案馆长袍'], stat: 'defense', base: 6 },
    trinket: { label: '饰品', names: ['余烬吊坠', '潮汐指环', '符文护符', '荆棘耳钉'], stat: 'power', base: 5 },
    boots: { label: '战靴', names: ['灰行者之靴', '熔渣踏靴', '潜伏者软靴'], stat: 'speed', base: 3 }
  };

  var GEAR_AFFIXES = [
    { id: 'of-embers', label: '燃烬', stat: 'fireDamage', perTier: 2 },
    { id: 'of-vigor', label: '活力', stat: 'maxHp', perTier: 8 },
    { id: 'of-swiftness', label: '迅捷', stat: 'speed', perTier: 1 },
    { id: 'of-warding', label: '守护', stat: 'armor', perTier: 2 },
    { id: 'of-fortune', label: '幸运', stat: 'luck', perTier: 1 },
    { id: 'of-leeching', label: '汲取', stat: 'lifesteal', perTier: 1 }
  ];

  /* ---------- 基础工具 ---------- */

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function intOr(v, fallback) { return isNum(v) ? Math.floor(v) : fallback; }
  function round2(v) { return Math.round(v * 100) / 100; }

  function clonePlain(obj) {
    if (obj === null || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) return obj.map(clonePlain);
    var out = {}, k;
    for (k in obj) if (Object.prototype.hasOwnProperty.call(obj, k)) out[k] = clonePlain(obj[k]);
    return out;
  }

  /*
   * 种子哈希：字符串/数字统一压成 32 位无符号整数（FNV-1a + 雪崩混合），
   * 保证 'ember-42' 与 42 是不同种子、相邻种子分布也足够散。
   */
  function hashSeed(seed) {
    var s = String(seed === undefined || seed === null ? 'ember' : seed);
    var h = 0x811c9dc5, i;
    for (i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return h >>> 0;
  }

  /*
   * 确定性 RNG（mulberry32）：周期足够覆盖单层地牢的全部掷骰，
   * fork(label) 派生子流，使布局/陷阱/掉落互不干扰——改掉落表不会挪动墙。
   */
  function createRng(seed) {
    var state = hashSeed(seed) || 0x9e3779b9;
    var calls = 0;
    function next() {
      calls++;
      state = (state + 0x6D2B79F5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    var rng = {
      next: next,
      calls: function () { return calls; },
      range: function (lo, hi) { return lo + next() * (hi - lo); },
      int: function (lo, hi) { // 闭区间整数
        lo = Math.ceil(lo); hi = Math.floor(hi);
        if (hi < lo) { var tmp = lo; lo = hi; hi = tmp; }
        return lo + Math.floor(next() * (hi - lo + 1));
      },
      chance: function (p) { return next() < clamp(p, 0, 1); },
      pick: function (arr) {
        if (!arr || !arr.length) return null;
        return arr[Math.floor(next() * arr.length)];
      },
      shuffle: function (arr) {
        var a = arr.slice(), i, j, tmp;
        for (i = a.length - 1; i > 0; i--) {
          j = Math.floor(next() * (i + 1));
          tmp = a[i]; a[i] = a[j]; a[j] = tmp;
        }
        return a;
      },
      /* entries: [{weight, ...}]，bias 为 {id: 倍率} 可选加权。 */
      weighted: function (entries, bias) {
        var total = 0, i, w;
        var weights = [];
        for (i = 0; i < entries.length; i++) {
          w = isNum(entries[i].weight) ? entries[i].weight : 1;
          if (bias && entries[i].id && bias[entries[i].id]) w *= bias[entries[i].id];
          if (w < 0) w = 0;
          weights.push(w); total += w;
        }
        if (total <= 0) return entries.length ? entries[0] : null;
        var roll = next() * total;
        for (i = 0; i < entries.length; i++) {
          roll -= weights[i];
          if (roll < 0) return entries[i];
        }
        return entries[entries.length - 1];
      },
      fork: function (label) {
        return createRng(hashSeed(seed) + ':' + String(label) + ':' + calls);
      },
      gaussian: function (mean, sd) { // Box-Muller，供数量类掷骰用
        var u = Math.max(next(), 1e-9), v = next();
        return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
      }
    };
    return rng;
  }

  function themeForFloor(floor) {
    var f = Math.max(1, intOr(floor, 1)), i;
    for (i = 0; i < THEMES.length; i++) {
      if (f >= THEMES[i].floors[0] && f <= THEMES[i].floors[1]) return THEMES[i];
    }
    return THEMES[THEMES.length - 1];
  }

  /*
   * 层数难度曲线：血量/伤害走复利但封顶，避免深层数值爆炸；
   * 预算决定每房怪物总强度，qualityBonus 把掉落品质整体上移。
   */
  function floorDifficulty(floor, opts) {
    opts = opts || {};
    var f = clamp(intOr(floor, 1), 1, 999);
    var step = f - 1;
    var party = clamp(intOr(opts.partySize, 1), 1, 6);
    var hpMul = Math.min(1 + step * 0.22 + step * step * 0.006, 14);
    var dmgMul = Math.min(1 + step * 0.16 + step * step * 0.004, 10);
    return {
      floor: f,
      themeId: themeForFloor(f).id,
      hpMul: round2(hpMul),
      damageMul: round2(dmgMul),
      armorBonus: Math.floor(step / 3),
      xpMul: round2(1 + step * 0.3),
      goldMul: round2(1 + step * 0.25),
      qualityBonus: round2(Math.min(step * 0.012, 0.3)),
      roomBudget: Math.round((4 + step * 1.6) * (1 + (party - 1) * 0.55)),
      trapDensity: round2(clamp(0.35 + step * 0.045, 0.35, 1.4)),
      trapDamageMul: round2(Math.min(1 + step * 0.14, 6)),
      eliteChance: round2(clamp(0.08 + step * 0.018, 0.08, 0.45)),
      affixCount: f < 4 ? 1 : (f < 9 ? 2 : 3),
      bossEvery: 5,
      isBossFloor: f % 5 === 0,
      recommendedLevel: Math.max(1, Math.round(1 + step * 1.4))
    };
  }

  function entriesAtFloor(table, floor) {
    var out = [], id;
    for (id in table) {
      if (!Object.prototype.hasOwnProperty.call(table, id)) continue;
      if ((table[id].minFloor || 1) <= floor) out.push(table[id]);
    }
    return out;
  }

  function dist2(ax, ay, bx, by) {
    var dx = ax - bx, dy = ay - by;
    return dx * dx + dy * dy;
  }

  /* ---------- BSP 切分与房间图 ---------- */

  /*
   * BSP：把地图矩形递归切成叶节点，每个叶节点内缩出一个房间。
   * 切分方向偏向长边，切分点带随机抖动但保证两侧都不小于最小叶尺寸，
   * 因此房间天然不重叠、分布均匀，且同种子可复现。
   */
  function splitBsp(rng, x, y, w, h, depth, cfg) {
    var node = { x: x, y: y, w: w, h: h, depth: depth, left: null, right: null, room: null };
    var canSplitW = w >= cfg.minLeaf * 2 + 1;
    var canSplitH = h >= cfg.minLeaf * 2 + 1;
    if (depth >= cfg.maxDepth || (!canSplitW && !canSplitH)) return node;
    /* 前两层强制切分，避免整层只剩两三个巨型房间；深层才允许提前停。 */
    if (depth >= 3 && rng.chance(cfg.stopChance)) return node;
    var vertical;
    if (canSplitW && canSplitH) vertical = w > h ? rng.chance(0.78) : rng.chance(0.22);
    else vertical = canSplitW;
    if (vertical) {
      var cutX = rng.int(x + cfg.minLeaf, x + w - cfg.minLeaf - 1);
      node.left = splitBsp(rng, x, y, cutX - x, h, depth + 1, cfg);
      node.right = splitBsp(rng, cutX + 1, y, x + w - cutX - 1, h, depth + 1, cfg);
    } else {
      var cutY = rng.int(y + cfg.minLeaf, y + h - cfg.minLeaf - 1);
      node.left = splitBsp(rng, x, y, w, cutY - y, depth + 1, cfg);
      node.right = splitBsp(rng, x, cutY + 1, w, y + h - cutY - 1, depth + 1, cfg);
    }
    return node;
  }

  function collectLeaves(node, out) {
    if (!node.left && !node.right) { out.push(node); return out; }
    if (node.left) collectLeaves(node.left, out);
    if (node.right) collectLeaves(node.right, out);
    return out;
  }

  function roomInLeaf(rng, leaf, id, cfg) {
    var padX = rng.int(1, Math.max(1, Math.floor(leaf.w / 5)));
    var padY = rng.int(1, Math.max(1, Math.floor(leaf.h / 5)));
    var w = Math.max(cfg.minRoom, leaf.w - padX * 2);
    var h = Math.max(cfg.minRoom, leaf.h - padY * 2);
    /* 房间尺寸封顶：大叶节点留出墙体与走廊空间，不做成一整块广场。 */
    w = Math.min(w, leaf.w - 1, 15); h = Math.min(h, leaf.h - 1, 12);
    var x = leaf.x + rng.int(0, Math.max(0, leaf.w - w - 1));
    var y = leaf.y + rng.int(0, Math.max(0, leaf.h - h - 1));
    return {
      id: id, type: 'combat', label: ROOM_LABELS.combat,
      x: x, y: y, w: w, h: h,
      cx: x + Math.floor(w / 2), cy: y + Math.floor(h / 2),
      area: w * h, depth: leaf.depth, neighbors: [], cleared: false, visited: false
    };
  }

  /*
   * 房间图：先用 Prim 算法求最小生成树保证全连通且走廊不绕远，
   * 再按 loopChance 补最短的非树边形成环路，避免一本道式地牢。
   */
  function buildRoomGraph(rng, rooms, loopChance) {
    var n = rooms.length, edges = [], i, j;
    if (n < 2) return edges;
    var inTree = {}, edgeKey = {};
    inTree[rooms[0].id] = true;
    var treeCount = 1;
    while (treeCount < n) {
      var best = null;
      for (i = 0; i < n; i++) {
        if (!inTree[rooms[i].id]) continue;
        for (j = 0; j < n; j++) {
          if (inTree[rooms[j].id]) continue;
          var d = dist2(rooms[i].cx, rooms[i].cy, rooms[j].cx, rooms[j].cy);
          if (!best || d < best.d) best = { a: rooms[i].id, b: rooms[j].id, d: d };
        }
      }
      if (!best) break;
      edges.push({ a: best.a, b: best.b, loop: false });
      edgeKey[best.a + '-' + best.b] = true;
      edgeKey[best.b + '-' + best.a] = true;
      inTree[best.b] = true;
      treeCount++;
    }
    var candidates = [];
    for (i = 0; i < n; i++) {
      for (j = i + 1; j < n; j++) {
        if (edgeKey[rooms[i].id + '-' + rooms[j].id]) continue;
        candidates.push({
          a: rooms[i].id, b: rooms[j].id,
          d: dist2(rooms[i].cx, rooms[i].cy, rooms[j].cx, rooms[j].cy)
        });
      }
    }
    candidates.sort(function (p, q) { return p.d - q.d; });
    var loopsWanted = Math.round(n * clamp(loopChance, 0, 0.6));
    for (i = 0; i < candidates.length && loopsWanted > 0; i++) {
      if (!rng.chance(0.75)) continue;
      edges.push({ a: candidates[i].a, b: candidates[i].b, loop: true });
      loopsWanted--;
    }
    var byId = {};
    rooms.forEach(function (r) { byId[r.id] = r; r.neighbors = []; });
    edges.forEach(function (e) {
      byId[e.a].neighbors.push(e.b);
      byId[e.b].neighbors.push(e.a);
    });
    return edges;
  }

  /* 图上 BFS 距离（以房间为节点），用于挑入口的对跖点放楼梯/Boss。 */
  function roomDistances(rooms, startId) {
    var byId = {}, dist = {}, queue = [startId], i;
    rooms.forEach(function (r) { byId[r.id] = r; dist[r.id] = -1; });
    if (!byId[startId]) return dist;
    dist[startId] = 0;
    while (queue.length) {
      var cur = queue.shift();
      var nb = byId[cur].neighbors;
      for (i = 0; i < nb.length; i++) {
        if (dist[nb[i]] === -1) { dist[nb[i]] = dist[cur] + 1; queue.push(nb[i]); }
      }
    }
    return dist;
  }

  function makeGrid(w, h) {
    var grid = [], y;
    for (y = 0; y < h; y++) grid.push(new Array(w).fill(TILE.WALL));
    return grid;
  }

  function carveRect(grid, x, y, w, h, tile) {
    for (var yy = y; yy < y + h; yy++) {
      if (yy < 0 || yy >= grid.length) continue;
      for (var xx = x; xx < x + w; xx++) {
        if (xx < 0 || xx >= grid[yy].length) continue;
        grid[yy][xx] = tile;
      }
    }
  }

  /* L 形走廊：先横后竖或先竖后横随机，只覆盖墙体，不冲掉房间地板。 */
  function carveCorridor(rng, grid, ax, ay, bx, by) {
    var x = ax, y = ay, guard = grid.length * grid[0].length + 10;
    var horizontalFirst = rng.chance(0.5);
    function step() {
      if (grid[y] && grid[y][x] === TILE.WALL) grid[y][x] = TILE.CORRIDOR;
    }
    step();
    while ((x !== bx || y !== by) && guard-- > 0) {
      var moveX = horizontalFirst ? (x !== bx) : (y === by);
      if (moveX) x += bx > x ? 1 : -1;
      else y += by > y ? 1 : -1;
      step();
    }
    return { x: x, y: y };
  }

  /* 走廊与房间交界处标门：地板格四邻含走廊且自身靠墙侧的格子。 */
  function markDoors(grid, rooms) {
    var doors = [], dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    rooms.forEach(function (room) {
      for (var y = room.y; y < room.y + room.h; y++) {
        for (var x = room.x; x < room.x + room.w; x++) {
          if (grid[y][x] !== TILE.FLOOR) continue;
          var touchesCorridor = dirs.some(function (d) {
            var nx = x + d[0], ny = y + d[1];
            return grid[ny] && grid[ny][nx] === TILE.CORRIDOR;
          });
          var onEdge = x === room.x || y === room.y ||
            x === room.x + room.w - 1 || y === room.y + room.h - 1;
          if (touchesCorridor && onEdge) {
            grid[y][x] = TILE.DOOR;
            doors.push({ x: x, y: y, roomId: room.id });
          }
        }
      }
    });
    return doors;
  }

  function isWalkable(grid, x, y) {
    return !!(grid[y] && grid[y][x] !== undefined &&
      grid[y][x] !== TILE.WALL && grid[y][x] !== TILE.VOID);
  }

  /* 网格 BFS：校验连通性，也给 AI/自动寻路提供距离场。 */
  function gridDistances(grid, sx, sy) {
    var h = grid.length, w = grid[0].length;
    var dist = [], y;
    for (y = 0; y < h; y++) dist.push(new Array(w).fill(-1));
    if (!isWalkable(grid, sx, sy)) return dist;
    var queue = [[sx, sy]], head = 0;
    dist[sy][sx] = 0;
    var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    while (head < queue.length) {
      var cur = queue[head++];
      for (var i = 0; i < 4; i++) {
        var nx = cur[0] + dirs[i][0], ny = cur[1] + dirs[i][1];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        if (dist[ny][nx] !== -1 || !isWalkable(grid, nx, ny)) continue;
        dist[ny][nx] = dist[cur[1]][cur[0]] + 1;
        queue.push([nx, ny]);
      }
    }
    return dist;
  }

  /* A* 寻路（曼哈顿启发），返回含起终点的坐标数组，不可达返回 null。 */
  function findPath(grid, sx, sy, tx, ty) {
    if (!isWalkable(grid, sx, sy) || !isWalkable(grid, tx, ty)) return null;
    var key = function (x, y) { return x + ',' + y; };
    var open = [{ x: sx, y: sy, g: 0, f: Math.abs(tx - sx) + Math.abs(ty - sy) }];
    var came = {}, gScore = {};
    gScore[key(sx, sy)] = 0;
    var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    var guard = grid.length * grid[0].length * 4;
    while (open.length && guard-- > 0) {
      var bi = 0, i;
      for (i = 1; i < open.length; i++) if (open[i].f < open[bi].f) bi = i;
      var cur = open.splice(bi, 1)[0];
      if (cur.x === tx && cur.y === ty) {
        var path = [{ x: cur.x, y: cur.y }], k = key(cur.x, cur.y);
        while (came[k]) { path.unshift(came[k]); k = key(came[k].x, came[k].y); }
        return path;
      }
      for (i = 0; i < 4; i++) {
        var nx = cur.x + dirs[i][0], ny = cur.y + dirs[i][1];
        if (!isWalkable(grid, nx, ny)) continue;
        var ng = cur.g + 1, nk = key(nx, ny);
        if (gScore[nk] !== undefined && gScore[nk] <= ng) continue;
        gScore[nk] = ng;
        came[nk] = { x: cur.x, y: cur.y };
        open.push({ x: nx, y: ny, g: ng, f: ng + Math.abs(tx - nx) + Math.abs(ty - ny) });
      }
    }
    return null;
  }

  /* ---------- 掉落与装备生成 ---------- */

  function rollRarity(rng, qualityBonus) {
    var bonus = clamp(qualityBonus || 0, 0, 0.6);
    var entries = RARITIES.map(function (r, i) {
      var shift = i === 0 ? (1 - bonus * 1.6) : (1 + bonus * i * 1.4);
      return { id: r.id, weight: Math.max(0.1, r.weight * shift), rarity: r };
    });
    return rng.weighted(entries).rarity;
  }

  function generateGear(rng, slot, floor, qualityBonus) {
    var slots = Object.keys(GEAR_SLOTS);
    var slotId = (!slot || slot === 'any') ? rng.pick(slots) : slot;
    if (!GEAR_SLOTS[slotId]) slotId = 'weapon';
    var def = GEAR_SLOTS[slotId];
    var rarity = rollRarity(rng, qualityBonus);
    var tier = RARITIES.indexOf(rarity);
    var mainValue = Math.round(def.base * rarity.statMul * (1 + (floor - 1) * 0.18) *
      rng.range(0.85, 1.2));
    var stats = {};
    stats[def.stat] = Math.max(1, mainValue);
    var affixPool = rng.shuffle(GEAR_AFFIXES);
    var affixCount = tier === 0 ? (rng.chance(0.3) ? 1 : 0) : Math.min(tier, 3);
    var affixes = [];
    for (var i = 0; i < affixCount; i++) {
      var a = affixPool[i];
      var val = Math.max(1, Math.round(a.perTier * (tier + 1) * rng.range(0.8, 1.3)));
      stats[a.stat] = (stats[a.stat] || 0) + val;
      affixes.push({ id: a.id, label: a.label, stat: a.stat, value: val });
    }
    var name = rng.pick(def.names);
    if (affixes.length) name = name + '·' + affixes[0].label;
    return {
      kind: 'gear', slot: slotId, slotLabel: def.label, name: name,
      rarity: rarity.id, rarityLabel: rarity.label, itemLevel: floor + tier * 2,
      stats: stats, affixes: affixes,
      price: Math.round((20 + mainValue * 4) * rarity.priceMul)
    };
  }

  /*
   * 按掉落表掷骰：luck 提升每条概率（封顶 +50% 相对），goldMul/qualityBonus
   * 来自层数难度；返回物品数组，金币合并为一条方便结算展示。
   */
  function rollLoot(rng, tableId, opts) {
    opts = opts || {};
    var floor = Math.max(1, intOr(opts.floor, 1));
    var diff = opts.difficulty || floorDifficulty(floor, opts);
    var table = LOOT_TABLES[tableId] || LOOT_TABLES.beast;
    var luck = clamp(isNum(opts.luck) ? opts.luck : 0, 0, 100);
    var items = [], gold = 0;
    table.forEach(function (entry) {
      var p = clamp(entry.chance * (1 + luck * 0.005), 0, 1);
      if (!rng.chance(p)) return;
      if (entry.kind === 'gold') {
        gold += Math.round(rng.int(entry.amount[0], entry.amount[1]) * diff.goldMul);
      } else if (entry.kind === 'gear') {
        items.push(generateGear(rng, entry.slot, floor,
          diff.qualityBonus + (opts.qualityBonus || 0)));
      } else {
        items.push({
          kind: entry.kind, item: entry.item, label: entry.label,
          amount: rng.int(entry.amount[0], entry.amount[1]),
          price: entry.kind === 'material' ? 12 : 25
        });
      }
    });
    if (gold > 0) items.unshift({ kind: 'gold', label: '金币', amount: gold, price: gold });
    return items;
  }

  function lootValue(items) {
    return (items || []).reduce(function (sum, it) {
      if (it.kind === 'gold') return sum + (it.amount || 0);
      return sum + (it.price || 0) * (it.amount || 1);
    }, 0);
  }

  /* ---------- 精英词缀与怪物生成 ---------- */

  /* 从可用词缀里抽 count 个，冲突组只取其一，深层更偏向高权重词缀。 */
  function rollAffixes(rng, floor, count) {
    var pool = entriesAtFloor(ELITE_AFFIXES, floor).slice();
    var chosen = [], usedConflict = {};
    var want = clamp(intOr(count, 1), 0, 4);
    var guard = 40;
    while (chosen.length < want && pool.length && guard-- > 0) {
      var pick = rng.weighted(pool);
      pool = pool.filter(function (a) { return a.id !== pick.id; });
      if (pick.conflict && usedConflict[pick.conflict]) continue;
      if (pick.conflict) usedConflict[pick.conflict] = true;
      chosen.push(pick.id);
    }
    return chosen;
  }

  /* 把词缀乘区叠到怪物数值上，并汇总机制标记；纯函数，不改原对象。 */
  function applyAffixes(monster, affixIds) {
    var out = clonePlain(monster);
    out.affixes = (affixIds || []).slice();
    out.grants = (out.grants || []).slice();
    (affixIds || []).forEach(function (id) {
      var a = ELITE_AFFIXES[id];
      if (!a) return;
      out.stats.hp = Math.round(out.stats.hp * a.mods.hp);
      out.stats.damage = Math.round(out.stats.damage * a.mods.damage * 10) / 10;
      out.stats.speed = round2(out.stats.speed * a.mods.speed);
      out.stats.armor = Math.round(out.stats.armor * a.mods.armor * 10) / 10;
      a.grants.forEach(function (g) {
        if (out.grants.indexOf(g) === -1) out.grants.push(g);
      });
    });
    if (out.affixes.length) {
      out.label = out.affixes.map(function (id) {
        return ELITE_AFFIXES[id] ? ELITE_AFFIXES[id].label : id;
      }).join('·') + '的' + out.label;
      out.stats.xp = Math.round(out.stats.xp * (1 + out.affixes.length * 0.8));
      out.elite = true;
    }
    out.stats.maxHp = out.stats.hp;
    return out;
  }

  function scaleMonster(archetype, floor, diff, rng) {
    var jitter = function (v, spread) {
      return Math.max(1, Math.round(v * rng.range(1 - spread, 1 + spread)));
    };
    return {
      archetype: archetype.id, label: archetype.label, elite: false, boss: false,
      affixes: [], grants: [], lootTable: archetype.lootTable || 'beast',
      stats: {
        hp: jitter(archetype.base.hp * diff.hpMul, 0.12),
        maxHp: 0,
        damage: Math.round(archetype.base.damage * diff.damageMul * 10) / 10,
        speed: archetype.base.speed,
        armor: archetype.base.armor + diff.armorBonus,
        xp: Math.round(archetype.base.xp * diff.xpMul)
      },
      floor: floor
    };
  }

  function spawnMonster(rng, floor, diff, theme, opts) {
    opts = opts || {};
    var pool = entriesAtFloor(MONSTER_ARCHETYPES, floor);
    var archetype = opts.archetype && MONSTER_ARCHETYPES[opts.archetype]
      ? MONSTER_ARCHETYPES[opts.archetype]
      : rng.weighted(pool, theme ? theme.monsterBias : null);
    var monster = scaleMonster(archetype, floor, diff, rng);
    monster.budget = archetype.budget;
    var wantElite = opts.elite !== undefined ? !!opts.elite : rng.chance(diff.eliteChance);
    if (wantElite) {
      monster = applyAffixes(monster, rollAffixes(rng, floor, diff.affixCount));
    } else {
      monster.stats.maxHp = monster.stats.hp;
    }
    return monster;
  }

  function spawnBoss(rng, floor, diff) {
    var archetype = BOSS_ARCHETYPES[Math.floor((floor / diff.bossEvery - 1)) %
      BOSS_ARCHETYPES.length] || BOSS_ARCHETYPES[0];
    var boss = scaleMonster(
      { id: archetype.id, label: archetype.label, base: archetype.base, lootTable: 'boss' },
      floor, diff, rng);
    boss.boss = true;
    boss.elite = true;
    boss.budget = 99;
    boss = applyAffixes(boss, rollAffixes(rng, floor, Math.min(3, diff.affixCount + 1)));
    boss.label = archetype.label; // Boss 保留本名，词缀单独展示
    return boss;
  }

  /* ---------- 陷阱与宝箱的运行时判定 ---------- */

  function makeTrap(rng, floor, diff, theme, x, y, roomId, id) {
    var pool = entriesAtFloor(TRAP_TYPES, floor);
    var def = rng.weighted(pool, theme ? theme.trapBias : null);
    return {
      id: id, type: def.id, label: def.label, x: x, y: y, roomId: roomId,
      damage: Math.round(def.damage * diff.trapDamageMul),
      damageType: def.damageType, trigger: def.trigger,
      detectDc: def.detectDc, disarmDc: def.disarmDc,
      cooldownTurns: def.cooldownTurns, cooldownLeft: 0,
      status: def.status ? clonePlain(def.status) : null,
      armed: true, detected: false, triggeredCount: 0
    };
  }

  /*
   * 陷阱触发结算：perception 够高可先发现并绕开，armor 减免物理伤害，
   * resist 表按伤害类型减免百分比。返回结果并更新陷阱冷却（原地）。
   */
  function resolveTrap(trap, player, rng) {
    player = player || {};
    if (!trap || !trap.armed) return { triggered: false, reason: 'disarmed', damage: 0 };
    if (trap.cooldownLeft > 0) return { triggered: false, reason: 'cooldown', damage: 0 };
    var perception = isNum(player.perception) ? player.perception : 0;
    if (!trap.detected && perception + rng.int(1, 20) >= trap.detectDc + 8) {
      trap.detected = true;
      return { triggered: false, reason: 'detected', damage: 0, trapId: trap.id };
    }
    var damage = trap.damage;
    if (trap.damageType === 'physical') {
      damage = Math.max(1, damage - Math.floor((player.armor || 0) / 2));
    }
    var resist = player.resist && isNum(player.resist[trap.damageType])
      ? clamp(player.resist[trap.damageType], 0, 0.85) : 0;
    damage = Math.max(0, Math.round(damage * (1 - resist)));
    trap.triggeredCount++;
    trap.cooldownLeft = trap.cooldownTurns;
    if (trap.cooldownTurns >= 99) trap.armed = false;
    return {
      triggered: true, trapId: trap.id, label: trap.label, damage: damage,
      damageType: trap.damageType, status: trap.status ? clonePlain(trap.status) : null
    };
  }

  function attemptDisarm(trap, player, rng) {
    player = player || {};
    if (!trap || !trap.armed) return { success: false, reason: 'already-disarmed' };
    var skill = isNum(player.disarm) ? player.disarm : 0;
    var roll = rng.int(1, 20) + skill;
    if (roll >= trap.disarmDc) {
      trap.armed = false;
      return { success: true, roll: roll, dc: trap.disarmDc, xp: 5 + trap.disarmDc };
    }
    if (roll <= trap.disarmDc - 8) { // 大失败直接触发
      var hit = resolveTrap(trap, player, rng);
      return { success: false, roll: roll, dc: trap.disarmDc, sprung: hit };
    }
    return { success: false, roll: roll, dc: trap.disarmDc };
  }

  function makeChest(rng, floor, diff, x, y, roomId, id, forceTier) {
    var pool = entriesAtFloor(CHEST_TIERS, floor);
    var tier = forceTier && CHEST_TIERS[forceTier]
      ? CHEST_TIERS[forceTier] : rng.weighted(pool);
    return {
      id: id, tier: tier.id, label: tier.label, x: x, y: y, roomId: roomId,
      lockDc: tier.lockDc, locked: tier.lockDc > 0, opened: false,
      trapped: rng.chance(tier.trapChance),
      gold: Math.round(rng.int(tier.gold[0], tier.gold[1]) * diff.goldMul),
      lootRolls: tier.lootRolls, qualityBonus: tier.qualityBonus, loot: null
    };
  }

  /* 开箱：先过锁（lockpick 判定），陷阱箱额外掷一次伤害，最后生成掉落。 */
  function openChest(chest, player, rng, floor, diff) {
    player = player || {};
    if (!chest || chest.opened) return { opened: false, reason: 'already-open', loot: [] };
    if (chest.locked) {
      var roll = rng.int(1, 20) + (isNum(player.lockpick) ? player.lockpick : 0);
      if (roll < chest.lockDc) {
        return { opened: false, reason: 'locked', roll: roll, dc: chest.lockDc, loot: [] };
      }
      chest.locked = false;
    }
    chest.opened = true;
    var trapHit = null;
    if (chest.trapped) {
      var fakeTrap = {
        id: chest.id + '-trap', label: '宝箱毒针', armed: true, cooldownLeft: 0,
        cooldownTurns: 99, damage: Math.round(10 * diff.trapDamageMul),
        damageType: 'poison', detectDc: 99, status: { id: 'poison', turns: 2, perTurn: 2 }
      };
      trapHit = resolveTrap(fakeTrap, player, rng);
    }
    var loot = [{ kind: 'gold', label: '金币', amount: chest.gold, price: chest.gold }];
    for (var i = 0; i < chest.lootRolls; i++) {
      loot = loot.concat(rollLoot(rng, 'chest', {
        floor: floor, difficulty: diff, luck: player.luck,
        qualityBonus: chest.qualityBonus
      }).filter(function (it) { return it.kind !== 'gold'; }));
    }
    chest.loot = loot;
    return { opened: true, loot: loot, value: lootValue(loot), trapHit: trapHit };
  }

  /* ---------- 地牢生成主入口 ---------- */
  function freeCells(rng, room, taken) {
    var cells = [], x, y;
    for (y = room.y + 1; y < room.y + room.h - 1; y++)
      for (x = room.x + 1; x < room.x + room.w - 1; x++)
        if (!taken[x + ',' + y]) cells.push({ x: x, y: y });
    return rng.shuffle(cells);
  }
  function generateDungeon(opts) {
    opts = opts || {};
    var seed = opts.seed === undefined ? 'ember' : opts.seed;
    var floor = clamp(intOr(opts.floor, 1), 1, 999);
    var width = clamp(intOr(opts.width, 56), 24, 120);
    var height = clamp(intOr(opts.height, 40), 18, 90);
    var diff = floorDifficulty(floor, opts), theme = themeForFloor(floor);
    var rng = createRng(String(seed) + ':floor:' + floor);
    var placeRng = rng.fork('placement'), lootRng = rng.fork('loot');
    var cfg = { minLeaf: 9, minRoom: 4, maxDepth: width > 70 ? 5 : 4, stopChance: 0.12 };
    var leaves = collectLeaves(splitBsp(rng, 1, 1, width - 2, height - 2, 0, cfg), []);
    var rooms = leaves.map(function (leaf, i) { return roomInLeaf(rng, leaf, i, cfg); });
    var grid = makeGrid(width, height);
    rooms.forEach(function (r) { carveRect(grid, r.x, r.y, r.w, r.h, TILE.FLOOR); });
    var edges = buildRoomGraph(rng, rooms, isNum(opts.loopChance) ? opts.loopChance : 0.18);
    var byId = {}; rooms.forEach(function (r) { byId[r.id] = r; });
    edges.forEach(function (e) {
      carveCorridor(rng, grid, byId[e.a].cx, byId[e.a].cy, byId[e.b].cx, byId[e.b].cy);
    });
    var doors = markDoors(grid, rooms);
    var entrance = rooms.slice().sort(function (a, b) {
      return (a.cx + a.cy) - (b.cx + b.cy);
    })[0];
    var dist = roomDistances(rooms, entrance.id);
    var byDist = rooms.slice().sort(function (a, b) { return dist[b.id] - dist[a.id]; });
    var farthest = byDist[0], second = byDist[1] || farthest;
    entrance.type = 'entrance';
    farthest.type = diff.isBossFloor ? 'boss' : 'stairs';
    if (second !== entrance && second !== farthest) second.type = 'treasure';
    rooms.forEach(function (r) {
      if (r === entrance || r === farthest || r === second) return;
      var roll = placeRng.next();
      r.type = roll < 0.1 ? 'elite' : roll < 0.18 ? 'trap' : roll < 0.26 ? 'shrine'
        : roll < 0.32 ? 'rest' : roll < 0.38 ? 'vault' : 'combat';
    });
    rooms.forEach(function (r) { r.label = ROOM_LABELS[r.type]; r.distance = dist[r.id]; });
    var traps = [], chests = [], monsters = [], taken = {};
    taken[entrance.cx + ',' + entrance.cy] = true;
    rooms.forEach(function (room) {
      var cells = freeCells(placeRng, room, taken), ci = 0;
      function nextCell() { var c = cells[ci++]; if (c) taken[c.x + ',' + c.y] = true; return c; }
      if (room.type !== 'entrance' && room.type !== 'rest' && room.type !== 'shrine') {
        var trapCount = room.type === 'trap' ? placeRng.int(3, 5)
          : Math.round(diff.trapDensity * (placeRng.chance(0.6) ? 1 : 0) * placeRng.range(0.5, 2));
        for (var t = 0; t < trapCount; t++) {
          var tc = nextCell(); if (!tc) break;
          traps.push(makeTrap(placeRng, floor, diff, theme, tc.x, tc.y, room.id, traps.length));
        }
      }
      var chestCount = room.type === 'treasure' ? placeRng.int(2, 3)
        : room.type === 'vault' ? 2 : room.type === 'boss' ? 1
        : placeRng.chance(0.22) ? 1 : 0;
      for (var c = 0; c < chestCount; c++) {
        var cc = nextCell(); if (!cc) break;
        chests.push(makeChest(lootRng, floor, diff, cc.x, cc.y, room.id, chests.length,
          room.type === 'boss' ? 'gilded' : null));
      }
      if (room.type === 'boss') {
        var boss = spawnBoss(placeRng, floor, diff);
        boss.id = monsters.length; boss.x = room.cx; boss.y = room.cy; boss.roomId = room.id;
        monsters.push(boss);
      } else if (room.type !== 'entrance' && room.type !== 'rest' && room.type !== 'shrine') {
        var budget = diff.roomBudget + (room.type === 'elite' ? 6 : 0), spent = 0, guard = 24;
        while (spent < budget && guard-- > 0) {
          var m = spawnMonster(placeRng, floor, diff, theme,
            { elite: room.type === 'elite' && spent === 0 ? true : undefined });
          if (spent + m.budget > budget + 2 && spent > 0) break;
          var mc = nextCell(); if (!mc) break;
          m.id = monsters.length; m.x = mc.x; m.y = mc.y; m.roomId = room.id; m.alive = true;
          monsters.push(m); spent += m.budget;
        }
      }
    });
    monsters.forEach(function (m) { if (m.alive === undefined) m.alive = true; });
    grid[farthest.cy][farthest.cx] = TILE.STAIRS;
    var dungeon = {
      version: VERSION, seed: seed, floor: floor, width: width, height: height,
      theme: clonePlain(theme), difficulty: diff, grid: grid, rooms: rooms, edges: edges,
      doors: doors, traps: traps, chests: chests, monsters: monsters,
      entranceRoomId: entrance.id, exitRoomId: farthest.id,
      entrance: { x: entrance.cx, y: entrance.cy }, stairs: { x: farthest.cx, y: farthest.cy }
    };
    dungeon.validation = validateDungeon(dungeon);
    return dungeon;
  }
  function validateDungeon(d) {
    var issues = [], dist = gridDistances(d.grid, d.entrance.x, d.entrance.y);
    var unreachable = d.rooms.filter(function (r) { return dist[r.cy][r.cx] < 0; });
    if (unreachable.length) issues.push('unreachable-rooms:' + unreachable.length);
    if (dist[d.stairs.y][d.stairs.x] < 0) issues.push('stairs-unreachable');
    if (!d.rooms.length) issues.push('no-rooms');
    var walkable = 0, reached = 0;
    d.grid.forEach(function (row, y) { row.forEach(function (t, x) {
      if (t !== TILE.WALL && t !== TILE.VOID) { walkable++; if (dist[y][x] >= 0) reached++; }
    }); });
    return { ok: issues.length === 0, issues: issues, walkable: walkable,
      reached: reached, coverage: walkable ? round2(reached / walkable) : 0 };
  }
  function renderAscii(d) {
    var marks = {};
    d.traps.forEach(function (t) { marks[t.x + ',' + t.y] = '^'; });
    d.chests.forEach(function (c) { marks[c.x + ',' + c.y] = '$'; });
    d.monsters.forEach(function (m) { marks[m.x + ',' + m.y] = m.boss ? 'B' : (m.elite ? 'E' : 'm'); });
    marks[d.entrance.x + ',' + d.entrance.y] = '@';
    return d.grid.map(function (row, y) {
      return row.map(function (t, x) { return marks[x + ',' + y] || TILE_CHARS[t]; }).join('');
    }).join('\n');
  }
  /* ---------- 探险会话与结算 ---------- */
  function createExpedition(opts) {
    opts = opts || {};
    var dungeon = generateDungeon(opts);
    return { seed: dungeon.seed, startFloor: dungeon.floor, floor: dungeon.floor,
      dungeon: dungeon, player: clonePlain(opts.player || {}), loot: [], gold: 0, xp: 0,
      kills: 0, eliteKills: 0, bossKills: 0, chestsOpened: 0, trapsTriggered: 0,
      trapsDisarmed: 0, roomsVisited: 0, floorsCleared: 0, deepestFloor: dungeon.floor,
      startedAtFloor: dungeon.floor, finished: false, outcome: null,
      rng: createRng(String(dungeon.seed) + ':run:' + dungeon.floor) };
  }
  function enterRoom(run, roomId) {
    var room = run.dungeon.rooms[roomId];
    if (!room) return null;
    if (!room.visited) { room.visited = true; run.roomsVisited++; }
    return { room: room, monsters: run.dungeon.monsters.filter(function (m) {
        return m.roomId === roomId && m.alive; }),
      traps: run.dungeon.traps.filter(function (t) { return t.roomId === roomId && t.armed; }),
      chests: run.dungeon.chests.filter(function (c) { return c.roomId === roomId && !c.opened; }) };
  }
  function collectLoot(run, items) {
    (items || []).forEach(function (it) {
      if (it.kind === 'gold') run.gold += it.amount || 0; else run.loot.push(it);
    });
    return items;
  }
  function defeatMonster(run, monsterId) {
    var m = run.dungeon.monsters[monsterId];
    if (!m || !m.alive) return null;
    m.alive = false; run.kills++; run.xp += m.stats.xp;
    if (m.elite && !m.boss) run.eliteKills++;
    if (m.boss) run.bossKills++;
    var table = m.boss ? 'boss' : m.elite ? 'elite' : m.lootTable;
    var loot = collectLoot(run, rollLoot(run.rng, table,
      { floor: run.floor, difficulty: run.dungeon.difficulty, luck: run.player.luck }));
    var roomAlive = run.dungeon.monsters.some(function (o) {
      return o.roomId === m.roomId && o.alive; });
    if (!roomAlive) run.dungeon.rooms[m.roomId].cleared = true;
    return { monster: m, xp: m.stats.xp, loot: loot, roomCleared: !roomAlive };
  }
  function openChestInRun(run, chestId) {
    var chest = run.dungeon.chests[chestId];
    if (!chest) return { opened: false, reason: 'not-found', loot: [] };
    var result = openChest(chest, run.player, run.rng, run.floor, run.dungeon.difficulty);
    if (result.opened) { run.chestsOpened++; collectLoot(run, result.loot); }
    if (result.trapHit && result.trapHit.triggered) run.trapsTriggered++;
    return result;
  }
  function triggerTrapInRun(run, trapId) {
    var trap = run.dungeon.traps[trapId];
    if (!trap) return { triggered: false, reason: 'not-found', damage: 0 };
    var result = resolveTrap(trap, run.player, run.rng);
    if (result.triggered) run.trapsTriggered++;
    return result;
  }
  function descend(run) {
    run.floorsCleared++; run.floor++;
    run.deepestFloor = Math.max(run.deepestFloor, run.floor);
    run.dungeon = generateDungeon({ seed: run.seed, floor: run.floor,
      partySize: run.player.partySize });
    return run.dungeon;
  }
  /*
   * 结算：撤退带出全部、通关额外奖金、死亡只保留三成金币且丢失半数物品；
   * 分数综合深度/击杀/精英/Boss/开箱/战利品价值，评级 S>=2500 逐档下探。
   */
  function settleExpedition(run, opts) {
    opts = opts || {};
    var outcome = opts.outcome || (run.bossKills > 0 ? 'victory' : 'retreat');
    var keepGoldRatio = outcome === 'death' ? 0.3 : 1;
    var keptGold = Math.floor(run.gold * keepGoldRatio);
    var keptLoot = outcome === 'death'
      ? run.loot.filter(function (_, i) { return i % 2 === 0; }) : run.loot.slice();
    var bonusGold = outcome === 'victory' ? 100 + run.deepestFloor * 25 : 0;
    var lootVal = lootValue(keptLoot);
    var score = Math.round(run.deepestFloor * 120 + run.floorsCleared * 200 +
      run.kills * 15 + run.eliteKills * 80 + run.bossKills * 400 +
      run.chestsOpened * 30 + run.roomsVisited * 5 + lootVal * 0.5 +
      keptGold * 0.2 - run.trapsTriggered * 10);
    var rank = score >= 2500 ? 'S' : score >= 1600 ? 'A' : score >= 1000 ? 'B'
      : score >= 550 ? 'C' : 'D';
    run.finished = true; run.outcome = outcome;
    return { outcome: outcome, rank: rank, score: Math.max(0, score),
      deepestFloor: run.deepestFloor, floorsCleared: run.floorsCleared,
      kills: run.kills, eliteKills: run.eliteKills, bossKills: run.bossKills,
      chestsOpened: run.chestsOpened, trapsTriggered: run.trapsTriggered,
      roomsVisited: run.roomsVisited, xp: run.xp,
      goldEarned: run.gold, goldKept: keptGold + bonusGold, bonusGold: bonusGold,
      goldLost: run.gold - keptGold, lootKept: keptLoot, lootValue: lootVal,
      itemsLost: run.loot.length - keptLoot.length };
  }
  var EmberDungeons = {
    version: VERSION, TILE: TILE, ROOM_TYPES: ROOM_TYPES, ROOM_LABELS: ROOM_LABELS,
    THEMES: THEMES, TRAP_TYPES: TRAP_TYPES, CHEST_TIERS: CHEST_TIERS,
    RARITIES: RARITIES, ELITE_AFFIXES: ELITE_AFFIXES,
    MONSTER_ARCHETYPES: MONSTER_ARCHETYPES, LOOT_TABLES: LOOT_TABLES,
    hashSeed: hashSeed, createRng: createRng, themeForFloor: themeForFloor,
    floorDifficulty: floorDifficulty, generateDungeon: generateDungeon,
    generateFloor: generateDungeon, validateDungeon: validateDungeon,
    renderAscii: renderAscii, findPath: findPath, gridDistances: gridDistances,
    roomDistances: roomDistances, rollRarity: rollRarity, generateGear: generateGear,
    rollLoot: rollLoot, lootValue: lootValue, rollAffixes: rollAffixes,
    applyAffixes: applyAffixes, spawnMonster: spawnMonster, spawnBoss: spawnBoss,
    resolveTrap: resolveTrap, attemptDisarm: attemptDisarm, openChest: openChest,
    createExpedition: createExpedition, enterRoom: enterRoom,
    defeatMonster: defeatMonster, openChestInRun: openChestInRun,
    triggerTrapInRun: triggerTrapInRun, descend: descend,
    settleExpedition: settleExpedition
  };
  root.EmberDungeons = EmberDungeons;
  if (typeof module !== 'undefined' && module.exports) module.exports = EmberDungeons;
})(typeof window !== 'undefined' ? window : globalThis);
