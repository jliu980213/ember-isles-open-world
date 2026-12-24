/*
 * EmberWildlife —— 野生动物 / 环境生态 / 钓鱼 / 昆虫图鉴（纯浏览器 JS，无外链）
 * 用法：
 *   var wild = window.EmberWildlife.create(THREE, scene, {
 *     seed: 20261224, waterLevel: 0.4,
 *     groundHeight: function (x, z) { return terrainHeightAt(x, z); },
 *     onDiscover: function (sp) { toast('图鉴新增：' + sp.name); },
 *     onCatch: function (r) { toast(r.species.name); }
 *   });
 *   wild.update(dt, elapsed, player.position,
 *     { timeOfDay: 10, weather: 'clear', season: 'spring', playerSpeed: 0 });
 *   wild.castFishing('ember-bait', 'bamboo-rod'); // 等 getFishingState().state==='bite'
 *   wild.reelFishing(0.6);                        // 力度 0~1，有甜区
 *   wild.catchInsect(player.position, 3.2, 'cloth-net');
 *   wild.getCodex(); wild.getEcology(); wild.serialize(); wild.dispose();
 * THREE/scene 缺失时退化为纯逻辑实例（种群/AI/钓鱼/图鉴照常可测）；
 * 所有随机走可播种 mulberry32，传 opts.seed 可复现同一局生态与渔获。
 */
