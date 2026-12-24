/*
 * ember-quests.js — 任务 / 悬赏 / 对话树 / 声望系统（《Ember Isles 燃烬群岛》）
 * 纯 JS、无外链、无依赖。浏览器挂 window.EmberQuests，Node 可 require 自测。
 *   var q = EmberQuests.create({ seed: 20261224 });
 *   q.acceptQuest('first-ember');
 *   q.notify('visit', 'ashen-lighthouse'); q.notify('collect', 'ember-shard', 3);
 *   q.turnInQuest('first-ember');            // 目标全满后交付领奖
 *   q.refreshBountyBoard();                  // 确定性生成今日悬赏榜
 *   q.startDialogue('keeper-mara'); q.chooseDialogue('accept');
 *   q.render(document.getElementById('quests'));
 * 约定：定义与状态分离、定义可由 opts 替换；随机走可播种 RNG 可复现；声望钳制
 * [-100,100]，等级由经验推导；localStorage 不可用时降级内存；会失败的操作
 * 返回 { ok:false, reason }，不抛错、不静默吞掉。
 */
(function (global) {
  'use strict';
  var SERIALIZE_VERSION = 1;
  var DEFAULT_STORAGE_KEY = 'ember-quests-v1';
  var REP_MIN = -100;
  var REP_MAX = 100;

  /* ---------------- 基础工具 ---------------- */
  function isPlainObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function isNonEmptyString(v) { return typeof v === 'string' && v.length > 0; }
  function clamp(v, min, max) {
    if (typeof v !== 'number' || !isFinite(v)) return min;
    return v < min ? min : (v > max ? max : v);
  }
  function toInt(v, fallback) {
    var n = typeof v === 'number' ? v : parseInt(v, 10);
    return isFinite(n) ? Math.floor(n) : fallback;
  }
  function clone(v) {
    return (v === null || typeof v !== 'object') ? v : JSON.parse(JSON.stringify(v));
  }
  function escapeHtml(text) {
    return String(text === null || text === undefined ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function makeRng(seed) { /* mulberry32：确定性伪随机，足够悬赏生成使用 */
    var state = (toInt(seed, 1) >>> 0) || 1;
    return function next() {
      state = (state + 0x6D2B79F5) >>> 0;
      var t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hashString(text) {
    var hash = 2166136261;
    var str = String(text);
    for (var i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }
  function pickDistinct(rng, list, count) {
    var pool = list.slice();
    var result = [];
    while (pool.length > 0 && result.length < count) {
      result.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]);
    }
    return result;
  }
  function indexById(list) {
    var map = {};
    list.forEach(function (item) { map[item.id] = item; });
    return map;
  }

  /* ---------------- 阵营与声望档位 ---------------- */
  var DEFAULT_FACTIONS = [
    { id: 'ember-wardens', name: '守烬人', motto: '火种不灭，群岛不沉。' },
    { id: 'tide-traders', name: '潮汐商会', motto: '涨潮进货，退潮结账。' },
    { id: 'ash-scribes', name: '灰烬书记官', motto: '烧掉的也要记下来。' },
    { id: 'glass-nomads', name: '琉璃游民', motto: '沙丘会记住每个脚印。' } ];
  /* min 为进入该档位的下限（含）；discount 正数打折、负数涨价。 */
  var REP_TIERS = [
    { min: 75, id: 'exalted', name: '崇敬', discount: 0.25 },
    { min: 40, id: 'honored', name: '尊敬', discount: 0.15 },
    { min: 10, id: 'friendly', name: '友善', discount: 0.05 },
    { min: -9, id: 'neutral', name: '中立', discount: 0 },
    { min: -39, id: 'cold', name: '冷淡', discount: -0.1 },
    { min: -74, id: 'hostile', name: '敌对', discount: -0.25 },
    { min: REP_MIN, id: 'hated', name: '仇敌', discount: -0.5 } ];
  function tierForRep(value) {
    var rep = clamp(toInt(value, 0), REP_MIN, REP_MAX);
    for (var i = 0; i < REP_TIERS.length; i++) {
      if (rep >= REP_TIERS[i].min) return clone(REP_TIERS[i]);
    }
    return clone(REP_TIERS[REP_TIERS.length - 1]);
  }
  function nextTierGap(value) {
    var rep = clamp(toInt(value, 0), REP_MIN, REP_MAX);
    var best = null;
    REP_TIERS.forEach(function (tier) {
      if (tier.min > rep && (best === null || tier.min < best.min)) best = tier;
    });
    return best ? { tier: clone(best), need: best.min - rep } : null;
  }
  function xpForLevel(level) {
    var lv = Math.max(1, toInt(level, 1));
    return (lv - 1) * (lv - 1) * 100;
  }
  function levelForXp(xp) { return Math.floor(Math.sqrt(Math.max(0, toInt(xp, 0)) / 100)) + 1; }

  /* ---------------- 内置任务 ----------------
   * objectives.type 对应游戏事件 visit/collect/defeat/talk/deliver/craft/
   * survive；target 为事件目标 id。requires 是条件对象，rewards 是效果对象。 */
  var DEFAULT_QUESTS = [
    { id: 'first-ember', title: '第一簇火种', faction: 'ember-wardens', giver: 'keeper-mara', summary: '去灰烬灯塔看看，守塔人说灯芯还剩一点余温。',
      objectives: [{ id: 'reach', type: 'visit', target: 'ashen-lighthouse', count: 1, label: '抵达灰烬灯塔' }, { id: 'shards', type: 'collect', target: 'ember-shard', count: 3, label: '收集余烬碎片' }],
      rewards: { gold: 40, xp: 60, rep: { 'ember-wardens': 8 }, items: { 'ember-lantern': 1 } } },
    { id: 'relight-the-beacon', title: '重燃信标', faction: 'ember-wardens', giver: 'keeper-mara', summary: '把余烬提灯带上塔顶，在风暴来临前点亮信标。', requires: { quests: ['first-ember'], items: { 'ember-lantern': 1 } },
      objectives: [{ id: 'climb', type: 'visit', target: 'lighthouse-top', count: 1, label: '登上灯塔顶部' }, { id: 'hold', type: 'survive', target: 'beacon-wind', count: 60, label: '在狂风中守住火焰（秒）' }],
      rewards: { gold: 90, xp: 140, rep: { 'ember-wardens': 14 }, items: { 'warden-cloak': 1 } } },
    { id: 'tide-ledger', title: '潮汐账本', faction: 'tide-traders', giver: 'broker-senn', summary: '商会的账本被潮水冲到了市集遗址，赶在涨潮前捞回来。',
      objectives: [{ id: 'search', type: 'visit', target: 'tidal-market-ruin', count: 1, label: '搜查潮汐市集遗址' }, { id: 'ledger', type: 'collect', target: 'tide-ledger', count: 1, label: '找回潮汐账本' }],
      rewards: { gold: 70, xp: 80, rep: { 'tide-traders': 10 } } },
    { id: 'salt-and-silver', title: '盐与银', faction: 'tide-traders', giver: 'broker-senn', summary: '替商会把海盐送到沉钟塔下的渔村，路上小心礁石蟹。', requires: { quests: ['tide-ledger'] },
      objectives: [{ id: 'deliver', type: 'deliver', target: 'bell-tower-village', count: 1, label: '把海盐送到渔村' }, { id: 'crabs', type: 'defeat', target: 'reef-crab', count: 5, label: '驱赶礁石蟹' }],
      rewards: { gold: 120, xp: 150, rep: { 'tide-traders': 12 }, items: { 'tide-compass': 1 } } },
    { id: 'names-in-ash', title: '灰中的名字', faction: 'ash-scribes', giver: 'scribe-ilo', summary: '书记官想拓印苔痕遗迹石墙上的旧文字，缺人手也缺胆量。',
      objectives: [{ id: 'enter', type: 'visit', target: 'mossbound-ruins', count: 1, label: '进入苔痕遗迹' }, { id: 'rubbings', type: 'collect', target: 'stone-rubbing', count: 4, label: '拓印石墙文字' }],
      rewards: { gold: 55, xp: 110, rep: { 'ash-scribes': 12 }, items: { 'ash-ink': 2 } } },
    { id: 'the-bell-below', title: '水下的钟声', faction: 'ash-scribes', giver: 'scribe-ilo', summary: '退潮时沉钟塔会响，书记官要你在钟声里听出敲钟的规律。', requires: { quests: ['names-in-ash'], rep: { 'ash-scribes': 10 } },
      objectives: [{ id: 'tide', type: 'visit', target: 'sunken-bell-tower', count: 1, label: '退潮时抵达沉钟塔' }, { id: 'listen', type: 'survive', target: 'bell-listening', count: 45, label: '静听钟声（秒）' }, { id: 'report', type: 'talk', target: 'scribe-ilo', count: 1, label: '向书记官汇报规律' }],
      rewards: { gold: 100, xp: 190, rep: { 'ash-scribes': 16 }, items: { 'bell-earring': 1 } } },
    { id: 'glass-road', title: '琉璃之路', faction: 'glass-nomads', giver: 'guide-yara', summary: '正午穿越琉璃沙丘是游民的成年礼，向导愿意带你走一趟。',
      objectives: [{ id: 'cross', type: 'visit', target: 'glass-dune', count: 1, label: '穿越琉璃沙丘' }, { id: 'glass', type: 'collect', target: 'sun-glass', count: 6, label: '拾取日光琉璃' }],
      rewards: { gold: 65, xp: 120, rep: { 'glass-nomads': 12 }, items: { 'dune-scarf': 1 } } },
    { id: 'windcarved-oath', title: '风蚀之誓', faction: 'glass-nomads', giver: 'guide-yara', summary: '在风蚀拱门下立誓的人，游民会当作自己人。誓言需要一件信物。', requires: { quests: ['glass-road'], rep: { 'glass-nomads': 10 } },
      objectives: [{ id: 'token', type: 'craft', target: 'oath-token', count: 1, label: '打磨誓言信物' }, { id: 'swear', type: 'visit', target: 'windcarved-arch', count: 1, label: '在风蚀拱门下立誓' }],
      rewards: { gold: 80, xp: 200, rep: { 'glass-nomads': 18 }, items: { 'nomad-map': 1 } } },
    { id: 'crimson-spring-run', title: '绯红泉水', faction: 'tide-traders', giver: 'broker-senn', summary: '绯红泉眼的温水能卖个好价钱，前提是装得下、带得回。', repeatable: true,
      objectives: [{ id: 'fill', type: 'collect', target: 'crimson-water', count: 5, label: '灌满绯红泉水' }],
      rewards: { gold: 45, xp: 50, rep: { 'tide-traders': 4 } } },
    { id: 'shrine-offerings', title: '落烬供品', faction: 'ember-wardens', giver: 'keeper-mara', summary: '落烬神龛的供品被风吹散了，守烬人请你帮忙收拢。', repeatable: true,
      objectives: [{ id: 'visit', type: 'visit', target: 'emberfall-shrine', count: 1, label: '前往落烬神龛' }, { id: 'gather', type: 'collect', target: 'shrine-offering', count: 4, label: '收拢散落的供品' }],
      rewards: { gold: 35, xp: 55, rep: { 'ember-wardens': 5 } } },
    { id: 'starfall-survey', title: '坠星勘测', faction: 'ash-scribes', giver: 'scribe-ilo', summary: '坠星坑的石头夜里发亮，书记官要三块样本和一份坐标记录。', requires: { level: 3 },
      objectives: [{ id: 'crater', type: 'visit', target: 'starfall-crater', count: 1, label: '抵达坠星坑' }, { id: 'samples', type: 'collect', target: 'star-stone', count: 3, label: '采集星石样本' }],
      rewards: { gold: 110, xp: 220, rep: { 'ash-scribes': 14 }, items: { 'star-chart': 1 } } },
    { id: 'frostbite-courier', title: '霜咬信使', faction: 'glass-nomads', giver: 'guide-yara', summary: '霜咬山口一年只停风三天，游民的信必须在这三天里送过去。', requires: { level: 4, rep: { 'glass-nomads': 5 } },
      objectives: [{ id: 'pass', type: 'visit', target: 'frostbite-pass', count: 1, label: '穿越霜咬山口' }, { id: 'letter', type: 'deliver', target: 'pass-lookout', count: 1, label: '把信交给瞭望哨' }],
      rewards: { gold: 160, xp: 280, rep: { 'glass-nomads': 16 }, items: { 'frost-boots': 1 } } } ];

  /* ---------------- 悬赏模板 ----------------
   * refreshBountyBoard 按 seed+天数确定性抽取；base* 为 1 级基准，实际数值
   * 随难度档位与玩家等级缩放，days 为接榜后有效天数。 */
  var DEFAULT_BOUNTIES = [
    { id: 'crab-cull', title: '清理礁石蟹', faction: 'tide-traders', type: 'defeat', target: 'reef-crab', baseCount: 6, baseGold: 50, baseRep: 4, days: 2, flavor: '礁石蟹又堵了渔村的码头，商会出钱清场。' },
    { id: 'shard-harvest', title: '收集余烬碎片', faction: 'ember-wardens', type: 'collect', target: 'ember-shard', baseCount: 8, baseGold: 45, baseRep: 4, days: 3, flavor: '神龛的火盆需要碎片续燃，多多益善。' },
    { id: 'dune-glass', title: '日光琉璃收购', faction: 'glass-nomads', type: 'collect', target: 'sun-glass', baseCount: 5, baseGold: 60, baseRep: 5, days: 3, flavor: '游民工匠在收成色好的日光琉璃。' },
    { id: 'pine-patrol', title: '低语松林巡逻', faction: 'ember-wardens', type: 'visit', target: 'whispering-pines', baseCount: 1, baseGold: 40, baseRep: 5, days: 2, flavor: '松林里最近没有鸟鸣，去确认发生了什么。' },
    { id: 'ink-supply', title: '灰墨原料', faction: 'ash-scribes', type: 'collect', target: 'ash-ink', baseCount: 3, baseGold: 55, baseRep: 5, days: 4, flavor: '书记官的墨快用完了，配方只认火山灰。' },
    { id: 'spring-water', title: '绯红泉水订货', faction: 'tide-traders', type: 'collect', target: 'crimson-water', baseCount: 6, baseGold: 50, baseRep: 4, days: 2, flavor: '城里的澡堂点名要绯红泉眼的温水。' },
    { id: 'arch-watch', title: '风蚀拱门值守', faction: 'glass-nomads', type: 'survive', target: 'arch-wind', baseCount: 40, baseGold: 70, baseRep: 6, days: 2, flavor: '在拱门下守一夜，记下风声的变化。' },
    { id: 'rubbing-order', title: '石墙拓印订单', faction: 'ash-scribes', type: 'collect', target: 'stone-rubbing', baseCount: 4, baseGold: 65, baseRep: 6, days: 4, flavor: '外岛学者高价收购苔痕遗迹的拓印。' } ];
  var BOUNTY_TIERS = [
    { id: 'common', name: '寻常', countMul: 1, goldMul: 1, weight: 55 },
    { id: 'tricky', name: '棘手', countMul: 1.6, goldMul: 1.9, weight: 32 },
    { id: 'dire', name: '凶险', countMul: 2.4, goldMul: 3.2, weight: 13 } ];
  function rollBountyTier(rng) {
    var total = 0;
    BOUNTY_TIERS.forEach(function (t) { total += t.weight; });
    var roll = rng() * total;
    for (var i = 0; i < BOUNTY_TIERS.length; i++) {
      roll -= BOUNTY_TIERS[i].weight;
      if (roll < 0) return BOUNTY_TIERS[i];
    }
    return BOUNTY_TIERS[0];
  }

  /* ---------------- 对话树 ----------------
   * 节点 { speaker, text, choices:[{ id, text, goto, when, effects, action,
   * showLocked }] }；goto 为 null 结束。when 不满足的选项默认隐藏，
   * showLocked:true 时灰显带 reason。action 支持 acceptQuest/turnInQuest/
   * refreshBounties。entries 为条件入口，按序取首个满足者。 */
  var DEFAULT_DIALOGUES = {
    'keeper-mara': { name: '守塔人玛拉', faction: 'ember-wardens', start: 'mara-hello',
      entries: [{ when: { questReady: 'first-ember' }, node: 'mara-turnin' }, { when: { questCompleted: 'relight-the-beacon' }, node: 'mara-after' }, { when: { questActive: 'first-ember' }, node: 'mara-waiting' }],
      nodes: {
        'mara-hello': { speaker: '守塔人玛拉', text: '风把灰吹得满脸都是。你是新来的？灯塔的火熄了三年，我还在守。', choices: [{ id: 'ask-fire', text: '火为什么会熄？', goto: 'mara-fire' }, { id: 'offer-help', text: '有什么我能帮忙的吗？', goto: 'mara-quest' }, { id: 'leave', text: '先告辞了。', goto: null }] },
        'mara-fire': { speaker: '守塔人玛拉', text: '不是风吹的。是某天夜里海面上的船全都不见了，火就自己矮了下去。', choices: [{ id: 'offer-help', text: '让我去塔顶看看。', goto: 'mara-quest' }, { id: 'leave', text: '……我先走了。', goto: null }] },
        'mara-quest': { speaker: '守塔人玛拉', text: '塔顶的灯芯还剩一点余温。带三块余烬碎片上去，看看它还认不认火。', choices: [{ id: 'accept', text: '交给我。', goto: 'mara-accepted', action: { type: 'acceptQuest', questId: 'first-ember' } }, { id: 'decline', text: '我再想想。', goto: null }] },
        'mara-accepted': { speaker: '守塔人玛拉', text: '碎片在海岸的礁石缝里找。小心脚下，潮水涨得比你想的快。', choices: [{ id: 'ok', text: '知道了。', goto: null }] },
        'mara-waiting': { speaker: '守塔人玛拉', text: '碎片凑齐了吗？灯芯的余温可不会一直等。', choices: [{ id: 'ok', text: '还在找。', goto: null }] },
        'mara-turnin': { speaker: '守塔人玛拉', text: '你身上有火的味道……灯芯认你了。这盏提灯拿去，它只在对的人手里亮。', choices: [{ id: 'turnin', text: '收下提灯。', goto: 'mara-after', action: { type: 'turnInQuest', questId: 'first-ember' } }] },
        'mara-after': { speaker: '守塔人玛拉', text: '信标亮起来那晚，三年没回港的船回来了两艘。守烬人欠你一个人情。', choices: [{ id: 'bounties', text: '最近有什么悬赏吗？', goto: 'mara-board', action: { type: 'refreshBounties' } }, { id: 'leave', text: '保重。', goto: null }] },
        'mara-board': { speaker: '守塔人玛拉', text: '告示牌刚换了新单子，自己去看。量力而行，别学那些逞强的。', choices: [{ id: 'ok', text: '好。', goto: null }] } } },
    'broker-senn': { name: '掮客森恩', faction: 'tide-traders', start: 'senn-hello',
      entries: [{ when: { questReady: 'tide-ledger' }, node: 'senn-turnin' }, { when: { rep: { 'tide-traders': 40 } }, node: 'senn-vip' }],
      nodes: {
        'senn-hello': { speaker: '掮客森恩', text: '朋友，潮水不等人，生意也不等。买消息还是接活？', choices: [{ id: 'work', text: '接活。', goto: 'senn-quest' }, { id: 'rumor', text: '最近有什么消息？（10 金币）', goto: 'senn-rumor', when: { gold: 10 }, effects: { gold: -10 }, showLocked: true }, { id: 'leave', text: '路过而已。', goto: null }] },
        'senn-rumor': { speaker: '掮客森恩', text: '十枚金币的消息：沉钟塔退潮时响的不是钟，是有人在水下敲。值不值你自己掂量。', choices: [{ id: 'ok', text: '记下了。', goto: null }] },
        'senn-quest': { speaker: '掮客森恩', text: '商会的账本被潮水冲进了市集遗址。涨潮前捞回来，价钱好说。', choices: [{ id: 'accept', text: '这活我接了。', goto: null, action: { type: 'acceptQuest', questId: 'tide-ledger' } }, { id: 'decline', text: '太冒险了。', goto: null }] },
        'senn-turnin': { speaker: '掮客森恩', text: '账本！页脚的潮汐记号还在。商会就喜欢你这种手脚利索的。', choices: [{ id: 'turnin', text: '结账吧。', goto: null, action: { type: 'turnInQuest', questId: 'tide-ledger' } }] },
        'senn-vip': { speaker: '掮客森恩', text: '哟，商会的大红人。以后你来价钱都按尊敬档走，悬赏也先给你挑。', choices: [{ id: 'bounties', text: '看看新悬赏。', goto: null, action: { type: 'refreshBounties' } }, { id: 'leave', text: '回头见。', goto: null }] } } },
    'scribe-ilo': { name: '书记官伊洛', faction: 'ash-scribes', start: 'ilo-hello',
      entries: [{ when: { questReady: 'names-in-ash' }, node: 'ilo-turnin' }],
      nodes: {
        'ilo-hello': { speaker: '书记官伊洛', text: '嘘——我在听灰落下的声音。每一粒灰，都是一句没写完的话。', choices: [{ id: 'ask', text: '书记官都在记什么？', goto: 'ilo-lore' }, { id: 'work', text: '需要人手吗？', goto: 'ilo-quest' }, { id: 'leave', text: '不打扰了。', goto: null }] },
        'ilo-lore': { speaker: '书记官伊洛', text: '记谁来过、谁走过、火熄过几次。群岛的记忆不能只靠活人，活人会忘。', choices: [{ id: 'work', text: '那我帮你记一笔。', goto: 'ilo-quest' }, { id: 'leave', text: '受教了。', goto: null }] },
        'ilo-quest': { speaker: '书记官伊洛', text: '苔痕遗迹的石墙上有旧文字，我需要四份拓印。别用手摸，文字怕油。', choices: [{ id: 'accept', text: '我去拓。', goto: null, action: { type: 'acceptQuest', questId: 'names-in-ash' } }, { id: 'decline', text: '改天吧。', goto: null }] },
        'ilo-turnin': { speaker: '书记官伊洛', text: '这字迹……是初火时代的祭文。你拓回来的不是文字，是一段没人记得的历史。', choices: [{ id: 'turnin', text: '交给你了。', goto: null, action: { type: 'turnInQuest', questId: 'names-in-ash' } }] } } },
    'guide-yara': { name: '向导雅拉', faction: 'glass-nomads', start: 'yara-hello',
      entries: [{ when: { questReady: 'glass-road' }, node: 'yara-turnin' }, { when: { rep: { 'glass-nomads': -10 }, repBelow: true }, node: 'yara-cold' }],
      nodes: {
        'yara-hello': { speaker: '向导雅拉', text: '沙丘正午会发光，眼睛不遮好半天就瞎。要过沙丘，先学会看影子。', choices: [{ id: 'cross', text: '带我穿一次琉璃沙丘。', goto: 'yara-quest' }, { id: 'leave', text: '我再准备准备。', goto: null }] },
        'yara-quest': { speaker: '向导雅拉', text: '跟紧我的脚印，顺路拾六块日光琉璃。掉队的人，沙丘不会等。', choices: [{ id: 'accept', text: '跟紧你。', goto: null, action: { type: 'acceptQuest', questId: 'glass-road' } }, { id: 'decline', text: '算了。', goto: null }] },
        'yara-turnin': { speaker: '向导雅拉', text: '脚印没乱，琉璃也够亮。这条头巾给你，游民认这个。', choices: [{ id: 'turnin', text: '谢谢。', goto: null, action: { type: 'turnInQuest', questId: 'glass-road' } }] },
        'yara-cold': { speaker: '向导雅拉', text: '游民不带不守规矩的人过沙丘。先把名声挣回来再说。', choices: [{ id: 'ok', text: '……好。', goto: null }] } } }
  };

  /* ---------------- 定义规范化与校验 ---------------- */
  function normalizeFactions(input) {
    var source = Array.isArray(input) && input.length > 0 ? input : DEFAULT_FACTIONS;
    var seen = {}; var result = [];
    source.forEach(function (item) {
      if (!isPlainObject(item) || !isNonEmptyString(item.id) || seen[item.id]) return;
      seen[item.id] = true;
      result.push({ id: item.id, name: isNonEmptyString(item.name) ? item.name : item.id,
        motto: typeof item.motto === 'string' ? item.motto : '' });
    });
    return result.length > 0 ? result : clone(DEFAULT_FACTIONS);
  }
  function normalizeObjectives(input, questId) {
    if (!Array.isArray(input)) return [];
    var seen = {}; var result = [];
    input.forEach(function (item, i) {
      if (!isPlainObject(item) || !isNonEmptyString(item.type) || !isNonEmptyString(item.target)) return;
      var id = isNonEmptyString(item.id) ? item.id : questId + '-obj-' + i;
      if (seen[id]) return;
      seen[id] = true;
      result.push({ id: id, type: item.type, target: item.target,
        count: Math.max(1, toInt(item.count, 1)),
        label: isNonEmptyString(item.label) ? item.label : item.target });
    });
    return result;
  }
  function normalizeRewards(input) {
    var source = isPlainObject(input) ? input : {};
    var rewards = { gold: Math.max(0, toInt(source.gold, 0)),
      xp: Math.max(0, toInt(source.xp, 0)), rep: {}, items: {} };
    if (isPlainObject(source.rep)) {
      Object.keys(source.rep).forEach(function (factionId) {
        var delta = toInt(source.rep[factionId], 0);
        if (delta !== 0) rewards.rep[factionId] = delta;
      });
    }
    if (isPlainObject(source.items)) {
      Object.keys(source.items).forEach(function (itemId) {
        var count = toInt(source.items[itemId], 0);
        if (count > 0) rewards.items[itemId] = count;
      });
    }
    return rewards;
  }
  function normalizeQuests(input) {
    var source = Array.isArray(input) && input.length > 0 ? input : DEFAULT_QUESTS;
    var seen = {}; var result = [];
    source.forEach(function (item) {
      if (!isPlainObject(item) || !isNonEmptyString(item.id) || seen[item.id]) return;
      var objectives = normalizeObjectives(item.objectives, item.id);
      if (objectives.length === 0) return;
      seen[item.id] = true;
      result.push({ id: item.id, title: isNonEmptyString(item.title) ? item.title : item.id,
        faction: isNonEmptyString(item.faction) ? item.faction : null,
        giver: isNonEmptyString(item.giver) ? item.giver : null,
        summary: typeof item.summary === 'string' ? item.summary : '',
        requires: isPlainObject(item.requires) ? clone(item.requires) : null,
        repeatable: item.repeatable === true,
        objectives: objectives, rewards: normalizeRewards(item.rewards) });
    });
    return result;
  }
  function normalizeBountyTemplates(input) {
    var source = Array.isArray(input) && input.length > 0 ? input : DEFAULT_BOUNTIES;
    var seen = {}; var result = [];
    source.forEach(function (item) {
      if (!isPlainObject(item) || !isNonEmptyString(item.id) || seen[item.id]) return;
      if (!isNonEmptyString(item.type) || !isNonEmptyString(item.target)) return;
      seen[item.id] = true;
      result.push({ id: item.id, title: isNonEmptyString(item.title) ? item.title : item.id,
        faction: isNonEmptyString(item.faction) ? item.faction : null,
        type: item.type, target: item.target,
        baseCount: Math.max(1, toInt(item.baseCount, 1)),
        baseGold: Math.max(1, toInt(item.baseGold, 10)), baseRep: toInt(item.baseRep, 0),
        days: Math.max(1, toInt(item.days, 2)),
        flavor: typeof item.flavor === 'string' ? item.flavor : '' });
    });
    return result;
  }
  /* 静态校验定义完整性，返回问题数组；空数组表示通过。 */
  function validateDefinitions(defs) {
    var input = isPlainObject(defs) ? defs : {};
    var factions = normalizeFactions(input.factions);
    var quests = normalizeQuests(input.quests);
    var bounties = normalizeBountyTemplates(input.bounties);
    var dialogues = isPlainObject(input.dialogues) ? input.dialogues : DEFAULT_DIALOGUES;
    var factionIds = indexById(factions);
    var questIds = indexById(quests);
    var issues = [];
    quests.forEach(function (quest) {
      if (quest.faction && !factionIds[quest.faction]) {
        issues.push('任务 ' + quest.id + ' 引用了未知阵营 ' + quest.faction);
      }
      Object.keys(quest.rewards.rep).forEach(function (factionId) {
        if (!factionIds[factionId]) issues.push('任务 ' + quest.id + ' 的声望奖励引用了未知阵营 ' + factionId);
      });
      if (quest.requires && Array.isArray(quest.requires.quests)) {
        quest.requires.quests.forEach(function (needId) {
          if (!questIds[needId]) issues.push('任务 ' + quest.id + ' 的前置任务不存在：' + needId);
          if (needId === quest.id) issues.push('任务 ' + quest.id + ' 把自己设成了前置');
        });
      }
    });
    bounties.forEach(function (bounty) {
      if (bounty.faction && !factionIds[bounty.faction]) {
        issues.push('悬赏模板 ' + bounty.id + ' 引用了未知阵营 ' + bounty.faction);
      }
    });
    Object.keys(dialogues).forEach(function (npcId) {
      var tree = dialogues[npcId];
      if (!isPlainObject(tree) || !isPlainObject(tree.nodes)) {
        issues.push('对话 ' + npcId + ' 缺少 nodes');
        return;
      }
      if (!tree.nodes[tree.start]) issues.push('对话 ' + npcId + ' 的 start 节点不存在：' + tree.start);
      (Array.isArray(tree.entries) ? tree.entries : []).forEach(function (entry) {
        if (!isPlainObject(entry) || !tree.nodes[entry.node]) {
          issues.push('对话 ' + npcId + ' 的条件入口指向不存在的节点：' + (entry && entry.node));
        }
      });
      Object.keys(tree.nodes).forEach(function (nodeId) {
        var node = tree.nodes[nodeId];
        var choices = isPlainObject(node) && Array.isArray(node.choices) ? node.choices : [];
        choices.forEach(function (choice) {
          if (!isPlainObject(choice)) return;
          if (choice.goto !== null && choice.goto !== undefined && !tree.nodes[choice.goto]) {
            issues.push('对话 ' + npcId + '/' + nodeId + ' 的选项指向不存在的节点：' + choice.goto);
          }
          if (isPlainObject(choice.action) &&
              (choice.action.type === 'acceptQuest' || choice.action.type === 'turnInQuest') &&
              !questIds[choice.action.questId]) {
            issues.push('对话 ' + npcId + '/' + nodeId + ' 的动作引用了未知任务：' + choice.action.questId);
          }
        });
      });
    });
    return issues;
  }

  /* ---------------- 引擎 ---------------- */
  function create(opts) {
    var options = isPlainObject(opts) ? opts : {};
    var factions = normalizeFactions(options.factions);
    var questDefs = normalizeQuests(options.quests);
    var bountyTemplates = normalizeBountyTemplates(options.bounties);
    var dialogues = isPlainObject(options.dialogues) ? options.dialogues : DEFAULT_DIALOGUES;
    var seed = toInt(options.seed, 20261224);
    var storageKey = (options.storageKey === null || options.storageKey === false) ? null
      : (isNonEmptyString(options.storageKey) ? options.storageKey : DEFAULT_STORAGE_KEY);
    var boardSize = clamp(toInt(options.boardSize, 4), 1, 12);
    var maxActiveBounties = clamp(toInt(options.maxActiveBounties, 3), 1, 10);
    var factionById = indexById(factions);
    var questById = indexById(questDefs);
    var listeners = {};
    var dialogueSession = null; /* { npcId, nodeId }，不持久化 */
    var state = freshState();
    function freshState() {
      var rep = {};
      factions.forEach(function (f) { rep[f.id] = 0; });
      return { day: 1, gold: Math.max(0, toInt(options.startGold, 0)),
        xp: Math.max(0, toInt(options.startXp, 0)), reputation: rep,
        inventory: {}, flags: {}, quests: {}, board: [], bounties: [],
        boardDay: 0, boardRefreshes: 0, bountySeq: 0, history: [] };
    }
    function emit(eventName, payload) {
      var handlers = listeners[eventName];
      if (!handlers) return;
      handlers.slice().forEach(function (handler) {
        try { handler(payload); } catch (err) { /* 监听器出错不拖垮引擎 */ }
      });
    }
    function logHistory(kind, detail) {
      state.history.push({ day: state.day, kind: kind, detail: detail });
      if (state.history.length > 100) state.history.splice(0, state.history.length - 100);
    }
    function questRecord(questId) {
      if (!state.quests[questId]) {
        state.quests[questId] = { status: 'inactive', progress: {}, completions: 0, acceptedDay: null };
      }
      return state.quests[questId];
    }
    function level() { return levelForXp(state.xp); }

    /* 条件对象（字段可选，多字段 AND）：{ level, gold, flag, notFlag,
     * rep:{阵营:下限}, repBelow:true 改为「低于」, items:{物品:数量},
     * questCompleted/questActive/questReady:'id', quests:[...] 全部完成 }
     * 返回 { ok, reasons:[未满足项说明] }，供 UI 直接展示锁定原因。 */
    function evaluateCondition(when) {
      var reasons = [];
      if (!isPlainObject(when)) return { ok: true, reasons: reasons };
      if (typeof when.level === 'number' && level() < when.level) {
        reasons.push('需要等级 ' + when.level + '（当前 ' + level() + '）');
      }
      if (typeof when.gold === 'number' && state.gold < when.gold) {
        reasons.push('需要金币 ' + when.gold + '（当前 ' + state.gold + '）');
      }
      if (isNonEmptyString(when.flag) && !state.flags[when.flag]) reasons.push('尚未触发：' + when.flag);
      if (isNonEmptyString(when.notFlag) && state.flags[when.notFlag]) {
        reasons.push('已触发不可逆事件：' + when.notFlag);
      }
      if (isPlainObject(when.rep)) {
        Object.keys(when.rep).forEach(function (factionId) {
          var need = toInt(when.rep[factionId], 0);
          var current = state.reputation[factionId] || 0;
          var name = factionById[factionId] ? factionById[factionId].name : factionId;
          if (when.repBelow === true) {
            if (!(current < need)) reasons.push(name + '声望需低于 ' + need + '（当前 ' + current + '）');
          } else if (current < need) {
            reasons.push(name + '声望需达到 ' + need + '（当前 ' + current + '）');
          }
        });
      }
      if (isPlainObject(when.items)) {
        Object.keys(when.items).forEach(function (itemId) {
          var need = Math.max(1, toInt(when.items[itemId], 1));
          var have = state.inventory[itemId] || 0;
          if (have < need) reasons.push('需要物品 ' + itemId + ' ×' + need + '（当前 ' + have + '）');
        });
      }
      function checkQuestField(field, wanted, label) {
        if (!isNonEmptyString(when[field])) return;
        var record = state.quests[when[field]];
        if ((record ? record.status : 'inactive') !== wanted) {
          var def = questById[when[field]];
          reasons.push('任务「' + (def ? def.title : when[field]) + '」需处于' + label);
        }
      }
      checkQuestField('questCompleted', 'completed', '已完成');
      checkQuestField('questActive', 'active', '进行中');
      checkQuestField('questReady', 'ready', '可交付');
      if (Array.isArray(when.quests)) {
        when.quests.forEach(function (questId) {
          var record = state.quests[questId];
          if (!record || record.status !== 'completed') {
            var def = questById[questId];
            reasons.push('需先完成任务「' + (def ? def.title : questId) + '」');
          }
        });
      }
      return { ok: reasons.length === 0, reasons: reasons };
    }

    /* 效果对象：{ gold:±n, xp:n, rep:{阵营:±n}, items:{物品:±n}, setFlag,
     * clearFlag }。扣减不足时整体拒绝，不做部分扣除。 */
    function applyEffects(effects) {
      if (!isPlainObject(effects)) return { ok: true, applied: {} };
      var goldDelta = toInt(effects.gold, 0);
      if (goldDelta < 0 && state.gold + goldDelta < 0) return { ok: false, reason: '金币不足' };
      if (isPlainObject(effects.items)) {
        var itemIds = Object.keys(effects.items);
        for (var i = 0; i < itemIds.length; i++) {
          var delta = toInt(effects.items[itemIds[i]], 0);
          if (delta < 0 && (state.inventory[itemIds[i]] || 0) + delta < 0) {
            return { ok: false, reason: '物品不足：' + itemIds[i] };
          }
        }
      }
      var applied = { gold: 0, xp: 0, rep: {}, items: {}, levelUp: false };
      if (goldDelta !== 0) { state.gold += goldDelta; applied.gold = goldDelta; }
      var xpDelta = Math.max(0, toInt(effects.xp, 0));
      if (xpDelta > 0) {
        var before = level();
        state.xp += xpDelta;
        applied.xp = xpDelta;
        applied.levelUp = level() > before;
        if (applied.levelUp) {
          logHistory('level-up', '升到 ' + level() + ' 级');
          emit('levelUp', { level: level(), xp: state.xp });
        }
      }
      if (isPlainObject(effects.rep)) {
        Object.keys(effects.rep).forEach(function (factionId) {
          var change = adjustReputation(factionId, effects.rep[factionId]);
          if (change) applied.rep[factionId] = change.delta;
        });
      }
      if (isPlainObject(effects.items)) {
        Object.keys(effects.items).forEach(function (itemId) {
          var itemDelta = toInt(effects.items[itemId], 0);
          if (itemDelta === 0) return;
          var next = (state.inventory[itemId] || 0) + itemDelta;
          if (next <= 0) delete state.inventory[itemId]; else state.inventory[itemId] = next;
          applied.items[itemId] = itemDelta;
        });
      }
      if (isNonEmptyString(effects.setFlag)) state.flags[effects.setFlag] = true;
      if (isNonEmptyString(effects.clearFlag)) delete state.flags[effects.clearFlag];
      persist();
      return { ok: true, applied: applied };
    }

    /* ---------------- 声望 ---------------- */
    function adjustReputation(factionId, delta) {
      if (!factionById[factionId]) return null;
      var change = toInt(delta, 0);
      if (change === 0) return null;
      var before = state.reputation[factionId] || 0;
      var after = clamp(before + change, REP_MIN, REP_MAX);
      state.reputation[factionId] = after;
      var tierBefore = tierForRep(before);
      var tierAfter = tierForRep(after);
      var result = { faction: factionId, name: factionById[factionId].name, before: before,
        after: after, delta: after - before, tier: tierAfter,
        tierChanged: tierBefore.id !== tierAfter.id };
      if (result.delta !== 0) {
        logHistory('reputation', result.name + '声望 ' + before + ' → ' + after);
        emit('reputation', result);
      }
      persist();
      return result;
    }
    function reputationReport() {
      return factions.map(function (faction) {
        var value = state.reputation[faction.id] || 0;
        return { id: faction.id, name: faction.name, motto: faction.motto, value: value,
          tier: tierForRep(value), nextTier: nextTierGap(value) };
      });
    }
    function priceFor(factionId, basePrice) { /* 商店价按声望档位折扣，最低 1 */
      var price = Math.max(0, toInt(basePrice, 0));
      if (!factionById[factionId]) return price;
      var tier = tierForRep(state.reputation[factionId] || 0);
      return Math.max(1, Math.round(price * (1 - tier.discount)));
    }

    /* ---------------- 任务 ---------------- */
    function questView(def) {
      var record = questRecord(def.id);
      var objectives = def.objectives.map(function (objective) {
        var current = Math.min(record.progress[objective.id] || 0, objective.count);
        return { id: objective.id, type: objective.type, target: objective.target,
          label: objective.label, current: current, count: objective.count,
          done: current >= objective.count };
      });
      var doneCount = objectives.filter(function (o) { return o.done; }).length;
      var gate = record.status === 'inactive'
        ? evaluateCondition(def.requires) : { ok: true, reasons: [] };
      return { id: def.id, title: def.title, faction: def.faction,
        factionName: def.faction && factionById[def.faction] ? factionById[def.faction].name : null,
        giver: def.giver, summary: def.summary, repeatable: def.repeatable,
        status: (record.status === 'inactive' && !gate.ok) ? 'locked' : record.status,
        objectives: objectives,
        progressRatio: objectives.length === 0 ? 1 : doneCount / objectives.length,
        rewards: clone(def.rewards), completions: record.completions, lockedReasons: gate.reasons };
    }
    function listQuests(filter) {
      var wanted = isPlainObject(filter) ? filter : {};
      return questDefs.map(questView).filter(function (view) {
        if (wanted.status && view.status !== wanted.status) return false;
        if (wanted.faction && view.faction !== wanted.faction) return false;
        if (wanted.giver && view.giver !== wanted.giver) return false;
        return true;
      });
    }
    function getQuest(questId) { return questById[questId] ? questView(questById[questId]) : null; }
    function canAccept(questId) {
      var def = questById[questId];
      if (!def) return { ok: false, reason: '未知任务：' + questId };
      var record = questRecord(questId);
      if (record.status === 'active' || record.status === 'ready') return { ok: false, reason: '任务已在进行中' };
      if (record.status === 'completed' && !def.repeatable) return { ok: false, reason: '任务已完成且不可重复' };
      if (record.status === 'failed') return { ok: false, reason: '任务已失败，需先重置' };
      var gate = evaluateCondition(def.requires);
      if (!gate.ok) return { ok: false, reason: gate.reasons.join('；') };
      return { ok: true };
    }
    function acceptQuest(questId) {
      var check = canAccept(questId);
      if (!check.ok) return check;
      var record = questRecord(questId);
      record.status = 'active'; record.progress = {}; record.acceptedDay = state.day;
      logHistory('quest-accepted', questById[questId].title);
      emit('questAccepted', getQuest(questId)); persist();
      return { ok: true, quest: getQuest(questId) };
    }
    function abandonQuest(questId) {
      var def = questById[questId];
      if (!def) return { ok: false, reason: '未知任务：' + questId };
      var record = questRecord(questId);
      if (record.status !== 'active' && record.status !== 'ready') return { ok: false, reason: '任务不在进行中' };
      record.status = 'inactive'; record.progress = {}; record.acceptedDay = null;
      logHistory('quest-abandoned', def.title);
      emit('questAbandoned', getQuest(questId)); persist();
      return { ok: true, quest: getQuest(questId) };
    }
    function failQuest(questId, reason) {
      var def = questById[questId];
      if (!def) return { ok: false, reason: '未知任务：' + questId };
      var record = questRecord(questId);
      if (record.status !== 'active' && record.status !== 'ready') return { ok: false, reason: '任务不在进行中' };
      record.status = 'failed';
      logHistory('quest-failed', def.title + (reason ? '（' + reason + '）' : ''));
      emit('questFailed', { quest: getQuest(questId), reason: reason || null }); persist();
      return { ok: true, quest: getQuest(questId) };
    }
    function resetQuest(questId) {
      if (!questById[questId]) return { ok: false, reason: '未知任务：' + questId };
      var record = questRecord(questId);
      record.status = 'inactive'; record.progress = {}; record.acceptedDay = null;
      persist();
      return { ok: true, quest: getQuest(questId) };
    }
    function refreshReadyState(def, record) {
      if (record.status !== 'active') return false;
      var allDone = def.objectives.every(function (objective) {
        return (record.progress[objective.id] || 0) >= objective.count;
      });
      if (!allDone) return false;
      record.status = 'ready';
      logHistory('quest-ready', def.title); emit('questReady', getQuest(def.id));
      return true;
    }
    function turnInQuest(questId) {
      var def = questById[questId];
      if (!def) return { ok: false, reason: '未知任务：' + questId };
      var record = questRecord(questId);
      if (record.status !== 'ready') return { ok: false, reason: '目标尚未全部完成' };
      var granted = applyEffects({ gold: def.rewards.gold, xp: def.rewards.xp,
        rep: def.rewards.rep, items: def.rewards.items });
      if (!granted.ok) return granted;
      record.completions += 1; record.progress = {}; record.acceptedDay = null;
      record.status = def.repeatable ? 'inactive' : 'completed';
      logHistory('quest-completed', def.title);
      var view = getQuest(questId);
      emit('questCompleted', { quest: view, rewards: granted.applied }); persist();
      return { ok: true, quest: view, rewards: granted.applied };
    }
    function recommendQuests(limit) { /* 可接任务按奖励性价比排序推荐 */
      var count = clamp(toInt(limit, 3), 1, 20);
      return listQuests({ status: 'inactive' })
        .map(function (view) {
          var repTotal = Object.keys(view.rewards.rep).reduce(function (sum, key) {
            return sum + view.rewards.rep[key];
          }, 0);
          return { quest: view, score: view.rewards.gold + view.rewards.xp * 0.6 + repTotal * 4 };
        })
        .sort(function (a, b) { return b.score - a.score; })
        .slice(0, count)
        .map(function (entry) { return entry.quest; });
    }

    /* ---------------- 事件推进（任务 + 悬赏共用） ----------------
     * 游戏侧每发生一件事调一次 notify('defeat','reef-crab')，同时推进进行中
     * 的任务目标与已接悬赏，返回变更清单供 UI 弹提示。 */
    function notify(type, target, amount) {
      var delta = Math.max(0, toInt(amount, 1));
      var updates = [];
      if (!isNonEmptyString(type) || !isNonEmptyString(target) || delta === 0) return updates;
      questDefs.forEach(function (def) {
        var record = state.quests[def.id];
        if (!record || record.status !== 'active') return;
        var touched = false;
        def.objectives.forEach(function (objective) {
          if (objective.type !== type || objective.target !== target) return;
          var before = record.progress[objective.id] || 0;
          if (before >= objective.count) return;
          var after = Math.min(objective.count, before + delta);
          record.progress[objective.id] = after;
          touched = true;
          updates.push({ kind: 'quest', questId: def.id, objectiveId: objective.id,
            label: objective.label, current: after, count: objective.count,
            done: after >= objective.count });
        });
        if (touched) refreshReadyState(def, record);
      });
      state.bounties.forEach(function (bounty) {
        if (bounty.status !== 'active' || bounty.type !== type || bounty.target !== target) return;
        bounty.progress = Math.min(bounty.count, bounty.progress + delta);
        if (bounty.progress >= bounty.count) {
          bounty.status = 'ready';
          logHistory('bounty-ready', bounty.title);
          emit('bountyReady', clone(bounty));
        }
        updates.push({ kind: 'bounty', bountyUid: bounty.uid, label: bounty.title,
          current: bounty.progress, count: bounty.count, done: bounty.status === 'ready' });
      });
      if (updates.length > 0) { emit('progress', updates); persist(); }
      return updates;
    }

    /* ---------------- 悬赏榜 ---------------- */
    function buildBounty(template, rng) {
      var tier = rollBountyTier(rng);
      var levelScale = 1 + (level() - 1) * 0.25;
      var count = Math.max(1, Math.round(template.baseCount * tier.countMul * (0.9 + rng() * 0.3)));
      var gold = Math.max(1, Math.round(template.baseGold * tier.goldMul * levelScale * (0.9 + rng() * 0.3)));
      state.bountySeq += 1;
      return { uid: 'bounty-' + state.bountySeq, templateId: template.id, title: template.title,
        flavor: template.flavor, faction: template.faction,
        factionName: template.faction && factionById[template.faction]
          ? factionById[template.faction].name : null,
        type: template.type, target: template.target, tier: tier.id, tierName: tier.name,
        count: count, progress: 0, rewardGold: gold,
        rewardRep: template.baseRep + (tier.id === 'dire' ? 4 : tier.id === 'tricky' ? 2 : 0),
        rewardXp: Math.round(gold * 0.8), postedDay: state.day,
        expiresDay: state.day + template.days, status: 'board' };
    }
    /* 同一天重复调用返回现有榜单（防刷），{force:true} 才重抽；跨天自动换新。 */
    function refreshBountyBoard(refreshOpts) {
      var force = isPlainObject(refreshOpts) && refreshOpts.force === true;
      if (!force && state.boardDay === state.day && state.board.length > 0) return clone(state.board);
      state.boardRefreshes += 1;
      var rng = makeRng(seed ^ hashString('board-' + state.day + '-' + state.boardRefreshes));
      var chosen = pickDistinct(rng, bountyTemplates, Math.min(boardSize, bountyTemplates.length));
      state.board = chosen.map(function (template) { return buildBounty(template, rng); });
      state.boardDay = state.day;
      logHistory('bounty-board', '悬赏榜刷新（第 ' + state.day + ' 天）');
      emit('bountyBoard', clone(state.board)); persist();
      return clone(state.board);
    }
    function acceptBounty(uid) {
      var index = -1;
      for (var i = 0; i < state.board.length; i++) {
        if (state.board[i].uid === uid) { index = i; break; }
      }
      if (index < 0) return { ok: false, reason: '悬赏榜上没有这一单' };
      if (state.bounties.length >= maxActiveBounties) {
        return { ok: false, reason: '同时最多接 ' + maxActiveBounties + ' 单悬赏' };
      }
      var bounty = state.board.splice(index, 1)[0];
      bounty.status = 'active';
      state.bounties.push(bounty);
      logHistory('bounty-accepted', bounty.title);
      emit('bountyAccepted', clone(bounty)); persist();
      return { ok: true, bounty: clone(bounty) };
    }
    function abandonBounty(uid) {
      for (var i = 0; i < state.bounties.length; i++) {
        if (state.bounties[i].uid !== uid) continue;
        var removed = state.bounties.splice(i, 1)[0];
        logHistory('bounty-abandoned', removed.title);
        emit('bountyAbandoned', clone(removed)); persist();
        return { ok: true, bounty: clone(removed) };
      }
      return { ok: false, reason: '没有接过这一单' };
    }
    function claimBounty(uid) {
      for (var i = 0; i < state.bounties.length; i++) {
        var bounty = state.bounties[i];
        if (bounty.uid !== uid) continue;
        if (bounty.status !== 'ready') return { ok: false, reason: '悬赏目标尚未完成' };
        state.bounties.splice(i, 1);
        var effects = { gold: bounty.rewardGold, xp: bounty.rewardXp, rep: {} };
        if (bounty.faction && bounty.rewardRep !== 0) effects.rep[bounty.faction] = bounty.rewardRep;
        var granted = applyEffects(effects);
        logHistory('bounty-claimed', bounty.title);
        emit('bountyClaimed', { bounty: clone(bounty), rewards: granted.applied }); persist();
        return { ok: true, bounty: clone(bounty), rewards: granted.applied };
      }
      return { ok: false, reason: '没有接过这一单' };
    }
    /* 推进天数：过期悬赏被清除，已接过期扣对应阵营 2 点声望。 */
    function tick(days) {
      state.day += Math.max(1, toInt(days, 1));
      var expired = [];
      state.board = state.board.filter(function (bounty) {
        if (bounty.expiresDay >= state.day) return true;
        expired.push(clone(bounty));
        return false;
      });
      state.bounties = state.bounties.filter(function (bounty) {
        if (bounty.expiresDay >= state.day) return true;
        expired.push(clone(bounty));
        if (bounty.faction) adjustReputation(bounty.faction, -2);
        logHistory('bounty-expired', bounty.title);
        return false;
      });
      if (expired.length > 0) emit('bountyExpired', expired);
      emit('dayChanged', { day: state.day, expired: expired }); persist();
      return { day: state.day, expired: expired };
    }

    /* ---------------- 对话树 ---------------- */
    function dialogueView() {
      if (!dialogueSession) return null;
      var tree = dialogues[dialogueSession.npcId];
      var node = tree && tree.nodes[dialogueSession.nodeId];
      if (!node) return null;
      var choices = (Array.isArray(node.choices) ? node.choices : [])
        .map(function (choice, index) {
          var gate = evaluateCondition(choice.when);
          return { index: index, id: choice.id || ('choice-' + index),
            text: choice.text || '……', enabled: gate.ok,
            reason: gate.ok ? null : gate.reasons.join('；'),
            visible: gate.ok || choice.showLocked === true };
        })
        .filter(function (choice) { return choice.visible; });
      return { npcId: dialogueSession.npcId, npcName: tree.name || dialogueSession.npcId,
        nodeId: dialogueSession.nodeId,
        speaker: node.speaker || tree.name || dialogueSession.npcId,
        text: node.text || '', choices: choices, ended: false };
    }
    function startDialogue(npcId) {
      var tree = dialogues[npcId];
      if (!isPlainObject(tree) || !isPlainObject(tree.nodes)) {
        return { ok: false, reason: '未知 NPC：' + npcId };
      }
      var nodeId = tree.start;
      var entries = Array.isArray(tree.entries) ? tree.entries : [];
      for (var i = 0; i < entries.length; i++) {
        if (isPlainObject(entries[i]) && tree.nodes[entries[i].node] &&
            evaluateCondition(entries[i].when).ok) { nodeId = entries[i].node; break; }
      }
      if (!tree.nodes[nodeId]) return { ok: false, reason: '对话入口节点缺失：' + npcId };
      dialogueSession = { npcId: npcId, nodeId: nodeId };
      emit('dialogueStarted', dialogueView());
      return { ok: true, dialogue: dialogueView() };
    }
    function runDialogueAction(action) {
      if (!isPlainObject(action)) return null;
      if (action.type === 'acceptQuest') return acceptQuest(action.questId);
      if (action.type === 'turnInQuest') return turnInQuest(action.questId);
      if (action.type === 'refreshBounties') return { ok: true, board: refreshBountyBoard() };
      return { ok: false, reason: '未知对话动作：' + action.type };
    }
    /* 选选项（id 或原始下标）：先验条件、再扣效果、再执行动作并跳转；任一步
     * 失败都不跳转。接任务失败（如已接）不阻断对话，其余动作失败阻断。 */
    function chooseDialogue(choiceRef) {
      if (!dialogueSession) return { ok: false, reason: '当前没有进行中的对话' };
      var tree = dialogues[dialogueSession.npcId];
      var node = tree.nodes[dialogueSession.nodeId];
      var choices = Array.isArray(node.choices) ? node.choices : [];
      var choice = null;
      if (typeof choiceRef === 'number') choice = choices[choiceRef] || null;
      else {
        for (var i = 0; i < choices.length; i++) {
          if (choices[i].id === choiceRef) { choice = choices[i]; break; }
        }
      }
      if (!choice) return { ok: false, reason: '没有这个选项' };
      var gate = evaluateCondition(choice.when);
      if (!gate.ok) return { ok: false, reason: gate.reasons.join('；') };
      var applied = null;
      if (choice.effects) {
        var effectResult = applyEffects(choice.effects);
        if (!effectResult.ok) return effectResult;
        applied = effectResult.applied;
      }
      var actionResult = runDialogueAction(choice.action);
      if (actionResult && actionResult.ok === false &&
          choice.action && choice.action.type !== 'acceptQuest') {
        return { ok: false, reason: actionResult.reason, action: actionResult };
      }
      if (choice.goto === null || choice.goto === undefined || !tree.nodes[choice.goto]) {
        var endedNpc = dialogueSession.npcId;
        dialogueSession = null;
        emit('dialogueEnded', { npcId: endedNpc });
        return { ok: true, ended: true, dialogue: null, effects: applied, action: actionResult };
      }
      dialogueSession.nodeId = choice.goto;
      var view = dialogueView();
      emit('dialogueAdvanced', view);
      return { ok: true, ended: false, dialogue: view, effects: applied, action: actionResult };
    }
    function endDialogue() {
      var was = dialogueSession;
      dialogueSession = null;
      if (was) emit('dialogueEnded', { npcId: was.npcId });
      return { ok: true, wasActive: !!was };
    }
    function listNpcs() {
      return Object.keys(dialogues).map(function (npcId) {
        var tree = dialogues[npcId];
        return { id: npcId, name: isPlainObject(tree) && tree.name ? tree.name : npcId,
          faction: isPlainObject(tree) ? (tree.faction || null) : null };
      });
    }

    /* ---------------- 持久化 ---------------- */
    function serialize() {
      return { version: SERIALIZE_VERSION, day: state.day, gold: state.gold, xp: state.xp,
        reputation: clone(state.reputation), inventory: clone(state.inventory),
        flags: clone(state.flags), quests: clone(state.quests), board: clone(state.board),
        bounties: clone(state.bounties), boardDay: state.boardDay,
        boardRefreshes: state.boardRefreshes, bountySeq: state.bountySeq,
        history: clone(state.history) };
    }
    function restore(data) {
      var parsed = data;
      if (typeof data === 'string') {
        try { parsed = JSON.parse(data); } catch (err) { return false; }
      }
      if (!isPlainObject(parsed) || parsed.version !== SERIALIZE_VERSION) return false;
      var next = freshState();
      next.day = Math.max(1, toInt(parsed.day, 1));
      next.gold = Math.max(0, toInt(parsed.gold, 0));
      next.xp = Math.max(0, toInt(parsed.xp, 0));
      if (isPlainObject(parsed.reputation)) {
        factions.forEach(function (faction) {
          next.reputation[faction.id] = clamp(toInt(parsed.reputation[faction.id], 0), REP_MIN, REP_MAX);
        });
      }
      if (isPlainObject(parsed.inventory)) {
        Object.keys(parsed.inventory).forEach(function (itemId) {
          var count = toInt(parsed.inventory[itemId], 0);
          if (count > 0) next.inventory[itemId] = count;
        });
      }
      if (isPlainObject(parsed.flags)) {
        Object.keys(parsed.flags).forEach(function (flag) {
          if (parsed.flags[flag]) next.flags[flag] = true;
        });
      }
      if (isPlainObject(parsed.quests)) {
        var valid = ['inactive', 'active', 'ready', 'completed', 'failed'];
        Object.keys(parsed.quests).forEach(function (questId) {
          if (!questById[questId] || !isPlainObject(parsed.quests[questId])) return;
          var raw = parsed.quests[questId];
          next.quests[questId] = {
            status: valid.indexOf(raw.status) >= 0 ? raw.status : 'inactive',
            progress: isPlainObject(raw.progress) ? clone(raw.progress) : {},
            completions: Math.max(0, toInt(raw.completions, 0)),
            acceptedDay: typeof raw.acceptedDay === 'number' ? raw.acceptedDay : null };
        });
      }
      function restoreBounties(list) {
        if (!Array.isArray(list)) return [];
        return list.filter(function (bounty) {
          return isPlainObject(bounty) && isNonEmptyString(bounty.uid) &&
            isNonEmptyString(bounty.type) && isNonEmptyString(bounty.target);
        }).map(clone);
      }
      next.board = restoreBounties(parsed.board);
      next.bounties = restoreBounties(parsed.bounties);
      next.boardDay = Math.max(0, toInt(parsed.boardDay, 0));
      next.boardRefreshes = Math.max(0, toInt(parsed.boardRefreshes, 0));
      next.bountySeq = Math.max(0, toInt(parsed.bountySeq, 0));
      next.history = Array.isArray(parsed.history) ? clone(parsed.history.slice(-100)) : [];
      state = next;
      dialogueSession = null;
      emit('restored', summary());
      return true;
    }
    function persist() {
      if (!storageKey) return;
      try {
        if (global.localStorage) global.localStorage.setItem(storageKey, JSON.stringify(serialize()));
      } catch (err) { /* 隐私模式/配额满：静默降级为内存运行 */ }
    }
    function loadPersisted() {
      if (!storageKey) return false;
      try {
        if (!global.localStorage) return false;
        var raw = global.localStorage.getItem(storageKey);
        return raw ? restore(raw) : false;
      } catch (err) { return false; }
    }

    /* ---------------- 汇总与渲染 ---------------- */
    function summary() {
      var counts = { inactive: 0, locked: 0, active: 0, ready: 0, completed: 0, failed: 0 };
      listQuests().forEach(function (view) {
        if (counts[view.status] !== undefined) counts[view.status] += 1;
      });
      return { day: state.day, gold: state.gold, xp: state.xp, level: level(),
        xpIntoLevel: state.xp - xpForLevel(level()),
        xpForNextLevel: xpForLevel(level() + 1) - xpForLevel(level()),
        questCounts: counts, activeBounties: state.bounties.length,
        boardSize: state.board.length, reputation: reputationReport() };
    }
    var STATUS_LABELS = { inactive: '可接取', locked: '未解锁', active: '进行中',
      ready: '可交付', completed: '已完成', failed: '已失败' };
    function render(element) { /* 简易面板：只写 innerHTML，交互由宿主接 */
      if (!element || typeof element !== 'object') return false;
      var info = summary();
      var html = ['<div class="ember-quests">',
        '<h3>任务 · 第 ' + info.day + ' 天 · Lv.' + info.level + ' · 金币 ' + info.gold + '</h3>',
        '<ul class="ember-quests-rep">'];
      info.reputation.forEach(function (rep) {
        html.push('<li>' + escapeHtml(rep.name) + '：' + rep.value +
          '（' + escapeHtml(rep.tier.name) + '）</li>');
      });
      html.push('</ul><ul class="ember-quests-list">');
      listQuests().forEach(function (view) {
        if (view.status === 'completed' || view.status === 'failed') return;
        html.push('<li><strong>' + escapeHtml(view.title) + '</strong> [' +
          escapeHtml(STATUS_LABELS[view.status] || view.status) + ']');
        if (view.status === 'locked' && view.lockedReasons.length > 0) {
          html.push('<br><small>' + escapeHtml(view.lockedReasons.join('；')) + '</small>');
        }
        view.objectives.forEach(function (objective) {
          html.push('<br><small>' + (objective.done ? '✓ ' : '· ') +
            escapeHtml(objective.label) + ' ' + objective.current + '/' + objective.count + '</small>');
        });
        html.push('</li>');
      });
      html.push('</ul>');
      if (state.board.length > 0 || state.bounties.length > 0) {
        html.push('<h4>悬赏</h4><ul class="ember-quests-bounties">');
        state.bounties.concat(state.board).forEach(function (bounty) {
          html.push('<li>[' + escapeHtml(bounty.tierName) + '] ' + escapeHtml(bounty.title) +
            ' ' + bounty.progress + '/' + bounty.count + ' · 赏金 ' + bounty.rewardGold +
            ' · 第 ' + bounty.expiresDay + ' 天到期</li>');
        });
        html.push('</ul>');
      }
      html.push('</div>');
      element.innerHTML = html.join('');
      return true;
    }

    /* ---------------- 对外 API ---------------- */
    loadPersisted();
    return {
      summary: summary, listQuests: listQuests, getQuest: getQuest,
      recommendQuests: recommendQuests, reputationReport: reputationReport,
      priceFor: priceFor, listNpcs: listNpcs,
      bountyBoard: function () { return clone(state.board); },
      activeBounties: function () { return clone(state.bounties); },
      history: function () { return clone(state.history); },
      inventory: function () { return clone(state.inventory); },
      hasItem: function (itemId, count) {
        return (state.inventory[itemId] || 0) >= Math.max(1, toInt(count, 1));
      },
      getFlag: function (flag) { return !!state.flags[flag]; },
      evaluateCondition: evaluateCondition,
      canAccept: canAccept, acceptQuest: acceptQuest, abandonQuest: abandonQuest,
      failQuest: failQuest, resetQuest: resetQuest, turnInQuest: turnInQuest,
      notify: notify, adjustReputation: adjustReputation, applyEffects: applyEffects,
      refreshBountyBoard: refreshBountyBoard, acceptBounty: acceptBounty,
      abandonBounty: abandonBounty, claimBounty: claimBounty, tick: tick,
      startDialogue: startDialogue, chooseDialogue: chooseDialogue,
      currentDialogue: dialogueView, endDialogue: endDialogue,
      on: function (eventName, handler) {
        if (!isNonEmptyString(eventName) || typeof handler !== 'function') return function () {};
        if (!listeners[eventName]) listeners[eventName] = [];
        listeners[eventName].push(handler);
        return function unsubscribe() {
          var list = listeners[eventName] || [];
          var index = list.indexOf(handler);
          if (index >= 0) list.splice(index, 1);
        };
      },
      serialize: serialize, restore: restore, render: render,
      reset: function () {
        state = freshState();
        dialogueSession = null;
        persist();
        emit('reset', summary());
        return summary();
      }
    };
  }

  /* 导出守卫：浏览器挂全局，Node 走 module.exports。 */
  var EmberQuests = {
    create: create, validateDefinitions: validateDefinitions,
    tierForRep: tierForRep, levelForXp: levelForXp, xpForLevel: xpForLevel,
    FACTIONS: clone(DEFAULT_FACTIONS), QUESTS: clone(DEFAULT_QUESTS),
    BOUNTIES: clone(DEFAULT_BOUNTIES), DIALOGUES: clone(DEFAULT_DIALOGUES),
    REP_TIERS: clone(REP_TIERS), VERSION: SERIALIZE_VERSION
  };
  global.EmberQuests = EmberQuests;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = EmberQuests;
  }
})(typeof window !== 'undefined' ? window : globalThis);
