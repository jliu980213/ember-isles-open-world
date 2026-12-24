/*
 * EmberSailing —— 燃烬群岛帆船航行系统（独立模块，无外链）
 * 覆盖：风向/阵风风场、帆面物理（视风、航行角度、帆极曲线、横倾）、海流
 * （环流涡旋 + 海峡急流）、港口贸易与航线规划（Dijkstra + 利润评估）、
 * 船只升级、风暴事件、海图探索（网格迷雾 + 地标）。
 * 用法：var sailing = EmberSailing.create({ THREE: THREE, scene: scene, onEvent: fn });
 *   sailing.setTrim(0.85); sailing.setRudder(0.2); sailing.update(dt);
 *   sailing.getState(); sailing.buy('ember-ore', 5); sailing.upgrade('sail');
 * 无 THREE 时纯逻辑可测，Node 可直接 require 本文件。
 * 约定：角度弧度，0 = 正北（-Z）顺时针增大；x 东、z 南；速度节、距离海里、dt 秒。
 */
(function (root) {
  'use strict';

  /* ---------------- 基础数学 ---------------- */

  var TAU = Math.PI * 2;
  var DEG = Math.PI / 180;
  var KNOT_TO_MS = 0.514444;

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function smoothstep(a, b, x) {
    var t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  }
  function wrapAngle(a) {
    a = a % TAU;
    if (a > Math.PI) a -= TAU;
    if (a < -Math.PI) a += TAU;
    return a;
  }
  function angleDiff(a, b) { return wrapAngle(a - b); }
  /* 罗盘航向 -> 地面单位向量：北 -Z，东 +X */
  function headingVector(h) { return { x: Math.sin(h), z: -Math.cos(h) }; }
  function vectorHeading(x, z) { return Math.atan2(x, -z); }
  function dist2(ax, az, bx, bz) {
    var dx = bx - ax, dz = bz - az;
    return dx * dx + dz * dz;
  }
  function bearing(ax, az, bx, bz) { return vectorHeading(bx - ax, bz - az); }
  function compassName(heading) {
    var names = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
    var idx = Math.round(((heading % TAU) + TAU) % TAU / (Math.PI / 4)) % 8;
    return names[idx];
  }

  /* 可复现的伪随机（mulberry32），保证自测与回放一致 */
  function makeRng(seed) {
    var s = (seed >>> 0) || 1;
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      var t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* 一维值噪声：整数格点哈希 + 余弦插值，供阵风/波浪共用 */
  function hash1(n) {
    var x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  }
  function noise1(x) {
    var i = Math.floor(x), f = x - i;
    var u = f * f * (3 - 2 * f);
    return lerp(hash1(i), hash1(i + 1), u) * 2 - 1;
  }
  function fbm1(x, octaves) {
    var sum = 0, amp = 0.5, freq = 1, norm = 0;
    for (var i = 0; i < (octaves || 3); i++) {
      sum += noise1(x * freq) * amp;
      norm += amp; amp *= 0.5; freq *= 2.13;
    }
    return sum / norm;
  }

  /* ---------------- 风场 ----------------
   * 风向 direction 表示风吹向的航向（去向），与气象“来向”相反，
   * 这样与船航向直接相减即可得相对风角，避免到处取反。
   * 风场 = 基准风 + 随时间的缓慢转向（veer）+ 空间扰动 + 阵风包络。
   */
  var WIND_SCALE = [
    { max: 1, name: '无风', sea: 0 }, { max: 3, name: '软风', sea: 1 }, { max: 6, name: '轻风', sea: 2 },
    { max: 10, name: '微风', sea: 3 }, { max: 16, name: '和风', sea: 4 }, { max: 21, name: '清劲风', sea: 5 },
    { max: 27, name: '强风', sea: 6 }, { max: 33, name: '疾风', sea: 7 }, { max: 40, name: '大风', sea: 8 },
    { max: 47, name: '烈风', sea: 9 }, { max: 55, name: '狂风', sea: 10 }, { max: 63, name: '暴风', sea: 11 },
    { max: Infinity, name: '飓风', sea: 12 } ];
  function beaufort(knots) {
    for (var i = 0; i < WIND_SCALE.length; i++) {
      if (knots <= WIND_SCALE[i].max) return { force: i, name: WIND_SCALE[i].name, sea: WIND_SCALE[i].sea };
    }
    return { force: 12, name: '飓风', sea: 12 };
  }

  function createWindField(opts) {
    opts = opts || {};
    var baseDir = opts.direction != null ? opts.direction : 225 * DEG;
    var baseSpeed = opts.speed != null ? opts.speed : 12;
    var veerRate = opts.veerRate != null ? opts.veerRate : 0.004; /* rad/s 缓慢转向 */
    var gustiness = opts.gustiness != null ? opts.gustiness : 0.35;
    var seed = opts.seed != null ? opts.seed : 7;
    var manual = null; /* setWind 后锁定，null 表示自然风场 */

    function sample(x, z, t) {
      if (manual) {
        return { direction: manual.direction, speed: manual.speed,
                 gust: manual.speed, beaufort: beaufort(manual.speed) };
      }
      var veer = Math.sin(t * veerRate + seed) * 0.55 + fbm1(t * 0.01 + seed * 3.1, 3) * 0.35;
      var direction = wrapAngle(baseDir + veer + fbm1(x * 0.013 + z * 0.017 + seed, 3) * 0.28);
      var swell = 1 + fbm1(t * 0.02 + seed * 1.7, 3) * 0.3 + fbm1(x * 0.02 - z * 0.011, 2) * 0.18;
      var gustWave = Math.max(0, fbm1(t * 0.11 + x * 0.03 + seed * 5.3, 3));
      var speed = Math.max(0, baseSpeed * swell);
      var gust = speed * (1 + gustiness * gustWave * 1.6);
      return { direction: direction, speed: speed, gust: gust, beaufort: beaufort(gust) };
    }
    return {
      sample: sample,
      setWind: function (direction, speed) {
        manual = { direction: wrapAngle(direction), speed: Math.max(0, speed) };
      },
      clearWind: function () { manual = null; },
      shiftBase: function (dDir, dSpeed) {
        baseDir = wrapAngle(baseDir + dDir); baseSpeed = clamp(baseSpeed + dSpeed, 0, 60);
      },
      getBase: function () { return { direction: baseDir, speed: baseSpeed }; }
    };
  }

  /* ---------------- 帆面物理 ----------------
   * relativeAngle: 船首与真风去向的夹角绝对值，0=顺风正跑，PI=正迎风。
   * 帆极曲线 polar：各相对角下船速/风速比，迎风 35° 内为禁航区（in irons）。
   */
  var POLAR = [
    { angle: 0, ratio: 0.62 }, { angle: 30, ratio: 0.78 }, { angle: 60, ratio: 0.92 },
    { angle: 90, ratio: 1.0 }, { angle: 120, ratio: 0.88 }, { angle: 140, ratio: 0.66 },
    { angle: 155, ratio: 0.38 }, { angle: 165, ratio: 0.12 }, { angle: 180, ratio: 0 } ];
  var NO_GO = 38 * DEG; /* 禁航半角 */

  function polarRatio(relAngleAbs) {
    var deg = clamp(Math.abs(relAngleAbs) / DEG, 0, 180);
    for (var i = 1; i < POLAR.length; i++) {
      if (deg <= POLAR[i].angle) {
        var a = POLAR[i - 1], b = POLAR[i];
        return lerp(a.ratio, b.ratio, (deg - a.angle) / (b.angle - a.angle));
      }
    }
    return 0;
  }
  /* 理论船速（节）：极曲线比 * 风速，带船体极限与风速收益递减 */
  function polarSpeed(relAngleAbs, windKnots, hullFactor) {
    if (windKnots <= 0) return 0;
    var ratio = polarRatio(relAngleAbs);
    var effective = Math.pow(windKnots, 0.86) * 1.55; /* 强风边际递减 */
    var hullLimit = 14 * (hullFactor || 1);
    return Math.min(ratio * effective, hullLimit);
  }

  function pointOfSail(relAngleAbs) {
    var d = Math.abs(relAngleAbs) / DEG;
    if (d < 38) return { id: 'run', name: '顺风跑', tack: '顺风' };
    if (d < 70) return { id: 'broad-reach', name: '大角度横风', tack: '尾侧风' };
    if (d < 110) return { id: 'beam-reach', name: '正横风', tack: '横风' };
    if (d < 142) return { id: 'close-reach', name: '小角度横风', tack: '首侧风' };
    if (d < 180 - 38) return { id: 'close-hauled', name: '迎风抢风', tack: '迎风' };
    return { id: 'in-irons', name: '顶风停滞', tack: '禁航区' };
  }

  /* 最佳帆角（帆桁相对船中线张开角，0 收紧 ~ 1 全放）随相对风角变化 */
  function optimalTrim(relAngleAbs) {
    var d = Math.abs(relAngleAbs) / DEG;
    if (d >= 142) return 0.08;
    if (d >= 110) return lerp(0.55, 0.08, (d - 110) / 32);
    if (d >= 70) return lerp(0.9, 0.55, (d - 70) / 40);
    return lerp(1, 0.9, d / 70);
  }
  /* 帆面效率：偏离最佳帆角按高斯衰减；过松抖帆、过紧失速各有惩罚形态 */
  function sailEfficiency(relAngleAbs, trim) {
    var opt = optimalTrim(relAngleAbs);
    var err = clamp(trim, 0, 1) - opt;
    var sigma = err > 0 ? 0.34 : 0.22; /* 放太松比收太紧宽容 */
    var eff = Math.exp(-(err * err) / (2 * sigma * sigma));
    var luffing = err > 0.28 && Math.abs(relAngleAbs) > 100 * DEG;
    return { efficiency: clamp(eff, 0.05, 1), optimal: opt, luffing: luffing,
             stalled: err < -0.3 };
  }

  /* 视风：真风向量减船速向量；返回视风去向/风速/相对角 */
  function apparentWind(trueDir, trueKnots, heading, boatKnots) {
    var tw = headingVector(trueDir), bv = headingVector(heading);
    var ax = tw.x * trueKnots - bv.x * boatKnots;
    var az = tw.z * trueKnots - bv.z * boatKnots;
    var speed = Math.hypot(ax, az);
    var direction = speed < 1e-6 ? trueDir : vectorHeading(ax, az);
    return { direction: direction, speed: speed,
             relative: Math.abs(angleDiff(heading, direction)) };
  }

  /* 横倾角（弧度，带符号）：正横/迎风最倾，顺风几乎不倾；阵风瞬时加深 */
  function heelAngle(relSigned, windKnots, sailArea, stability) {
    var side = Math.sign(Math.sin(relSigned)) || 1;
    var exposure = Math.pow(Math.abs(Math.sin(relSigned)), 1.2);
    var pressure = Math.pow(clamp(windKnots, 0, 50) / 18, 2);
    var heel = exposure * pressure * 0.42 * (sailArea || 1) / (stability || 1);
    return side * clamp(heel, 0, 0.85);
  }

  /* ---------------- 海流 ----------------
   * 两类：环流涡旋（绕中心切向流动，边缘衰减）与海峡急流
   * （沿线段的定向流，离轴越远越弱）。叠加后截断到上限。
   */
  var GYRES = [
    { id: 'ember-gyre', name: '余烬环流', x: 0, z: 0, radius: 90, strength: 1.6, clockwise: true },
    { id: 'north-gyre', name: '北境环流', x: -70, z: -110, radius: 60, strength: 1.1, clockwise: false },
    { id: 'south-gyre', name: '南风环流', x: 80, z: 120, radius: 70, strength: 1.3, clockwise: true }
  ];
  var STREAMS = [
    { id: 'gull-strait', name: '鸥峡急流', ax: -30, az: -40, bx: 25, bz: -75, width: 14, speed: 2.4 },
    { id: 'ash-channel', name: '灰烬水道', ax: 40, az: 30, bx: 95, bz: 5, width: 16, speed: 2.0 },
    { id: 'tide-run', name: '潮汐走廊', ax: -95, az: 60, bx: -40, bz: 95, width: 18, speed: 1.8 }
  ];

  function currentAt(x, z, gyres, streams) {
    var vx = 0, vz = 0, sources = [];
    var gs = gyres || GYRES, ss = streams || STREAMS;
    for (var i = 0; i < gs.length; i++) {
      var g = gs[i];
      var dx = x - g.x, dz = z - g.z;
      var r = Math.hypot(dx, dz);
      if (r < 1e-6 || r > g.radius * 1.6) continue;
      /* 速度剖面：中心弱、中环最强、外缘衰减（类 Rankine 涡） */
      var profile = r < g.radius
        ? (r / g.radius) * 0.9 + 0.1
        : Math.max(0, 1 - (r - g.radius) / (g.radius * 0.6));
      var s = g.strength * profile * (g.clockwise ? 1 : -1);
      vx += (-dz / r) * s; vz += (dx / r) * s;
      if (profile > 0.25) sources.push(g.name);
    }
    for (var j = 0; j < ss.length; j++) {
      var st = ss[j];
      var ex = st.bx - st.ax, ez = st.bz - st.az;
      var len2 = ex * ex + ez * ez;
      var t = clamp(((x - st.ax) * ex + (z - st.az) * ez) / len2, 0, 1);
      var px = st.ax + ex * t, pz = st.az + ez * t;
      var d = Math.hypot(x - px, z - pz);
      if (d > st.width * 2.2) continue;
      var fall = Math.exp(-(d * d) / (st.width * st.width));
      var len = Math.sqrt(len2);
      vx += (ex / len) * st.speed * fall;
      vz += (ez / len) * st.speed * fall;
      if (fall > 0.3) sources.push(st.name);
    }
    var speed = Math.hypot(vx, vz);
    var cap = 4.5;
    if (speed > cap) { vx *= cap / speed; vz *= cap / speed; speed = cap; }
    return { x: vx, z: vz, speed: speed,
             direction: speed < 1e-6 ? 0 : vectorHeading(vx, vz),
             sources: sources };
  }

  /* ---------------- 港口与贸易 ----------------
   * 每港对每种货物有基准价与供需倾向：产地便宜、缺货地贵。
   * 实际价 = 基准 * 供需系数 * 时间波动 * 交易冲击（买多涨、卖多跌，缓慢回复）。
   */
  var GOODS = [
    { id: 'ember-ore', name: '余烬矿石', base: 42, bulk: 2 }, { id: 'salt', name: '海盐', base: 12, bulk: 1 },
    { id: 'timber', name: '黑松木材', base: 26, bulk: 3 }, { id: 'spice', name: '火山香料', base: 95, bulk: 1 },
    { id: 'glass', name: '熔融玻璃', base: 58, bulk: 2 }, { id: 'grain', name: '麦粮', base: 15, bulk: 2 },
    { id: 'pearl', name: '夜光珍珠', base: 160, bulk: 1 }, { id: 'rum', name: '焦糖朗姆', base: 34, bulk: 1 }
  ];
  var GOOD_BY_ID = {};
  GOODS.forEach(function (g) { GOOD_BY_ID[g.id] = g; });

  var PORTS = [
    { id: 'ashport', name: '灰港', x: -18, z: 26, faction: '灰烬商会', supply: { 'ember-ore': 0.62, 'glass': 0.8, 'spice': 1.5, 'grain': 1.35 } },
    { id: 'gullhaven', name: '鸥港', x: 34, z: -58, faction: '自由船盟', supply: { 'salt': 0.6, 'pearl': 0.85, 'timber': 1.45, 'rum': 1.3 } },
    { id: 'pinewatch', name: '松望镇', x: -88, z: -34, faction: '北境领', supply: { 'timber': 0.55, 'grain': 0.85, 'spice': 1.8, 'pearl': 1.6 } },
    { id: 'emberfall', name: '烬落城', x: 92, z: 18, faction: '熔火王庭', supply: { 'spice': 0.58, 'glass': 0.7, 'salt': 1.5, 'grain': 1.55 } },
    { id: 'tidegate', name: '潮门港', x: -64, z: 88, faction: '潮汐议会', supply: { 'grain': 0.6, 'rum': 0.75, 'ember-ore': 1.5, 'glass': 1.35 } },
    { id: 'pearlshoal', name: '珠滩', x: 58, z: 104, faction: '自由船盟', supply: { 'pearl': 0.55, 'salt': 0.8, 'timber': 1.5, 'ember-ore': 1.4 } },
    { id: 'frostquay', name: '霜码头', x: -30, z: -118, faction: '北境领', supply: { 'timber': 0.7, 'salt': 1.4, 'rum': 1.55, 'spice': 1.9 } },
    { id: 'cinderbay', name: '煤湾', x: 118, z: -66, faction: '熔火王庭', supply: { 'ember-ore': 0.7, 'rum': 0.85, 'pearl': 1.45, 'grain': 1.4 } }
  ];
  var PORT_BY_ID = {};
  PORTS.forEach(function (p) { PORT_BY_ID[p.id] = p; });

  /* 航线图：相邻港连边，权重为距离；未列出的港口对需中转 */
  var ROUTE_EDGES = [
    ['ashport', 'gullhaven'], ['ashport', 'pinewatch'], ['ashport', 'tidegate'],
    ['ashport', 'emberfall'], ['gullhaven', 'frostquay'], ['gullhaven', 'cinderbay'],
    ['pinewatch', 'frostquay'], ['emberfall', 'cinderbay'], ['emberfall', 'pearlshoal'],
    ['tidegate', 'pearlshoal'], ['gullhaven', 'emberfall'], ['tidegate', 'ashport']
  ];

  function portDistance(a, b) {
    var pa = PORT_BY_ID[a], pb = PORT_BY_ID[b];
    if (!pa || !pb) return Infinity;
    return Math.hypot(pb.x - pa.x, pb.z - pa.z);
  }

  /* Dijkstra：返回港口 id 序列与总距离；不可达返回 null */
  function planRoute(fromId, toId, opts) {
    opts = opts || {};
    if (!PORT_BY_ID[fromId] || !PORT_BY_ID[toId]) return null;
    if (fromId === toId) return { path: [fromId], distance: 0, legs: [] };
    var adj = {};
    PORTS.forEach(function (p) { adj[p.id] = []; });
    ROUTE_EDGES.forEach(function (e) {
      var w = portDistance(e[0], e[1]);
      if (opts.avoid && opts.avoid.indexOf(e[0]) >= 0) return;
      adj[e[0]].push({ to: e[1], w: w });
      adj[e[1]].push({ to: e[0], w: w });
    });
    var dist = {}, prev = {}, visited = {};
    PORTS.forEach(function (p) { dist[p.id] = Infinity; });
    dist[fromId] = 0;
    for (var iter = 0; iter < PORTS.length; iter++) {
      var u = null, best = Infinity;
      for (var id in dist) {
        if (!visited[id] && dist[id] < best) { best = dist[id]; u = id; }
      }
      if (u === null || u === toId) break;
      visited[u] = true;
      adj[u].forEach(function (edge) {
        var nd = dist[u] + edge.w;
        if (nd < dist[edge.to]) { dist[edge.to] = nd; prev[edge.to] = u; }
      });
    }
    if (dist[toId] === Infinity) return null;
    var path = [toId], cur = toId;
    while (cur !== fromId) { cur = prev[cur]; path.unshift(cur); }
    var legs = [];
    for (var i = 1; i < path.length; i++) {
      var a = PORT_BY_ID[path[i - 1]], b = PORT_BY_ID[path[i]];
      legs.push({ from: path[i - 1], to: path[i],
                  distance: portDistance(path[i - 1], path[i]),
                  bearing: bearing(a.x, a.z, b.x, b.z) });
    }
    return { path: path, distance: dist[toId], legs: legs };
  }

  function createMarket(seed) {
    var rng = makeRng(seed != null ? seed : 99);
    var impact = {};   /* portId -> goodId -> 冲击系数，1 为中性 */
    var phase = {};    /* 每港每货的波动相位 */
    PORTS.forEach(function (p) {
      impact[p.id] = {}; phase[p.id] = {};
      GOODS.forEach(function (g) {
        impact[p.id][g.id] = 1;
        phase[p.id][g.id] = rng() * TAU;
      });
    });
    function price(portId, goodId, t, side) {
      var port = PORT_BY_ID[portId], good = GOOD_BY_ID[goodId];
      if (!port || !good) return null;
      var supply = port.supply[goodId] != null ? port.supply[goodId] : 1;
      var wave = 1 + Math.sin((t || 0) * 0.008 + phase[portId][goodId]) * 0.09
                   + fbm1((t || 0) * 0.003 + phase[portId][goodId], 2) * 0.06;
      var mid = good.base * supply * wave * impact[portId][goodId];
      /* 买卖价差：买入 +6%，卖出 -6%，杜绝同港刷钱 */
      if (side === 'buy') return Math.round(mid * 1.06 * 100) / 100;
      if (side === 'sell') return Math.round(mid * 0.94 * 100) / 100;
      return Math.round(mid * 100) / 100;
    }
    function recordTrade(portId, goodId, qty, isBuy) {
      if (!impact[portId] || impact[portId][goodId] == null) return;
      var delta = clamp(qty * 0.004, 0, 0.35);
      impact[portId][goodId] = clamp(
        impact[portId][goodId] * (isBuy ? 1 + delta : 1 - delta), 0.55, 1.9);
    }
    function tick(dt) {
      /* 冲击向 1 回复，半衰期约 10 分钟游戏时间 */
      var k = Math.pow(0.5, dt / 600);
      PORTS.forEach(function (p) {
        GOODS.forEach(function (g) { impact[p.id][g.id] = 1 + (impact[p.id][g.id] - 1) * k; });
      });
    }
    function board(portId, t) {
      return GOODS.map(function (g) {
        return { id: g.id, name: g.name, bulk: g.bulk,
                 buy: price(portId, g.id, t, 'buy'), sell: price(portId, g.id, t, 'sell') };
      });
    }
    /* 找当前最赚钱的单程贸易：遍历港对与货物，按单位舱容利润排序 */
    function bestTrades(t, limit) {
      var rows = [];
      PORTS.forEach(function (from) {
        PORTS.forEach(function (to) {
          if (from.id === to.id) return;
          var route = planRoute(from.id, to.id);
          if (!route) return;
          GOODS.forEach(function (g) {
            var buy = price(from.id, g.id, t, 'buy'), sell = price(to.id, g.id, t, 'sell');
            var margin = sell - buy;
            if (margin <= 0) return;
            rows.push({ from: from.id, to: to.id, good: g.id, buy: buy, sell: sell,
                        margin: margin, perBulk: margin / g.bulk, distance: route.distance,
                        perDistance: margin / Math.max(1, route.distance) });
          });
        });
      });
      rows.sort(function (a, b) { return b.perBulk - a.perBulk; });
      return rows.slice(0, limit || 5);
    }
    return { price: price, recordTrade: recordTrade, tick: tick,
             board: board, bestTrades: bestTrades };
  }

  /* ---------------- 船只升级 ----------------
   * 五条线各 4 级（含初始 0 级）。效果乘性叠加到船体参数，
   * 购买需在港（由实例层校验），价格随级指数上升。
   */
  var UPGRADES = {
    hull: { name: '船体', desc: '极速与抗风暴损伤', tiers: [
      { name: '杉木小艇', cost: 0, hullFactor: 0.82, durability: 70 },
      { name: '橡木单桅船', cost: 600, hullFactor: 1.0, durability: 110 },
      { name: '双桅纵帆船', cost: 1800, hullFactor: 1.14, durability: 160 },
      { name: '熔火快船', cost: 4500, hullFactor: 1.28, durability: 230 } ] },
    sail: { name: '帆装', desc: '帆面积与迎风性能', tiers: [
      { name: '粗布帆', cost: 0, sailArea: 0.85, noGoBonus: 0 },
      { name: '亚麻帆', cost: 450, sailArea: 1.0, noGoBonus: 2 },
      { name: '三角帆组', cost: 1400, sailArea: 1.16, noGoBonus: 5 },
      { name: '余烬丝帆', cost: 3600, sailArea: 1.32, noGoBonus: 8 } ] },
    rudder: { name: '舵与索具', desc: '转向速率与横倾稳定', tiers: [
      { name: '木舵', cost: 0, turnRate: 0.35, stability: 0.85 },
      { name: '铁包舵', cost: 350, turnRate: 0.5, stability: 1.0 },
      { name: '平衡舵', cost: 1100, turnRate: 0.68, stability: 1.18 },
      { name: '潮汐舵', cost: 2800, turnRate: 0.9, stability: 1.4 } ] },
    cargo: { name: '货舱', desc: '载货舱容', tiers: [
      { name: '甲板堆放', cost: 0, capacity: 24 }, { name: '小货舱', cost: 400, capacity: 48 },
      { name: '双层货舱', cost: 1300, capacity: 90 }, { name: '商会大舱', cost: 3200, capacity: 150 } ] },
    crew: { name: '船员', desc: '调帆速度与风暴操船', tiers: [
      { name: '独自一人', cost: 0, trimSpeed: 0.5, stormSkill: 0.7 },
      { name: '水手两名', cost: 500, trimSpeed: 0.85, stormSkill: 0.9 },
      { name: '熟练船队', cost: 1600, trimSpeed: 1.25, stormSkill: 1.1 },
      { name: '传奇船员', cost: 4000, trimSpeed: 1.8, stormSkill: 1.35 } ] }
  };

  function shipStats(levels) {
    levels = levels || {};
    function tier(line) {
      var lv = clamp(levels[line] || 0, 0, UPGRADES[line].tiers.length - 1);
      return UPGRADES[line].tiers[lv];
    }
    var hull = tier('hull'), sail = tier('sail'), rudder = tier('rudder');
    var cargo = tier('cargo'), crew = tier('crew');
    return {
      hullFactor: hull.hullFactor, maxDurability: hull.durability,
      sailArea: sail.sailArea, noGo: NO_GO - sail.noGoBonus * DEG,
      turnRate: rudder.turnRate, stability: rudder.stability,
      capacity: cargo.capacity, trimSpeed: crew.trimSpeed,
      stormSkill: crew.stormSkill
    };
  }
  function upgradeQuote(levels, line) {
    if (!UPGRADES[line]) return null;
    var lv = levels[line] || 0;
    var tiers = UPGRADES[line].tiers;
    if (lv >= tiers.length - 1) {
      return { line: line, maxed: true, level: lv, name: tiers[lv].name };
    }
    return { line: line, maxed: false, level: lv, nextLevel: lv + 1,
             name: tiers[lv].name, nextName: tiers[lv + 1].name,
             cost: tiers[lv + 1].cost };
  }

  /* ---------------- 风暴事件 ----------------
   * 风暴是移动的低压涡旋：中心附近风速暴增、风向切向旋转，
   * 浪高随强度上升；船在影响圈内按强度/操船/收帆程度受损与偏航。
   * 生命周期：生成 -> 增强 -> 巅峰 -> 衰减 -> 消散。
   */
  var STORM_PHASES = ['forming', 'intensifying', 'peak', 'decaying', 'gone'];
  function createStorm(rng, opts) {
    opts = opts || {};
    var angle = rng() * TAU, radius = 130 + rng() * 70;
    var storm = {
      id: 'storm-' + Math.floor(rng() * 1e6),
      x: opts.x != null ? opts.x : Math.sin(angle) * radius,
      z: opts.z != null ? opts.z : -Math.cos(angle) * radius,
      /* 向群岛中心附近漂移并带随机偏转 */
      vx: opts.vx != null ? opts.vx : -Math.sin(angle) * (1.2 + rng() * 1.4),
      vz: opts.vz != null ? opts.vz : Math.cos(angle) * (1.2 + rng() * 1.4),
      radius: opts.radius || (34 + rng() * 30),
      intensity: opts.intensity || 0.25,   /* 0..1 */
      peak: opts.peak || (0.65 + rng() * 0.35),
      age: 0,
      lifetime: opts.lifetime || (420 + rng() * 480),
      phase: 'forming',
      spin: rng() < 0.5 ? 1 : -1
    };
    storm.name = opts.name || ('风暴·' + ['灰烬', '鸥鸣', '熔潮', '霜啸', '夜烬'][Math.floor(rng() * 5)]);
    return storm;
  }
  function updateStorm(storm, dt, t) {
    storm.age += dt;
    var lifeT = storm.age / storm.lifetime;
    if (lifeT >= 1) { storm.phase = 'gone'; storm.intensity = 0; return storm; }
    if (lifeT < 0.18) {
      storm.phase = 'forming';
      storm.intensity = storm.peak * smoothstep(0, 0.18, lifeT) * 0.7;
    } else if (lifeT < 0.42) {
      storm.phase = 'intensifying';
      storm.intensity = storm.peak * lerp(0.7, 1, smoothstep(0.18, 0.42, lifeT));
    } else if (lifeT < 0.68) {
      storm.phase = 'peak';
      storm.intensity = storm.peak * (1 + fbm1(t * 0.05 + storm.radius, 2) * 0.08);
    } else {
      storm.phase = 'decaying';
      storm.intensity = storm.peak * (1 - smoothstep(0.68, 1, lifeT));
    }
    /* 路径带蛇形摆动，避免直线穿图过于可预测 */
    var wobble = fbm1(storm.age * 0.01 + storm.radius, 2) * 0.35;
    var cos = Math.cos(wobble * dt * 0.05), sin = Math.sin(wobble * dt * 0.05);
    var nvx = storm.vx * cos - storm.vz * sin;
    var nvz = storm.vx * sin + storm.vz * cos;
    storm.vx = nvx; storm.vz = nvz;
    storm.x += storm.vx * dt * 0.06; /* nm/s 量级缩放，与船速同世界尺度 */
    storm.z += storm.vz * dt * 0.06;
    return storm;
  }
  /* 风暴对某点的风场修正：切向旋转风 + 向心吸入，强度随距离衰减 */
  function stormWindAt(storm, x, z) {
    var dx = x - storm.x, dz = z - storm.z;
    var r = Math.hypot(dx, dz);
    var reach = storm.radius * 1.8;
    if (r > reach || storm.intensity <= 0.01) return null;
    var fall = Math.pow(1 - r / reach, 1.4);
    var eyeCalm = smoothstep(0.04, 0.22, r / storm.radius); /* 风眼短暂平静 */
    var added = 46 * storm.intensity * fall * eyeCalm;
    var tangent = vectorHeading(-dz * storm.spin, dx * storm.spin);
    var inward = vectorHeading(-dx, -dz);
    var dir = wrapAngle(tangent + angleDiff(inward, tangent) * 0.28);
    return { direction: dir, addedSpeed: added, distance: r,
             inEye: r < storm.radius * 0.16, falloff: fall };
  }
  function waveHeightAt(windKnots, stormBoost) {
    var base = Math.pow(clamp(windKnots, 0, 60) / 22, 2) * 2.6;
    return base + (stormBoost || 0);
  }

  /* ---------------- 海图探索 ----------------
   * 世界划分为网格，船（或瞭望）半径内格子被点亮；
   * 地标在进入发现半径时解锁。完成度 = 已亮格 / 总格。
   */
  var LANDMARKS = [
    { id: 'ember-spire', name: '余烬尖塔', x: 6, z: -22, radius: 16 },
    { id: 'sunken-bell', name: '沉钟礁', x: -44, z: -8, radius: 13 },
    { id: 'gull-rock', name: '万鸥岩', x: 48, z: -34, radius: 14 },
    { id: 'ash-falls', name: '灰烬瀑', x: 74, z: 44, radius: 15 },
    { id: 'tide-arch', name: '潮门拱', x: -52, z: 64, radius: 14 },
    { id: 'pearl-reef', name: '珍珠礁盘', x: 36, z: 82, radius: 13 },
    { id: 'frost-light', name: '霜原灯塔', x: -14, z: -96, radius: 16 },
    { id: 'cinder-wreck', name: '煤湾沉船', x: 98, z: -40, radius: 12 } ];

  function createChart(opts) {
    opts = opts || {};
    var minX = opts.minX != null ? opts.minX : -160, maxX = opts.maxX != null ? opts.maxX : 160;
    var minZ = opts.minZ != null ? opts.minZ : -160, maxZ = opts.maxZ != null ? opts.maxZ : 160;
    var cell = opts.cellSize || 10;
    var cols = Math.ceil((maxX - minX) / cell), rows = Math.ceil((maxZ - minZ) / cell);
    var lit = new Uint8Array(cols * rows), litCount = 0;
    var found = {}, visitedPorts = {}; /* 地标发现时刻 / 到访港口 */

    function cellIndex(x, z) {
      var c = Math.floor((x - minX) / cell);
      var r = Math.floor((z - minZ) / cell);
      if (c < 0 || r < 0 || c >= cols || r >= rows) return -1;
      return r * cols + c;
    }
    function exploreAt(x, z, radius, t) {
      radius = radius || 18;
      var newly = 0;
      var c0 = Math.max(0, Math.floor((x - radius - minX) / cell));
      var c1 = Math.min(cols - 1, Math.floor((x + radius - minX) / cell));
      var r0 = Math.max(0, Math.floor((z - radius - minZ) / cell));
      var r1 = Math.min(rows - 1, Math.floor((z + radius - minZ) / cell));
      for (var r = r0; r <= r1; r++) {
        for (var c = c0; c <= c1; c++) {
          var cx = minX + (c + 0.5) * cell, cz = minZ + (r + 0.5) * cell;
          if (dist2(x, z, cx, cz) > radius * radius) continue;
          var idx = r * cols + c;
          if (!lit[idx]) { lit[idx] = 1; litCount++; newly++; }
        }
      }
      var discovered = [];
      LANDMARKS.forEach(function (lm) {
        if (found[lm.id] == null && dist2(x, z, lm.x, lm.z) <= lm.radius * lm.radius) {
          found[lm.id] = t || 0; discovered.push(lm);
        }
      });
      PORTS.forEach(function (p) {
        if (dist2(x, z, p.x, p.z) <= 400) visitedPorts[p.id] = true;
      });
      return { newlyLit: newly, discovered: discovered, completion: litCount / (cols * rows) };
    }
    function isExplored(x, z) {
      var idx = cellIndex(x, z);
      return idx >= 0 && lit[idx] === 1;
    }
    function completion() { return litCount / (cols * rows); }
    function serialize() {
      var bits = [];
      for (var i = 0; i < lit.length; i += 8) {
        var byte = 0;
        for (var b = 0; b < 8 && i + b < lit.length; b++) {
          if (lit[i + b]) byte |= (1 << b);
        }
        bits.push(byte);
      }
      return { cols: cols, rows: rows, cell: cell, minX: minX, minZ: minZ,
               bits: bits, found: Object.keys(found),
               visitedPorts: Object.keys(visitedPorts) };
    }
    function deserialize(data) {
      if (!data || data.cols !== cols || data.rows !== rows) return false;
      litCount = 0;
      for (var i = 0; i < lit.length; i++) {
        var byte = data.bits[Math.floor(i / 8)] || 0;
        lit[i] = (byte >> (i % 8)) & 1;
        if (lit[i]) litCount++;
      }
      found = {}; visitedPorts = {};
      (data.found || []).forEach(function (id) { found[id] = 0; });
      (data.visitedPorts || []).forEach(function (id) { visitedPorts[id] = true; });
      return true;
    }
    return { exploreAt: exploreAt, isExplored: isExplored,
             completion: completion, serialize: serialize,
             deserialize: deserialize,
             getFound: function () { return Object.keys(found); },
             getVisitedPorts: function () { return Object.keys(visitedPorts); },
             dims: function () { return { cols: cols, rows: rows, cell: cell }; } };
  }

  /* ---------------- 主实例 ---------------- */

  function create(opts) {
    opts = opts || {};
    var rng = makeRng(opts.seed != null ? opts.seed : 20261224);
    var windField = createWindField(opts.wind || {});
    var market = createMarket(opts.marketSeed);
    var chart = createChart(opts.chart || {});
    var onEvent = typeof opts.onEvent === 'function' ? opts.onEvent : function () {};
    var levels = { hull: 0, sail: 0, rudder: 0, cargo: 0, crew: 0 };
    if (opts.levels) {
      Object.keys(levels).forEach(function (k) {
        if (opts.levels[k] != null) levels[k] = clamp(opts.levels[k], 0, 3);
      });
    }
    var stats = shipStats(levels);
    var startPort = PORT_BY_ID[opts.startPort] || PORTS[0];

    var ship = {
      x: opts.x != null ? opts.x : startPort.x + 4,
      z: opts.z != null ? opts.z : startPort.z + 4,
      heading: opts.heading != null ? opts.heading : 0,
      speed: 0, heel: 0, pitch: 0, roll: 0,       /* 对水航速节 / 姿态 */
      rudder: 0, trim: 0.5, trimTarget: 0.5,      /* 舵 -1..1 / 帆角 0..1 */
      reef: 0, anchored: false,                   /* 收帆档 0 全帆 .. 1 全收 */
      durability: stats.maxDurability,
      gold: opts.gold != null ? opts.gold : 800,
      cargo: {}, cargoUsed: 0                     /* goodId -> 数量 */
    };
    var time = 0, storms = [], dockedPort = null, log = [];
    var stormTimer = opts.firstStormIn != null ? opts.firstStormIn : 180;
    var autoStorms = opts.autoStorms !== false;
    var lastWind = windField.sample(ship.x, ship.z, 0);
    var lastCurrent = currentAt(ship.x, ship.z);
    var lastSailInfo = sailEfficiency(Math.PI / 2, ship.trim);
    var distanceSailed = 0, warningCooldown = 0;

    function emit(type, data) {
      log.push({ t: time, type: type, data: data });
      if (log.length > 200) log.shift();
      try { onEvent(type, data); } catch (e) { /* 回调异常不拖垮模拟 */ }
    }
    function nearestPort(maxDist) {
      var best = null, bestD = Infinity;
      PORTS.forEach(function (p) {
        var d = Math.sqrt(dist2(ship.x, ship.z, p.x, p.z));
        if (d < bestD) { bestD = d; best = p; }
      });
      if (maxDist != null && bestD > maxDist) return null;
      return { port: best, distance: bestD };
    }
    function recomputeCargo() {
      var used = 0;
      Object.keys(ship.cargo).forEach(function (id) {
        used += (ship.cargo[id] || 0) * (GOOD_BY_ID[id] ? GOOD_BY_ID[id].bulk : 1);
      });
      ship.cargoUsed = used;
      return used;
    }
    /* 载重影响：满舱极速 -18%、转向 -12% */
    function loadFactor() { return clamp(ship.cargoUsed / Math.max(1, stats.capacity), 0, 1.2); }

    function spawnStorm(stormOpts) {
      var storm = createStorm(rng, stormOpts || {});
      storms.push(storm);
      emit('storm-spawned', { id: storm.id, name: storm.name,
                              x: storm.x, z: storm.z, peak: storm.peak });
      return storm;
    }

    /* 单步模拟。dt 秒；内部按节/小时换算位移（1 节 = 1 nm/h）。
     * 世界尺度：港口间距约 50-120 nm，船速 6 节约需 10 分钟跨港，
     * 故位移乘 timeScale（默认 36，游戏 1 秒 ≈ 模拟 36 秒）保持可玩节奏，
     * 物理量本身（风速/船速/横倾）仍按真实节数计算。 */
    var timeScale = opts.timeScale != null ? opts.timeScale : 36;

    function update(dtRaw) {
      var dt = clamp(dtRaw || 0, 0, 0.25);
      if (dt <= 0) return getState();
      time += dt;
      market.tick(dt * timeScale);
      warningCooldown = Math.max(0, warningCooldown - dt);

      /* 风暴推进与生成 */
      for (var i = storms.length - 1; i >= 0; i--) {
        updateStorm(storms[i], dt * timeScale * 0.14, time);
        if (storms[i].phase === 'gone') {
          emit('storm-gone', { id: storms[i].id, name: storms[i].name });
          storms.splice(i, 1);
        }
      }
      if (autoStorms) {
        stormTimer -= dt;
        if (stormTimer <= 0 && storms.length < 2) {
          spawnStorm();
          stormTimer = 360 + rng() * 420;
        }
      }

      /* 合成风：自然风场 + 各风暴切向风（向量叠加） */
      var base = windField.sample(ship.x, ship.z, time);
      var wv = headingVector(base.direction);
      var wx = wv.x * base.gust, wz = wv.z * base.gust;
      var stormBoost = 0, nearestStorm = null, nearestStormD = Infinity;
      storms.forEach(function (storm) {
        var sw = stormWindAt(storm, ship.x, ship.z);
        var d = Math.hypot(ship.x - storm.x, ship.z - storm.z);
        if (d < nearestStormD) { nearestStormD = d; nearestStorm = storm; }
        if (!sw) return;
        var sv = headingVector(sw.direction);
        wx += sv.x * sw.addedSpeed; wz += sv.z * sw.addedSpeed;
        stormBoost = Math.max(stormBoost, sw.addedSpeed * 0.09);
      });
      var windSpeed = Math.hypot(wx, wz);
      var windDir = windSpeed < 1e-6 ? base.direction : vectorHeading(wx, wz);
      lastWind = { direction: windDir, speed: base.speed, gust: windSpeed,
                   beaufort: beaufort(windSpeed), base: base };

      if (nearestStorm && nearestStormD < nearestStorm.radius * 2.4
          && warningCooldown <= 0) {
        emit('storm-warning', { name: nearestStorm.name,
          distance: Math.round(nearestStormD), phase: nearestStorm.phase,
          intensity: nearestStorm.intensity });
        warningCooldown = 45;
      }

      /* 帆面：相对风角、效率、目标航速 */
      var relSigned = angleDiff(ship.heading, windDir);
      var relAbs = Math.abs(relSigned);
      lastSailInfo = sailEfficiency(relAbs, ship.trim);
      var inIrons = relAbs > Math.PI - stats.noGo;
      var sailPower = (1 - ship.reef * 0.92) * stats.sailArea;
      var targetSpeed = polarSpeed(relAbs, windSpeed, stats.hullFactor)
        * lastSailInfo.efficiency * sailPower * (1 - loadFactor() * 0.18);
      if (ship.anchored) targetSpeed = 0;
      if (inIrons && !ship.anchored) targetSpeed = Math.min(targetSpeed, 0.4);
      /* 航速一阶趋近：加速慢、减速快；顶风停滞时船头被风推偏（落帆） */
      var accelTau = targetSpeed > ship.speed ? 6.5 : 3.2;
      ship.speed += (targetSpeed - ship.speed) * (1 - Math.exp(-dt / accelTau));
      if (inIrons && windSpeed > 4 && !ship.anchored) {
        ship.heading = wrapAngle(ship.heading + Math.sign(relSigned || 1) * 0.05 * dt * (windSpeed / 12));
      }
      /* 转向：舵效随航速，静止时几乎无舵效；载重降低操控 */
      var steerage = clamp(ship.speed / 3.5, 0.08, 1);
      var turn = ship.rudder * stats.turnRate * steerage * (1 - loadFactor() * 0.12) * dt;
      if (!ship.anchored) ship.heading = wrapAngle(ship.heading + turn);
      /* 调帆趋近目标，船员等级决定速度 */
      var trimStep = stats.trimSpeed * dt;
      ship.trim += clamp(ship.trimTarget - ship.trim, -trimStep, trimStep);
      /* 位移 = 船速向量 + 海流（锚泊时不位移） */
      lastCurrent = currentAt(ship.x, ship.z);
      var hv = headingVector(ship.heading);
      var groundX = hv.x * ship.speed + (ship.anchored ? 0 : lastCurrent.x);
      var groundZ = hv.z * ship.speed + (ship.anchored ? 0 : lastCurrent.z);
      var stepNm = dt * timeScale / 3600;
      ship.x = clamp(ship.x + groundX * stepNm, -175, 175);
      ship.z = clamp(ship.z + groundZ * stepNm, -175, 175);
      distanceSailed += Math.hypot(groundX, groundZ) * stepNm;
      /* 横倾与波浪姿态 */
      var targetHeel = heelAngle(relSigned, windSpeed, sailPower, stats.stability)
        * (ship.anchored ? 0.25 : 1);
      ship.heel += (targetHeel - ship.heel) * (1 - Math.exp(-dt / 1.4));
      var wave = waveHeightAt(windSpeed, stormBoost);
      ship.pitch = Math.sin(time * 0.9 + ship.x * 0.05) * clamp(wave * 0.035, 0, 0.22);
      ship.roll = ship.heel + Math.sin(time * 1.25 + ship.z * 0.04) * clamp(wave * 0.045, 0, 0.3);
      /* 风暴损伤：强风 + 全帆最危险；收帆与船员技能减免 */
      var danger = clamp((windSpeed - 26) / 30, 0, 1.4) * (1 - ship.reef * 0.75) / stats.stormSkill;
      if (danger > 0.12 && !ship.anchored) {
        var damage = danger * danger * dt * 2.2;
        ship.durability = Math.max(0, ship.durability - damage);
        if (Math.abs(ship.heel) > 0.62) {
          emit('knockdown-risk', { heel: ship.heel, wind: windSpeed });
          warningCooldown = Math.max(warningCooldown, 20);
        }
        if (ship.durability <= 0) {
          ship.durability = stats.maxDurability * 0.25;
          ship.gold = Math.max(0, ship.gold - 150);
          var refuge = nearestPort();
          if (refuge) { ship.x = refuge.port.x + 5; ship.z = refuge.port.z + 5; }
          ship.speed = 0;
          emit('ship-wrecked', { refuge: refuge ? refuge.port.id : null });
        }
      }

      /* 靠港判定与海图探索 */
      var near = nearestPort(6);
      var nowDocked = (near && ship.speed < 1.2) ? near.port.id : null;
      if (nowDocked !== dockedPort) {
        dockedPort = nowDocked;
        if (dockedPort) {
          emit('docked', { port: dockedPort, name: PORT_BY_ID[dockedPort].name });
        } else {
          emit('undocked', {});
        }
      }
      var explored = chart.exploreAt(ship.x, ship.z, 20, time);
      explored.discovered.forEach(function (lm) {
        emit('landmark', { id: lm.id, name: lm.name });
      });
      if (mesh) syncMesh(dt);
      return getState();
    }

    function getState() {
      var near = nearestPort();
      var relAbs = Math.abs(angleDiff(ship.heading, lastWind.direction));
      return {
        time: time, x: ship.x, z: ship.z, heading: ship.heading,
        headingName: compassName(ship.heading), speed: ship.speed,
        heel: ship.heel, pitch: ship.pitch, roll: ship.roll,
        rudder: ship.rudder, trim: ship.trim, reef: ship.reef, anchored: ship.anchored,
        durability: ship.durability, maxDurability: stats.maxDurability, gold: ship.gold,
        cargo: Object.assign({}, ship.cargo), cargoUsed: ship.cargoUsed,
        capacity: stats.capacity, levels: Object.assign({}, levels),
        wind: { direction: lastWind.direction, speed: lastWind.speed, gust: lastWind.gust,
                beaufort: lastWind.beaufort,
                fromName: compassName(wrapAngle(lastWind.direction + Math.PI)) },
        current: lastCurrent, pointOfSail: pointOfSail(relAbs), sail: lastSailInfo,
        apparent: apparentWind(lastWind.direction, lastWind.gust, ship.heading, ship.speed),
        dockedPort: dockedPort,
        nearestPort: near ? { id: near.port.id, name: near.port.name, distance: near.distance } : null,
        storms: storms.map(function (s) {
          return { id: s.id, name: s.name, x: s.x, z: s.z, phase: s.phase, intensity: s.intensity,
                   radius: s.radius, distance: Math.hypot(ship.x - s.x, ship.z - s.z) };
        }),
        chartCompletion: chart.completion(), distanceSailed: distanceSailed
      };
    }

    /* -------- 贸易 / 升级（需靠港） -------- */
    function requireDock() {
      if (!dockedPort) return { ok: false, reason: '未靠港，无法交易' };
      return null;
    }
    function buy(goodId, qty) {
      var err = requireDock(); if (err) return err;
      var good = GOOD_BY_ID[goodId];
      qty = Math.floor(qty || 0);
      if (!good || qty <= 0) return { ok: false, reason: '货物或数量无效' };
      var unit = market.price(dockedPort, goodId, time, 'buy');
      var total = Math.round(unit * qty * 100) / 100;
      if (ship.gold < total) return { ok: false, reason: '金币不足', total: total };
      if (ship.cargoUsed + good.bulk * qty > stats.capacity) {
        return { ok: false, reason: '货舱容量不足' };
      }
      ship.gold -= total;
      ship.cargo[goodId] = (ship.cargo[goodId] || 0) + qty;
      recomputeCargo();
      market.recordTrade(dockedPort, goodId, qty, true);
      emit('trade', { side: 'buy', good: goodId, qty: qty, unit: unit, total: total });
      return { ok: true, unit: unit, total: total, gold: ship.gold };
    }
    function sell(goodId, qty) {
      var err = requireDock(); if (err) return err;
      qty = Math.floor(qty || 0);
      if (!GOOD_BY_ID[goodId] || qty <= 0) return { ok: false, reason: '货物或数量无效' };
      if ((ship.cargo[goodId] || 0) < qty) return { ok: false, reason: '舱内货物不足' };
      var unit = market.price(dockedPort, goodId, time, 'sell');
      var total = Math.round(unit * qty * 100) / 100;
      ship.gold += total;
      ship.cargo[goodId] -= qty;
      if (ship.cargo[goodId] <= 0) delete ship.cargo[goodId];
      recomputeCargo();
      market.recordTrade(dockedPort, goodId, qty, false);
      emit('trade', { side: 'sell', good: goodId, qty: qty, unit: unit, total: total });
      return { ok: true, unit: unit, total: total, gold: ship.gold };
    }
    function upgrade(line) {
      var err = requireDock(); if (err) return err;
      var quote = upgradeQuote(levels, line);
      if (!quote) return { ok: false, reason: '未知升级线' };
      if (quote.maxed) return { ok: false, reason: '已满级', quote: quote };
      if (ship.gold < quote.cost) {
        return { ok: false, reason: '金币不足', quote: quote };
      }
      ship.gold -= quote.cost;
      levels[line] = quote.nextLevel;
      var oldMax = stats.maxDurability;
      stats = shipStats(levels);
      if (stats.maxDurability > oldMax) {
        ship.durability += stats.maxDurability - oldMax;
      }
      emit('upgraded', { line: line, level: levels[line], name: quote.nextName });
      return { ok: true, quote: quote, gold: ship.gold, stats: stats };
    }
    function repair() {
      var err = requireDock(); if (err) return err;
      var missing = stats.maxDurability - ship.durability;
      if (missing <= 0.5) return { ok: false, reason: '船体完好' };
      var cost = Math.ceil(missing * 1.6);
      if (ship.gold < cost) return { ok: false, reason: '金币不足', cost: cost };
      ship.gold -= cost;
      ship.durability = stats.maxDurability;
      emit('repaired', { cost: cost });
      return { ok: true, cost: cost, gold: ship.gold };
    }

    /* -------- 可选 THREE 船模（无 THREE 时全部跳过，逻辑不受影响） -------- */
    var THREEref = opts.THREE || (typeof root !== 'undefined' ? root.THREE : null);
    var mesh = null, sailMesh = null, flagMesh = null;

    function buildMesh(scene) {
      if (!THREEref || !scene || typeof scene.add !== 'function') return null;
      var T = THREEref, group = new T.Group();
      var hullMat = new T.MeshStandardMaterial({ color: 0x6b4226, roughness: 0.85 });
      var deckMat = new T.MeshStandardMaterial({ color: 0x9a6b3f, roughness: 0.9 });
      var sailMat = new T.MeshStandardMaterial({ color: 0xf3e5c8, roughness: 0.95, side: T.DoubleSide });
      function part(geo, mat, x, y, z) {
        var m = new T.Mesh(geo, mat); m.position.set(x, y, z); group.add(m); return m;
      }
      function triSail(verts) {
        var geo = new T.BufferGeometry();
        geo.setAttribute('position', new T.BufferAttribute(new Float32Array(verts), 3));
        geo.computeVertexNormals();
        return new T.Mesh(geo, sailMat);
      }
      /* 船体 + 船首楔形，船首朝 -Z；甲板、船尾楼、主桅、帆桁 */
      part(new T.BoxGeometry(1.6, 0.9, 5.2), hullMat, 0, 0.45, 0);
      var bow = part(new T.ConeGeometry(0.8, 1.9, 4), hullMat, 0, 0.45, -3.4);
      bow.rotation.x = -Math.PI / 2; bow.rotation.y = Math.PI / 4;
      part(new T.BoxGeometry(1.45, 0.12, 5.0), deckMat, 0, 0.95, 0);
      part(new T.BoxGeometry(1.3, 0.8, 1.1), deckMat, 0, 1.3, 2.1);
      part(new T.CylinderGeometry(0.07, 0.1, 5.6, 8), hullMat, 0, 3.7, -0.4);
      var boom = part(new T.CylinderGeometry(0.05, 0.05, 3.4, 6), hullMat, 0, 1.5, 1.1);
      boom.rotation.x = Math.PI / 2;
      /* 三角主帆挂在绕桅杆转动的 pivot 上，按帆角摆到下风侧 */
      sailMesh = triSail([0, 6.3, -0.4, 0, 1.55, -0.4, 0, 1.55, 2.7]);
      sailMesh.position.set(0, 0, 0.4);
      var sailPivot = new T.Group();
      sailPivot.position.set(0, 0, -0.4);
      sailPivot.add(sailMesh); group.add(sailPivot);
      group.userData.sailPivot = sailPivot;
      group.add(triSail([0, 5.9, -0.4, 0, 1.2, -4.1, 0, 1.2, -0.4])); /* 前三角帆 */
      flagMesh = part(new T.PlaneGeometry(0.95, 0.32),
        new T.MeshStandardMaterial({ color: 0xd94f30, side: T.DoubleSide }), 0.5, 6.45, -0.4);
      /* 货箱随载重显隐，给玩家直观反馈 */
      var crate = part(new T.BoxGeometry(0.9, 0.7, 0.9), deckMat, 0, 1.35, 0.9);
      crate.name = 'cargo-crate';
      group.userData.crate = crate;
      scene.add(group); mesh = group; syncMesh(0);
      return group;
    }
    function syncMesh(dt) {
      if (!mesh) return;
      var scale = opts.meshScale != null ? opts.meshScale : 1;
      mesh.position.set(ship.x * scale,
        Math.sin(time * 1.1) * clamp(waveHeightAt(lastWind.gust, 0) * 0.06, 0, 0.35),
        ship.z * scale);
      mesh.rotation.set(ship.pitch, -ship.heading, ship.roll, 'YXZ');
      var pivot = mesh.userData.sailPivot;
      if (pivot) {
        var rel = angleDiff(ship.heading, lastWind.direction);
        var side = Math.sign(Math.sin(rel)) || 1;
        /* 帆桁摆到下风侧，张开角随 trim；收帆时帆面缩小 */
        pivot.rotation.y = side * ship.trim * 1.25;
        pivot.scale.y = 1 - ship.reef * 0.72;
      }
      if (flagMesh) {
        var app = apparentWind(lastWind.direction, lastWind.gust,
                               ship.heading, ship.speed);
        flagMesh.rotation.y = -angleDiff(app.direction, ship.heading)
          + Math.sin(time * 7) * 0.18;
      }
      if (mesh.userData.crate) {
        mesh.userData.crate.visible = ship.cargoUsed > 0;
        var s = 0.6 + loadFactor() * 0.7;
        mesh.userData.crate.scale.set(s, s, s);
      }
    }
    function disposeMesh(scene) {
      if (!mesh) return;
      if (scene && typeof scene.remove === 'function') scene.remove(mesh);
      mesh.traverse(function (node) {
        if (node.geometry) node.geometry.dispose();
        if (node.material) node.material.dispose();
      });
      mesh = null; sailMesh = null; flagMesh = null;
    }
    if (opts.scene) buildMesh(opts.scene);

    /* -------- 存档 -------- */
    function serialize() {
      return {
        version: 1, time: time, levels: Object.assign({}, levels),
        ship: { x: ship.x, z: ship.z, heading: ship.heading,
                gold: ship.gold, durability: ship.durability,
                cargo: Object.assign({}, ship.cargo) },
        chart: chart.serialize(), distanceSailed: distanceSailed
      };
    }
    function deserialize(data) {
      if (!data || data.version !== 1 || !data.ship) return false;
      time = data.time || 0;
      Object.keys(levels).forEach(function (k) { levels[k] = clamp((data.levels || {})[k] || 0, 0, 3); });
      stats = shipStats(levels);
      ship.x = data.ship.x; ship.z = data.ship.z; ship.heading = data.ship.heading || 0;
      ship.gold = data.ship.gold != null ? data.ship.gold : ship.gold;
      ship.durability = clamp(data.ship.durability != null
        ? data.ship.durability : stats.maxDurability, 0, stats.maxDurability);
      ship.cargo = Object.assign({}, data.ship.cargo || {}); ship.speed = 0;
      recomputeCargo(); chart.deserialize(data.chart);
      distanceSailed = data.distanceSailed || 0;
      return true;
    }
    chart.exploreAt(ship.x, ship.z, 22, 0); /* 初始点亮出生港周边 */
    recomputeCargo();

    return {
      update: update, getState: getState,
      setRudder: function (v) { ship.rudder = clamp(v || 0, -1, 1); },
      setTrim: function (v) { ship.trimTarget = clamp(v != null ? v : 0.5, 0, 1); },
      setReef: function (v) { ship.reef = clamp(v || 0, 0, 1); },
      setAnchor: function (on) { ship.anchored = !!on; emit(on ? 'anchored' : 'weighed-anchor', {}); },
      /* 自动舵：按与目标航向的角差打舵，返回角差 */
      steerTo: function (targetHeading, dt) {
        var diff = angleDiff(targetHeading, ship.heading);
        ship.rudder = clamp(diff * 1.6, -1, 1);
        if (dt) update(dt);
        return diff;
      },
      teleport: function (x, z, heading) {
        ship.x = x; ship.z = z; ship.speed = 0;
        if (heading != null) ship.heading = heading;
      },
      windField: windField, market: market, chart: chart,
      setWind: function (dir, speed) { windField.setWind(dir, speed); },
      clearWind: function () { windField.clearWind(); },
      spawnStorm: spawnStorm,
      getStorms: function () { return storms.slice(); },
      buy: buy, sell: sell, upgrade: upgrade, repair: repair,
      priceBoard: function (portId) { return market.board(portId || dockedPort || startPort.id, time); },
      bestTrades: function (limit) { return market.bestTrades(time, limit); },
      planRoute: function (fromId, toId, routeOpts) {
        return planRoute(fromId || dockedPort || startPort.id, toId, routeOpts);
      },
      upgradeQuotes: function () {
        return Object.keys(UPGRADES).map(function (line) { return upgradeQuote(levels, line); });
      },
      buildMesh: buildMesh, disposeMesh: disposeMesh,
      getMesh: function () { return mesh; },
      serialize: serialize, deserialize: deserialize,
      getLog: function () { return log.slice(); }
    };
  }

  /* ---------------- 导出 ---------------- */

  var EmberSailing = {
    create: create, createWindField: createWindField, createMarket: createMarket,
    createChart: createChart, createStorm: createStorm, updateStorm: updateStorm,
    stormWindAt: stormWindAt, currentAt: currentAt, polarSpeed: polarSpeed,
    polarRatio: polarRatio, pointOfSail: pointOfSail, optimalTrim: optimalTrim,
    sailEfficiency: sailEfficiency, apparentWind: apparentWind, heelAngle: heelAngle,
    beaufort: beaufort, waveHeightAt: waveHeightAt, planRoute: planRoute,
    portDistance: portDistance, shipStats: shipStats, upgradeQuote: upgradeQuote,
    compassName: compassName, bearing: bearing, wrapAngle: wrapAngle, angleDiff: angleDiff,
    GOODS: GOODS, PORTS: PORTS, UPGRADES: UPGRADES, GYRES: GYRES, STREAMS: STREAMS,
    LANDMARKS: LANDMARKS, NO_GO: NO_GO, KNOT_TO_MS: KNOT_TO_MS, version: '1.0.0'
  };

  root.EmberSailing = EmberSailing;
  if (typeof module !== 'undefined' && module.exports) module.exports = EmberSailing;
})(typeof window !== 'undefined' ? window : globalThis);