(function (root) {
  'use strict';

  /* ---------- 基础工具 ---------- */
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function dist2(ax, az, bx, bz) { var dx = ax - bx, dz = az - bz; return dx * dx + dz * dz; }
  function angleDiff(a, b) {
    var d = (b - a) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
  }
  function angleLerp(a, b, t) { return a + angleDiff(a, b) * t; }
  function hashString(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  /* mulberry32：确定性 RNG，状态可序列化，存档后能接着同一随机序列。 */
  function createRng(seed) {
    var state = (isNum(seed) ? seed : hashString(String(seed == null ? 'ember' : seed))) >>> 0;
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
      /* 近似正态（3 个均匀数平均），给体型/重量用，避免全挤在均值。 */
      gauss: function (mean, sd) {
        return mean + ((rng.next() + rng.next() + rng.next()) / 3 - 0.5) * 2 * sd;
      },
      getState: function () { return state >>> 0; },
      setState: function (s) { if (isNum(s)) state = s >>> 0; }
    };
    return rng;
  }
  function weightedPick(rng, items, weightOf) {
    var total = 0, i, w;
    for (i = 0; i < items.length; i++) { w = weightOf(items[i]); if (isNum(w) && w > 0) total += w; }
    if (total <= 0) return null;
    var roll = rng.next() * total;
    for (i = 0; i < items.length; i++) {
      w = weightOf(items[i]);
      if (!isNum(w) || w <= 0) continue;
      roll -= w;
      if (roll <= 0) return items[i];
    }
    return items[items.length - 1];
  }

  /* ---------- 物种表 ----------
   * kind: land/bird/fish/insect；rarity 1 常见~5 传说；active 活跃时段（可跨夜）；
   * diet 驱动捕食关系；colors [主体, 腹部, 特征色] 供建模与图鉴卡共用。 */
  var SPECIES = [
    { id: 'ember-deer', name: '余烬鹿', en: 'Ember Deer', kind: 'land', rarity: 2, habitats: ['forest', 'meadow'], diet: 'herbivore',
      size: 1.45, speed: 5.2, fleeRadius: 11, active: [5, 21], value: 60, xp: 18, colors: [0x9a5b34, 0xe8c9a0, 0xff8c3a],
      desc: '角尖常年沾着细小火星，晨昏在林缘吃嫩草，受惊跃起的弧线像一道火线。' },
    { id: 'ash-fox', name: '灰烬狐', en: 'Ash Fox', kind: 'land', rarity: 3, habitats: ['forest', 'meadow', 'crater'], diet: 'carnivore',
      size: 0.72, speed: 6.4, fleeRadius: 9, active: [17, 6], value: 95, xp: 26, colors: [0x6b6f78, 0xd8d3c8, 0xff6a2a],
      desc: '尾巴末端焦黑，像刚从灰堆里钻出来。夜里捕兔，眼睛反橙光。' },
    { id: 'meadow-rabbit', name: '草甸兔', en: 'Meadow Rabbit', kind: 'land', rarity: 1, habitats: ['meadow', 'forest'], diet: 'herbivore',
      size: 0.42, speed: 5.8, fleeRadius: 8, active: [6, 20], value: 25, xp: 8, colors: [0xb8a88e, 0xf2ead8, 0xd98a7a],
      desc: '耳朵内侧有一层薄绒毛保暖，逃跑走之字形，狐狸都嫌累。' },
    { id: 'cinder-boar', name: '煤渣野猪', en: 'Cinder Boar', kind: 'land', rarity: 2, habitats: ['forest', 'marsh'], diet: 'omnivore',
      size: 1.05, speed: 4.6, fleeRadius: 6, active: [4, 23], value: 80, xp: 22, colors: [0x4a3a32, 0x7a5f4c, 0xc9b8a3],
      desc: '鬃毛里夹着煤渣，拱地找块茎时像一台小型推土机，脾气比体型大。' },
    { id: 'dusk-wolf', name: '暮色狼', en: 'Dusk Wolf', kind: 'land', rarity: 4, habitats: ['forest', 'crater', 'highland'], diet: 'carnivore',
      size: 1.15, speed: 7.1, fleeRadius: 13, active: [18, 5], value: 180, xp: 45, colors: [0x3d4250, 0x8a93a6, 0xffb03a],
      desc: '只在暮色后活动，嚎叫时喉咙里有微光。猎鹿，也避着人走。' },
    { id: 'marsh-frog', name: '沼泽蛙', en: 'Marsh Frog', kind: 'land', rarity: 1, habitats: ['marsh', 'lake'], diet: 'carnivore',
      size: 0.24, speed: 2.2, fleeRadius: 4, active: [7, 22], value: 15, xp: 6, colors: [0x5a7d3c, 0xd9e6b0, 0xffd23a],
      desc: '叫声像敲空竹筒，雨后合唱能盖过风声。舌头快得看不清。' },
    { id: 'highland-goat', name: '高地山羊', en: 'Highland Goat', kind: 'land', rarity: 2, habitats: ['highland', 'crater'], diet: 'herbivore',
      size: 0.95, speed: 4.9, fleeRadius: 10, active: [6, 19], value: 70, xp: 20, colors: [0xcac2b4, 0xf4efe4, 0x6b5a44],
      desc: '蹄子能在几乎垂直的岩壁上借力，胡子被山风吹得常年偏向一边。' },
    { id: 'lantern-owl', name: '灯笼鸮', en: 'Lantern Owl', kind: 'bird', rarity: 3, habitats: ['forest', 'marsh'], diet: 'carnivore',
      size: 0.55, speed: 6.8, fleeRadius: 10, active: [19, 5], value: 110, xp: 30, colors: [0x5c4a36, 0xe6d3ae, 0xffc93a],
      desc: '胸口羽毛在夜里透出暖光，远远看像林子里挂了盏小灯。' },
    { id: 'ember-swallow', name: '余烬燕', en: 'Ember Swallow', kind: 'bird', rarity: 1, habitats: ['meadow', 'lake', 'forest'], diet: 'carnivore',
      size: 0.3, speed: 8.6, fleeRadius: 7, active: [6, 19], value: 30, xp: 10, colors: [0x2e4a6b, 0xf0e9dc, 0xff7a2a],
      desc: '尾羽末端带火星色，贴水面掠过时会在湖面留下一道短暂亮痕。' },
    { id: 'lake-heron', name: '湖畔鹭', en: 'Lake Heron', kind: 'bird', rarity: 2, habitats: ['lake', 'marsh'], diet: 'carnivore',
      size: 1.05, speed: 5.4, fleeRadius: 12, active: [5, 20], value: 75, xp: 21, colors: [0x9fb4c4, 0xf2f4f6, 0xffb03a],
      desc: '能在浅滩站一刻钟不动，脖子一弹，鱼就没了。耐心是它的渔具。' },
    { id: 'crater-hawk', name: '火口鹰', en: 'Crater Hawk', kind: 'bird', rarity: 4, habitats: ['crater', 'highland'], diet: 'carnivore',
      size: 0.85, speed: 10.5, fleeRadius: 14, active: [7, 18], value: 200, xp: 50, colors: [0x6b3a24, 0xe0c39a, 0xff5a1a],
      desc: '借火山口热气流盘旋几乎不扇翅，俯冲时翅尖拖出细烟。' },
    { id: 'song-sparrow', name: '歌雀', en: 'Song Sparrow', kind: 'bird', rarity: 1, habitats: ['meadow', 'forest'], diet: 'omnivore',
      size: 0.24, speed: 6.2, fleeRadius: 6, active: [5, 20], value: 18, xp: 7, colors: [0x8a6b4a, 0xf0e2c8, 0xc96a3a],
      desc: '清晨第一批开嗓的鸟，歌单随季节换，秋天明显敷衍。' },
    { id: 'ember-carp', name: '余烬鲤', en: 'Ember Carp', kind: 'fish', rarity: 1, habitats: ['lake', 'marsh'], diet: 'omnivore',
      size: 0.55, speed: 2.4, fleeRadius: 3, active: [0, 24], value: 28, xp: 9, colors: [0xc46a2e, 0xf0d9ae, 0xff8c3a],
      desc: '鳞片边缘暗橙，成群时整片水面像浮着一层未熄的炭。' },
    { id: 'silver-dace', name: '银鲦', en: 'Silver Dace', kind: 'fish', rarity: 1, habitats: ['lake'], diet: 'plankton',
      size: 0.22, speed: 3.4, fleeRadius: 2, active: [6, 20], value: 12, xp: 5, colors: [0xc9d4dc, 0xf4f8fa, 0x7ab4c9],
      desc: '小而快，鱼群转向时像有人在水里抖了一把银币。' },
    { id: 'marsh-catfish', name: '沼泽鲶', en: 'Marsh Catfish', kind: 'fish', rarity: 2, habitats: ['marsh', 'lake'], diet: 'carnivore',
      size: 0.8, speed: 1.9, fleeRadius: 2, active: [18, 6], value: 65, xp: 18, colors: [0x4c5548, 0xa8b39a, 0xd9c98a],
      desc: '胡须能尝出水里最淡的腥味，夜里贴底巡逻，白天埋在泥里装石头。' },
    { id: 'glass-perch', name: '玻璃鲈', en: 'Glass Perch', kind: 'fish', rarity: 3, habitats: ['lake'], diet: 'carnivore',
      size: 0.48, speed: 3.1, fleeRadius: 3, active: [5, 9], value: 120, xp: 32, colors: [0xa8cdd9, 0xeaf6fa, 0x3a9ac9],
      desc: '只在清晨冷水层活动，身体半透明，能看见一根细细的脊骨。' },
    { id: 'crater-eel', name: '火口鳗', en: 'Crater Eel', kind: 'fish', rarity: 4, habitats: ['crater', 'lake'], diet: 'carnivore',
      size: 1.1, speed: 3.8, fleeRadius: 4, active: [20, 4], value: 220, xp: 55, colors: [0x3a2a2e, 0x7a4a3a, 0xff6a1a],
      desc: '生活在被地热烘暖的深水里，体侧一排发光点像烧红的铆钉。' },
    { id: 'golden-koi', name: '金锦鲤', en: 'Golden Koi', kind: 'fish', rarity: 5, habitats: ['lake'], diet: 'omnivore',
      size: 0.7, speed: 2.6, fleeRadius: 5, active: [6, 18], value: 600, xp: 120, colors: [0xe8a81c, 0xfff0c0, 0xff7a1a],
      desc: '传说湖里只有一条。钓到的人通常先拍照，再依依不舍放回去。' },
    { id: 'ember-butterfly', name: '余烬蝶', en: 'Ember Butterfly', kind: 'insect', rarity: 1, habitats: ['meadow', 'forest'], diet: 'nectar',
      size: 0.16, speed: 1.8, fleeRadius: 3, active: [8, 18], value: 20, xp: 8, colors: [0xe87a2e, 0xffd9a0, 0x8a3a14],
      desc: '翅面渐变的橙，停在花上时像一片还没落稳的火星。' },
    { id: 'moon-moth', name: '月蛾', en: 'Moon Moth', kind: 'insect', rarity: 3, habitats: ['forest', 'marsh'], diet: 'nectar',
      size: 0.22, speed: 1.5, fleeRadius: 3, active: [20, 4], value: 90, xp: 24, colors: [0xd9e2ee, 0xf6f9fc, 0x8ab4d9],
      desc: '翅膀带珍珠光，绕着灯笼鸮的光飞，是夜里最安静的追光者。' },
    { id: 'jade-dragonfly', name: '翡翠蜻蜓', en: 'Jade Dragonfly', kind: 'insect', rarity: 2, habitats: ['lake', 'marsh'], diet: 'carnivore',
      size: 0.2, speed: 4.4, fleeRadius: 4, active: [8, 19], value: 45, xp: 14, colors: [0x2e9a7a, 0xc9f0e2, 0x1a6b54],
      desc: '悬停时翅膀只剩一层雾，点水产卵快得像在水面打字。' },
    { id: 'lantern-beetle', name: '提灯甲虫', en: 'Lantern Beetle', kind: 'insect', rarity: 2, habitats: ['forest', 'meadow'], diet: 'herbivore',
      size: 0.14, speed: 0.9, fleeRadius: 2, active: [18, 2], value: 55, xp: 16, colors: [0x3a3f2e, 0xd9e6a0, 0xffd23a],
      desc: '腹部末端有一盏小灯，闪烁节奏是同类才懂的摩斯码。' },
    { id: 'frost-cicada', name: '霜蝉', en: 'Frost Cicada', kind: 'insect', rarity: 3, habitats: ['highland', 'forest'], diet: 'herbivore',
      size: 0.18, speed: 2.6, fleeRadius: 3, active: [9, 17], value: 85, xp: 22, colors: [0xbcd4e6, 0xf0f6fa, 0x6b9ac9],
      desc: '叫声清亮带凉意，高地人说听见霜蝉，夏天就只剩一半了。' },
    { id: 'crystal-bee', name: '水晶蜂', en: 'Crystal Bee', kind: 'insect', rarity: 4, habitats: ['meadow', 'crater'], diet: 'nectar',
      size: 0.13, speed: 3.2, fleeRadius: 3, active: [7, 17], value: 160, xp: 40, colors: [0xe8d98a, 0xfff8dc, 0xc9a81c],
      desc: '翅膀透明如水晶，酿的蜜带淡淡烟熏味，只采火口边的野花。' }
  ];
  var SPECIES_BY_ID = {};
  SPECIES.forEach(function (s) { SPECIES_BY_ID[s.id] = s; });
  function speciesById(id) { return SPECIES_BY_ID[id] || null; }
  function speciesOfKind(kind) { return SPECIES.filter(function (s) { return s.kind === kind; }); }
  function isActiveAt(sp, hour) {
    var a = sp.active[0], b = sp.active[1];
    if (a === 0 && b === 24) return true;
    return a <= b ? (hour >= a && hour < b) : (hour >= a || hour < b);
  }
  var RARITY_WEIGHT = [0, 100, 55, 26, 10, 3];

  /* ---------- 生态区 ----------
   * 圆形区域，sampleBiome 取归一化距离最小者，大湖不会盖掉湖边小沼泽。
   * water 水面占比 / vegetation 植被 / ember 余烬浓度，均 0~1。
   * 主游戏地形不同可用 opts.biomes 整体替换，结构保持一致。 */
  var BIOMES = [
    { id: 'meadow', name: '草甸', x: 0, z: 30, radius: 70, water: 0.05, vegetation: 0.85, ember: 0.15, temperature: 0.6 },
    { id: 'forest', name: '余烬林', x: -70, z: -20, radius: 80, water: 0.1, vegetation: 1, ember: 0.3, temperature: 0.5 },
    { id: 'lake', name: '镜湖', x: 65, z: -35, radius: 62, water: 0.9, vegetation: 0.4, ember: 0.1, temperature: 0.55 },
    { id: 'marsh', name: '雾沼', x: 45, z: 55, radius: 55, water: 0.55, vegetation: 0.7, ember: 0.2, temperature: 0.65 },
    { id: 'crater', name: '火口', x: -30, z: -95, radius: 58, water: 0.15, vegetation: 0.2, ember: 1, temperature: 0.95 },
    { id: 'highland', name: '高地', x: 10, z: -130, radius: 75, water: 0.05, vegetation: 0.35, ember: 0.35, temperature: 0.25 }
  ];
  function sampleBiome(biomes, x, z) {
    var best = null, bestScore = Infinity;
    for (var i = 0; i < biomes.length; i++) {
      var b = biomes[i], d = Math.sqrt(dist2(x, z, b.x, b.z)) / Math.max(1, b.radius);
      if (d < bestScore) { bestScore = d; best = b; }
    }
    return best;
  }
  /* 物种在某生态区/时段/天气/季节下的出现权重，0=此时此地绝不出现。
   * 生成、钓鱼、捕虫共用同一套规则，避免三处各写一份对不上。 */
  function spawnWeight(sp, biome, env) {
    if (!biome || sp.habitats.indexOf(biome.id) < 0) return 0;
    env = env || {};
    var w = RARITY_WEIGHT[sp.rarity] || 10;
    if (!isActiveAt(sp, isNum(env.timeOfDay) ? env.timeOfDay : 12)) w *= 0.06;
    if (env.weather === 'storm') w *= sp.kind === 'insect' ? 0.15 : 0.55;
    if (env.weather === 'ember-rain') w *= (sp.id.indexOf('ember') === 0 || biome.ember > 0.6) ? 1.6 : 0.8;
    if (env.weather === 'breeze' && sp.kind === 'bird') w *= 1.35;
    if (sp.kind === 'fish') w *= 0.25 + biome.water;
    if (sp.diet === 'herbivore' || sp.diet === 'nectar') w *= 0.35 + biome.vegetation;
    if (biome.ember > 0.6 && sp.rarity >= 4) w *= 1.5;
    if (env.season === 'winter') w *= sp.kind === 'insect' ? 0.25 : 0.8;
    if (env.season === 'spring' && sp.kind === 'insect') w *= 1.6;
    if (env.season === 'autumn' && sp.diet === 'herbivore') w *= 1.25;
    return w;
  }

  /* ---------- 渔具 / 饵 / 虫网 ----------
   * bait.boost 对某鱼的权重倍率（'rare' 指稀有度>=3）；rod.reelWindow 咬钩窗口秒数。 */
  var BAITS = [
    { id: 'crumb', name: '面包屑', price: 2, boost: {}, biteSpeed: 1 },
    { id: 'worm', name: '蚯蚓', price: 6, boost: { 'ember-carp': 1.8, 'marsh-catfish': 2 }, biteSpeed: 1.15 },
    { id: 'glow-lure', name: '夜光假饵', price: 18, boost: { 'crater-eel': 3, 'glass-perch': 2.2, rare: 1.6 }, biteSpeed: 0.9 },
    { id: 'ember-bait', name: '余烬饵', price: 30, boost: { 'golden-koi': 4, 'crater-eel': 2, rare: 2.2 }, biteSpeed: 0.8 },
    { id: 'honey-drop', name: '蜜露', price: 12, boost: { 'golden-koi': 2.5, 'ember-carp': 1.4 }, biteSpeed: 1.05 }
  ];
  var RODS = [
    { id: 'twig-rod', name: '树枝竿', reelWindow: 0.85, power: 0.35 },
    { id: 'bamboo-rod', name: '竹竿', reelWindow: 1.1, power: 0.55 },
    { id: 'ember-rod', name: '余烬碳竿', reelWindow: 1.45, power: 0.8 }
  ];
  var NETS = [
    { id: 'hand', name: '徒手', catchBonus: 0, radius: 2.2 },
    { id: 'cloth-net', name: '布网', catchBonus: 0.18, radius: 3.2 },
    { id: 'silk-net', name: '丝网', catchBonus: 0.34, radius: 4.2 }
  ];
  function findById(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  /* ---------- 图鉴 ----------
   * 记录发现/捕获次数、最大个体、闪光数、首次时间；里程碑只发一次。 */
  var MILESTONES = [
    { pct: 10, title: '初窥生态' }, { pct: 25, title: '林间观察员' },
    { pct: 50, title: '半部图鉴' }, { pct: 75, title: '生态学者' },
    { pct: 100, title: '燃烬博物学家' }
  ];
  function createCodex(saved) {
    var entries = (saved && saved.entries) || {};
    var claimed = (saved && saved.claimed) || {};
    function entry(id) {
      if (!entries[id]) {
        entries[id] = { seen: 0, caught: 0, shiny: 0, bestKg: 0, bestSize: 0, firstAt: null, lastAt: null };
      }
      return entries[id];
    }
    var codex = {
      discover: function (id, now) { /* 返回 true=图鉴新条目，值得弹提示 */
        if (!speciesById(id)) return false;
        var isNew = !entries[id] || entries[id].seen === 0, e = entry(id);
        e.seen++;
        if (e.firstAt == null) e.firstAt = isNum(now) ? now : 0;
        if (isNum(now)) e.lastAt = now;
        return isNew;
      },
      recordCatch: function (id, meta) {
        if (!speciesById(id)) return null;
        meta = meta || {};
        var wasNew = codex.discover(id, meta.now), e = entry(id);
        var isRecord = isNum(meta.weightKg) && meta.weightKg > e.bestKg && e.caught > 0;
        e.caught++;
        if (meta.shiny) e.shiny++;
        if (isNum(meta.weightKg) && meta.weightKg > e.bestKg) e.bestKg = meta.weightKg;
        if (isNum(meta.size) && meta.size > e.bestSize) e.bestSize = meta.size;
        return { entry: e, isNew: wasNew, isRecord: isRecord };
      },
      get: function (id) { return entries[id] || null; },
      discoveredCount: function () {
        return Object.keys(entries).filter(function (id) { return entries[id].seen > 0; }).length;
      },
      completionPct: function () {
        return Math.round(codex.discoveredCount() / SPECIES.length * 1000) / 10;
      },
      byKind: function () {
        var out = {};
        ['land', 'bird', 'fish', 'insect'].forEach(function (kind) {
          var all = speciesOfKind(kind);
          out[kind] = { total: all.length, discovered: all.filter(function (s) {
            return entries[s.id] && entries[s.id].seen > 0;
          }).length };
        });
        return out;
      },
      list: function () { /* 未发现只给栖息地线索，不剧透名字与描述 */
        return SPECIES.map(function (s) {
          var e = entries[s.id], found = !!(e && e.seen > 0);
          return { id: s.id, kind: s.kind, rarity: s.rarity, found: found,
            name: found ? s.name : '？？？', en: found ? s.en : '',
            desc: found ? s.desc : '尚未发现。栖息地：' + s.habitats.join('、'),
            habitats: s.habitats.slice(), colors: s.colors.slice(),
            seen: e ? e.seen : 0, caught: e ? e.caught : 0,
            shiny: e ? e.shiny : 0, bestKg: e ? e.bestKg : 0 };
        });
      },
      claimMilestones: function () {
        var pct = codex.completionPct(), fresh = [];
        MILESTONES.forEach(function (m) {
          if (pct >= m.pct && !claimed[m.pct]) { claimed[m.pct] = true; fresh.push({ pct: m.pct, title: m.title }); }
        });
        return fresh;
      },
      serialize: function () { return JSON.parse(JSON.stringify({ entries: entries, claimed: claimed })); }
    };
    return codex;
  }
  /* 个体生成：体长 0.65~1.5 倍浮动，重量近似与体长立方成正比，闪光 1/128。 */
  function rollIndividual(rng, sp) {
    var sizeMul = clamp(rng.gauss(1, 0.22), 0.65, 1.5);
    var size = sp.size * sizeMul, shiny = rng.chance(1 / 128);
    return { speciesId: sp.id, size: Math.round(size * 100) / 100,
      sizeMul: Math.round(sizeMul * 100) / 100,
      weightKg: Math.max(0.01, Math.round(Math.pow(size, 3) * (sp.kind === 'fish' ? 9.5 : 14) * 100) / 100),
      shiny: shiny, value: Math.round(sp.value * sizeMul * (shiny ? 2.5 : 1)),
      xp: Math.round(sp.xp * (shiny ? 2 : 1)) };
  }
  function rollFish(rng, biome, env, bait) {
    var picked = weightedPick(rng, speciesOfKind('fish'), function (s) {
      var w = spawnWeight(s, biome, env);
      if (w > 0 && bait && bait.boost) {
        if (bait.boost[s.id]) w *= bait.boost[s.id];
        if (bait.boost.rare && s.rarity >= 3) w *= bait.boost.rare;
      }
      return w;
    });
    return picked ? rollIndividual(rng, picked) : null;
  }

  /* ---------- THREE 程序化建模（可选） ----------
   * 低多边形拼装，身体朝 +X，腿/翅/尾为带枢轴 Group，动画只转枢轴。
   * 几何/材质按 key 缓存共享，dispose 统一释放；构造器缺失返回 null。 */
  function makeRenderCtx(THREE) {
    if (!THREE || typeof THREE.Group !== 'function' || typeof THREE.Mesh !== 'function') return null;
    return { THREE: THREE, geo: {}, mat: {} };
  }
  function geoFor(ctx, key, make) {
    if (!ctx.geo[key]) { try { ctx.geo[key] = make(); } catch (e) { return null; } }
    return ctx.geo[key];
  }
  function matFor(ctx, color, opacity, emissive) {
    var key = color + '|' + (opacity == null ? 1 : opacity) + '|' + (emissive || 0);
    if (!ctx.mat[key]) {
      var THREE = ctx.THREE, params = { color: color, flatShading: true };
      if (opacity != null && opacity < 1) {
        params.transparent = true; params.opacity = opacity; params.side = THREE.DoubleSide;
      }
      var Mat = THREE.MeshStandardMaterial || THREE.MeshLambertMaterial || THREE.MeshBasicMaterial;
      try {
        ctx.mat[key] = new Mat(params);
        if (emissive && ctx.mat[key].emissive) {
          ctx.mat[key].emissive.setHex(emissive); ctx.mat[key].emissiveIntensity = 0.55;
        }
      } catch (e) { return null; }
    }
    return ctx.mat[key];
  }
  function geos(ctx) {
    var T = ctx.THREE;
    return {
      sphere: geoFor(ctx, 'sphere', function () { return new T.SphereGeometry(0.5, 10, 8); }),
      box: geoFor(ctx, 'box', function () { return new T.BoxGeometry(1, 1, 1); }),
      cone: geoFor(ctx, 'cone', function () { return new T.ConeGeometry(0.5, 1, 8); }),
      cyl: geoFor(ctx, 'cyl', function () { return new T.CylinderGeometry(0.5, 0.42, 1, 7); })
    };
  }
  /* 在 parent 下加一个零件并返回它（方便接着设 rotation）；零件缺失静默跳过。 */
  function add(ctx, parent, geo, mat, x, y, z, sx, sy, sz) {
    if (!geo || !mat || !parent) return null;
    var m = new ctx.THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.scale.set(sx == null ? 1 : sx, sy == null ? 1 : sy, sz == null ? 1 : sz);
    m.castShadow = true;
    parent.add(m);
    return m;
  }
  function addEyes(ctx, G, head, s, dark) {
    [-1, 1].forEach(function (side) {
      add(ctx, head, G.sphere, dark, s * 0.34, s * 0.1, side * s * 0.3, s * 0.14, s * 0.14, s * 0.14);
    });
  }
  function buildLand(ctx, G, sp, mats, s) {
    var g = new ctx.THREE.Group(), legs = [], bodyY = s * 0.78;
    var body = add(ctx, g, G.sphere, mats.main, 0, bodyY, 0, s * 1.7, s * 0.95, s * 0.9);
    add(ctx, g, G.sphere, mats.belly, s * 0.05, bodyY - s * 0.18, 0, s * 1.45, s * 0.7, s * 0.78);
    var head = new ctx.THREE.Group();
    head.position.set(s * 0.95, bodyY + s * 0.32, 0); g.add(head);
    add(ctx, head, G.sphere, mats.main, 0, 0, 0, s * 0.72, s * 0.62, s * 0.58);
    var snout = add(ctx, head, G.cone, mats.belly, s * 0.42, -s * 0.08, 0, s * 0.34, s * 0.55, s * 0.34);
    if (snout) snout.rotation.z = -Math.PI / 2;
    addEyes(ctx, G, head, s, mats.dark);
    [-1, 1].forEach(function (side) { /* 特征件：鹿/羊角、猪獠牙、蛙眼柄、其余尖耳 */
      var f = null;
      if (sp.id === 'ember-deer' || sp.id === 'highland-goat') {
        f = add(ctx, head, G.cone, mats.accent, -s * 0.08, s * 0.55, side * s * 0.26, s * 0.16, s * 0.95, s * 0.16);
        if (f) f.rotation.x = side * 0.5;
      } else if (sp.id === 'cinder-boar') {
        f = add(ctx, head, G.cone, mats.belly, s * 0.5, -s * 0.22, side * s * 0.2, s * 0.12, s * 0.4, s * 0.12);
        if (f) f.rotation.z = -0.5;
      } else if (sp.id === 'marsh-frog') {
        add(ctx, head, G.sphere, mats.accent, s * 0.12, s * 0.34, side * s * 0.24, s * 0.26, s * 0.26, s * 0.26);
      } else {
        f = add(ctx, head, G.cone, mats.main, -s * 0.12, s * 0.42, side * s * 0.24, s * 0.3, s * 0.62, s * 0.18);
        if (f) f.rotation.x = side * 0.25;
      }
    });
    var legLen = sp.id === 'marsh-frog' ? s * 0.4 : s * 0.78;
    [[0.55, 0.3], [0.55, -0.3], [-0.55, 0.3], [-0.55, -0.3]].forEach(function (p) {
      var hip = new ctx.THREE.Group();
      hip.position.set(s * p[0], bodyY - s * 0.25, s * p[1]); g.add(hip);
      add(ctx, hip, G.cyl, mats.main, 0, -legLen / 2, 0, s * 0.2, legLen, s * 0.2);
      legs.push(hip);
    });
    var tail = new ctx.THREE.Group();
    tail.position.set(-s * 0.85, bodyY + s * 0.15, 0); g.add(tail);
    var tm = add(ctx, tail, G.cone, sp.id === 'ash-fox' ? mats.accent : mats.main,
      -s * 0.3, s * 0.08, 0, s * 0.3, s * 0.85, s * 0.3);
    if (tm) tm.rotation.z = Math.PI / 2.4;
    return { group: g, head: head, legs: legs, wings: [], tail: tail, body: body };
  }
  function buildBird(ctx, G, sp, mats, s) {
    var g = new ctx.THREE.Group(), wings = [];
    var body = add(ctx, g, G.sphere, mats.main, 0, 0, 0, s * 1.5, s * 0.85, s * 0.8);
    add(ctx, g, G.sphere, mats.belly, s * 0.22, -s * 0.14, 0, s * 1.05, s * 0.65, s * 0.68);
    var neck = sp.id === 'lake-heron' ? s * 0.85 : s * 0.28;
    if (sp.id === 'lake-heron') {
      var nm = add(ctx, g, G.cyl, mats.main, s * 0.45, neck / 2, 0, s * 0.22, neck, s * 0.22);
      if (nm) nm.rotation.z = -0.35;
    }
    var head = new ctx.THREE.Group();
    head.position.set(s * 0.72, neck, 0); g.add(head);
    add(ctx, head, G.sphere, mats.main, 0, 0, 0, s * 0.58, s * 0.52, s * 0.5);
    var beak = add(ctx, head, G.cone, mats.accent, s * 0.45, -s * 0.03, 0,
      s * 0.2, s * (sp.id === 'lake-heron' ? 1.1 : 0.55), s * 0.2);
    if (beak) beak.rotation.z = -Math.PI / 2;
    addEyes(ctx, G, head, s * 0.85, mats.dark);
    [-1, 1].forEach(function (side) {
      var shoulder = new ctx.THREE.Group();
      shoulder.position.set(s * 0.05, s * 0.22, side * s * 0.32); g.add(shoulder);
      add(ctx, shoulder, G.box, mats.main, -s * 0.12, 0, side * s * 0.85, s * 1.05, s * 0.07, s * 1.7);
      wings.push(shoulder);
    });
    var tail = new ctx.THREE.Group();
    tail.position.set(-s * 0.72, 0, 0); g.add(tail);
    add(ctx, tail, G.box, mats.accent, -s * 0.4, 0, 0, s * 0.85, s * 0.06, s * 0.6);
    return { group: g, head: head, legs: [], wings: wings, tail: tail, body: body };
  }
  function buildFish(ctx, G, sp, mats, s) {
    var g = new ctx.THREE.Group(), lng = sp.id === 'crater-eel' ? 2.6 : 1.6;
    var body = add(ctx, g, G.sphere, mats.main, 0, 0, 0, s * lng, s * 0.72, s * 0.42);
    add(ctx, g, G.sphere, mats.belly, s * 0.08, -s * 0.16, 0, s * (lng - 0.35), s * 0.45, s * 0.36);
    add(ctx, g, G.cone, mats.accent, -s * 0.1, s * 0.42, 0, s * 0.55, s * 0.5, s * 0.1);
    var tail = new ctx.THREE.Group();
    tail.position.set(-s * lng * 0.48, 0, 0); g.add(tail);
    var fin = add(ctx, tail, G.cone, mats.accent, -s * 0.34, 0, 0, s * 0.75, s * 0.85, s * 0.1);
    if (fin) fin.rotation.z = Math.PI / 2;
    var head = new ctx.THREE.Group();
    head.position.set(s * lng * 0.38, s * 0.06, 0); g.add(head);
    addEyes(ctx, G, head, s * 0.8, mats.dark);
    if (sp.id === 'marsh-catfish') [-1, 1].forEach(function (side) {
      var w = add(ctx, head, G.cyl, mats.belly, s * 0.45, -s * 0.12, side * s * 0.3, s * 0.05, s * 0.8, s * 0.05);
      if (w) { w.rotation.z = Math.PI / 2.3; w.rotation.y = side * 0.5; }
    });
    return { group: g, head: head, legs: [], wings: [], tail: tail, body: body };
  }
  function buildInsect(ctx, G, sp, mats, s) {
    var g = new ctx.THREE.Group(), wings = [], lng = sp.id === 'jade-dragonfly' ? 2.4 : 1.15;
    var body = add(ctx, g, G.sphere, mats.main, 0, 0, 0, s * lng, s * 0.55, s * 0.55);
    var head = new ctx.THREE.Group();
    head.position.set(s * lng * 0.55, s * 0.08, 0); g.add(head);
    add(ctx, head, G.sphere, mats.accent, 0, 0, 0, s * 0.5, s * 0.48, s * 0.52);
    addEyes(ctx, G, head, s * 0.7, mats.dark);
    [-1, 1].forEach(function (side) {
      var a = add(ctx, head, G.cyl, mats.dark, s * 0.3, s * 0.32, side * s * 0.18, s * 0.045, s * 0.75, s * 0.045);
      if (a) { a.rotation.z = -0.7; a.rotation.x = side * 0.4; }
    });
    var wingMat = sp.diet === 'nectar' ? mats.accent : matFor(ctx, sp.colors[1], 0.55);
    [-1, 1].forEach(function (side) {
      var shoulder = new ctx.THREE.Group();
      shoulder.position.set(0, s * 0.22, side * s * 0.14); g.add(shoulder);
      add(ctx, shoulder, G.sphere, wingMat, -s * 0.15, 0, side * s * 0.85, s * 1.15, s * 0.06, s * 1.55);
      wings.push(shoulder);
    });
    var tail = new ctx.THREE.Group();
    tail.position.set(-s * lng * 0.5, 0, 0); g.add(tail);
    if (sp.id === 'lantern-beetle') {
      add(ctx, tail, G.sphere, matFor(ctx, sp.colors[2], null, sp.colors[2]),
        -s * 0.18, -s * 0.05, 0, s * 0.42, s * 0.42, s * 0.42);
    }
    return { group: g, head: head, legs: [], wings: wings, tail: tail, body: body };
  }
  function buildMesh(ctx, sp, sizeMul, shiny) {
    if (!ctx) return null;
    try {
      var c = sp.colors, G = geos(ctx);
      var mats = { main: matFor(ctx, shiny ? c[2] : c[0], null, shiny ? c[2] : 0),
        belly: matFor(ctx, c[1]), accent: matFor(ctx, shiny ? c[0] : c[2]),
        dark: matFor(ctx, 0x1c1a18) };
      if (!mats.main || !mats.belly || !G.sphere) return null;
      var s = Math.max(0.08, sp.size) * (sizeMul || 1);
      if (sp.kind === 'land') return buildLand(ctx, G, sp, mats, s);
      if (sp.kind === 'bird') return buildBird(ctx, G, sp, mats, s);
      if (sp.kind === 'fish') return buildFish(ctx, G, sp, mats, s);
      return buildInsect(ctx, G, sp, mats, s);
    } catch (e) { return null; }
  }

  /* ---------- 主实例 ---------- */
  function create(THREE, scene, opts) {
    opts = (opts && typeof opts === 'object') ? opts : {};
    var rng = createRng(opts.seed == null ? 20261224 : opts.seed);
    var biomes = Array.isArray(opts.biomes) && opts.biomes.length ? opts.biomes : BIOMES;
    var groundHeight = typeof opts.groundHeight === 'function' ? opts.groundHeight : function () { return 0; };
    var waterLevel = isNum(opts.waterLevel) ? opts.waterLevel : 0.4;
    var density = isNum(opts.density) ? clamp(opts.density, 0.2, 3) : 1;
    var targets = { land: 14, bird: 10, fish: 12, insect: 14 };
    if (opts.population && typeof opts.population === 'object') {
      Object.keys(targets).forEach(function (k) {
        if (isNum(opts.population[k])) targets[k] = Math.max(0, opts.population[k] | 0);
      });
    }
    Object.keys(targets).forEach(function (k) { targets[k] = Math.round(targets[k] * density); });
    var spawnMin = isNum(opts.spawnMin) ? opts.spawnMin : 16;
    var spawnMax = isNum(opts.spawnMax) ? opts.spawnMax : 58;
    var despawnDist = isNum(opts.despawnDist) ? opts.despawnDist : 95;
    var discoverRadius = isNum(opts.discoverRadius) ? opts.discoverRadius : 17;
    var renderCtx = makeRenderCtx(THREE);
    var hasScene = !!(scene && typeof scene.add === 'function');
    var codex = createCodex(opts.codex || null);
    var entities = [], nextId = 1, elapsed = 0, disposed = false;
    var env = { timeOfDay: 10, weather: 'clear', season: 'spring', playerSpeed: 0 };
    var playerPos = { x: 0, y: 0, z: 0 };
    if (opts.playerStart && isNum(opts.playerStart.x)) {
      playerPos.x = opts.playerStart.x;
      playerPos.z = isNum(opts.playerStart.z) ? opts.playerStart.z : 0;
    }
    var spawnTimer = 0, ecologyTimer = 0, ecologyHistory = [];
    var stats = { spawned: 0, despawned: 0, hunted: 0, caughtFish: 0, caughtInsects: 0, escaped: 0 };
    function emit(name, a, b) {
      if (typeof opts[name] === 'function') { try { opts[name](a, b); } catch (e) { /* 回调出错不拖垮循环 */ } }
    }
    function countKind(kind) {
      var n = 0;
      for (var i = 0; i < entities.length; i++) if (entities[i].species.kind === kind) n++;
      return n;
    }
    function groundY(x, z) { var g = groundHeight(x, z); return isNum(g) ? g : 0; }
    function baseY(sp, x, z) {
      var g = groundY(x, z);
      if (sp.kind === 'fish') return Math.min(g + 0.35, waterLevel - 0.25);
      if (sp.kind === 'bird') return g + rng.range(6, 15);
      if (sp.kind === 'insect') return g + rng.range(0.7, 2.2);
      return g;
    }
    function makeEntity(sp, x, z) {
      var ind = rollIndividual(rng, sp);
      var e = { id: nextId++, species: sp, speciesId: sp.id,
        pos: { x: x, y: baseY(sp, x, z), z: z }, home: { x: x, z: z },
        heading: rng.range(0, Math.PI * 2), speed: 0, state: 'wander',
        stateT: rng.range(1, 4), phase: rng.range(0, Math.PI * 2),
        energy: rng.range(0.55, 1), hunger: rng.range(0, 0.6),
        sizeMul: ind.sizeMul, shiny: ind.shiny, discovered: false,
        target: null, preyId: null, mesh: null, parts: null, altitude: 0 };
      e.altitude = e.pos.y - groundY(x, z);
      if (renderCtx && hasScene) {
        e.parts = buildMesh(renderCtx, sp, e.sizeMul, e.shiny);
        if (e.parts) {
          e.mesh = e.parts.group;
          e.mesh.position.set(e.pos.x, e.pos.y, e.pos.z);
          scene.add(e.mesh);
        }
      }
      entities.push(e); stats.spawned++;
      return e;
    }
    /* 环带采样：先定点再按该点生态区抽物种，鹿不刷进湖心、鱼不刷上草甸。 */
    function trySpawn(kind) {
      var best = null;
      for (var attempt = 0; attempt < 7; attempt++) {
        var ang = rng.range(0, Math.PI * 2), r = rng.range(spawnMin, spawnMax);
        var x = playerPos.x + Math.cos(ang) * r, z = playerPos.z + Math.sin(ang) * r;
        var biome = sampleBiome(biomes, x, z);
        var sp = weightedPick(rng, speciesOfKind(kind), function (s) { return spawnWeight(s, biome, env); });
        if (!sp) continue;
        var w = spawnWeight(sp, biome, env);
        if (!best || w > best.w) best = { species: sp, x: x, z: z, w: w };
        if (w > 40) break;
      }
      return best ? makeEntity(best.species, best.x, best.z) : null;
    }
    function removeEntity(e, reason) {
      var idx = entities.indexOf(e);
      if (idx >= 0) entities.splice(idx, 1);
      if (e.mesh && hasScene && typeof scene.remove === 'function') scene.remove(e.mesh);
      e.mesh = null; e.parts = null;
      if (reason === 'despawn') stats.despawned++;
    }
    function maintainPopulation(dt) {
      spawnTimer -= dt;
      if (spawnTimer > 0) return;
      spawnTimer = 0.6;
      ['land', 'bird', 'fish', 'insect'].forEach(function (kind) {
        var missing = targets[kind] - countKind(kind);
        for (var i = 0; i < Math.min(3, missing); i++) trySpawn(kind); /* 每轮限补，防传送后一帧刷满 */
      });
    }
    function nearestEntity(x, z, filter, maxDist) {
      var best = null, bestD = maxDist * maxDist;
      for (var i = 0; i < entities.length; i++) {
        var e = entities[i];
        if (filter && !filter(e)) continue;
        var d = dist2(x, z, e.pos.x, e.pos.z);
        if (d < bestD) { bestD = d; best = e; }
      }
      return best;
    }
    function isPreyOf(pred, other) {
      if (pred.species.diet !== 'carnivore' || other.species.diet === 'carnivore') return false;
      if (other.species.size > pred.species.size * 1.25) return false;
      return pred.species.kind === other.species.kind ||
        (pred.species.kind === 'bird' && other.species.kind === 'insect');
    }
    function pickWanderTarget(e) {
      var leash = e.species.kind === 'fish' ? 16 : (e.species.kind === 'insect' ? 11 : 34);
      for (var i = 0; i < 5; i++) {
        var ang = rng.range(0, Math.PI * 2), r = rng.range(4, leash);
        var x = e.home.x + Math.cos(ang) * r, z = e.home.z + Math.sin(ang) * r;
        if (spawnWeight(e.species, sampleBiome(biomes, x, z), env) > 0) return { x: x, z: z };
      }
      return { x: e.home.x, z: e.home.z };
    }
    function setState(e, state, dur) { e.state = state; e.stateT = isNum(dur) ? dur : rng.range(2, 5); }
    function findPrey(e) {
      for (var i = 0; i < entities.length; i++) if (entities[i].id === e.preyId) return entities[i];
      return null;
    }
    /* 单帧决策：感知（玩家/天敌/猎物）→ 状态机；移动积分在 updateEntity。 */
    function decide(e, dt) {
      var sp = e.species;
      e.stateT -= dt;
      e.hunger = clamp(e.hunger + dt * 0.004, 0, 1);
      var dPlayer = Math.sqrt(dist2(e.pos.x, e.pos.z, playerPos.x, playerPos.z));
      var threat = (sp.diet !== 'carnivore' || sp.kind === 'insect')
        ? nearestEntity(e.pos.x, e.pos.z, function (o) { return o !== e && isPreyOf(o, e); }, 15) : null;
      var scared = dPlayer < sp.fleeRadius && (env.playerSpeed > 1.2 || dPlayer < sp.fleeRadius * 0.45);
      if ((threat || scared) && e.state !== 'flee') {
        var from = threat ? threat.pos : playerPos;
        e.heading = Math.atan2(e.pos.z - from.z, e.pos.x - from.x) + rng.range(-0.5, 0.5);
        e.target = null; setState(e, 'flee', rng.range(1.6, 3));
        return;
      }
      if (e.state === 'flee') {
        if (e.stateT <= 0 && !threat && dPlayer > sp.fleeRadius * 1.4) {
          setState(e, 'wander'); e.target = pickWanderTarget(e);
        }
        return;
      }
      if (sp.diet === 'carnivore' && e.hunger > 0.45 && sp.kind !== 'insect' && e.state !== 'chase') {
        var prey = nearestEntity(e.pos.x, e.pos.z, function (o) { return o !== e && isPreyOf(e, o); }, 26);
        if (prey) { e.preyId = prey.id; setState(e, 'chase', 6); return; }
      }
      if (e.state === 'chase') {
        if (!findPrey(e) || e.stateT <= 0) {
          e.preyId = null; setState(e, 'wander'); e.target = pickWanderTarget(e);
        }
        return;
      }
      if (!isActiveAt(sp, env.timeOfDay) && sp.kind === 'land' && rng.chance(dt * 0.05)) {
        setState(e, 'rest', rng.range(6, 14)); return;
      }
      if (e.stateT > 0) return;
      var roll = rng.next();
      if (sp.diet === 'herbivore' && roll < 0.45) setState(e, 'graze', rng.range(3, 7));
      else if (sp.kind === 'insect' && roll < 0.4) setState(e, 'perch', rng.range(2, 5));
      else if (roll < 0.22) setState(e, 'idle', rng.range(1.5, 4));
      else { setState(e, 'wander', rng.range(4, 9)); e.target = pickWanderTarget(e); }
    }
    function desiredSpeed(e) {
      var base = e.species.speed;
      if (e.state === 'flee') return base * 1.25;
      if (e.state === 'chase') return base * 1.15;
      if (e.state === 'wander') return base * (e.species.kind === 'land' ? 0.32 : 0.55);
      if (e.state === 'graze') return base * 0.06;
      return 0;
    }
    /* 群聚：同种 12 米内分离+聚合，只算近邻避免全图 O(n^2)。 */
    function flockSteer(e) {
      if (e.species.kind === 'land') return 0;
      var cx = 0, cz = 0, n = 0, sx = 0, sz = 0;
      for (var i = 0; i < entities.length; i++) {
        var o = entities[i];
        if (o === e || o.speciesId !== e.speciesId) continue;
        var d2 = dist2(e.pos.x, e.pos.z, o.pos.x, o.pos.z);
        if (d2 > 144 || d2 === 0) continue;
        cx += o.pos.x; cz += o.pos.z; n++;
        if (d2 < 4) { sx += e.pos.x - o.pos.x; sz += e.pos.z - o.pos.z; }
      }
      if (!n) return 0;
      var want = Math.atan2(cz / n - e.pos.z + sz * 2, cx / n - e.pos.x + sx * 2);
      return clamp(angleDiff(e.heading, want), -1, 1) * 0.35;
    }
    function updateEntity(e, dt) {
      decide(e, dt);
      var sp = e.species;
      if (e.state === 'chase' && e.preyId != null) {
        var prey = findPrey(e);
        if (prey) {
          e.target = { x: prey.pos.x, z: prey.pos.z };
          if (dist2(e.pos.x, e.pos.z, prey.pos.x, prey.pos.z) < 1.7) {
            removeEntity(prey, 'hunted'); stats.hunted++;
            e.hunger = 0; e.energy = clamp(e.energy + 0.35, 0, 1); e.preyId = null;
            setState(e, 'idle', rng.range(3, 6));
            emit('onHunt', e.species, prey.species);
          }
        }
      }
      if (e.target && (e.state === 'wander' || e.state === 'chase')) {
        e.heading = angleLerp(e.heading,
          Math.atan2(e.target.z - e.pos.z, e.target.x - e.pos.x), clamp(dt * 2.2, 0, 1));
        if (e.state === 'wander' && dist2(e.pos.x, e.pos.z, e.target.x, e.target.z) < 2.2) {
          e.target = null;
          setState(e, sp.diet === 'herbivore' ? 'graze' : 'idle', rng.range(2, 5));
        }
      }
      e.heading += flockSteer(e) * dt;
      if (sp.kind === 'insect' && e.state === 'wander') {
        e.heading += Math.sin(elapsed * 2.7 + e.phase) * dt * 1.6; /* 蝶式飘移 */
      }
      e.speed = lerp(e.speed, desiredSpeed(e), clamp(dt * 3, 0, 1));
      e.pos.x += Math.cos(e.heading) * e.speed * dt;
      e.pos.z += Math.sin(e.heading) * e.speed * dt;
      var g = groundY(e.pos.x, e.pos.z), targetY;
      if (sp.kind === 'fish') targetY = Math.min(g + 0.4, waterLevel - 0.3) + Math.sin(elapsed * 1.3 + e.phase) * 0.12;
      else if (sp.kind === 'bird') targetY = g + clamp(e.altitude, 4, 18) + Math.sin(elapsed * 0.7 + e.phase) * 1.1;
      else if (sp.kind === 'insect') targetY = e.state === 'perch' ? g + 0.55 : g + 1.1 + Math.sin(elapsed * 3.1 + e.phase) * 0.35;
      else targetY = g;
      e.pos.y = lerp(e.pos.y, targetY, clamp(dt * 2.5, 0, 1));
      if (e.state === 'graze') {
        e.energy = clamp(e.energy + dt * 0.02, 0, 1);
        e.hunger = clamp(e.hunger - dt * 0.03, 0, 1);
      }
      e.phase += dt * (2 + e.speed * 1.7);
      if (!e.discovered && dist2(e.pos.x, e.pos.z, playerPos.x, playerPos.z) < discoverRadius * discoverRadius) {
        e.discovered = true;
        if (codex.discover(e.speciesId, elapsed)) emit('onDiscover', e.species, codex.get(e.speciesId));
      }
      syncMesh(e);
    }
    function syncMesh(e) {
      if (!e.mesh || !e.parts) return;
      var sp = e.species;
      e.mesh.position.set(e.pos.x, e.pos.y, e.pos.z);
      e.mesh.rotation.y = -e.heading;
      var moving = clamp(e.speed / Math.max(0.5, sp.speed), 0, 1.3);
      e.parts.legs.forEach(function (leg, i) { /* 对角步态 */
        leg.rotation.z = Math.sin(e.phase + ((i === 0 || i === 3) ? 0 : Math.PI)) * 0.55 * moving;
      });
      e.parts.wings.forEach(function (wing, i) {
        wing.rotation.x = (i === 0 ? -1 : 1) *
          Math.sin(elapsed * (sp.kind === 'insect' ? 34 : 9) + e.phase) *
          (sp.kind === 'insect' ? 0.95 : 0.75) * (e.state === 'perch' ? 0.12 : 1);
      });
      if (e.parts.tail) {
        e.parts.tail.rotation.y = sp.kind === 'fish'
          ? Math.sin(e.phase * 1.6) * 0.55 : Math.sin(elapsed * 2.2 + e.phase) * 0.25;
      }
      if (e.parts.head) {
        e.parts.head.rotation.z = e.state === 'graze'
          ? 0.65 + Math.sin(elapsed * 1.4 + e.phase) * 0.12
          : Math.sin(elapsed * 0.9 + e.phase) * 0.06;
      }
      if (sp.kind === 'land') e.mesh.position.y += Math.abs(Math.sin(e.phase)) * 0.05 * moving;
    }

    /* ---------- 钓鱼 ----------
     * idle → waiting → bite（窗口内 reel）→ caught/escaped → idle。
     * 抛竿即按生态区/时段/饵抽好这条鱼，等待随稀有度拉长；收竿力度有甜区，
     * 鱼越大越稀有甜区越靠高力度且越窄，竿越好越宽——操作与装备都有意义。 */
    var fishing = { state: 'idle', timer: 0, fish: null, bait: null, rod: null, biomeId: null };
    function endFishing(result) {
      fishing = { state: 'idle', timer: 0, fish: null, bait: null, rod: null, biomeId: null };
      return result;
    }
    function castFishing(baitId, rodId, atPos) {
      if (fishing.state !== 'idle') return { ok: false, reason: 'already-fishing', state: fishing.state };
      var bait = findById(BAITS, baitId) || BAITS[0];
      var rod = findById(RODS, rodId) || RODS[0];
      var px = atPos && isNum(atPos.x) ? atPos.x : playerPos.x;
      var pz = atPos && isNum(atPos.z) ? atPos.z : playerPos.z;
      var biome = sampleBiome(biomes, px, pz);
      if (!biome || biome.water < 0.15) return { ok: false, reason: 'no-water', biomeId: biome && biome.id };
      var fish = rollFish(rng, biome, env, bait);
      if (!fish) return { ok: false, reason: 'no-fish', biomeId: biome.id };
      var sp = speciesById(fish.speciesId);
      fishing = { state: 'waiting', fish: fish, bait: bait, rod: rod, biomeId: biome.id,
        timer: clamp(rng.gauss(4.5 + sp.rarity * 1.6, 1.8), 1.2, 16) / bait.biteSpeed };
      return { ok: true, state: 'waiting', biomeId: biome.id, baitId: bait.id, rodId: rod.id };
    }
    function updateFishing(dt) {
      if (fishing.state === 'waiting') {
        fishing.timer -= dt;
        if (fishing.timer <= 0) {
          fishing.state = 'bite'; fishing.timer = fishing.rod.reelWindow;
          emit('onBite', speciesById(fishing.fish.speciesId), fishing);
        }
      } else if (fishing.state === 'bite') {
        fishing.timer -= dt;
        if (fishing.timer <= 0) {
          stats.escaped++;
          var sp = speciesById(fishing.fish.speciesId);
          endFishing(null); emit('onEscape', sp, { reason: 'too-late' });
        }
      }
    }
    function landFish(fish, lucky) {
      var sp = speciesById(fish.speciesId);
      var record = codex.recordCatch(fish.speciesId,
        { now: elapsed, shiny: fish.shiny, weightKg: fish.weightKg, size: fish.size });
      stats.caughtFish++;
      var result = { ok: true, species: sp, speciesId: fish.speciesId, size: fish.size,
        weightKg: fish.weightKg, shiny: fish.shiny, value: fish.value, xp: fish.xp,
        isNew: record.isNew, isRecord: record.isRecord, lucky: !!lucky,
        milestones: codex.claimMilestones() };
      endFishing(null); emit('onCatch', result, sp);
      if (result.isNew) emit('onDiscover', sp, codex.get(fish.speciesId));
      return result;
    }
    function reelFishing(power) {
      if (fishing.state === 'idle') return { ok: false, reason: 'not-fishing' };
      var sp = speciesById(fishing.fish.speciesId);
      if (fishing.state === 'waiting') { /* 提前收竿多半惊鱼 */
        if (rng.chance(0.75)) { stats.escaped++; return endFishing({ ok: false, reason: 'too-early', speciesId: sp.id }); }
        return { ok: false, reason: 'no-bite-yet', state: 'waiting' };
      }
      var p = isNum(power) ? clamp(power, 0, 1) : 0.6;
      var center = clamp(0.34 + sp.rarity * 0.09 + (fishing.fish.sizeMul - 1) * 0.25, 0.2, 0.92);
      var halfWidth = 0.1 + fishing.rod.power * 0.16 - sp.rarity * 0.012;
      var off = Math.abs(p - center);
      if (off <= halfWidth) return landFish(fishing.fish, false);
      var escapeChance = clamp(0.35 + (off - halfWidth) * 1.8 - fishing.rod.power * 0.2, 0.1, 0.95);
      if (rng.chance(escapeChance)) {
        stats.escaped++;
        return endFishing({ ok: false, reason: p < center ? 'too-weak' : 'line-snapped',
          speciesId: sp.id, sweetSpot: Math.round(center * 100) / 100 });
      }
      return landFish(fishing.fish, true); /* 力度偏了但硬拽上来 */
    }
    /* ---------- 捕虫与互动 ---------- */
    function catchInsect(atPos, radius, netId) {
      var net = findById(NETS, netId) || NETS[1];
      var px = atPos && isNum(atPos.x) ? atPos.x : playerPos.x;
      var pz = atPos && isNum(atPos.z) ? atPos.z : playerPos.z;
      var target = nearestEntity(px, pz, function (e) { return e.species.kind === 'insect'; },
        isNum(radius) ? radius : net.radius);
      if (!target) return { ok: false, reason: 'no-insect-nearby' };
      var sp = target.species;
      var chance = clamp(0.62 + net.catchBonus - sp.rarity * 0.07 - sp.speed * 0.035 +
        (target.state === 'perch' ? 0.18 : 0), 0.08, 0.95);
      if (!rng.chance(chance)) { /* 失手惊飞 */
        target.heading = Math.atan2(target.pos.z - pz, target.pos.x - px);
        target.speed = sp.speed * 1.6; setState(target, 'flee', 2.2); stats.escaped++;
        return { ok: false, reason: 'missed', speciesId: sp.id, chance: Math.round(chance * 100) / 100 };
      }
      var size = Math.round(sp.size * target.sizeMul * 100) / 100, shiny = target.shiny;
      removeEntity(target, 'caught');
      var record = codex.recordCatch(sp.id, { now: elapsed, shiny: shiny, size: size });
      stats.caughtInsects++;
      var result = { ok: true, species: sp, speciesId: sp.id, size: size, shiny: shiny,
        value: Math.round(sp.value * (shiny ? 2.5 : 1)), xp: sp.xp,
        isNew: record.isNew, milestones: codex.claimMilestones() };
      emit('onCatch', result, sp);
      if (result.isNew) emit('onDiscover', sp, codex.get(sp.id));
      return result;
    }
    function scareAt(x, z, radius) { /* 挥砍/爆炸/落雷：半径内四散 */
      var r = isNum(radius) ? radius : 10, n = 0;
      entities.forEach(function (e) {
        if (dist2(e.pos.x, e.pos.z, x, z) <= r * r) {
          e.heading = Math.atan2(e.pos.z - z, e.pos.x - x) + rng.range(-0.4, 0.4);
          setState(e, 'flee', rng.range(1.8, 3.2)); n++;
        }
      });
      return n;
    }
    /* ---------- 生态健康 ----------
     * 多样性+种群充盈+捕食比+饥饿综合 0~100；狂抓昆虫、狼群过剩都会拉低，
     * 主游戏可据此调刷怪与物价，图鉴页可画趋势。 */
    function computeEcology() {
      var present = {}, predators = 0, prey = 0, hungerSum = 0;
      entities.forEach(function (e) {
        present[e.speciesId] = true; hungerSum += e.hunger;
        if (e.species.diet === 'carnivore') predators++;
        else if (e.species.kind !== 'fish') prey++;
      });
      var diversity = Object.keys(present).length / SPECIES.length;
      var totalTarget = targets.land + targets.bird + targets.fish + targets.insect;
      var fullness = totalTarget ? clamp(entities.length / totalTarget, 0, 1) : 0;
      var ratioScore = 1 - clamp(Math.abs((prey ? predators / prey : 0) - 0.32) / 0.5, 0, 1);
      var avgHunger = entities.length ? hungerSum / entities.length : 0;
      var score = Math.round(clamp(diversity * 38 + fullness * 30 + ratioScore * 20 + (1 - avgHunger) * 12, 0, 100));
      return { score: score, grade: score >= 80 ? '繁盛' : score >= 60 ? '健康' : score >= 40 ? '脆弱' : '濒危',
        diversity: Math.round(diversity * 100) / 100, population: entities.length,
        targetPopulation: totalTarget, predators: predators, prey: prey,
        avgHunger: Math.round(avgHunger * 100) / 100, speciesPresent: Object.keys(present).length };
    }
    /* 开局铺一轮种群（内侧也允许，出生点周围不空）。 */
    (function seedPopulation() {
      var savedMin = spawnMin;
      spawnMin = Math.min(8, spawnMin);
      ['land', 'bird', 'fish', 'insect'].forEach(function (kind) {
        for (var i = 0; i < targets[kind]; i++) trySpawn(kind);
      });
      spawnMin = savedMin;
    })();
    function update(dt, elapsedSeconds, player, envIn) {
      if (disposed) return;
      dt = isNum(dt) ? clamp(dt, 0, 0.1) : 0.016;
      elapsed = isNum(elapsedSeconds) ? elapsedSeconds : elapsed + dt;
      if (player && isNum(player.x)) {
        playerPos.x = player.x;
        playerPos.y = isNum(player.y) ? player.y : 0;
        playerPos.z = isNum(player.z) ? player.z : 0;
      }
      if (envIn && typeof envIn === 'object') {
        if (isNum(envIn.timeOfDay)) env.timeOfDay = ((envIn.timeOfDay % 24) + 24) % 24;
        if (typeof envIn.weather === 'string') env.weather = envIn.weather;
        if (typeof envIn.season === 'string') env.season = envIn.season;
        if (isNum(envIn.playerSpeed)) env.playerSpeed = envIn.playerSpeed;
      }
      maintainPopulation(dt);
      for (var i = entities.length - 1; i >= 0; i--) { /* 倒序：捕食删猎物不跳过下一只 */
        var e = entities[i];
        if (!e) continue;
        if (dist2(e.pos.x, e.pos.z, playerPos.x, playerPos.z) > despawnDist * despawnDist) {
          removeEntity(e, 'despawn'); continue;
        }
        updateEntity(e, dt);
      }
      updateFishing(dt);
      ecologyTimer -= dt;
      if (ecologyTimer <= 0) {
        ecologyTimer = 10;
        ecologyHistory.push({ t: Math.round(elapsed), score: computeEcology().score });
        if (ecologyHistory.length > 60) ecologyHistory.shift();
      }
    }
    function publicEntity(e) {
      return { id: e.id, speciesId: e.speciesId, name: e.species.name, kind: e.species.kind,
        rarity: e.species.rarity, state: e.state, shiny: e.shiny,
        x: Math.round(e.pos.x * 10) / 10, y: Math.round(e.pos.y * 10) / 10,
        z: Math.round(e.pos.z * 10) / 10,
        distance: Math.round(Math.sqrt(dist2(e.pos.x, e.pos.z, playerPos.x, playerPos.z)) * 10) / 10 };
    }
    return {
      update: update, castFishing: castFishing, reelFishing: reelFishing,
      cancelFishing: function () { return endFishing({ ok: true, state: 'idle' }); },
      getFishingState: function () {
        return { state: fishing.state, timer: Math.round(fishing.timer * 100) / 100,
          biomeId: fishing.biomeId, baitId: fishing.bait && fishing.bait.id,
          rodId: fishing.rod && fishing.rod.id };
      },
      catchInsect: catchInsect, scareAt: scareAt,
      getCodex: function () {
        return { completionPct: codex.completionPct(), discovered: codex.discoveredCount(),
          total: SPECIES.length, byKind: codex.byKind(), list: codex.list() };
      },
      getEcology: function () { var eco = computeEcology(); eco.history = ecologyHistory.slice(); return eco; },
      getNearby: function (radius) {
        var r = isNum(radius) ? radius : 30;
        return entities.filter(function (e) {
          return dist2(e.pos.x, e.pos.z, playerPos.x, playerPos.z) <= r * r;
        }).map(publicEntity).sort(function (a, b) { return a.distance - b.distance; });
      },
      getPopulation: function () {
        return { total: entities.length, land: countKind('land'), bird: countKind('bird'),
          fish: countKind('fish'), insect: countKind('insect'), targets: targets };
      },
      getState: function () {
        return { elapsed: Math.round(elapsed * 10) / 10,
          env: { timeOfDay: env.timeOfDay, weather: env.weather, season: env.season },
          biome: (sampleBiome(biomes, playerPos.x, playerPos.z) || {}).id,
          population: entities.length, fishing: fishing.state,
          codexPct: codex.completionPct(), stats: stats,
          hasRenderer: !!(renderCtx && hasScene) };
      },
      serialize: function () {
        return { codex: codex.serialize(), rngState: rng.getState(),
          stats: JSON.parse(JSON.stringify(stats)) };
      },
      restore: function (saved) {
        if (!saved || typeof saved !== 'object') return false;
        if (saved.codex) codex = createCodex(saved.codex);
        if (isNum(saved.rngState)) rng.setState(saved.rngState);
        if (saved.stats) Object.keys(stats).forEach(function (k) {
          if (isNum(saved.stats[k])) stats[k] = saved.stats[k];
        });
        return true;
      },
      dispose: function () {
        if (disposed) return;
        disposed = true;
        while (entities.length) removeEntity(entities[0], 'dispose');
        if (renderCtx) {
          Object.keys(renderCtx.geo).forEach(function (k) {
            if (renderCtx.geo[k] && renderCtx.geo[k].dispose) renderCtx.geo[k].dispose();
          });
          Object.keys(renderCtx.mat).forEach(function (k) {
            if (renderCtx.mat[k] && renderCtx.mat[k].dispose) renderCtx.mat[k].dispose();
          });
          renderCtx.geo = {}; renderCtx.mat = {};
        }
      }
    };
  }

  var api = {
    create: create, SPECIES: SPECIES, BIOMES: BIOMES, BAITS: BAITS, RODS: RODS,
    NETS: NETS, MILESTONES: MILESTONES, speciesById: speciesById,
    speciesOfKind: speciesOfKind, isActiveAt: isActiveAt,
    sampleBiome: function (x, z) { return sampleBiome(BIOMES, x, z); },
    spawnWeight: spawnWeight, createRng: createRng, createCodex: createCodex,
    rollIndividual: rollIndividual,
    rollFish: function (rng, biome, env, bait) {
      return rollFish(rng || createRng(1), biome || BIOMES[2], env || {},
        typeof bait === 'string' ? findById(BAITS, bait) : bait);
    }
  };
  root.EmberWildlife = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
