'use strict';
require('../startup-env');
const fs = require('node:fs');
const { lookupDictionarySenses } = require('../dictionary-senses');

const CASES = [
  { word: 'fair', senses: [
    { label: '公平的', accept: ['公平','公正'] },
    { label: '集市', accept: ['集市','市集'] },
    { label: '金发的', accept: ['金发','浅色'], optional: true },
  ]},
  { word: 'mean', senses: [
    { label: '意思是', accept: ['意思','意味','表示'] },
    { label: '吝啬的', accept: ['吝啬','小气'] },
    { label: '平均的', accept: ['平均'] },
  ]},
  { word: 'light', senses: [
    { label: '光', accept: ['光','光线'] },
    { label: '灯', accept: ['灯'] },
    { label: '轻的', accept: ['轻'] },
    { label: '点燃', accept: ['点燃'] },
  ]},
  { word: 'book', senses: [
    { label: '书', accept: ['书'] },
    { label: '预订', accept: ['预订','预定','预约'] },
  ]},
  { word: 'watch', senses: [
    { label: '观看', accept: ['观看','注视'] },
    { label: '手表', accept: ['手表','腕表'] },
  ]},
  { word: 'fine', senses: [
    { label: '好的', accept: ['好','不错','良好'] },
    { label: '罚款', accept: ['罚款','罚金'] },
    { label: '精细的', accept: ['精细','精致'], optional: true },
  ]},
  { word: 'practice', senses: [
    { label: '练习', accept: ['练习','训练'] },
    { label: '惯例', accept: ['惯例','习惯','常规'], optional: true },
  ]},
  { word: 'kind', senses: [
    { label: '善良的', accept: ['善良','友善','仁慈','亲切'] },
    { label: '种类', accept: ['种类','类型','类别'] },
  ]},
  { word: 'hard', senses: [
    { label: '困难的', accept: ['困难','艰难'] },
    { label: '坚硬的', accept: ['坚硬','硬'] },
    { label: '努力地', accept: ['努力','拼命','用力'] },
  ]},
  { word: 'apple', senses: [{ label: '苹果', accept: ['苹果'] }]},
  { word: 'look after', senses: [{ label: '照顾', accept: ['照顾','照料'] }]},
  { word: 'in charge of', senses: [{ label: '负责', accept: ['负责'] }]},
  { word: 'give up', senses: [{ label: '放弃', accept: ['放弃'] }]},
];

const RUNS = 3;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function lookup(word) {
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try { return await lookupDictionarySenses(word); }
    catch (error) {
      if (error.code !== 'MINIMAX_RATE_LIMITED' || attempt === 5) throw error;
      console.log('[rate-limit] ' + word + ' wait 20s');
      await sleep(20000);
    }
  }
}

(async () => {
  const report = [];
  let missing = 0;
  for (const item of CASES) {
    const runs = [];
    for (let r = 0; r < RUNS; r += 1) {
      let senses = [];
      try { senses = await lookup(item.word); }
      catch (error) { console.log('FAIL ' + item.word + ' ' + error.message); }
      runs.push(senses.map(s => ({ cn: s.cnMeaning, pos: s.partOfSpeech, def: s.definition })));
      await sleep(2000);
    }
    const hits = item.senses.map(sense => ({
      label: sense.label,
      optional: Boolean(sense.optional),
      runs: runs.map(run => run.some(card => sense.accept.some(token => card.cn.includes(token)))),
    }));
    const lost = hits.filter(hit => !hit.optional && hit.runs.filter(Boolean).length < 2);
    missing += lost.length;
    report.push({ word: item.word, runs, hits });
    console.log(item.word + ' :: ' + runs.map(run => run.map(c => c.cn + '[' + c.pos + ']').join(' / ')).join(' || '));
    if (lost.length) console.log('  LOST: ' + lost.map(hit => hit.label).join(', '));
  }
  fs.writeFileSync('.sense-eval.json', JSON.stringify(report, null, 2));
  console.log('missing_required=' + missing);
})();
