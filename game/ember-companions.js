/*
 * EmberCompanions —— 伙伴 / 宠物系统（纯 JS，无外链、无渲染依赖，可单测）
 * 招募、亲密度、技能树、战斗 AI 指令、喂食养成、进化。
 *   var pets = window.EmberCompanions.create({ seed: 20261224,
 *     onEvent: function (type, data) { toast(type + ' ' + data.name); } });
 *   var wild = pets.generateWild('forest', 8);
 *   var r = pets.recruit(wild, { method: 'feed', foodId: 'berry' });
 *   if (r.ok) { pets.feed(r.companion.uid, 'berry');
 *     pets.setCommand(r.companion.uid, 'guard'); }
 *   var act = pets.decideAction(uid, { player: {x:0,z:0,hp:80,maxHp:100},
 *     enemies: [{id:'e1',x:3,z:1,hp:30,maxHp:50,element:'ice'}], allies: [] });
 *   pets.update(0.016, { player: { x: 0, z: 0 } });  // 跟随/饥饿/冷却
 *   var save = pets.serialize();  // 含 RNG 状态，读档续同一随机序列
 * 所有随机走可播种 mulberry32：同 seed + 同操作 => 同结果。
 */
(function (root) {
  'use strict';
  /* ---------- 基础工具 ---------- */
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function round2(v) { return Math.round(v * 100) / 100; }
  function dist(ax, az, bx, bz) { var dx = ax - bx, dz = az - bz; return Math.sqrt(dx * dx + dz * dz); }
  function hashString(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function deepCopy(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
  function findById(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }
  /* mulberry32：确定性 RNG，状态可序列化。 */
  function createRng(seed) {
    var state = (isNum(seed) ? seed : hashString(String(seed == null ? 'ember-companions' : seed))) >>> 0;
    if (state === 0) state = 0x9e3779b9;
    var rng = {
      next: function () {
        state = (state + 0x6d2b79f5) >>> 0;
        var t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      },
      range: function (lo, hi) { return lo + rng.next() * (hi - lo); },
      int: function (lo, hi) { return lo + Math.floor(rng.next() * (hi - lo + 1)); },
      chance: function (p) { return rng.next() < p; },
      pick: function (arr) { return arr[Math.floor(rng.next() * arr.length)]; },
      getState: function () { return state >>> 0; },
      setState: function (s) { if (isNum(s) && s !== 0) state = s >>> 0; }
    };
    return rng;
  }
  /* ---------- 物种表 ----------
   * role 决定战斗 AI 倾向；temper 影响招募难度；catchRate 为满血无诱饵基础招募率，
   * 进化形态 catchRate=0 不可在野外招募；evo 条件为等级+亲密度(+可选道具)。 */
  var SPECIES = [
    { id: 'ember-fox', name: '燃尾狐', role: 'dps', element: 'fire', rarity: 2, stage: 1, temper: 'bold', habitat: ['ember', 'forest'], diet: ['meat', 'berry'], fav: 'spiced-meat', catchRate: 0.42, scale: 0.8,
      base: { hp: 62, atk: 18, def: 9, spd: 16 }, growth: { hp: 7, atk: 2.6, def: 1.1, spd: 1.4 }, colors: [0xd95f2e, 0xf6e3c8, 0xffb03a], innate: ['ember-bite'], evo: { to: 'flare-fox', level: 16, intimacy: 40, item: null } },
    { id: 'tide-otter', name: '潮汐獭', role: 'healer', element: 'water', rarity: 2, stage: 1, temper: 'gentle', habitat: ['shore', 'river'], diet: ['fish', 'berry'], fav: 'fresh-fish', catchRate: 0.46, scale: 0.75,
      base: { hp: 70, atk: 12, def: 11, spd: 13 }, growth: { hp: 8, atk: 1.7, def: 1.4, spd: 1.1 }, colors: [0x4a7d8c, 0xe8f0e9, 0x7fd4c1], innate: ['tide-mend'], evo: { to: 'river-sage', level: 18, intimacy: 55, item: null } },
    { id: 'stone-tortoise', name: '岩甲龟', role: 'tank', element: 'earth', rarity: 2, stage: 1, temper: 'calm', habitat: ['mountain', 'shore'], diet: ['plant', 'mineral'], fav: 'crystal-fruit', catchRate: 0.5, scale: 1.1,
      base: { hp: 110, atk: 13, def: 20, spd: 6 }, growth: { hp: 13, atk: 1.6, def: 2.6, spd: 0.5 }, colors: [0x6b7a5e, 0xcbbf9a, 0x8a6f4d], innate: ['stone-guard'], evo: { to: 'bastion-tortoise', level: 20, intimacy: 45, item: 'heart-stone' } },
    { id: 'gale-hawk', name: '疾风隼', role: 'scout', element: 'wind', rarity: 3, stage: 1, temper: 'proud', habitat: ['mountain', 'plain'], diet: ['meat'], fav: 'dried-meat', catchRate: 0.3, scale: 0.7,
      base: { hp: 55, atk: 17, def: 8, spd: 22 }, growth: { hp: 6, atk: 2.4, def: 1, spd: 1.9 }, colors: [0x7a8ba0, 0xf2f0e6, 0xe8c84a], innate: ['gale-dive'], evo: { to: 'storm-hawk', level: 22, intimacy: 60, item: null } },
    { id: 'moss-deer', name: '苔原鹿', role: 'support', element: 'nature', rarity: 2, stage: 1, temper: 'gentle', habitat: ['forest', 'plain'], diet: ['plant', 'berry'], fav: 'moon-herb', catchRate: 0.48, scale: 1.15,
      base: { hp: 78, atk: 11, def: 12, spd: 14 }, growth: { hp: 9, atk: 1.5, def: 1.5, spd: 1.2 }, colors: [0x8a6f52, 0xe9dfc9, 0x6fae5e], innate: ['moss-blessing'], evo: null },
    { id: 'spark-cat', name: '电光猫', role: 'dps', element: 'lightning', rarity: 3, stage: 1, temper: 'playful', habitat: ['plain', 'ruin'], diet: ['meat', 'dairy'], fav: 'warm-milk', catchRate: 0.32, scale: 0.65,
      base: { hp: 58, atk: 19, def: 8, spd: 20 }, growth: { hp: 6.5, atk: 2.8, def: 1, spd: 1.7 }, colors: [0x3c3f58, 0xd9dbe8, 0xffd94a], innate: ['spark-claw'], evo: { to: 'volt-panther', level: 18, intimacy: 50, item: null } },
    { id: 'frost-wolf', name: '霜原狼', role: 'dps', element: 'ice', rarity: 3, stage: 1, temper: 'bold', habitat: ['snow', 'mountain'], diet: ['meat'], fav: 'spiced-meat', catchRate: 0.28, scale: 1,
      base: { hp: 80, atk: 18, def: 12, spd: 15 }, growth: { hp: 9.5, atk: 2.5, def: 1.6, spd: 1.3 }, colors: [0xb9c8d4, 0xf4f8fa, 0x6fb7d9], innate: ['frost-fang'], evo: { to: 'glacier-wolf', level: 24, intimacy: 65, item: 'heart-stone' } },
    { id: 'burrow-mole', name: '掘地鼹', role: 'gatherer', element: 'earth', rarity: 1, stage: 1, temper: 'timid', habitat: ['plain', 'forest'], diet: ['plant', 'fungus'], fav: 'glow-mushroom', catchRate: 0.58, scale: 0.6,
      base: { hp: 66, atk: 12, def: 13, spd: 10 }, growth: { hp: 8, atk: 1.6, def: 1.7, spd: 0.9 }, colors: [0x5e4a3a, 0xd9c4a8, 0xe88ca0], innate: ['burrow-strike'], evo: null },
    { id: 'lantern-moth', name: '提灯蛾', role: 'support', element: 'light', rarity: 3, stage: 1, temper: 'calm', habitat: ['forest', 'ruin'], diet: ['sweet', 'plant'], fav: 'wild-honey', catchRate: 0.34, scale: 0.55,
      base: { hp: 52, atk: 14, def: 9, spd: 15 }, growth: { hp: 6, atk: 2, def: 1.1, spd: 1.3 }, colors: [0xe8dcc0, 0xfff6dd, 0xffb03a], innate: ['lantern-glow'], evo: null },
    /* 进化形态：更强基础与成长，保留个体资质/性格/已学技能 */
    { id: 'flare-fox', name: '燎原狐', role: 'dps', element: 'fire', rarity: 3, stage: 2, temper: 'bold', habitat: [], diet: ['meat', 'berry'], fav: 'ember-pepper', catchRate: 0, scale: 1.15,
      base: { hp: 92, atk: 28, def: 14, spd: 22 }, growth: { hp: 9.5, atk: 3.6, def: 1.6, spd: 1.8 }, colors: [0xb83a1e, 0xf6d9b8, 0xffcf5e], innate: ['ember-bite', 'flare-rush'], evo: null },
    { id: 'river-sage', name: '江河贤獭', role: 'healer', element: 'water', rarity: 3, stage: 2, temper: 'gentle', habitat: [], diet: ['fish', 'berry'], fav: 'fresh-fish', catchRate: 0, scale: 1.05,
      base: { hp: 102, atk: 18, def: 17, spd: 17 }, growth: { hp: 11, atk: 2.4, def: 2, spd: 1.4 }, colors: [0x35606e, 0xe8f0e9, 0x9fe8d4], innate: ['tide-mend', 'river-song'], evo: null },
    { id: 'bastion-tortoise', name: '堡垒巨龟', role: 'tank', element: 'earth', rarity: 4, stage: 2, temper: 'calm', habitat: [], diet: ['plant', 'mineral'], fav: 'crystal-fruit', catchRate: 0, scale: 1.7,
      base: { hp: 175, atk: 20, def: 34, spd: 8 }, growth: { hp: 18, atk: 2.3, def: 3.8, spd: 0.7 }, colors: [0x55634c, 0xcbbf9a, 0xa88a5e], innate: ['stone-guard', 'bastion-roar'], evo: null },
    { id: 'storm-hawk', name: '风暴隼王', role: 'scout', element: 'wind', rarity: 4, stage: 2, temper: 'proud', habitat: [], diet: ['meat'], fav: 'dried-meat', catchRate: 0, scale: 1.1,
      base: { hp: 84, atk: 27, def: 13, spd: 32 }, growth: { hp: 8.5, atk: 3.4, def: 1.5, spd: 2.5 }, colors: [0x54677f, 0xf2f0e6, 0xffd94a], innate: ['gale-dive', 'storm-wing'], evo: null },
    { id: 'volt-panther', name: '雷霆豹', role: 'dps', element: 'lightning', rarity: 4, stage: 2, temper: 'playful', habitat: [], diet: ['meat', 'dairy'], fav: 'warm-milk', catchRate: 0, scale: 1.05,
      base: { hp: 88, atk: 30, def: 13, spd: 28 }, growth: { hp: 9, atk: 3.9, def: 1.5, spd: 2.2 }, colors: [0x2c2f48, 0xd9dbe8, 0xffe95e], innate: ['spark-claw', 'volt-pounce'], evo: null },
    { id: 'glacier-wolf', name: '冰川狼王', role: 'tank', element: 'ice', rarity: 4, stage: 2, temper: 'bold', habitat: [], diet: ['meat'], fav: 'spiced-meat', catchRate: 0, scale: 1.45,
      base: { hp: 128, atk: 28, def: 21, spd: 20 }, growth: { hp: 13.5, atk: 3.5, def: 2.4, spd: 1.7 }, colors: [0x8fb2c9, 0xf4f8fa, 0x4a9fd9], innate: ['frost-fang', 'glacier-howl'], evo: null }
  ];
  function speciesById(id) { return findById(SPECIES, id); }
  /* 食物：nutrition 回饱食，joy 影响心情/亲密，tags 与 diet 匹配加成，最爱额外加成。 */
  var FOODS = [
    { id: 'berry', name: '野浆果', tags: ['berry', 'sweet'], nutrition: 18, joy: 4, xp: 2 },
    { id: 'spiced-meat', name: '香烤肉排', tags: ['meat'], nutrition: 38, joy: 8, xp: 5 },
    { id: 'dried-meat', name: '风干肉条', tags: ['meat'], nutrition: 26, joy: 5, xp: 3 },
    { id: 'fresh-fish', name: '鲜河鱼', tags: ['fish'], nutrition: 32, joy: 7, xp: 4 },
    { id: 'wild-honey', name: '野蜂蜜', tags: ['sweet'], nutrition: 14, joy: 10, xp: 3 },
    { id: 'glow-mushroom', name: '荧光菇', tags: ['fungus'], nutrition: 20, joy: 6, xp: 4 },
    { id: 'crystal-fruit', name: '晶簇果', tags: ['mineral', 'berry'], nutrition: 24, joy: 9, xp: 8 },
    { id: 'warm-milk', name: '温牛奶', tags: ['dairy'], nutrition: 22, joy: 7, xp: 3 },
    { id: 'ember-pepper', name: '燃烬椒', tags: ['spicy', 'plant'], nutrition: 12, joy: 6, xp: 6 },
    { id: 'moon-herb', name: '月光草', tags: ['plant'], nutrition: 16, joy: 8, xp: 5 }
  ];
  function foodById(id) { return findById(FOODS, id); }
  /* 性格：招募时定型，修正两项属性，fleeAt 为 AI 撤退血线。 */
  var PERSONALITIES = [
    { id: 'brave', name: '勇敢', up: 'atk', down: 'def', fleeAt: 0.12 },
    { id: 'sturdy', name: '沉稳', up: 'def', down: 'spd', fleeAt: 0.2 },
    { id: 'swift', name: '机敏', up: 'spd', down: 'hp', fleeAt: 0.25 },
    { id: 'hearty', name: '健壮', up: 'hp', down: 'spd', fleeAt: 0.18 },
    { id: 'gentle', name: '温顺', up: 'hp', down: 'atk', fleeAt: 0.3 },
    { id: 'fierce', name: '凶悍', up: 'atk', down: 'hp', fleeAt: 0.08 },
    { id: 'cautious', name: '谨慎', up: 'def', down: 'atk', fleeAt: 0.35 },
    { id: 'balanced', name: '均衡', up: null, down: null, fleeAt: 0.2 }
  ];
  /* 主动技能：power 为攻击/治疗倍率，energyCost 耗精力，cooldown 秒。 */
  var ACTIVE_SKILLS = [
    { id: 'ember-bite', name: '燃烬撕咬', kind: 'attack', element: 'fire', power: 1.5, range: 2.2, energyCost: 12, cooldown: 6 },
    { id: 'flare-rush', name: '燎原冲锋', kind: 'attack', element: 'fire', power: 2.1, range: 5, energyCost: 22, cooldown: 12 },
    { id: 'tide-mend', name: '潮汐治愈', kind: 'heal', element: 'water', power: 1.8, range: 9, energyCost: 16, cooldown: 9 },
    { id: 'river-song', name: '江河之歌', kind: 'heal', element: 'water', power: 2.6, range: 11, energyCost: 26, cooldown: 16 },
    { id: 'stone-guard', name: '岩甲守护', kind: 'guard', element: 'earth', power: 0.5, range: 6, energyCost: 14, cooldown: 14 },
    { id: 'bastion-roar', name: '堡垒怒吼', kind: 'taunt', element: 'earth', power: 1, range: 8, energyCost: 20, cooldown: 18 },
    { id: 'gale-dive', name: '疾风俯冲', kind: 'attack', element: 'wind', power: 1.7, range: 7, energyCost: 14, cooldown: 8 },
    { id: 'storm-wing', name: '风暴之翼', kind: 'attack', element: 'wind', power: 2.3, range: 8, energyCost: 24, cooldown: 14 },
    { id: 'moss-blessing', name: '苔原祝福', kind: 'heal', element: 'nature', power: 1.5, range: 9, energyCost: 14, cooldown: 10 },
    { id: 'spark-claw', name: '电光利爪', kind: 'attack', element: 'lightning', power: 1.6, range: 2.4, energyCost: 12, cooldown: 6 },
    { id: 'volt-pounce', name: '雷霆扑击', kind: 'attack', element: 'lightning', power: 2.2, range: 6, energyCost: 22, cooldown: 12 },
    { id: 'frost-fang', name: '霜冻獠牙', kind: 'attack', element: 'ice', power: 1.6, range: 2.4, energyCost: 13, cooldown: 7 },
    { id: 'glacier-howl', name: '冰川长嚎', kind: 'taunt', element: 'ice', power: 1, range: 9, energyCost: 18, cooldown: 16 },
    { id: 'burrow-strike', name: '掘地突袭', kind: 'attack', element: 'earth', power: 1.4, range: 3, energyCost: 10, cooldown: 6 },
    { id: 'lantern-glow', name: '提灯微光', kind: 'heal', element: 'light', power: 1.4, range: 10, energyCost: 12, cooldown: 9 }
  ];
  function skillById(id) { return findById(ACTIVE_SKILLS, id); }
  /* 技能树：力量/羁绊/生存三分支各 8 节点，tier 递进需前置；effect 被动，
   * grants 解锁跨物种主动技能；技能点来自升级（每级 1 点）。 */
  var SKILL_TREE = [
    { id: 'might-1', name: '利爪磨砺', branch: 'might', tier: 1, reqLevel: 3, reqIntimacy: 0, prereq: null, cost: 1, effect: { atkPct: 0.06 } },
    { id: 'might-2', name: '猛扑训练', branch: 'might', tier: 2, reqLevel: 6, reqIntimacy: 10, prereq: 'might-1', cost: 1, effect: { atkPct: 0.08, crit: 0.03 } },
    { id: 'might-3', name: '弱点嗅觉', branch: 'might', tier: 3, reqLevel: 10, reqIntimacy: 20, prereq: 'might-2', cost: 2, effect: { crit: 0.08 } },
    { id: 'might-4', name: '狂怒血脉', branch: 'might', tier: 4, reqLevel: 15, reqIntimacy: 35, prereq: 'might-3', cost: 2, effect: { atkPct: 0.14 } },
    { id: 'might-5', name: '疾行猎手', branch: 'might', tier: 5, reqLevel: 20, reqIntimacy: 50, prereq: 'might-4', cost: 2, effect: { spdPct: 0.12, atkPct: 0.06 } },
    { id: 'might-6', name: '破甲撕咬', branch: 'might', tier: 6, reqLevel: 26, reqIntimacy: 65, prereq: 'might-5', cost: 3, effect: { armorPierce: 0.25 } },
    { id: 'might-7', name: '猎手本能', branch: 'might', tier: 7, reqLevel: 32, reqIntimacy: 80, prereq: 'might-6', cost: 3, effect: { atkPct: 0.1, crit: 0.06 } },
    { id: 'might-8', name: '群岛霸主', branch: 'might', tier: 8, reqLevel: 40, reqIntimacy: 95, prereq: 'might-7', cost: 4, effect: { atkPct: 0.2, hpPct: 0.1 } },
    { id: 'bond-1', name: '心意相通', branch: 'bond', tier: 1, reqLevel: 3, reqIntimacy: 15, prereq: null, cost: 1, effect: { xpPct: 0.1 } },
    { id: 'bond-2', name: '治愈共鸣', branch: 'bond', tier: 2, reqLevel: 7, reqIntimacy: 25, prereq: 'bond-1', cost: 1, effect: { healPct: 0.15 }, grants: 'tide-mend' },
    { id: 'bond-3', name: '并肩作战', branch: 'bond', tier: 3, reqLevel: 12, reqIntimacy: 40, prereq: 'bond-2', cost: 2, effect: { atkPct: 0.05, defPct: 0.05 } },
    { id: 'bond-4', name: '守护誓言', branch: 'bond', tier: 4, reqLevel: 16, reqIntimacy: 55, prereq: 'bond-3', cost: 2, effect: { defPct: 0.1 }, grants: 'stone-guard' },
    { id: 'bond-5', name: '生命链接', branch: 'bond', tier: 5, reqLevel: 22, reqIntimacy: 70, prereq: 'bond-4', cost: 2, effect: { hpPct: 0.12, healPct: 0.1 } },
    { id: 'bond-6', name: '招募亲和', branch: 'bond', tier: 6, reqLevel: 27, reqIntimacy: 80, prereq: 'bond-5', cost: 3, effect: { recruitPct: 0.15 } },
    { id: 'bond-7', name: '灵魂共振', branch: 'bond', tier: 7, reqLevel: 34, reqIntimacy: 90, prereq: 'bond-6', cost: 3, effect: { xpPct: 0.15, healPct: 0.15 } },
    { id: 'bond-8', name: '生死相随', branch: 'bond', tier: 8, reqLevel: 42, reqIntimacy: 100, prereq: 'bond-7', cost: 4, effect: { hpPct: 0.15, atkPct: 0.1, defPct: 0.1 } },
    { id: 'surv-1', name: '厚实皮毛', branch: 'survival', tier: 1, reqLevel: 3, reqIntimacy: 0, prereq: null, cost: 1, effect: { hpPct: 0.08 } },
    { id: 'surv-2', name: '耐饥体质', branch: 'survival', tier: 2, reqLevel: 6, reqIntimacy: 10, prereq: 'surv-1', cost: 1, effect: { hungerRate: -0.3 } },
    { id: 'surv-3', name: '快速恢复', branch: 'survival', tier: 3, reqLevel: 11, reqIntimacy: 20, prereq: 'surv-2', cost: 2, effect: { regenPct: 0.01 } },
    { id: 'surv-4', name: '硬鳞护甲', branch: 'survival', tier: 4, reqLevel: 16, reqIntimacy: 35, prereq: 'surv-3', cost: 2, effect: { defPct: 0.12 } },
    { id: 'surv-5', name: '精力充沛', branch: 'survival', tier: 5, reqLevel: 21, reqIntimacy: 50, prereq: 'surv-4', cost: 2, effect: { energyPct: 0.25 } },
    { id: 'surv-6', name: '采集高手', branch: 'survival', tier: 6, reqLevel: 26, reqIntimacy: 60, prereq: 'surv-5', cost: 3, effect: { gatherPct: 0.4 } },
    { id: 'surv-7', name: '不屈意志', branch: 'survival', tier: 7, reqLevel: 33, reqIntimacy: 80, prereq: 'surv-6', cost: 3, effect: { hpPct: 0.12, defPct: 0.08 } },
    { id: 'surv-8', name: '远古血脉', branch: 'survival', tier: 8, reqLevel: 42, reqIntimacy: 95, prereq: 'surv-7', cost: 4, effect: { hpPct: 0.2, regenPct: 0.015 } }
  ];
  function nodeById(id) { return findById(SKILL_TREE, id); }
  /* 战斗指令：改 AI 目标选择与站位，retreat 优先级最高。 */
  var COMMANDS = [
    { id: 'follow', name: '跟随', desc: '跟在身后，不主动攻击' },
    { id: 'attack', name: '进攻', desc: '集火标记/残血敌人' },
    { id: 'guard', name: '守护', desc: '优先拦截靠近主人的敌人' },
    { id: 'stay', name: '原地待命', desc: '守住当前位置' },
    { id: 'gather', name: '采集', desc: '寻找附近资源点' },
    { id: 'stealth', name: '潜行', desc: '不主动接敌' },
    { id: 'rally', name: '集合', desc: '立刻回到主人身边' },
    { id: 'retreat', name: '撤退', desc: '脱离战斗并跟随主人' }
  ];
  function commandById(id) { return findById(COMMANDS, id); }
  /* 亲密度分档：bonus 全属性加成，unlock 该档解锁行为。 */
  var INTIMACY_TIERS = [
    { min: 0, id: 'stranger', name: '陌生', bonus: 0, unlock: '可跟随' },
    { min: 20, id: 'familiar', name: '熟悉', bonus: 0.02, unlock: '可下达进攻/守护' },
    { min: 40, id: 'trusted', name: '信赖', bonus: 0.05, unlock: '可进化（初阶）' },
    { min: 60, id: 'close', name: '亲密', bonus: 0.08, unlock: '偶尔替主人挡伤' },
    { min: 80, id: 'bonded', name: '羁绊', bonus: 0.12, unlock: '低血爆发加速' },
    { min: 100, id: 'soulbound', name: '灵魂相随', bonus: 0.16, unlock: '技能树终点节点' }
  ];
  function intimacyTier(value) {
    var tier = INTIMACY_TIERS[0];
    for (var i = 0; i < INTIMACY_TIERS.length; i++) if (value >= INTIMACY_TIERS[i].min) tier = INTIMACY_TIERS[i];
    return tier;
  }
  /* 元素克制：克制 1.35 倍，被克制 0.75 倍，其余 1 倍。 */
  var BEATS = { fire: ['nature', 'ice'], water: ['fire', 'earth'], earth: ['lightning', 'fire'],
    wind: ['nature'], nature: ['water', 'earth'], lightning: ['water', 'wind'], ice: ['nature', 'wind'], light: ['ice'] };
  function elementMultiplier(atkEl, defEl) {
    if (!atkEl || !defEl || atkEl === defEl) return 1;
    if (BEATS[atkEl] && BEATS[atkEl].indexOf(defEl) >= 0) return 1.35;
    if (BEATS[defEl] && BEATS[defEl].indexOf(atkEl) >= 0) return 0.75;
    return 1;
  }
  var MAX_LEVEL = 50;
  function xpToNext(level) { return level >= MAX_LEVEL ? Infinity : Math.floor(40 * Math.pow(level, 1.55)) + 20; }
  /* 汇总已学节点的被动修正，缺省键为 0。 */
  function passiveEffects(learned) {
    var out = { atkPct: 0, defPct: 0, hpPct: 0, spdPct: 0, crit: 0, healPct: 0, xpPct: 0,
      recruitPct: 0, hungerRate: 0, regenPct: 0, energyPct: 0, gatherPct: 0, armorPierce: 0 };
    (learned || []).forEach(function (id) {
      var node = nodeById(id);
      if (node) Object.keys(node.effect).forEach(function (k) { if (isNum(out[k])) out[k] += node.effect[k]; });
    });
    return out;
  }
  /* 纯函数算属性：基础+成长、资质(0~31)、性格、亲密档、技能树被动。
   * 只需 {speciesId,level,aptitude,personality,intimacy,learned}，可脱离实例单测/图鉴预览。 */
  function statsFor(c) {
    var sp = speciesById(c.speciesId);
    if (!sp) return null;
    var level = clamp(c.level || 1, 1, MAX_LEVEL), apt = c.aptitude || {};
    var pers = findById(PERSONALITIES, c.personality) || PERSONALITIES[7];
    var fx = passiveEffects(c.learned), bond = 1 + intimacyTier(c.intimacy || 0).bonus;
    function one(key, pct) {
      var raw = sp.base[key] + sp.growth[key] * (level - 1);
      var v = raw * (0.9 + ((isNum(apt[key]) ? apt[key] : 15) / 31) * 0.2) * bond * (1 + pct);
      if (pers.up === key) v *= 1.1;
      if (pers.down === key) v *= 0.9;
      return Math.max(1, Math.round(v));
    }
    return { maxHp: one('hp', fx.hpPct), atk: one('atk', fx.atkPct), def: one('def', fx.defPct),
      spd: one('spd', fx.spdPct), crit: round2(0.05 + fx.crit), healPct: fx.healPct,
      armorPierce: fx.armorPierce, gatherPct: fx.gatherPct, maxEnergy: Math.round(100 * (1 + fx.energyPct)) };
  }
  /* 纯函数算招募率：基础率×稀有度×残血×方法/食物×等级差×性格×警戒。
   * encounter {speciesId,level,hpFraction,wariness}；opts {method,foodId,playerLevel,recruitBonus} */
  function recruitChance(encounter, opts) {
    opts = opts || {};
    var sp = speciesById(encounter && encounter.speciesId);
    if (!sp || sp.catchRate <= 0) return 0;
    var hpFrac = isNum(encounter.hpFraction) ? clamp(encounter.hpFraction, 0, 1) : 1;
    var chance = sp.catchRate * (1 - (sp.rarity - 1) * 0.08) * (1 + (1 - hpFrac) * 0.9);
    chance *= { talk: 1, feed: 1.35, trap: 1.6 }[opts.method] || 1;
    var food = opts.foodId ? foodById(opts.foodId) : null;
    if (food) {
      if (food.id === sp.fav) chance *= 1.5;
      else if (food.tags.some(function (t) { return sp.diet.indexOf(t) >= 0; })) chance *= 1.2;
      else chance *= 0.85;
    }
    if (isNum(opts.playerLevel) && isNum(encounter.level)) {
      chance *= clamp(1 + (opts.playerLevel - encounter.level) * 0.02, 0.6, 1.5);
    }
    chance *= { gentle: 1.2, calm: 1.1, playful: 1.05, timid: 0.9, bold: 0.9, proud: 0.75 }[sp.temper] || 1;
    chance *= 1 - clamp(encounter.wariness || 0, 0, 0.8);
    if (isNum(opts.recruitBonus)) chance *= 1 + opts.recruitBonus;
    return round2(clamp(chance, 0.03, 0.95));
  }
  /* ---------- 实例 ---------- */
  function create(opts) {
    opts = opts || {};
    var rng = createRng(opts.seed == null ? 20261224 : opts.seed);
    var rosterLimit = isNum(opts.rosterLimit) ? opts.rosterLimit : 12;
    var partyLimit = isNum(opts.partyLimit) ? opts.partyLimit : 3;
    var roster = [], party = [], codex = {}, nextUid = 1, elapsed = 0;
    var counters = { recruited: 0, feeds: 0, evolutions: 0, battlesWon: 0, fled: 0 };
    function emit(type, data) {
      if (typeof opts.onEvent !== 'function') return;
      try { opts.onEvent(type, data || {}); } catch (e) { /* 回调异常不拖垮系统 */ }
    }
    function byUid(uid) {
      for (var i = 0; i < roster.length; i++) if (roster[i].uid === uid) return roster[i];
      return null;
    }
    function touchCodex(speciesId, recruited) {
      if (!codex[speciesId]) codex[speciesId] = { seen: 0, recruited: 0 };
      codex[speciesId].seen++;
      if (recruited) codex[speciesId].recruited++;
    }
    function refresh(c) {  /* 属性变化后钳制当前血量/精力 */
      c.stats = statsFor(c);
      c.hp = clamp(isNum(c.hp) ? c.hp : c.stats.maxHp, 0, c.stats.maxHp);
      c.energy = clamp(isNum(c.energy) ? c.energy : c.stats.maxEnergy, 0, c.stats.maxEnergy);
      return c;
    }
    function rollAptitude() {
      return { hp: rng.int(0, 31), atk: rng.int(0, 31), def: rng.int(0, 31), spd: rng.int(0, 31) };
    }
    function aptitudeGrade(apt) {
      var sum = apt.hp + apt.atk + apt.def + apt.spd;
      return sum >= 110 ? 'S' : sum >= 92 ? 'A' : sum >= 72 ? 'B' : sum >= 50 ? 'C' : 'D';
    }
    /* 野外遭遇：按栖息地过滤，稀有度越高权重越低，1% 闪光。 */
    function generateWild(habitat, level) {
      var pool = SPECIES.filter(function (sp) {
        return sp.catchRate > 0 && (!habitat || sp.habitat.indexOf(habitat) >= 0);
      });
      if (!pool.length) pool = SPECIES.filter(function (sp) { return sp.catchRate > 0; });
      var total = 0, roll, chosen = pool[pool.length - 1], i;
      pool.forEach(function (sp) { total += Math.pow(0.55, sp.rarity - 1); });
      roll = rng.next() * total;
      for (i = 0; i < pool.length; i++) {
        roll -= Math.pow(0.55, pool[i].rarity - 1);
        if (roll <= 0) { chosen = pool[i]; break; }
      }
      touchCodex(chosen.id, false);
      return { speciesId: chosen.id, name: chosen.name,
        level: clamp(isNum(level) ? Math.round(level + rng.range(-2, 2)) : rng.int(3, 10), 1, MAX_LEVEL),
        hpFraction: 1, wariness: 0, attempts: 0, aptitude: rollAptitude(),
        personality: rng.pick(PERSONALITIES).id, shiny: rng.chance(0.01) };
    }
    /* 招募：成功入队（有空位自动出战）；失败累积警戒，警戒高可能逃跑。 */
    function recruit(encounter, recruitOpts) {
      recruitOpts = recruitOpts || {};
      if (!encounter || !speciesById(encounter.speciesId)) return { ok: false, reason: 'invalid-encounter', chance: 0 };
      if (roster.length >= rosterLimit) return { ok: false, reason: 'roster-full', chance: 0 };
      var bonus = 0;
      party.forEach(function (uid) { var m = byUid(uid); if (m) bonus += passiveEffects(m.learned).recruitPct; });
      var chance = recruitChance(encounter, { method: recruitOpts.method, foodId: recruitOpts.foodId,
        playerLevel: recruitOpts.playerLevel, recruitBonus: bonus });
      var roll = rng.next();
      encounter.attempts = (encounter.attempts || 0) + 1;
      if (roll > chance) {
        encounter.wariness = clamp((encounter.wariness || 0) + 0.15, 0, 0.8);
        var fled = encounter.wariness >= 0.6 && rng.chance(0.5);
        if (fled) counters.fled++;
        emit(fled ? 'fled' : 'recruit-failed', { speciesId: encounter.speciesId, chance: chance });
        return { ok: false, chance: chance, roll: round2(roll), fled: fled, reason: fled ? 'fled' : 'resisted' };
      }
      var sp = speciesById(encounter.speciesId);
      var c = refresh({ uid: 'pet-' + (nextUid++), speciesId: sp.id, nickname: sp.name,
        level: clamp(encounter.level || 1, 1, MAX_LEVEL), xp: 0,
        intimacy: recruitOpts.method === 'feed' ? 12 : 6, hunger: 70, mood: 65, hp: null, energy: null,
        aptitude: encounter.aptitude || rollAptitude(),
        personality: encounter.personality || rng.pick(PERSONALITIES).id, shiny: !!encounter.shiny,
        learned: [], skillPoints: 0, activeSkills: sp.innate.slice(), cooldowns: {},
        command: 'follow', targetId: null, fainted: false, x: 0, z: 0, heading: 0,
        lastFoodId: null, sameFoodStreak: 0, interactCooldowns: {}, joinedAt: elapsed, evolutions: 0 });
      c.hp = Math.round(c.stats.maxHp * (isNum(encounter.hpFraction) ? clamp(encounter.hpFraction, 0.1, 1) : 1));
      roster.push(c);
      if (party.length < partyLimit) party.push(c.uid);
      counters.recruited++;
      touchCodex(sp.id, true);
      emit('recruited', { uid: c.uid, name: c.nickname, speciesId: sp.id, shiny: c.shiny });
      return { ok: true, chance: chance, roll: round2(roll), companion: snapshot(c) };
    }
    /* 对外快照：深拷贝附物种/档位/评级，UI 渲染改不到内部状态。 */
    function snapshot(c) {
      if (!c) return null;
      var copy = deepCopy(c), sp = speciesById(c.speciesId);
      copy.species = sp ? { id: sp.id, name: sp.name, role: sp.role, element: sp.element,
        rarity: sp.rarity, stage: sp.stage, scale: sp.scale, colors: sp.colors.slice() } : null;
      copy.intimacyTier = intimacyTier(c.intimacy);
      copy.aptitudeGrade = aptitudeGrade(c.aptitude);
      copy.xpToNext = xpToNext(c.level);
      copy.inParty = party.indexOf(c.uid) >= 0;
      return copy;
    }
    function getRoster() { return roster.map(snapshot); }
    function getCompanion(uid) { return snapshot(byUid(uid)); }
    function getParty() { return party.map(function (uid) { return snapshot(byUid(uid)); }).filter(Boolean); }
    function setParty(uids) {
      var next = [];
      (uids || []).forEach(function (uid) {
        if (byUid(uid) && next.indexOf(uid) < 0 && next.length < partyLimit) next.push(uid);
      });
      party = next;
      return getParty();
    }
    function setActive(uid) {
      if (!byUid(uid)) return { ok: false, reason: 'not-found' };
      party = [uid].concat(party.filter(function (u) { return u !== uid; })).slice(0, partyLimit);
      return { ok: true, active: snapshot(byUid(uid)) };
    }
    function rename(uid, nickname) {
      var c = byUid(uid);
      if (!c || typeof nickname !== 'string' || !nickname.trim()) return { ok: false, reason: 'invalid-name' };
      c.nickname = nickname.trim().slice(0, 12);
      return { ok: true, companion: snapshot(c) };
    }
    function release(uid) {
      var c = byUid(uid);
      if (!c) return { ok: false, reason: 'not-found' };
      roster = roster.filter(function (x) { return x.uid !== uid; });
      party = party.filter(function (u) { return u !== uid; });
      emit('released', { uid: uid, name: c.nickname });
      return { ok: true, released: c.nickname };
    }
    /* 亲密度统一入口：跨档发事件，属性加成随档位即时生效。 */
    function addIntimacy(c, amount) {
      var before = intimacyTier(c.intimacy).id;
      c.intimacy = clamp(round2(c.intimacy + amount), 0, 100);
      var after = intimacyTier(c.intimacy);
      if (after.id !== before) { refresh(c); emit('intimacy-tier', { uid: c.uid, name: c.nickname, tier: after }); }
      return c.intimacy;
    }
    /* 经验/升级：连升逐级结算，每级 +1 技能点、回 25% 血；饿着经验打七折。 */
    function gainXp(uid, amount) {
      var c = byUid(uid);
      if (!c || !isNum(amount) || amount <= 0) return { ok: false, reason: 'invalid' };
      var gained = Math.round(amount * (1 + passiveEffects(c.learned).xpPct) * (c.hunger < 20 ? 0.7 : 1));
      c.xp += gained;
      var levels = 0;
      while (c.level < MAX_LEVEL && c.xp >= xpToNext(c.level)) {
        c.xp -= xpToNext(c.level); c.level++; c.skillPoints++; levels++;
        refresh(c);
        c.hp = clamp(c.hp + c.stats.maxHp * 0.25, 0, c.stats.maxHp);
        emit('level-up', { uid: c.uid, name: c.nickname, level: c.level });
      }
      if (c.level >= MAX_LEVEL) c.xp = 0;
      if (levels > 0) addIntimacy(c, levels * 1.5);
      return { ok: true, gained: gained, levels: levels, companion: snapshot(c) };
    }
    /* 喂食：食谱匹配/最爱加成、连喂同种腻味衰减、过饱扣心情，饿时亲密收益更高。 */
    function feed(uid, foodId) {
      var c = byUid(uid), food = foodById(foodId);
      if (!c) return { ok: false, reason: 'not-found' };
      if (!food) return { ok: false, reason: 'unknown-food' };
      var sp = speciesById(c.speciesId), isFav = food.id === sp.fav;
      var matches = food.tags.some(function (t) { return sp.diet.indexOf(t) >= 0; });
      c.sameFoodStreak = c.lastFoodId === foodId ? c.sameFoodStreak + 1 : 0;
      c.lastFoodId = foodId;
      var boredom = Math.pow(0.75, c.sameFoodStreak), overfed = c.hunger > 92;
      var hungerBefore = c.hunger, hungerGain = food.nutrition * (matches ? 1 : 0.6);
      c.hunger = clamp(c.hunger + hungerGain, 0, 100);
      c.mood = clamp(c.mood + (overfed ? -6 : food.joy * boredom * (isFav ? 1.6 : matches ? 1 : 0.4)), 0, 100);
      var intimacyGain = (isFav ? 4 : matches ? 2.2 : 0.6) * boredom *
        (hungerBefore < 35 ? 1.4 : 1) * (overfed ? 0.3 : 1);
      addIntimacy(c, intimacyGain);
      c.energy = clamp(c.energy + food.nutrition * 0.4, 0, c.stats.maxEnergy);
      counters.feeds++;
      var xp = gainXp(uid, food.xp * (isFav ? 2 : 1));
      emit('fed', { uid: c.uid, name: c.nickname, foodId: foodId, fav: isFav });
      return { ok: true, fav: isFav, matchesDiet: matches, overfed: overfed, boredom: round2(boredom),
        intimacyGain: round2(intimacyGain), xpGained: xp.gained, companion: snapshot(c) };
    }
    /* 日常互动：各有冷却防刷亲密，训练耗精力换经验，休息回血回精力。 */
    var INTERACTIONS = {
      pet: { cooldown: 30, intimacy: 1.2, mood: 5, energy: 0, xp: 0 },
      play: { cooldown: 120, intimacy: 2.5, mood: 12, energy: -10, xp: 4 },
      train: { cooldown: 180, intimacy: 1.5, mood: -3, energy: -25, xp: 30 },
      rest: { cooldown: 60, intimacy: 0.5, mood: 4, energy: 45, xp: 0 }
    };
    function interact(uid, kind) {
      var c = byUid(uid), def = INTERACTIONS[kind];
      if (!c || !def) return { ok: false, reason: 'invalid' };
      var readyAt = c.interactCooldowns[kind] || 0;
      if (elapsed < readyAt) return { ok: false, reason: 'cooldown', waitSeconds: round2(readyAt - elapsed) };
      if (def.energy < 0 && c.energy + def.energy < 0) return { ok: false, reason: 'exhausted' };
      c.interactCooldowns[kind] = elapsed + def.cooldown;
      c.mood = clamp(c.mood + def.mood, 0, 100);
      c.energy = clamp(c.energy + def.energy, 0, c.stats.maxEnergy);
      if (kind === 'rest') c.hp = clamp(c.hp + c.stats.maxHp * 0.15, 0, c.stats.maxHp);
      addIntimacy(c, def.intimacy * (c.mood > 70 ? 1.3 : 1));
      if (def.xp > 0) gainXp(uid, def.xp);
      emit('interact', { uid: c.uid, name: c.nickname, kind: kind });
      return { ok: true, kind: kind, companion: snapshot(c) };
    }
    /* 技能树查询：每节点已学/可学/锁定原因，学习校验点数与门槛。 */
    function getSkillTree(uid) {
      var c = byUid(uid);
      if (!c) return null;
      return SKILL_TREE.map(function (node) {
        var learned = c.learned.indexOf(node.id) >= 0, reason = null;
        if (!learned) {
          if (node.prereq && c.learned.indexOf(node.prereq) < 0) reason = 'prereq';
          else if (c.level < node.reqLevel) reason = 'level';
          else if (c.intimacy < node.reqIntimacy) reason = 'intimacy';
          else if (c.skillPoints < node.cost) reason = 'points';
        }
        return { id: node.id, name: node.name, branch: node.branch, tier: node.tier, cost: node.cost,
          reqLevel: node.reqLevel, reqIntimacy: node.reqIntimacy, prereq: node.prereq,
          effect: deepCopy(node.effect), grants: node.grants || null, learned: learned,
          learnable: !learned && !reason, lockReason: reason };
      });
    }
    function learnSkill(uid, nodeId) {
      var c = byUid(uid), node = nodeById(nodeId);
      if (!c || !node) return { ok: false, reason: 'invalid' };
      var state = getSkillTree(uid).filter(function (n) { return n.id === nodeId; })[0];
      if (state.learned) return { ok: false, reason: 'already-learned' };
      if (!state.learnable) return { ok: false, reason: state.lockReason };
      c.skillPoints -= node.cost;
      c.learned.push(node.id);
      if (node.grants && c.activeSkills.indexOf(node.grants) < 0) c.activeSkills.push(node.grants);
      refresh(c);
      emit('skill-learned', { uid: c.uid, name: c.nickname, nodeId: nodeId });
      return { ok: true, node: node.name, companion: snapshot(c) };
    }
    /* 洗点：返还点数，移除树授予的主动技能（天生技能保留）。 */
    function respec(uid) {
      var c = byUid(uid);
      if (!c) return { ok: false, reason: 'not-found' };
      var refunded = 0;
      c.learned.forEach(function (id) {
        var node = nodeById(id);
        if (!node) return;
        refunded += node.cost;
        if (node.grants && speciesById(c.speciesId).innate.indexOf(node.grants) < 0) {
          c.activeSkills = c.activeSkills.filter(function (s) { return s !== node.grants; });
        }
      });
      c.learned = [];
      c.skillPoints += refunded;
      refresh(c);
      return { ok: true, refunded: refunded, companion: snapshot(c) };
    }
    /* 进化：等级+亲密(+道具)达标；保留昵称/资质/性格/技能，血量比例带入并回 30%。 */
    function evolutionStatus(uid) {
      var c = byUid(uid);
      if (!c) return null;
      var sp = speciesById(c.speciesId);
      if (!sp.evo) return { canEvolve: false, reason: 'final-form', speciesId: sp.id };
      var missing = [];
      if (c.level < sp.evo.level) missing.push('level:' + sp.evo.level);
      if (c.intimacy < sp.evo.intimacy) missing.push('intimacy:' + sp.evo.intimacy);
      return { canEvolve: missing.length === 0, to: sp.evo.to,
        toName: speciesById(sp.evo.to).name, item: sp.evo.item, missing: missing };
    }
    function evolve(uid, itemId) {
      var c = byUid(uid);
      if (!c) return { ok: false, reason: 'not-found' };
      var status = evolutionStatus(uid);
      if (!status.canEvolve) return { ok: false, reason: 'requirements', missing: status.missing };
      if (status.item && itemId !== status.item) return { ok: false, reason: 'item-required', item: status.item };
      var from = speciesById(c.speciesId), hpFrac = c.stats.maxHp > 0 ? c.hp / c.stats.maxHp : 1;
      c.speciesId = status.to;
      if (c.nickname === from.name) c.nickname = status.toName;
      speciesById(status.to).innate.forEach(function (s) {
        if (c.activeSkills.indexOf(s) < 0) c.activeSkills.push(s);
      });
      c.evolutions++;
      counters.evolutions++;
      refresh(c);
      c.hp = clamp(c.stats.maxHp * Math.min(1, hpFrac + 0.3), 1, c.stats.maxHp);
      c.fainted = false;
      addIntimacy(c, 5);
      touchCodex(status.to, true);
      emit('evolved', { uid: c.uid, name: c.nickname, from: from.id, to: status.to });
      return { ok: true, from: from.name, to: status.toName, companion: snapshot(c) };
    }
    /* ---------- 战斗 AI ----------
     * decideAction 只决策不改世界，返回 {type,targetId,skillId,moveTo,reason} 给宿主执行；
     * type: attack/skill/heal/taunt/move/hold/flee/gather。
     * context {player:{x,z,hp,maxHp}, enemies:[{id,x,z,hp,maxHp,element,threat}],
     *          allies:[{id,x,z,hp,maxHp}], nodes:[{id,x,z}], markedId} */
    function setCommand(uid, commandId, targetId) {
      var c = byUid(uid);
      if (!c || !commandById(commandId)) return { ok: false, reason: 'invalid' };
      if (commandId === 'attack' && c.intimacy < 20) return { ok: false, reason: 'intimacy-too-low' };
      c.command = commandId;
      c.targetId = targetId || null;
      return { ok: true, command: commandId };
    }
    function formationSlot(c, player) {
      var angle = Math.PI * 0.75 + Math.max(0, party.indexOf(c.uid)) * 0.9;
      return { x: player.x + Math.cos(angle) * 2.4, z: player.z + Math.sin(angle) * 2.4 };
    }
    function pickEnemy(c, enemies, player, markedId) {
      var alive = enemies.filter(function (e) { return e.hp > 0; });
      if (!alive.length) return null;
      var marked = alive.filter(function (e) { return e.id === c.targetId || e.id === markedId; })[0];
      if (marked && (c.targetId || markedId)) return marked;
      var role = speciesById(c.speciesId).role;
      return alive.map(function (e) {
        var dSelf = dist(c.x, c.z, e.x, e.z), dPlayer = player ? dist(player.x, player.z, e.x, e.z) : 99;
        var score = dSelf * 1.2 + (e.hp / Math.max(1, e.maxHp)) * 14 - (e.threat || 0) * 3;
        if (c.command === 'guard') score = dPlayer * 2 + dSelf * 0.5;
        if (role === 'tank') score -= (e.threat || 0) * 6;
        return { e: e, score: score };
      }).sort(function (a, b) { return a.score - b.score; })[0].e;
    }
    function readySkill(c, kind) {
      var best = null;
      c.activeSkills.forEach(function (id) {
        var sk = skillById(id);
        if (!sk || sk.kind !== kind || (c.cooldowns[id] || 0) > elapsed || c.energy < sk.energyCost) return;
        if (!best || sk.power > best.power) best = sk;
      });
      return best;
    }
    function decideAction(uid, context) {
      var c = byUid(uid);
      context = context || {};
      if (!c) return { type: 'hold', reason: 'not-found' };
      if (c.fainted || c.hp <= 0) return { type: 'hold', reason: 'fainted' };
      var player = context.player || { x: c.x, z: c.z, hp: 1, maxHp: 1 };
      var slot = formationSlot(c, player), role = speciesById(c.speciesId).role;
      var pers = findById(PERSONALITIES, c.personality) || PERSONALITIES[7];
      if (c.command === 'retreat' || c.command === 'rally') return { type: 'move', moveTo: slot, reason: c.command };
      if (c.hp / c.stats.maxHp <= pers.fleeAt && c.command !== 'guard') {
        return { type: 'flee', moveTo: slot, reason: 'low-hp' };
      }
      if (c.command === 'stay') return { type: 'hold', reason: 'stay' };
      if (c.command === 'gather') {
        var nodes = (context.nodes || []).slice().sort(function (a, b) {
          return dist(c.x, c.z, a.x, a.z) - dist(c.x, c.z, b.x, b.z);
        });
        if (!nodes.length) return { type: 'move', moveTo: slot, reason: 'no-nodes' };
        var near = dist(c.x, c.z, nodes[0].x, nodes[0].z) < 1.6;
        return { type: near ? 'gather' : 'move', targetId: nodes[0].id,
          moveTo: { x: nodes[0].x, z: nodes[0].z }, reason: 'gather' };
      }
      /* 治疗优先：奶妈血线阈值更高，进攻指令下不奶（集火优先）。 */
      var allies = (context.allies || []).concat(
        [{ id: 'player', x: player.x, z: player.z, hp: player.hp, maxHp: player.maxHp }]);
      var healSkill = readySkill(c, 'heal'), healLine = role === 'healer' ? 0.75 : 0.45;
      var hurt = allies.filter(function (a) { return a.hp > 0 && a.hp / Math.max(1, a.maxHp) < healLine; })
        .sort(function (a, b) { return a.hp / a.maxHp - b.hp / b.maxHp; })[0];
      if (healSkill && hurt && c.command !== 'attack') {
        return dist(c.x, c.z, hurt.x, hurt.z) <= healSkill.range
          ? { type: 'heal', skillId: healSkill.id, targetId: hurt.id, reason: 'ally-hurt' }
          : { type: 'move', moveTo: { x: hurt.x, z: hurt.z }, reason: 'to-heal-range' };
      }
      var enemy = pickEnemy(c, context.enemies || [], player, context.markedId);
      var passive = c.command === 'follow' || c.command === 'stealth';
      if (!enemy || (passive && dist(player.x, player.z, enemy.x, enemy.z) > 6)) {
        return dist(c.x, c.z, slot.x, slot.z) > 0.6
          ? { type: 'move', moveTo: slot, reason: 'formation' } : { type: 'hold', reason: 'in-formation' };
      }
      var dEnemy = dist(c.x, c.z, enemy.x, enemy.z);
      if (role === 'tank' && (context.enemies || []).length >= 2) {
        var taunt = readySkill(c, 'taunt');
        if (taunt && dEnemy <= taunt.range) {
          return { type: 'taunt', skillId: taunt.id, targetId: enemy.id, reason: 'pull-aggro' };
        }
      }
      var atkSkill = readySkill(c, 'attack');
      if (atkSkill && dEnemy <= atkSkill.range && c.energy > 30) {
        return { type: 'skill', skillId: atkSkill.id, targetId: enemy.id, reason: 'skill-ready' };
      }
      if (dEnemy <= 2.2) return { type: 'attack', targetId: enemy.id, reason: 'in-range' };
      return { type: 'move', targetId: enemy.id, moveTo: { x: enemy.x, z: enemy.z }, reason: 'chase' };
    }
    /* 攻击结算：攻击×倍率×元素克制×暴击/(1+防御×(1-破甲)/60)，±10% 浮动；击杀给经验亲密。 */
    function strike(uid, target, skillId) {
      var c = byUid(uid);
      if (!c || !target) return { ok: false, reason: 'invalid' };
      var sk = skillId ? skillById(skillId) : null;
      if (sk) {
        if ((c.cooldowns[sk.id] || 0) > elapsed) return { ok: false, reason: 'cooldown' };
        if (c.energy < sk.energyCost) return { ok: false, reason: 'no-energy' };
        c.energy -= sk.energyCost;
        c.cooldowns[sk.id] = elapsed + sk.cooldown;
      }
      var crit = rng.chance(c.stats.crit);
      var raw = c.stats.atk * (sk ? sk.power : 1) * (crit ? 1.6 : 1) * rng.range(0.9, 1.1) *
        elementMultiplier(sk ? sk.element : speciesById(c.speciesId).element, target.element);
      var damage = Math.max(1, Math.round(raw /
        (1 + (isNum(target.def) ? target.def : 10) * (1 - c.stats.armorPierce) / 60)));
      target.hp = Math.max(0, target.hp - damage);
      if (target.hp <= 0) {
        counters.battlesWon++;
        gainXp(uid, 12 + (isNum(target.level) ? target.level * 2 : 10));
        addIntimacy(c, 0.4);
      }
      return { ok: true, damage: damage, crit: crit, killed: target.hp <= 0, targetHp: target.hp, skillId: skillId || null };
    }
    function healWith(uid, target, skillId) {
      var c = byUid(uid), sk = skillById(skillId);
      if (!c || !target || !sk || sk.kind !== 'heal') return { ok: false, reason: 'invalid' };
      if ((c.cooldowns[sk.id] || 0) > elapsed) return { ok: false, reason: 'cooldown' };
      if (c.energy < sk.energyCost) return { ok: false, reason: 'no-energy' };
      c.energy -= sk.energyCost;
      c.cooldowns[sk.id] = elapsed + sk.cooldown;
      var amount = Math.round(c.stats.atk * sk.power * (1 + c.stats.healPct) * rng.range(0.95, 1.1));
      target.hp = clamp(target.hp + amount, 0, target.maxHp || target.hp + amount);
      return { ok: true, healed: amount, targetHp: target.hp };
    }
    function damageCompanion(uid, amount, element) {
      var c = byUid(uid);
      if (!c || c.fainted) return { ok: false, reason: 'invalid' };
      var dealt = Math.max(1, Math.round(amount *
        elementMultiplier(element, speciesById(c.speciesId).element) / (1 + c.stats.def / 80)));
      c.hp = Math.max(0, c.hp - dealt);
      if (c.hp <= 0) {
        c.fainted = true;
        c.mood = clamp(c.mood - 15, 0, 100);
        emit('fainted', { uid: c.uid, name: c.nickname });
      }
      return { ok: true, dealt: dealt, hp: c.hp, fainted: c.fainted };
    }
    function revive(uid, hpFraction) {
      var c = byUid(uid);
      if (!c) return { ok: false, reason: 'not-found' };
      c.fainted = false;
      c.hp = Math.round(c.stats.maxHp * clamp(hpFraction || 0.5, 0.05, 1));
      c.energy = Math.round(c.stats.maxEnergy * 0.5);
      emit('revived', { uid: c.uid, name: c.nickname });
      return { ok: true, companion: snapshot(c) };
    }
    /* 每帧推进：饱食衰减、精力/血量恢复、心情漂移、跟随移动；返回出战伙伴决策。
     * context {player:{x,z}, inCombat, enemies/allies/nodes 同 decideAction} */
    function update(dt, context) {
      if (!isNum(dt) || dt <= 0) return [];
      dt = Math.min(dt, 1);
      elapsed += dt;
      context = context || {};
      roster.forEach(function (c) {
        var fx = passiveEffects(c.learned);
        var hungerRate = 0.55 * (1 + fx.hungerRate) * (party.indexOf(c.uid) >= 0 ? 1 : 0.4);
        c.hunger = clamp(c.hunger - hungerRate * dt / 6, 0, 100);
        if (!context.inCombat) {
          c.energy = clamp(c.energy + dt * 1.2, 0, c.stats.maxEnergy);
          var regen = fx.regenPct + (c.hunger > 50 ? 0.004 : 0);
          if (!c.fainted && regen > 0) c.hp = clamp(c.hp + c.stats.maxHp * regen * dt, 0, c.stats.maxHp);
        }
        var moodTarget = clamp(30 + c.hunger * 0.5 + c.intimacy * 0.2, 0, 100);
        c.mood = clamp(c.mood + (moodTarget - c.mood) * Math.min(1, dt * 0.02), 0, 100);
        if (c.hunger <= 0) addIntimacy(c, -dt * 0.005);
      });
      var actions = [], player = context.player || null;
      party.forEach(function (uid) {
        var c = byUid(uid);
        if (!c || c.fainted) return;
        var action = decideAction(uid, context);
        action.uid = uid;
        if ((action.type === 'move' || action.type === 'flee') && action.moveTo) {
          var d = dist(c.x, c.z, action.moveTo.x, action.moveTo.z);
          var speed = c.stats.spd * 0.28 * (action.type === 'flee' ? 1.35 : 1) *
            (c.hp / c.stats.maxHp < 0.2 && c.intimacy >= 80 ? 1.25 : 1);
          if (player && dist(c.x, c.z, player.x, player.z) > 40) { c.x = player.x; c.z = player.z; }
          else if (d > 0.05) {
            var step = Math.min(d, speed * dt);
            c.heading = Math.atan2(action.moveTo.x - c.x, action.moveTo.z - c.z);
            c.x += (action.moveTo.x - c.x) / d * step;
            c.z += (action.moveTo.z - c.z) / d * step;
          }
        }
        actions.push(action);
      });
      return actions;
    }
    function getCodex() {
      return SPECIES.map(function (sp) {
        var e = codex[sp.id] || { seen: 0, recruited: 0 };
        return { speciesId: sp.id, name: sp.name, role: sp.role, element: sp.element, rarity: sp.rarity,
          stage: sp.stage, seen: e.seen, recruited: e.recruited, discovered: e.seen > 0 };
      });
    }
    function getSummary() {
      var avg = roster.length
        ? round2(roster.reduce(function (s, c) { return s + c.intimacy; }, 0) / roster.length) : 0;
      return { rosterSize: roster.length, rosterLimit: rosterLimit, partySize: party.length,
        partyLimit: partyLimit, avgIntimacy: avg, counters: deepCopy(counters),
        discovered: Object.keys(codex).length, elapsed: round2(elapsed) };
    }
    /* 存档含 RNG 状态与全部个体，deserialize 后随机序列/冷却无缝续接。 */
    function serialize() {
      return { version: 1, rngState: rng.getState(), nextUid: nextUid, elapsed: elapsed,
        roster: deepCopy(roster), party: party.slice(), codex: deepCopy(codex), counters: deepCopy(counters) };
    }
    function deserialize(data) {
      if (!data || data.version !== 1 || !Array.isArray(data.roster)) return { ok: false, reason: 'bad-save' };
      roster = deepCopy(data.roster).filter(function (c) { return c && speciesById(c.speciesId); });
      roster.forEach(refresh);
      party = (data.party || []).filter(function (uid) { return !!byUid(uid); }).slice(0, partyLimit);
      codex = deepCopy(data.codex || {});
      counters = Object.assign(counters, deepCopy(data.counters || {}));
      nextUid = isNum(data.nextUid) ? data.nextUid : roster.length + 1;
      elapsed = isNum(data.elapsed) ? data.elapsed : 0;
      rng.setState(data.rngState);
      return { ok: true, rosterSize: roster.length };
    }
    return { generateWild: generateWild, recruit: recruit, getRoster: getRoster,
      getCompanion: getCompanion, getParty: getParty, setParty: setParty, setActive: setActive,
      rename: rename, release: release, feed: feed, interact: interact, gainXp: gainXp,
      getSkillTree: getSkillTree, learnSkill: learnSkill, respec: respec,
      evolutionStatus: evolutionStatus, evolve: evolve, setCommand: setCommand,
      decideAction: decideAction, strike: strike, healWith: healWith,
      damageCompanion: damageCompanion, revive: revive, update: update,
      getCodex: getCodex, getSummary: getSummary, serialize: serialize, deserialize: deserialize };
  }
  var api = { create: create, createRng: createRng, SPECIES: SPECIES, FOODS: FOODS,
    PERSONALITIES: PERSONALITIES, ACTIVE_SKILLS: ACTIVE_SKILLS, SKILL_TREE: SKILL_TREE,
    COMMANDS: COMMANDS, INTIMACY_TIERS: INTIMACY_TIERS, MAX_LEVEL: MAX_LEVEL,
    speciesById: speciesById, foodById: foodById, skillById: skillById, nodeById: nodeById,
    commandById: commandById, intimacyTier: intimacyTier, elementMultiplier: elementMultiplier,
    xpToNext: xpToNext, statsFor: statsFor, recruitChance: recruitChance, passiveEffects: passiveEffects };
  root.EmberCompanions = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
