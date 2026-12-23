const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { hashPassword } = require('../auth-service');

const {
    createSupabaseDataAdapter: createRawSupabaseDataAdapter,
    buildCacheQuestionRowsForWord,
    generateReplacementContextWithAI,
    hydrateFormalChallengeSnapshot,
    buildOptionMeanings,
} = require('../supabase-data');
const {attestRow,approveAudit}=require('./current-policy-fixture');

const DEFAULT_TEST_CONTEXT_TRANSLATION = '这是当前英文题干对应的完整中文句子翻译';
test('history completeness follows review type without rewriting original assessment snapshots',async()=>{
 const make=(id,fields)=>({id,user_id:'u',word_id:id,word_snapshot:id,test_id:'real-review-current',assessment_kind:'review',assessed_at:'2026-10-21T00:00:00Z',question_type:'4',submitted_answer:'小猫',is_correct:'correct',question_text:'',options:[],correct_answer:'小猫',...fields});
 const rows=[make('recall',{}),make('choice',{options:['食堂','教室','书店','图书馆'],correct_answer:'D',submitted_answer:'A',is_correct:'wrong'}),make('broken-choice',{options:['食堂','教室'],correct_answer:'D'}),make('broken-recall',{correct_answer:''}),make('old-type1',{question_type:'1',test_id:'real-old',options:[],correct_answer:'A'})];
 const original=JSON.parse(JSON.stringify(rows));
 const client=createFakeSupabase({users:[{id:'u',username:'child',username_key:'child'}],words:rows.map(r=>({id:r.id,user_id:'u',word:r.id})),assessments:rows});
 const history=await createSupabaseDataAdapter(client).getQuizHistory('child');
 const questions=history.flatMap(h=>h.questions),recall=questions.find(q=>q.word==='recall'),choice=questions.find(q=>q.word==='choice');
 assert.equal(recall.contentState,'complete');assert.equal(recall.answerMode,'cn_meaning');assert.deepEqual(recall.missingFields,[]);assert.doesNotMatch(recall.question,/早期/);
 assert.equal(choice.contentState,'complete');assert.equal(choice.answerMode,'sense_choice');assert.deepEqual(choice.options,['食堂','教室','书店','图书馆']);assert.equal(choice.correctAnswer,'D');assert.equal(choice.yourAnswer,'A');
 for(const word of ['broken-choice','broken-recall','old-type1'])assert.equal(questions.find(q=>q.word===word).contentState,'legacy_incomplete');
 assert.match(questions.find(q=>q.word==='old-type1').question,/早期/);
 assert.deepEqual(client.db.assessments,original);assert.equal(client.operations.filter(op=>op.kind==='update'||op.kind==='insert').length,0);
});
test('new review rounds shuffle source order and persist that order for resumption', async t => {
    // Force Fisher-Yates to return the input unchanged: it must still avoid exam order.
    t.mock.method(crypto, 'randomInt', (min, max) => max - 1);
    const words = ['apple','pear','desk'].map((word,i) => ({id:`w${i}`,user_id:'u',word,meaning_zh:`释义${i}`,mastery_status:'pending'}));
    const originals = words.map((word,i) => ({id:`a${i}`,user_id:'u',word_id:word.id,source_word_record_id:word.id,test_id:'real-source',word_snapshot:word.word,question_type:'1',submitted_answer:'A',is_correct:'wrong',assessed_at:`2026-10-20T00:00:0${i}Z`,options:[]}));
    const client = createFakeSupabase({users:[{id:'u',username:'child',username_key:'child'}],words,assessments:originals.map(row=>({...row}))});
    const adapter = createSupabaseDataAdapter(client);
    const first = await adapter.createReviewRound({userId:'child',sourceTestId:'real-source'});
    const order = first.questions.map(q=>q.recordId);
    assert.notDeepEqual(order, words.map(w=>w.id));
    assert.deepEqual([...order].sort(), words.map(w=>w.id).sort());
    const saved = client.db.assessments.filter(row=>row.test_id===first.reviewId);
    assert.deepEqual([...saved].sort((a,b)=>Date.parse(a.assessed_at)-Date.parse(b.assessed_at)).map(r=>r.word_id),order);
    for (const row of saved) assert.equal(row.correct_answer, words.find(w=>w.id===row.word_id).meaning_zh);
    const resumed = await adapter.createReviewRound({userId:'child',sourceTestId:'real-source'});
    assert.equal(resumed.reviewId, first.reviewId);
    assert.deepEqual(resumed.questions.map(q=>q.recordId), order);
    saved.forEach(row => {row.review_status='submitted';row.submitted_answer='错';row.is_correct='wrong';});
    const second = await adapter.createReviewRound({userId:'child',sourceTestId:'real-source',parentReviewId:first.reviewId});
    assert.equal(second.round, 2);
    assert.notDeepEqual(second.questions.map(q=>q.recordId),order);
    assert.deepEqual(client.db.assessments.filter(row=>row.test_id==='real-source'), originals);
});
test('practice history includes corrected legacy practice but excludes it from formal history',async()=>{
 const client=createFakeSupabase({users:[{id:'u',username:'child',username_key:'child'}],assessments:[
   {id:'a',user_id:'u',test_id:'real-old-custom',assessment_kind:'practice',is_real_assessment:false,is_correct:'correct',submitted_answer:'A',word_snapshot:'bank',question_text:'A bank.',assessed_at:'2026-10-13T00:00:00Z'},
   {id:'b',user_id:'u',test_id:'practice-new',assessment_kind:'practice',is_real_assessment:false,is_correct:'wrong',submitted_answer:'B',word_snapshot:'bank',question_text:'A new bank.',assessed_at:'2026-10-13T01:00:00Z'},
 ]});
 const adapter=createSupabaseDataAdapter(client);
 assert.equal((await adapter.getQuizHistory('child','real')).length,0);
 const practice=await adapter.getQuizHistory('child','practice');
 assert.equal(practice.length,2);assert.ok(practice.every(row=>row.mode==='practice'));
});
test('submitted teaching analysis stays the original historical snapshot when cache analysis later changes',async()=>{
 const analysis={schemaVersion:1,clue:'borrowed books',clueReason:'借阅图书是句中给出的关键线索。',correctWord:'library',correctReason:'图书馆提供图书借阅服务。',options:[
  {word:'library',fits:true,meaning:'图书馆',reason:'图书馆提供句中所需的借书服务。'},
  {word:'cafeteria',fits:false,meaning:'食堂',reason:'食堂提供饭菜，与借阅图书服务不同。'},
  {word:'gymnasium',fits:false,meaning:'体育馆',reason:'体育馆用于运动，与借阅图书服务不同。'},
  {word:'auditorium',fits:false,meaning:'礼堂',reason:'礼堂用于集会，与借阅图书服务不同。'},
 ]};
 const client=createFakeSupabase({users:[{id:'u',username:'child',username_key:'child'}],words:[{id:'w',feishu_record_id:'w',user_id:'u',word:'library',meaning_zh:'图书馆'}]});
 const adapter=createSupabaseDataAdapter(client);
 await adapter.submitAssessment({username:'child',word:'library',wordRecordId:'w',testId:'real-snapshot',questionType:1,questionText:'We borrowed books from the _____ yesterday.',contextCN:'昨天我们从图书馆借了书。',options:['A. library','B. cafeteria','C. gymnasium','D. auditorium'],optionMeanings:['图书馆','食堂','体育馆','礼堂'],correctAnswer:'A',yourAnswer:'D',correctness:'wrong',teachingAnalysis:analysis});
 client.db.question_cache.push({id:'different-cache',user_id:'u',word_id:'w',teaching_analysis:{clue:'changed'}});
 const history=await adapter.getQuizHistory('child','real');
 assert.deepEqual(history[0].questions[0].teachingAnalysis,analysis);
 assert.equal(history[0].correct,0);assert.equal(history[0].total,1);
});

function createSupabaseDataAdapter(client, options = {}) {
    const requestedTranslateWords = options.translateWords || (async words =>
        Object.fromEntries(words.map(word => [word, `中文释义-${word}`])));
    const translateWords = async words => {
        const translated = await requestedTranslateWords(words);
        return Object.fromEntries(words.map(word => {
            const base = String(translated?.[word] || '').trim();
            return [word, `${base || '中文释义'}-${word}`];
        }));
    };
    return createRawSupabaseDataAdapter(client, {
        translateContext: async () => DEFAULT_TEST_CONTEXT_TRANSLATION,
        semanticAudit: async q=>approveAudit(q),
        ...options,
        translateWords,
    });
}

const MIDDLE = String.fromCharCode(0x4e2d, 0x5b66);
const contextualDistractorsForTest = async ({ excludedDistractors = [] }) => excludedDistractors.length
    ? ['delta', 'echo', 'foxtrot']
    : ['alpha', 'bravo', 'charlie'];

test('history review resumes latest wrong round, deduplicates meanings, excludes archives and finishes once', async()=>{
    const words=[{id:'w',user_id:'u',word:'library',meaning_zh:'图书馆',mastery_status:'recognized'}, {id:'gone',user_id:'u',word:'apple',meaning_zh:'苹果',deleted_at:'2026-10-12T00:00:00Z'}];
    const source={user_id:'u',test_id:'real-source',question_type:'1',word_id:'w',source_word_record_id:'w',word_snapshot:'library',submitted_answer:'B',correct_answer:'A',is_correct:'wrong',assessed_at:'2026-10-10T00:00:00Z'};
    const client=createFakeSupabase({users:[{id:'u',username:'child',username_key:'child'}],words,assessments:[{...source,id:'s1'},{...source,id:'s2'},{...source,id:'s3',word_id:'gone',source_word_record_id:'gone',word_snapshot:'apple'}]});
    const adapter=createSupabaseDataAdapter(client);
    const original=structuredClone(client.db.assessments);
    const first=await adapter.createReviewRound({userId:'child',sourceTestId:'real-source'});
    assert.equal(first.questions.length,1);
    const retry=await adapter.createReviewRound({userId:'child',sourceTestId:'real-source'});
    assert.equal(retry.reviewId,first.reviewId);
    await adapter.submitReviewRound({userId:'child',reviewId:first.reviewId,answers:[{text:'图书馆',confidence:'sure'}]});
    const completed=await adapter.createReviewRound({userId:'child',sourceTestId:'real-source'});
    assert.equal(completed.complete,true);
    assert.equal(completed.reason,'review_complete');
    assert.deepEqual(client.db.assessments.slice(0,3),original);
});
test('archive during a review maps the surviving answer to its own stored row only',async()=>{
 const client=createFakeSupabase({users:[{id:'u',username:'child',username_key:'child'}],words:[{id:'first',user_id:'u',word:'apple',meaning_zh:'苹果'},{id:'second',user_id:'u',word:'library',meaning_zh:'图书馆'}],assessments:['first','second'].map((id,i)=>({id:'s'+i,user_id:'u',test_id:'real-source',word_id:id,source_word_record_id:id,question_type:'1',word_snapshot:id,is_correct:'wrong',submitted_answer:'B',correct_answer:'A',assessed_at:'2026-10-10T00:00:0'+i+'Z'}))});
 const adapter=createSupabaseDataAdapter(client),original=structuredClone(client.db.assessments);
 const initial=await adapter.createReviewRound({userId:'child',sourceTestId:'real-source'});
 client.db.words[0].deleted_at='2026-10-13T00:00:00Z';
 const archivedReview=structuredClone(client.db.assessments.find(row=>row.test_id===initial.reviewId&&row.word_id==='first'));
 const resumed=await adapter.createReviewRound({userId:'child',sourceTestId:'real-source'});
 assert.deepEqual(resumed.questions.map(q=>q.recordId),['second']);
 const submitted=await adapter.submitReviewRound({userId:'child',reviewId:resumed.reviewId,answers:[{text:'图书馆',confidence:'sure'}]});
 assert.equal(submitted.correct,1);assert.equal(submitted.total,1);
 assert.deepEqual(client.db.assessments.find(row=>row.test_id===initial.reviewId&&row.word_id==='first'),archivedReview);
 assert.equal(client.db.assessments.find(row=>row.test_id===initial.reviewId&&row.word_id==='second').submitted_answer,'图书馆');
 assert.deepEqual(client.db.assessments.slice(0,2),original);
});
test('initial-context history with three active meanings and archived correct words uses real meaning recall',async()=>{
 const base={user_id:'u',test_id:'real-legacy-review',question_type:'1',assessment_kind:'initial_context',submitted_answer:'A',correct_answer:'A',assessed_at:'2026-10-10T12:14:00Z'};
 const client=createFakeSupabase({users:[{id:'u',username:'child',username_key:'child'}],words:[
  {id:'apple',user_id:'u',word:'apple',meaning_zh:'苹果',deleted_at:'2026-10-12T00:00:00Z'},
  {id:'bicycle',user_id:'u',word:'bicycle',meaning_zh:'自行车',deleted_at:'2026-10-12T00:00:00Z'},
  {id:'library',user_id:'u',word:'library',meaning_zh:'图书馆',quality_flags:['selected_sense_flow_v1']},
  {id:'banner',user_id:'u',word:'carry the banner',meaning_zh:'扛旗'},
  {id:'up-to',user_id:'u',word:'up to',meaning_zh:'最多、高达'},
 ],assessments:[{...base,id:'a1',word_id:'apple',source_word_record_id:'apple',word_snapshot:'apple',is_correct:'correct'},
  {...base,id:'a2',word_id:'bicycle',source_word_record_id:'bicycle',word_snapshot:'bicycle',is_correct:'correct',submitted_answer:'B',correct_answer:'B'},
  {...base,id:'a3',word_id:'library',source_word_record_id:'library',word_snapshot:'library',is_correct:'wrong',submitted_answer:'C'}]});
 const original=structuredClone(client.db.assessments),words=structuredClone(client.db.words),adapter=createSupabaseDataAdapter(client);
 const round=await adapter.createReviewRound({userId:'child',sourceTestId:'real-legacy-review'});
 assert.deepEqual(round.questions.map(q=>({recordId:q.recordId,type:q.type,mode:q.answerMode,options:q.options,meaning:q.correctMeaning})),[{recordId:'library',type:4,mode:'cn_meaning',options:[],meaning:'图书馆'}]);
 const resume=await adapter.createReviewRound({userId:'child',sourceTestId:'real-legacy-review'});assert.equal(resume.reviewId,round.reviewId);
 const result=await adapter.submitReviewRound({userId:'child',reviewId:round.reviewId,answers:[{text:'图书馆',confidence:'sure'}]});
 assert.equal(result.correct,1);assert.equal(result.total,1);
 assert.deepEqual(client.db.assessments.slice(0,3),original);assert.deepEqual(client.db.words,words);assert.equal(client.db.game_states.length,0);
});
test('initial selected-sense recognition keeps four real choices when the active library supplies them',async()=>{
 const client=createFakeSupabase({users:[{id:'u',username:'child',username_key:'child'}],words:[
  {id:'library',user_id:'u',word:'library',meaning_zh:'图书馆',quality_flags:['selected_sense_flow_v1']},
  {id:'bank',user_id:'u',word:'bank',meaning_zh:'银行'},{id:'ball',user_id:'u',word:'ball',meaning_zh:'球'},{id:'high',user_id:'u',word:'high',meaning_zh:'高的'},
 ],assessments:[{id:'a',user_id:'u',test_id:'real-initial',word_id:'library',source_word_record_id:'library',word_snapshot:'library',question_type:'1',assessment_kind:'initial_context',submitted_answer:'A',correct_answer:'A',is_correct:'correct',assessed_at:'2026-10-10T00:00:00Z'}]});
 const round=await createSupabaseDataAdapter(client).createReviewRound({userId:'child',sourceTestId:'real-initial'});
 assert.equal(round.questions[0].answerMode,'sense_choice');assert.equal(round.questions[0].options.length,4);assert.deepEqual(new Set(round.questions[0].options),new Set(['图书馆','银行','球','高的']));
});

test('Supabase data adapter exposes database-backed child authentication', async () => {
    const salt = '00112233445566778899aabbccddeeff';
    const client = createFakeSupabase({
        users: [{
            id: 'user-test',
            username: 'test_user',
            username_key: 'test_user',
            password_hash: hashPassword('goodpass', salt),
            password_salt: salt,
            auth_created_at: '2026-08-16T00:00:00.000Z',
        }],
    });
    const adapter = createSupabaseDataAdapter(client);

    assert.deepEqual(
        await adapter.loginUser({ username: 'TEST_USER', password: 'goodpass' }),
        { user: 'test_user' }
    );
});

test('Supabase data adapter exposes database-backed admin user enumeration', async () => {
    const client = createFakeSupabase({
        users: [
            { id: 'user-2', username: 'yusi', username_key: 'yusi' },
            { id: 'user-1', username: 'Draggy', username_key: 'draggy' },
        ],
    });
    const adapter = createSupabaseDataAdapter(client);

    assert.deepEqual(await adapter.getAllUsers(), ['Draggy', 'yusi']);
});

test('Supabase data adapter exposes maintenance operations without a Feishu dependency', async () => {
    const adapter = createSupabaseDataAdapter(createFakeSupabase());

    assert.deepEqual(await adapter.deleteUserTestData('missing-user'), {
        success: true,
        deleted: 0,
        rebuilt: 0,
    });
    assert.deepEqual(await adapter.backfillTranslations('missing-user'), {
        cnFilled: 0,
        cnSkipped: 0,
        ctxFilled: 0,
        ctxSkipped: 0,
        total: 0,
    });
});

test('Supabase stats use saved progress and immutable assessments for quiz metrics', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        words: [
            { id: 'word-1', user_id: 'user-1', word: 'apple', mastery_status: 'mastered' },
            { id: 'word-2', user_id: 'user-1', word: 'banana', mastery_status: 'recognized' },
            { id: 'word-3', user_id: 'user-1', word: 'cherry', mastery_status: 'consolidating' },
            { id: 'word-4', user_id: 'user-1', word: 'date', mastery_status: 'pending' },
        ],
        assessments: [
            { id: 'assessment-1', user_id: 'user-1', word_id: 'word-1', source_word_record_id: 'word-1', test_id: 'real-quiz-1', question_text: 'Distinct synthetic context 1 ____.', assessed_at: '2026-07-20T00:00:00.000Z', question_type: '1', is_correct: 'correct', submitted_answer: 'A|sure' },
            { id: 'assessment-2', user_id: 'user-1', word_id: 'word-1', source_word_record_id: 'word-1', test_id: 'real-quiz-2', question_text: 'Distinct synthetic context 2 ____.', assessed_at: '2026-07-21T00:00:00.000Z', question_type: '2', is_correct: 'correct', submitted_answer: 'A|sure' },
            { id: 'assessment-3', user_id: 'user-1', word_id: 'word-2', source_word_record_id: 'word-2', test_id: 'real-quiz-1', question_text: 'Distinct synthetic context 1 ____.', assessed_at: '2026-07-20T00:00:00.000Z', question_type: '1', is_correct: 'wrong', submitted_answer: 'B|sure' },
            { id: 'assessment-4', user_id: 'user-1', word_id: 'word-3', source_word_record_id: 'word-3', test_id: 'real-quiz-2', question_text: 'Distinct synthetic context 2 ____.', assessed_at: '2026-07-21T00:00:00.000Z', question_type: '3', is_correct: 'correct', submitted_answer: 'A|guess' },
            { id: 'assessment-5', user_id: 'user-1', word_id: 'word-4', source_word_record_id: 'word-4', test_id: 'real-review-1', assessment_kind: 'review', assessed_at: '2026-07-21T00:00:00.000Z', question_type: '4', is_correct: 'correct', submitted_answer: 'A|sure' },
        ],
    });
    const adapter = createSupabaseDataAdapter(client);

    assert.deepEqual(await adapter.getStats('qiuqiu'), {
        user: 'qiuqiu',
        totalWords: 4,
        totalMeanings: 4,
        masteredWords: 1,
        recognizedWords: 1,
        consolidatingWords: 1,
        unseenWords: 1,
        pendingWords: 3,
        masteryStageCounts: { mastered: 1, consolidating: 1, recognized: 1, unseen: 1 },
        meaningStageCounts: { entered: 1, consolidating: 2, mastered: 1 },
        totalTests: 2,
        totalQuestions: 4,
        correctCount: 3,
        accuracyRate: '75.0%',
        lastTestTime: new Date('2026-07-21T00:00:00.000Z').getTime(),
    });

    assert.deepEqual(await adapter.getAllStats(), [await adapter.getStats('qiuqiu')]);
});

test('formal challenge hydration restores the canonical word when an old snapshot omitted it', () => {
    const question = hydrateFormalChallengeSnapshot(
        { context: 'I ate an _____.', options: ['A. apple', 'B. pear', 'C. desk', 'D. book'], answer: 'A' },
        { id: 'challenge-question-1', ordinal: 1, meaning_id: 'word-1', cache_question_id: 'cache-1', stem: 'I ate an _____.' },
        { question_text: 'I ate an _____.', options: ['A. apple', 'B. pear', 'C. desk', 'D. book'], answer: 'A', question_type: 1 },
        { id: 'word-1', feishu_record_id: 'rec-word-1', word: 'apple' },
    );
    assert.equal(question.word, 'apple');
    assert.equal(question.wordRecordId, 'rec-word-1');
});

test('Supabase game state persists shared minutes and garden state', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
    });
    const adapter = createSupabaseDataAdapter(client);
    const savedState = await adapter.saveGameState('qiuqiu', {
        baseRevision: null,
        minutes: 12,
        claimIds: ['quiz-1'],
        garden: { hearts: 3, feed: 2, outfit: '草帽', visits: 1 },
    });
    assert.deepEqual(await adapter.getGameState('qiuqiu'), {
        revision: savedState.revision,
        minutes: 12,
        claimIds: ['quiz-1'],
        garden: {
            hearts: 3,
            feed: 2,
            outfit: '草帽',
            visits: 1,
            lastAction: 'idle',
            lastGain: {},
        },
    });
});
function createFakeSupabase(seed = {}, options = {}) {
    const operations = [];
    const readOperations = [];
    const db = {
        users: [],
        words: [],
        assessments: [],
        question_cache: [],
        question_generation_jobs: [],
        quiz_sessions: [],
        game_states: [],
        parts_of_speech: [],
        word_parts_of_speech: [],
        ...seed,
    };
    db.question_cache = db.question_cache.map(row => {
        const isTypeOne = String(row.question_type || '1') === '1';
        if (!isTypeOne || Object.prototype.hasOwnProperty.call(row, 'context_zh')) return row;
        return {
            ...row,
            context_zh: DEFAULT_TEST_CONTEXT_TRANSLATION,
        };
    });

    function matchesLike(value, pattern) {
        assert.equal(pattern, 'test-%', 'fake Supabase only implements the LIKE pattern used by quiz sessions');
        return String(value ?? '').startsWith('test-');
    }

    function matches(row, filters) {
        return filters.every(filter => {
            if (filter.type === 'eq' && filter.column === 'session_state') return JSON.stringify(row.session_state) === filter.value;
            if (filter.type === 'eq') return row[filter.column] === filter.value;
            if (filter.type === 'neq') return row[filter.column] !== filter.value;
            if (filter.type === 'in') return filter.values.includes(row[filter.column]);
            if (filter.type === 'is') return (row[filter.column] ?? null) === filter.value;
            if (filter.type === 'gt') return row[filter.column] > filter.value;
            if (filter.type === 'lt') return row[filter.column] < filter.value;
            if (filter.type === 'lte') return row[filter.column] <= filter.value;
            if (filter.type === 'like') return matchesLike(row[filter.column], filter.value);
            if (filter.type === 'not' && filter.operator === 'like') {
                return !matchesLike(row[filter.column], filter.value);
            }
            return true;
        });
    }

    class Query {
        constructor(table) {
            this.table = table;
            this.filters = [];
            this.orders = [];
            this.limitCount = null;
            this.operation = 'select';
            this.payload = null;
        }

        select(columns) { this.selectColumns = columns; return this; }
        order(column, orderOptions = {}) {
            this.orders.push({ column, ascending: orderOptions.ascending !== false });
            return this;
        }
        range() { return Promise.resolve(this._result()); }
        limit(count) { this.limitCount = count; return this; }
        eq(column, value) { this.filters.push({ type: 'eq', column, value }); return this; }
        neq(column, value) { this.filters.push({ type: 'neq', column, value }); return this; }
        in(column, values) { this.filters.push({ type: 'in', column, values }); return this; }
        is(column, value) { this.filters.push({ type: 'is', column, value }); return this; }
        gt(column, value) { this.filters.push({ type: 'gt', column, value }); return this; }
        lt(column, value) { this.filters.push({ type: 'lt', column, value }); return this; }
        lte(column, value) { this.filters.push({ type: 'lte', column, value }); return this; }
        like(column, value) { this.filters.push({ type: 'like', column, value }); return this; }
        not(column, operator, value) {
            this.filters.push({ type: 'not', column, operator, value });
            return this;
        }

        insert(payload) {
            this.operation = 'insert';
            this.payload = Array.isArray(payload) ? payload : [payload];
            return this;
        }

        upsert(payload, upsertOptions = {}) {
            this.operation = 'upsert';
            this.payload = Array.isArray(payload) ? payload : [payload];
            this.upsertOptions = upsertOptions;
            return this;
        }

        update(payload) {
            this.operation = 'update';
            this.payload = payload;
            return this;
        }

        delete() {
            this.operation = 'delete';
            return this;
        }

        maybeSingle() {
            const { data, error } = this._result();
            return Promise.resolve({ data: data?.[0] || null, error });
        }

        single() {
            const { data, error } = this._result();
            return Promise.resolve({ data: data?.[0] || null, error });
        }

        then(resolve, reject) {
            return Promise.resolve(this._result()).then(resolve, reject);
        }

        _result() {
            const tableRows = db[this.table];
            if (!tableRows) return { data: null, error: new Error(`unknown table ${this.table}`) };

            const operation = {
                table: this.table,
                operation: this.operation,
                filters: this.filters.map(filter => ({ ...filter })),
                orders: this.orders.map(order => ({ ...order })),
                limitCount: this.limitCount,
                payload: Array.isArray(this.payload)
                    ? this.payload.map(row => ({ ...row }))
                    : this.payload && { ...this.payload },
                upsertOptions: this.upsertOptions && { ...this.upsertOptions },
                selectColumns: this.selectColumns,
            };
            if (this.operation !== 'select') {
                options.beforeOperation?.({ ...operation, db, operations });
                operations.push(operation);
            } else {
                readOperations.push(operation);
            }

            if (this.operation === 'update' && options.failUpdateForOnce === this.table) {
                options.failUpdateForOnce = null;
                return { data: null, error: new Error('forced ' + this.table + ' update failure') };
            }
            if (this.operation === 'update' && options.failUpdateFor === this.table) {
                return { data: null, error: new Error('forced ' + this.table + ' update failure') };
            }
            if (this.operation === 'upsert' && options.failUpsertFor === this.table) {
                return { data: null, error: new Error('forced ' + this.table + ' upsert failure') };
            }
            if (this.operation === 'delete' && options.failDeleteForOnce === this.table) {
                options.failDeleteForOnce = null;
                return { data: null, error: new Error(`forced ${this.table} delete failure`) };
            }
            if (this.operation === 'delete' && options.failDeleteFor === this.table) {
                return { data: null, error: new Error(`forced ${this.table} delete failure`) };
            }

            if (this.operation === 'insert' || this.operation === 'upsert') {
                const missingColumns = options.missingColumns?.[this.table] || [];
                const missingColumn = missingColumns.find(column =>
                    this.payload.some(row => Object.prototype.hasOwnProperty.call(row, column))
                );
                if (missingColumn) {
                    return {
                        data: null,
                        error: {
                            code: 'PGRST204',
                            message: "Could not find the '" + missingColumn + "' column of '" + this.table + "' in the schema cache",
                        },
                    };
                }
                const hasQuestionCacheConflict = candidate => tableRows.some(existingRow =>
                    existingRow.user_id === candidate.user_id
                    && existingRow.word_id === candidate.word_id
                    && existingRow.question_fingerprint === candidate.question_fingerprint
                );
                if (this.table === 'question_cache' && this.operation === 'insert'
                    && this.payload.some(hasQuestionCacheConflict)) {
                    return {
                        data: null,
                        error: {
                            code: '23505',
                            message: 'duplicate key value violates unique constraint question_cache_user_id_word_id_question_fingerprint_key',
                        },
                    };
                }
                if (this.table === 'question_cache' && this.operation === 'upsert') {
                    const payloadFingerprints = this.payload
                        .filter(row => row.question_fingerprint)
                        .map(row => [row.user_id, row.word_id, row.question_fingerprint].join('|'));
                    if (new Set(payloadFingerprints).size !== payloadFingerprints.length) {
                        return {
                            data: null,
                            error: {
                                code: '21000',
                                message: 'ON CONFLICT DO UPDATE command cannot affect row a second time',
                            },
                        };
                    }
                }
                const inserted = this.payload.map(row => {
                    const next = { ...row };
                    if (!next.id && ['words', 'assessments', 'question_cache'].includes(this.table)) {
                        next.id = `${this.table}-${tableRows.length + 1}`;
                    }
                    if (this.operation === 'upsert' && this.table === 'quiz_sessions') {
                        const existing = tableRows.find(existingRow => existingRow.test_id === next.test_id);
                        if (existing) {
                            Object.assign(existing, next);
                            return existing;
                        }
                    }
                    if (this.operation === 'upsert' && this.table === 'question_cache'
                        && this.upsertOptions.onConflict === 'user_id,word_id,question_fingerprint') {
                        const existing = tableRows.find(existingRow =>
                            existingRow.user_id === next.user_id
                            && existingRow.word_id === next.word_id
                            && existingRow.question_fingerprint === next.question_fingerprint
                        );
                        if (existing) {
                            const existingId = existing.id;
                            Object.assign(existing, next);
                            existing.id = existingId;
                            return existing;
                        }
                    }
                    if (this.operation === 'upsert' && this.table === 'question_generation_jobs'
                        && this.upsertOptions.onConflict === 'word_id') {
                        const existing = tableRows.find(existingRow => existingRow.word_id === next.word_id);
                        if (existing) {
                            const existingId = existing.id;
                            Object.assign(existing, next);
                            existing.id = existingId;
                            return existing;
                        }
                    }
                    tableRows.push(next);
                    return next;
                });
                return { data: inserted, error: null };
            }

            let rows = tableRows.filter(row => matches(row, this.filters));
            if (this.operation === 'delete') {
                for (let index = tableRows.length - 1; index >= 0; index--) {
                    if (matches(tableRows[index], this.filters)) tableRows.splice(index, 1);
                }
                return { data: rows, error: null };
            }
            if (this.operation === 'update') {
                rows = rows.map(row => {
                    Object.assign(row, this.payload);
                    return row;
                });
            }
            for (const order of this.orders.slice().reverse()) {
                rows.sort((left, right) => {
                    const comparison = String(left[order.column] ?? '').localeCompare(String(right[order.column] ?? ''));
                    return order.ascending ? comparison : -comparison;
                });
            }
            const rowLimits = [this.limitCount, options.maxSelectRows].filter(Number.isInteger);
            if (rowLimits.length) rows = rows.slice(0, Math.min(...rowLimits));
            return { data: rows, error: null };
        }
    }

    return {
        async rpc(name, args) {
            operations.push({ table: 'rpc', operation: 'rpc', name, args: { ...args } });
            if (options.failRpcName === name) return { data: null, error: new Error(`forced ${name} failure`) };
            if (options.failRpcNameOnce === name) {
                options.failRpcNameOnce = null;
                return { data: null, error: new Error(`forced ${name} failure`) };
            }
            if (name === 'archive_words') {
                const ids = args.p_record_ids;
                const rows = ids.map(id => db.words.find(row => row.user_id === args.p_user_id && (row.id === id || row.feishu_record_id === id)));
                if (rows.some(row => !row)) return {data: null, error: new Error('WORD_NOT_FOUND')};
                let deleted = 0;
                for (const row of new Set(rows)) {
                    if (row.deleted_at) continue;
                    row.deleted_at = new Date().toISOString();
                    row.question_generation_version = Number(row.question_generation_version || 1) + 1;
                    db.question_generation_jobs = db.question_generation_jobs.filter(job => job.word_id !== row.id);
                    for (const cache of db.question_cache) {
                        if (cache.word_id === row.id) cache.cache_state = 'retired';
                    }
                    deleted++;
                }
                return {data: {success: true, deleted, recordIds: ids}, error: null};
            }
            if (name === 'fence_word_question_generation') {
                const word = db.words.find(row => row.id === args.p_word_id && row.user_id === args.p_user_id);
                if (!word) return { data: null, error: null };
                word.question_generation_version = Number(word.question_generation_version || 1) + 1;
                const job = db.question_generation_jobs.find(row => row.word_id === word.id);
                const patch = { user_id: word.user_id, word_id: word.id, word_version: word.question_generation_version, status: 'pending', reason: 'word_edit', attempt_count: 0, next_attempt_at: '9999-12-31T23:59:59.999Z', lease_owner: null, lease_expires_at: null, lease_token: null, last_error_code: null, last_error_detail: null, rejection_reasons: {} };
                if (job) Object.assign(job, patch);
                else db.question_generation_jobs.push({ id: `job-${db.question_generation_jobs.length + 1}`, ...patch });
                db.question_cache = db.question_cache.filter(row => row.user_id !== word.user_id || row.word_id !== word.id);
                return { data: word.question_generation_version, error: null };
            }
            if (name === 'finalize_word_question_generation_edit') {
                const word = db.words.find(row => row.id === args.p_word_id && row.user_id === args.p_user_id);
                if (!word) return { data: false, error: null };
                const eligible = word.mastery_status !== 'mastered' && String(word.word || '').toLowerCase() !== 'genaine' && /^[a-z]+([ '-][a-z]+)*$/i.test(String(word.word || '').trim());
                if (!eligible) {
                    db.question_cache = db.question_cache.filter(row => row.user_id !== word.user_id || row.word_id !== word.id);
                    db.question_generation_jobs = db.question_generation_jobs.filter(row => row.user_id !== word.user_id || row.word_id !== word.id);
                    return { data: false, error: null };
                }
                const job = db.question_generation_jobs.find(row => row.word_id === word.id);
                const patch = { user_id: word.user_id, word_id: word.id, word_version: word.question_generation_version, status: 'pending', reason: 'word_edit', attempt_count: 0, next_attempt_at: 'rpc-now', lease_owner: null, lease_expires_at: null, lease_token: null, last_error_code: null, last_error_detail: null, rejection_reasons: {} };
                if (job) Object.assign(job, patch);
                else db.question_generation_jobs.push({ id: `job-${db.question_generation_jobs.length + 1}`, ...patch });
                return { data: true, error: null };
            }
            if (name !== 'enqueue_question_generation_job_if_needed') return { data: null, error: new Error(`unknown rpc ${name}`) };
            if (options.rpcDataFalseAlways) return { data: false, error: null };
            if (options.rpcDataFalseOnce) {
                options.rpcDataFalseOnce = false;
                return { data: false, error: null };
            }
            const job = db.question_generation_jobs.find(row => row.word_id === args.p_word_id && row.user_id === args.p_user_id);
            if (!job) {
                db.question_generation_jobs.push({
                    id: `job-${db.question_generation_jobs.length + 1}`,
                    user_id: args.p_user_id,
                    word_id: args.p_word_id,
                    status: 'pending',
                    reason: args.p_reason,
                    attempt_count: 0,
                });
                return { data: true, error: null };
            }
            if (['ready', 'needs_manual_review'].includes(job.status)) {
                Object.assign(job, {
                    status: 'pending', reason: args.p_reason, attempt_count: 0,
                    next_attempt_at: 'rpc-now', lease_owner: null, lease_expires_at: null,
                    last_error_code: null, last_error_detail: null, rejection_reasons: {}, updated_at: 'rpc-now',
                });
                return { data: true, error: null };
            }
            return { data: false, error: null };
        },
        db,
        queries: [],
        readOperations,
        operations,
        from(table) {
            this.queries.push(table);
            return new Query(table);
        },
    };
}

function seededClient() {
    return createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        words: [{
            id: 'word-1',
            feishu_record_id: 'rec-word-1',
            user_id: 'user-1',
            word: 'Apple',
            meaning_en: 'a fruit',
            level: MIDDLE,
            mastery_status: 'pending',
            entered_at: '2026-07-18T00:00:00.000Z',
        }],
        question_cache: [{
            id: 'cache-1',
            feishu_record_id: 'rec-cache-1',
            user_id: 'user-1',
            word_id: 'word-1',
            used_count: 4,
        }],
        parts_of_speech: [
            { id: 1, code: 'noun', display_name: 'noun' },
            { id: 2, code: 'adjective', display_name: 'adjective' },
        ],
    });
}

test('submitAssessment resolves username and source word record to Supabase foreign keys', async () => {
    const client = seededClient();
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const row = await adapter.submitAssessment({
        username: 'qiuqiu',
        word: 'Apple',
        sourceWordRecordId: 'rec-word-1',
        testId: 'real-gate4-test',
        questionType: 1,
        correctness: 'correct',
        yourAnswer: 'A',
        confidence: 'sure',
        source: 'question_cache',
        recordTime: '2026-07-19T10:30:00.000Z',
        level: MIDDLE,
        questionText: 'I ate an _____.',
        options: ['A. Apple', 'B. Pear', 'C. Chair', 'D. Desk'],
        correctAnswer: 'A',
        contextZh: '我吃了一个苹果。',
        optionMeanings: ['苹果', '梨', '椅子', '书桌'],
        cacheQuestionId: 'cache-1',
    });

    assert.equal(row.user_id, 'user-1');
    assert.equal(row.word_id, 'word-1');
    assert.equal(row.source_word_record_id, 'rec-word-1');
    assert.equal(row.word_snapshot, 'Apple');
    assert.equal(row.question_type, '1');
    assert.equal(row.is_correct, 'correct');
    assert.equal(row.submitted_answer, 'A');
    assert.equal(row.answer_confidence, 'sure');
    assert.equal(row.learning_day, '2026-07-19');
    assert.equal(row.context_zh, '我吃了一个苹果。');
    assert.deepEqual(row.option_meanings, ['苹果', '梨', '椅子', '书桌']);
    assert.equal(row.source_question_id, 'cache-1');
});

test('formal submission and history preserve matching Chinese glosses for two wrong options', async () => {
    const adapter = createSupabaseDataAdapter(seededClient());
    const optionMeanings = ['苹果', '小凳子', '小凳子', '书桌'];
    const [row] = await adapter.submitAssessments([{
        username: 'qiuqiu',
        word: 'apple',
        sourceWordRecordId: 'rec-word-1',
        testId: 'real-shared-distractor-glosses',
        questionType: 1,
        correctness: 'wrong',
        yourAnswer: 'B',
        confidence: 'sure',
        source: 'question_cache',
        questionText: 'I ate a juicy _____ for lunch.',
        options: ['A. apple', 'B. stool', 'C. footstool', 'D. desk'],
        correctAnswer: 'A',
        contextZh: '午饭时我吃了一个多汁的苹果。',
        optionMeanings,
    }]);

    assert.deepEqual(row.option_meanings, optionMeanings);
    const [result] = await adapter.getQuizHistory('qiuqiu', 'real');
    assert.deepEqual(result.questions[0].optionMeanings, optionMeanings);
    assert.equal(result.questions[0].contentState, 'complete');
});

test('formal type-1 assessment rejects an incomplete Chinese analysis snapshot', async () => {
    const client = seededClient();
    const adapter = createSupabaseDataAdapter(client);

    await assert.rejects(
        adapter.submitAssessment({
            username: 'qiuqiu',
            word: 'Apple',
            sourceWordRecordId: 'rec-word-1',
            testId: 'real-missing-analysis',
            questionType: 1,
            correctness: 'correct',
            yourAnswer: 'A',
            confidence: 'sure',
            source: 'question_cache',
            questionText: 'I ate an _____.',
            options: ['A. Apple', 'B. Pear', 'C. Chair', 'D. Desk'],
            correctAnswer: 'A',
            contextZh: '',
            optionMeanings: [],
        }),
        error => error.code === 'FORMAL_ANALYSIS_SNAPSHOT_REQUIRED'
    );
    assert.equal(client.db.assessments.length, 0);
});

test('cache generation persists a translated target meaning without overwriting valid Chinese', async () => {
    const untranslated = {
        id: 'word-target', user_id: 'user-1', feishu_record_id: 'rec-target',
        word: 'apple', meaning_en: 'a fruit', meaning_zh: null,
        context_en: 'The student ate an apple after lunch.',
    };
    const preserved = {
        id: 'word-preserved', user_id: 'user-1', feishu_record_id: 'rec-preserved',
        word: 'pear', meaning_en: 'a fruit', meaning_zh: '梨',
        context_en: 'The student ate a pear after lunch.',
    };
    const client = createFakeSupabase({ words: [untranslated, preserved] });
    const translations = {
        apple: '苹果', pear: '错误覆盖', river: '河流', chair: '椅子', road: '道路',
    };
    const build = word => buildCacheQuestionRowsForWord({
        client,
        user: { id: 'user-1' },
        word,
        level: MIDDLE,
        generateDistractors: async () => ['river', 'chair', 'road'],
        translateWords: async words => Object.fromEntries(words.map(value => [value, translations[value]])),
        translateContext: async sentence => sentence.includes('pear')
            ? '这个学生午饭后吃了一个梨。'
            : '这个学生午饭后吃了一个苹果。',
        generateContext: async (wordText, meaning, level, previous) => previous
            ? `After lunch, the student shared a ${wordText} with a friend.`
            : `The student ate a ${wordText} after lunch.`,
        semanticAudit: async question => approveAudit(question),
    });

    await build(untranslated);
    await build(preserved);
    assert.equal(client.db.words.find(row => row.id === 'word-target').meaning_zh, '苹果');
    assert.equal(client.db.words.find(row => row.id === 'word-preserved').meaning_zh, '梨');
});

test('cache generation does not overwrite a Chinese meaning written concurrently', async () => {
    const word = {
        id: 'word-race', user_id: 'user-1', feishu_record_id: 'rec-race',
        word: 'apple', meaning_en: 'a fruit', meaning_zh: null,
        context_en: 'The student ate an apple after lunch.',
    };
    const client = createFakeSupabase({ words: [word] }, {
        beforeOperation({ table, operation, db }) {
            if (table === 'words' && operation === 'update') db.words[0].meaning_zh = '已有释义';
        },
    });

    await assert.rejects(buildCacheQuestionRowsForWord({
        client,
        user: { id: 'user-1' },
        word,
        level: MIDDLE,
        translateWords: async () => ({ apple: '苹果' }),
    }), error => error.code === 'TRANSLATED_MEANING_PERSIST_FAILED');
    assert.equal(client.db.words[0].meaning_zh, '已有释义');
});

test('saved mastery counts in stats without rewriting assessments', async () => {
    const client = seededClient();
    const adapter = createSupabaseDataAdapter(client);
    client.db.words[0].mastery_status = 'mastered';
    client.db.assessments = [];
    assert.equal((await adapter.getStats('qiuqiu')).masteredWords, 1);
    assert.equal(client.db.assessments.length, 0);
});

test('stats retain a saved recognized stage even when no formal evidence exists', async () => {
    const client = seededClient();
    client.db.words[0].mastery_status = 'recognized';
    client.db.assessments = [];
    const stats = await createSupabaseDataAdapter(client).getStats('qiuqiu');
    assert.equal(stats.recognizedWords, 1);
    assert.equal(stats.unseenWords, 0);
});

test('late quiz mastery updates cannot demote a saved mastered meaning', async () => {
    const client = seededClient();
    client.db.words[0].mastery_status = 'mastered';
    await createSupabaseDataAdapter(client).updateWordMastery('qiuqiu', 'Apple', 'recognized');
    assert.equal(client.db.words[0].mastery_status, 'mastered');
});

test('updateWordMastery updates the resolved user word row', async () => {
    const client = seededClient();
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const rows = await adapter.updateWordMastery('qiuqiu', 'Apple', 'mastered');

    assert.equal(rows.length, 1);
    assert.equal(client.db.words[0].mastery_status, 'mastered');
    assert.ok(client.db.words[0].remembered_at);
});

test('interrupted mastery recovery only updates the unchanged word revision and preserves later parent edits', async () => {
    const originalRevision = '2026-10-01T00:00:00.000Z';
    for (const scenario of ['unchanged', 'parent-edited', 'parent-raced']) {
        const client = createFakeSupabase({
            users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
            words: [{ id: 'word-1', user_id: 'user-1', feishu_record_id: 'rec-1', word: 'bank',
                mastery_status: 'pending', updated_at: scenario === 'parent-edited' ? '2026-10-02T00:00:00.000Z' : originalRevision }],
        }, { beforeOperation: ({ table, operation, db }) => {
            if (scenario === 'parent-raced' && table === 'words' && operation === 'update') {
                db.words[0].updated_at = '2026-10-02T00:00:00.000Z';
                db.words[0].mastery_status = 'recognized';
            }
        } });
        const result = await createSupabaseDataAdapter(client).updateWordMastery('qiuqiu', 'bank', 'mastered',
            { sourceWordRecordId: 'rec-1', expectedUpdatedAt: originalRevision });
        if (scenario === 'unchanged') {
            assert.equal(result.length, 1);
            assert.equal(client.db.words[0].mastery_status, 'mastered');
            const operation = client.operations.find(x => x.table === 'words' && x.operation === 'update');
            assert.equal(operation.filters.some(f => f.column === 'updated_at' && f.value === originalRevision), true);
        } else {
            assert.deepEqual(result, []);
            assert.equal(client.db.words[0].mastery_status, scenario === 'parent-raced' ? 'recognized' : 'pending');
            assert.equal(client.operations.some(x => x.name === 'fence_word_question_generation'), false);
        }
    }
});

test('quiz mastery fences and finalizes only the exact same-spelling meaning, and retries after finalize failure', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        words: [
            { id: 'word-1', feishu_record_id: 'rec-1', user_id: 'user-1', word: 'bank', meaning_en: 'finance', mastery_status: 'pending' },
            { id: 'word-2', feishu_record_id: 'rec-2', user_id: 'user-1', word: 'bank', meaning_en: 'river', mastery_status: 'pending' },
        ],
        question_cache: [{ id: 'cache-1', user_id: 'user-1', word_id: 'word-1' }, { id: 'cache-2', user_id: 'user-1', word_id: 'word-2' }],
        question_generation_jobs: [{ id: 'job-1', user_id: 'user-1', word_id: 'word-1', status: 'generating' }, { id: 'job-2', user_id: 'user-1', word_id: 'word-2', status: 'ready' }],
    }, { failRpcNameOnce: 'finalize_word_question_generation_edit' });
    const adapter = createSupabaseDataAdapter(client);
    await assert.rejects(adapter.updateWordMastery('qiuqiu', 'bank', 'mastered', { sourceWordRecordId: 'rec-1' }));
    await adapter.updateWordMastery('qiuqiu', 'bank', 'mastered', { sourceWordRecordId: 'rec-1' });
    assert.deepEqual(client.db.question_cache.map(row => row.id), ['cache-2']);
    assert.deepEqual(client.db.question_generation_jobs.map(row => row.id), ['job-2']);
    assert.equal(client.db.words.find(row => row.id === 'word-2').mastery_status, 'pending');
});
test('updateWord maps editable fields to the recordId-owned Supabase word', async () => {
    const client = seededClient();
    client.db.words.push({
        id: 'word-2', feishu_record_id: 'rec-word-2', user_id: 'user-1',
        word: 'Apple', meaning_en: 'a technology company', mastery_status: 'pending',
    });
    client.db.parts_of_speech.push({ id: 3, code: 'verb', display_name: 'verb' });
    const adapter = createSupabaseDataAdapter(client);
    await adapter.updateWord('qiuqiu', 'Apple', {
        recordId: 'rec-word-2', word: 'apple', meaning: 'a technology company',
        cnMeaning: '????', pos: 'verb', context: 'Apple announced a product.',
        distractors: ['pear', 'banana', 'orange'], status: 'recognized',
        qualityFlags: ['reviewed'], qualityNote: 'confirmed',
    });
    const updated = client.db.words.find(row => row.id === 'word-2');
    assert.equal(updated.word, 'apple');
    assert.equal(updated.meaning_en, 'a technology company');
    assert.equal(updated.meaning_zh, '????');
    assert.equal(updated.context_en, 'Apple announced a product.');

    assert.deepEqual(updated.distractors, ['pear', 'banana', 'orange']);
    assert.equal(updated.mastery_status, 'recognized');
    assert.deepEqual(updated.quality_flags, ['reviewed']);
    assert.equal(updated.quality_note, 'confirmed');
    assert.deepEqual(client.db.word_parts_of_speech.filter(row => row.word_id === 'word-2').map(row => row.part_of_speech_id), [3]);
});
test('updateWord normalizes quality flag strings to the words text array', async () => {
    const cases = [
        { value: '', expected: [] },
        { value: '["reviewed", " needs_context ", ""]', expected: ['reviewed', 'needs_context'] },
        { value: 'reviewed, needs_context, ', expected: ['reviewed', 'needs_context'] },
        { value: ['reviewed', ' needs_context ', ''], expected: ['reviewed', ' needs_context ', ''] },
    ];

    for (const { value, expected } of cases) {
        const client = seededClient();
        await createSupabaseDataAdapter(client).updateWord('qiuqiu', 'Apple', {
            recordId: 'rec-word-1',
            qualityFlags: value,
        });
        assert.deepEqual(client.db.words.find(row => row.id === 'word-1').quality_flags, expected);
    }
});

test('updateWord gives recordId priority when a conflicting wordId is supplied', async () => {
    const client = seededClient();
    client.db.words.push({
        id: 'word-2', feishu_record_id: 'rec-word-2', user_id: 'user-1',
        word: 'Apple', meaning_en: 'a technology company', mastery_status: 'pending',
    });

    await createSupabaseDataAdapter(client).updateWord('qiuqiu', 'Apple', {
        recordId: 'rec-word-2', wordId: 'word-1', meaning: 'an updated technology company meaning',
    });

    assert.equal(client.db.words.find(row => row.id === 'word-1').meaning_en, 'a fruit');
    assert.equal(client.db.words.find(row => row.id === 'word-2').meaning_en, 'an updated technology company meaning');
});

test('updateWord fences the exact meaning with RPCs before word and POS writes', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        words: [
            { id: 'word-finance', feishu_record_id: 'rec-finance', user_id: 'user-1', word: 'bank', meaning_en: 'financial institution', mastery_status: 'pending' },
            { id: 'word-river', feishu_record_id: 'rec-river', user_id: 'user-1', word: 'bank', meaning_en: 'river edge', mastery_status: 'pending' },
        ],
        question_cache: [{ id: 'cache-river', user_id: 'user-1', word_id: 'word-river' }],
        parts_of_speech: [{ id: 1, code: 'noun', display_name: 'noun' }],
    });
    await createSupabaseDataAdapter(client).updateWord('qiuqiu', 'bank', {
        recordId: 'rec-finance', meaning: 'a financial institution', pos: 'noun',
    });
    const rpcNames = client.operations.filter(row => row.operation === 'rpc').map(row => row.name);
    const fenceIndex = client.operations.findIndex(row => row.operation === 'rpc' && row.name === 'fence_word_question_generation');
    const wordIndex = client.operations.findIndex(row => row.table === 'words' && row.operation === 'update');
    const posIndex = client.operations.findIndex(row => row.table === 'word_parts_of_speech' && row.operation === 'delete');
    const finalizeIndex = client.operations.findIndex(row => row.operation === 'rpc' && row.name === 'finalize_word_question_generation_edit');
    assert.deepEqual(rpcNames, ['fence_word_question_generation', 'finalize_word_question_generation_edit']);
    assert.ok(fenceIndex < wordIndex && wordIndex < posIndex && posIndex < finalizeIndex);
    assert.deepEqual(client.db.question_generation_jobs.map(row => row.word_id), ['word-finance']);
    assert.deepEqual(client.db.question_cache.map(row => row.id), ['cache-river']);
});

test('mastered edits finalize by removing only their fenced cache and job', async () => {
    for (const fields of [{ status: 'mastered' }]) {
        const client = createFakeSupabase({
            users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
            words: [{ id: 'word-1', feishu_record_id: 'rec-1', user_id: 'user-1', word: 'apple', meaning_en: 'fruit', mastery_status: 'pending' }],
            question_cache: [{ id: 'cache-1', user_id: 'user-1', word_id: 'word-1' }],
            question_generation_jobs: [{ id: 'job-1', user_id: 'user-1', word_id: 'word-1', status: 'generating' }],
        });
        await createSupabaseDataAdapter(client).updateWord('qiuqiu', 'apple', { recordId: 'rec-1', ...fields });
        assert.deepEqual(client.db.question_cache, []);
        assert.deepEqual(client.db.question_generation_jobs, []);
    }
});

test('same update payload recovers after POS, word, or finalize failure', async () => {
    const cases = [
        { fields: { pos: 'noun' }, options: { failDeleteForOnce: 'word_parts_of_speech' } },
        { fields: { context: 'An apple fell.' }, options: { failUpdateForOnce: 'words' } },
        { fields: { context: 'An apple fell.' }, options: { failRpcNameOnce: 'finalize_word_question_generation_edit' } },
    ];
    for (const testCase of cases) {
        const client = createFakeSupabase({
            users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
            words: [{ id: 'word-1', feishu_record_id: 'rec-1', user_id: 'user-1', word: 'apple', meaning_en: 'fruit', mastery_status: 'pending' }],
            parts_of_speech: [{ id: 1, code: 'noun', display_name: 'noun' }],
        }, testCase.options);
        const adapter = createSupabaseDataAdapter(client);
        const payload = { recordId: 'rec-1', ...testCase.fields };
        await assert.rejects(adapter.updateWord('qiuqiu', 'apple', payload));
        await adapter.updateWord('qiuqiu', 'apple', payload);
        assert.equal(client.db.question_generation_jobs.length, 1);
        assert.equal(client.db.question_generation_jobs[0].status, 'pending');
        assert.equal(client.db.question_generation_jobs[0].lease_owner, null);
    }
});
test('updateWord rejects an unowned recordId instead of changing a same-spelling word', async () => {
    const client = seededClient();
    client.db.words.push({
        id: 'word-other', feishu_record_id: 'rec-other', user_id: 'user-2',
        word: 'Apple', meaning_en: 'other user word', mastery_status: 'pending',
    });
    const adapter = createSupabaseDataAdapter(client);
    await assert.rejects(
        adapter.updateWord('qiuqiu', 'Apple', { recordId: 'rec-other', meaning: 'wrong target' }),
        /WORD_NOT_FOUND/
    );
    assert.equal(client.db.words.find(row => row.id === 'word-1').meaning_en, 'a fruit');
});

test('incrementCacheUsedCount resolves Feishu cache IDs before updating used_count', async () => {
    const client = seededClient();
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const row = await adapter.incrementCacheUsedCount('rec-cache-1');

    assert.equal(row.id, 'cache-1');
    assert.equal(row.used_count, 5);
    assert.ok(row.last_used_at);
});

test('incrementCacheUsedCount resolves database cache rows by source word record id', async () => {
    const client = seededClient();
    client.db.question_cache.push({
        id: 'cache-source-id',
        feishu_record_id: null,
        source_word_record_id: 'rec-source-word-1',
        user_id: 'user-1',
        word_id: 'word-1',
        round_type: 'primary',
        used_count: 0,
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const row = await adapter.incrementCacheUsedCount('rec-source-word-1');

    assert.equal(row.id, 'cache-source-id');
    assert.equal(row.used_count, 1);
});

test('addWord inserts a word and ordered parts of speech junction rows', async () => {
    const client = seededClient();
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const row = await adapter.addWord({
        username: 'qiuqiu',
        word: 'candid',
        meaning: 'honest and direct',
        level: MIDDLE,
        partsOfSpeech: 'n., adjective',
        recordTime: '2026-07-19T12:00:00.000Z',
    });

    assert.equal(row.user_id, 'user-1');
    assert.equal(row.word, 'candid');
    assert.equal(row.meaning_en, 'honest and direct');
    assert.equal(row.mastery_status, 'pending');
    assert.deepEqual(client.db.word_parts_of_speech.slice(-2), [
        { word_id: row.id, part_of_speech_id: 1, position: 1 },
        { word_id: row.id, part_of_speech_id: 2, position: 2 },
    ]);
});

test('addWords inserts multiple words through Supabase addWord path', async () => {
    const client = seededClient();
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const result = await adapter.addWords('qiuqiu', [
        { word: 'orange', meaning: 'a citrus fruit', level: MIDDLE, POS: ['noun'] },
        { Word: 'brisk', Meaning: 'quick and active', Level: MIDDLE, POS: 'adj.' },
    ]);

    assert.equal(result.success, true);
    assert.equal(result.count, 2);
    assert.deepEqual(result.errors, []);
    assert.equal(client.db.words.at(-2).word, 'orange');
    assert.equal(client.db.words.at(-1).word, 'brisk');
    assert.deepEqual(client.db.word_parts_of_speech.slice(-2), [
        { word_id: client.db.words.at(-2).id, part_of_speech_id: 1, position: 1 },
        { word_id: client.db.words.at(-1).id, part_of_speech_id: 2, position: 1 },
    ]);
});

test('Russian uses its standard spelling in storage and retries match either saved casing', async () => {
    const client = seededClient();
    const adapter = createSupabaseDataAdapter(client);
    const language = {word:'russian', meaning:'the language', cnMeaning:'俄语'};
    const person = {word:'Russian', meaning:'a person from Russia', cnMeaning:'俄国人'};
    const options = {selectedSenseFlow:true, confirmNewMeanings:true};
    assert.equal((await adapter.addWords('qiuqiu',[language],options)).count,1);
    assert.equal(client.db.words.at(-1).word,'Russian');
    client.db.words.at(-1).word='russian'; // Simulate a pre-fix row.
    assert.equal((await adapter.addWords('qiuqiu',[language,person],options)).count,1);
    assert.equal(client.db.words.at(-1).word,'Russian');
    assert.equal((await adapter.addWords('qiuqiu',[person],options)).count,0);
});

test('retrying selected entries skips an already saved meaning and adds the remaining word', async () => {
    const client = seededClient();
    const adapter = createSupabaseDataAdapter(client);
    const first = { word:'orange', meaning:'a citrus fruit', cnMeaning:'橙子', POS:'noun' };
    const second = { word:'brisk', meaning:'quick and active', cnMeaning:'轻快的', POS:'adjective' };
    const options = { selectedSenseFlow:true, confirmNewMeanings:true };
    assert.equal((await adapter.addWords('qiuqiu',[first],options)).count,1);
    const result = await adapter.addWords('qiuqiu',[first,second],options);
    assert.equal(result.success,true);
    assert.equal(result.count,1);
    assert.equal(client.db.words.filter(row=>row.word==='orange').length,1);
    assert.equal(client.db.words.filter(row=>row.word==='brisk').length,1);
});

test('selected-entry retry recovers a missing generation job without duplicating the saved word', async () => {
    const failure = { failUpsertFor:'question_generation_jobs' };
    const client = createFakeSupabase({users:[{id:'user-1',username:'qiuqiu',username_key:'qiuqiu'}]},failure);
    const adapter = createSupabaseDataAdapter(client);
    const words = [{word:'orange',meaning:'a citrus fruit',cnMeaning:'橙子',POS:'noun'}];
    const options = {selectedSenseFlow:true,confirmNewMeanings:true};
    assert.equal((await adapter.addWords('qiuqiu',words,options)).success,false);
    failure.failUpsertFor = null;
    assert.equal((await adapter.addWords('qiuqiu',words,options)).success,true);
    assert.equal(client.db.words.length,1);
    assert.equal(client.db.question_generation_jobs.length,1);
});

test('stats and formal quiz word reads do not join the parent-only parts-of-speech table', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        words: [{ id: 'word-1', user_id: 'user-1', word: 'apple', mastery_status: 'pending' }],
        assessments: [],
    });
    const adapter = createSupabaseDataAdapter(client);

    await adapter.getStats('qiuqiu');
    await adapter.getQuizWordsForUser('qiuqiu');

    assert.equal(client.readOperations.some(row => row.table === 'word_parts_of_speech'), false);
    assert.ok(client.readOperations.filter(row => row.table === 'words').length >= 2);
    assert.ok(client.readOperations.filter(row => row.table === 'assessments').length >= 1);
});

test('addWords requires confirmation before inserting a spelling that already exists for the child', async () => {
    const client = seededClient();
    const adapter = createSupabaseDataAdapter(client);
    const before = client.db.words.length;

    const result = await adapter.addWords('qiuqiu', [
        { word: 'apple', cnMeaning: '另一个释义' },
    ]);

    assert.equal(result.success, false);
    assert.equal(result.code, 'DUPLICATE_WORD_CONFIRMATION_REQUIRED');
    assert.equal(result.count, 0);
    assert.equal(client.db.words.length, before);
    assert.equal(result.duplicateWords[0].word, 'apple');
});

test('addWords reports a per-entry generation-job failure as a failed result', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
    }, { failUpsertFor: 'question_generation_jobs' });
    const adapter = createSupabaseDataAdapter(client);
    const result = await adapter.addWords('qiuqiu', [
        { word: 'new-word', meaning: 'a definition' },
    ]);

    assert.equal(result.success, false);
    assert.equal(result.count, 0);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], /questionGenerationJob/);
});

test('question cache status summarizes Supabase rows by level', async () => {
    const client = seededClient();
    client.db.quiz_display_events = [];
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });
    client.db.question_cache[0] = {
        ...client.db.question_cache[0],
        level: MIDDLE,
        round_type: 'primary',
        quality_status: 'ready',
        question_type: 1,
        question_fingerprint: 'fp-status-1',
        question_text: 'I ate an _____ after lunch.',
        options: ['A. apple', 'B. pear', 'C. chair', 'D. desk'],
        answer: 'A',
        option_meanings: ['水果', '水果', '座位', '家具'],
        correct_meaning: String.fromCharCode(0x6c34, 0x679c),
        generated_at: '2026-07-19T12:00:00.000Z',
    };
    client.db.question_cache[0].option_meanings = ['水果', '梨子', '座位', '家具'];
    client.db.question_cache[0]=attestRow(client.db.question_cache[0],'apple');

    const status = await adapter.getQuestionCacheStatus('qiuqiu');

    assert.equal(status.configured, true);
    assert.equal(status.total, 1);
    assert.equal(status.ready, 1);
    assert.equal(status.byLevel[MIDDLE].ready, 1);
    const cacheRead = client.readOperations.find(operation =>
        operation.table === 'question_cache' && operation.operation === 'select'
    );
    assert.match(cacheRead.selectColumns, /(?:^|,\s*)ai_audit_status(?:\s*,|$)/);
});

test('question cache status exposes safe per-user formal readiness', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [],
        assessments: [],
        quiz_display_events: [],
        question_cache: [],
        question_generation_jobs: [{
            id: 'job-1',
            user_id: 'user-1',
            status: 'needs_manual_review',
            created_at: '2026-08-30T11:20:00.000Z',
            last_error_code: 'provider error secret=must-not-leak',
        }],
    });

    const status = await createSupabaseDataAdapter(client).getQuestionCacheStatus('qiuqiu');

    assert.deepEqual(status.readiness, {
        canStartFormalQuiz: false,
        status: 'needs_attention',
        alerts: {
            belowReadyThreshold: true,
            oldestPendingOverThreshold: false,
        },
        queue: {
            pendingCount: 0,
            runningCount: 0,
            retryingCount: 0,
            failedCount: 1,
            blockedInvalidWordCount: 0,
            oldestPendingAgeMs: null,
            lastErrorCode: 'QUESTION_GENERATION_FAILED',
        },
    });
    assert.doesNotMatch(JSON.stringify(status), /must-not-leak/);
});

test('learning settings checks only the selected level cache without scanning quiz history', async () => {
    const client = createFakeSupabase({
        users: [{
            id: 'user-1',
            username: 'qiuqiu',
            username_key: 'qiuqiu',
            learning_level: MIDDLE,
        }],
        words: [{ id: 'word-1', user_id: 'user-1', word: 'apple', level: MIDDLE }],
        assessments: [{ id: 'assessment-1', user_id: 'user-1', word_id: 'word-1' }],
        question_generation_jobs: [{ id: 'job-1', user_id: 'user-1', status: 'ready' }],
        question_cache: Array.from({ length: 12 }, (_, index) => ({
            id: 'cache-' + (index + 1),
            user_id: 'user-1',
            level: index === 11 ? String.fromCharCode(0x9ad8, 0x4e2d) : MIDDLE,
            quality_status: 'ready',
            cache_state: 'active',
            ai_audit_status: 'approved',
        })),
    });
    const adapter = createSupabaseDataAdapter(client);

    const settings = await adapter.getUserLearningSettings('qiuqiu');

    assert.equal(settings.questionCacheStatus, 'ready');
    assert.deepEqual(client.queries, ['users', 'question_cache']);
    const cacheRead = client.readOperations.find(operation => operation.table === 'question_cache');
    assert.deepEqual(
        cacheRead.filters.find(filter => filter.column === 'ai_audit_status'),
        { type: 'eq', column: 'ai_audit_status', value: 'approved' },
    );
});

test('question cache status reports formal eligible meanings by level', async () => {
    const OTHER = 'CET4_6_TOEFL';
    const now = Date.now();
    const oldEnteredAt = new Date(now - (20 * 60 * 60 * 1000)).toISOString();
    const recentEnteredAt = new Date(now - (17 * 60 * 60 * 1000)).toISOString();
    const cacheRow = (id, wordId, level, overrides = {}) => {
        const targetWord = {
            'word-1': 'bank',
            'word-2': 'apple',
            'word-3': 'river',
            'word-4': 'recent',
        }[wordId];
        return {
            id,
            user_id: 'user-1',
            word_id: wordId,
            word: targetWord,
            level,
            round_type: 'primary',
            quality_status: 'ready',
            ai_audit_status: 'approved',
            cache_state: 'active',
            variant_slot: Number(id.slice(-1)),
            question_fingerprint: `fp-${id}`,
            question_type: 1,
            question_text: `We used the word ${targetWord} naturally in example ${id}.`,
            options: [`A. ${targetWord}`, `B. ${id.endsWith('1')?'chair':'bench'}`, `C. ${id.endsWith('1')?'pencil':'ruler'}`, `D. ${id.endsWith('1')?'window':'door'}`],
            answer: 'A',
            option_meanings: ['正确词义', '错误词义一', '错误词义二', '错误词义三'],
            correct_meaning: '正确词义',
            ...overrides,
        };
    };
    const client = createFakeSupabase({
        users: [{
            id: 'user-1',
            username: 'qiuqiu',
            username_key: 'qiuqiu',
            learning_level: MIDDLE,
        }],
        words: [
            { id: 'word-1', user_id: 'user-1', word: 'bank', meaning_en: 'financial institution', level: MIDDLE, entered_at: oldEnteredAt },
            { id: 'word-2', user_id: 'user-1', word: 'apple', meaning_en: 'fruit', level: MIDDLE, entered_at: oldEnteredAt },
            { id: 'word-3', user_id: 'user-1', word: 'river', meaning_en: 'waterway', level: OTHER, entered_at: oldEnteredAt },
            { id: 'word-4', user_id: 'user-1', word: 'recent', meaning_en: 'new', level: MIDDLE, entered_at: recentEnteredAt },
        ],
        question_cache: [
            cacheRow('cache-11', 'word-1', MIDDLE),
            cacheRow('cache-12', 'word-1', MIDDLE),
            cacheRow('cache-21', 'word-2', MIDDLE),
            cacheRow('cache-22', 'word-2', MIDDLE, { cache_state: 'retired' }),
            cacheRow('cache-31', 'word-3', OTHER),
            cacheRow('cache-32', 'word-3', OTHER),
            cacheRow('cache-41', 'word-4', MIDDLE),
            cacheRow('cache-42', 'word-4', MIDDLE),
        ],
        quiz_display_events: [
            {
                id: 'display-11', user_id: 'user-1', meaning_id: 'word-1',
                stem: 'We used the word bank naturally in example cache-11.',
                displayed_at: new Date(now - 24 * 60 * 60 * 1000).toISOString(),
                history_expires_at: new Date(now + 29 * 24 * 60 * 60 * 1000).toISOString(),
                counts_for_cooldown: true,
            },
            {
                id: 'display-12', user_id: 'user-1', meaning_id: 'word-1',
                stem: 'We used the word bank naturally in example cache-12.',
                displayed_at: new Date(now - 24 * 60 * 60 * 1000).toISOString(),
                history_expires_at: new Date(now + 29 * 24 * 60 * 60 * 1000).toISOString(),
                counts_for_cooldown: true,
            },
        ],
    });
    client.db.question_cache=client.db.question_cache.map(r=>attestRow(r,client.db.words.find(w=>w.id===r.word_id)?.word));
    const adapter = createSupabaseDataAdapter(client);

    const status = await adapter.getQuestionCacheStatus('qiuqiu');

    assert.deepEqual(status.eligibleReadyMeaningsByLevel, {
        '小学低年级': 0,
        [String.fromCharCode(0x5c0f, 0x5b66)]: 0,
        [MIDDLE]: 0,
        [String.fromCharCode(0x9ad8, 0x4e2d)]: 0,
        [OTHER]: 1,
    });
    assert.equal(status.eligibleReadyMeanings, 0);
});

test('formal display event reader preserves the real table shape without fabricating test_id', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        quiz_display_events: [{
            id: 'display-real-shape', user_id: 'user-1', meaning_id: 'meaning-1',
            stem: 'A real display _____ stem.',
            displayed_at: '2026-08-11T00:00:00.000Z',
            history_expires_at: '2026-09-10T00:00:00.000Z',
            counts_for_cooldown: true,
        }],
    });

    const [event] = await createSupabaseDataAdapter(client).getFormalDisplayEventsForUser('qiuqiu');
    assert.equal(Object.hasOwn(event, 'test_id'), false);
    assert.equal(event.meaning_id, 'meaning-1');
    assert.equal(event.history_expires_at, '2026-09-10T00:00:00.000Z');
});

test('getQuestionCache normalizes known elementary mojibake before enum filtering', async () => {
    const ELEMENTARY = String.fromCharCode(0x5c0f, 0x5b66);
    const MOJIBAKE_ELEMENTARY = String.fromCodePoint(0x0421, 0x0467);
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'test_user', username_key: 'test_user' }],
        words: [{
            id: 'word-1',
            feishu_record_id: 'rec-word-1',
            user_id: 'user-1',
            word: 'corn',
            meaning_en: 'yellow food',
            level: ELEMENTARY,
            mastery_status: 'pending',
        }],
        question_cache: [{
            id: 'cache-1',
            feishu_record_id: 'rec-cache-1',
            user_id: 'user-1',
            word_id: 'word-1',
            level: ELEMENTARY,
            round_type: 'primary',
            quality_status: 'ready',
            question_type: 1,
            question_text: 'I eat _____.',
            options: ['A. corn', 'B. desk', 'C. run', 'D. blue'],
            answer: 'A',
            used_count: 0,
            generated_at: '2026-07-19T12:00:00.000Z',
            question_fingerprint: 'cache-1-fingerprint',
        }],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const rows = await adapter.getQuestionCache('test_user', MOJIBAKE_ELEMENTARY, 'primary');

    assert.equal(rows.length, 1);
    assert.equal(rows[0].level, ELEMENTARY);
});

test('getQuestionCache excludes ready rows without a question fingerprint', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        words: [{ id: 'word-1', feishu_record_id: 'rec-word-1', user_id: 'user-1', word: 'apple', level: MIDDLE }],
        question_cache: [
            {
                id: 'missing-fingerprint', user_id: 'user-1', word_id: 'word-1', level: MIDDLE,
                round_type: 'primary', quality_status: 'ready', cache_state: 'active', question_fingerprint: null,
            },
            {
                id: 'valid-fingerprint', user_id: 'user-1', word_id: 'word-1', level: MIDDLE,
                round_type: 'primary', quality_status: 'ready', cache_state: 'active', question_fingerprint: 'valid-fingerprint',
            },
        ],
    });

    const rows = await createSupabaseDataAdapter(client).getQuestionCache('qiuqiu', MIDDLE, 'primary');

    assert.deepEqual(rows.map(row => row.id), ['valid-fingerprint']);
});
test('rebuildQuestionCacheForUser writes ready elementary cache rows to Supabase', async () => {
    const ELEMENTARY = String.fromCharCode(0x5c0f, 0x5b66);
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: ELEMENTARY }],
        words: [
            ['corn', 'A yellow food that grows on a tall plant.'],
            ['cheek', 'The soft side of your face.'],
            ['roll', 'To move by turning over and over.'],
            ['puppy', 'A young dog.'],
            ['kitten', 'A young cat.'],
            ['chick', 'A baby bird.'],
            ['climb', 'To go up something.'],
            ['sweater', 'Warm clothes for the top of your body.'],
            ['clap', 'To hit your hands together to make a sound.'],
            ['swing', 'A seat that moves back and forth.'],
        ].map(([word, meaning], index) => ({
            id: `word-${index + 1}`,
            feishu_record_id: `rec-word-${index + 1}`,
            user_id: 'user-1',
            word,
            meaning_en: meaning,
            meaning_zh: meaning,
            level: ELEMENTARY,
            mastery_status: 'pending',
            entered_at: `2026-07-19T00:00:${String(index).padStart(2, '0')}.000Z`,
        })),
        assessments: [],
        question_cache: [],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
        generateContext: async word => `A second friendly sentence uses ${word} today.`,
        generateDistractors: contextualDistractorsForTest,
    });

    const result = await adapter.rebuildQuestionCacheForUser('qiuqiu');
    assert.equal(result.configured, true);
    assert.equal(result.level, ELEMENTARY);
    assert.equal(result.count, 20);
    const cornQuestion = client.db.question_cache.find(row =>
        row.word_id === 'word-1' && row.round_type === 'primary'
    );
    assert.match(cornQuestion.question_text, /dinner today/);
    assert.equal(client.db.question_cache.filter(row =>
        row.user_id === 'user-1' &&
        row.level === ELEMENTARY &&
        row.round_type === 'primary' &&
        row.quality_status === 'ready'
    ).length, 20);
});

test('updateUserLearningSettings updates Supabase user level and retires stale cache while preserving history references', async () => {
    const ELEMENTARY = String.fromCharCode(0x5c0f, 0x5b66);
    const HIGH = String.fromCharCode(0x9ad8, 0x4e2d);
    const client = createFakeSupabase({
        users: [{
            id: 'user-1',
            username: 'qiuqiu',
            username_key: 'qiuqiu',
            learning_level: HIGH,
            level_changed_at: null,
        }],
        words: [],
        assessments: [],
        question_cache: [{
            id: 'cache-1',
            user_id: 'user-1',
            word_id: 'word-1',
            level: HIGH,
            quality_status: 'ready',
        }],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const result = await adapter.updateUserLearningSettings('qiuqiu', ELEMENTARY);

    assert.equal(result.success, true);
    assert.equal(result.settings.learningLevel, ELEMENTARY);
    assert.equal(client.db.users[0].learning_level, ELEMENTARY);
    assert.ok(client.db.users[0].level_changed_at);
    assert.equal(client.db.question_cache.length, 1);
    assert.equal(client.db.question_cache[0].id, 'cache-1');
    assert.equal(client.db.question_cache[0].cache_state, 'retired');
});

test('updateUserLearningSettings repairs missing migrated user level despite cooldown timestamp', async () => {
    const HIGH = String.fromCharCode(0x9ad8, 0x4e2d);
    const client = createFakeSupabase({
        users: [{
            id: 'user-1',
            username: 'yusi',
            username_key: 'yusi',
            learning_level: null,
            level_changed_at: new Date().toISOString(),
        }],
        words: [],
        assessments: [],
        question_cache: [{
            id: 'cache-1',
            user_id: 'user-1',
            word_id: 'word-1',
            level: HIGH,
            quality_status: 'ready',
        }],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const result = await adapter.updateUserLearningSettings('yusi', HIGH);

    assert.equal(result.success, true);
    assert.equal(result.settings.learningLevel, HIGH);
    assert.equal(client.db.users[0].learning_level, HIGH);
    assert.ok(client.db.users[0].level_changed_at);
    assert.equal(client.db.question_cache.length, 1);
    assert.equal(client.db.question_cache[0].id, 'cache-1');
    assert.equal(client.db.question_cache[0].cache_state, 'retired');
});
test('updateUserLearningSettings repairs mistaken elementary level when migrated words are unassigned', async () => {
    const ELEMENTARY = String.fromCharCode(0x5c0f, 0x5b66);
    const HIGH = String.fromCharCode(0x9ad8, 0x4e2d);
    const client = createFakeSupabase({
        users: [{
            id: 'user-1',
            username: 'yusi',
            username_key: 'yusi',
            learning_level: ELEMENTARY,
            level_changed_at: new Date().toISOString(),
        }],
        words: [{
            id: 'word-1',
            feishu_record_id: 'rec-word-1',
            user_id: 'user-1',
            word: 'absurd',
            meaning_en: 'wildly unreasonable',
            level: null,
            mastery_status: 'pending',
            entered_at: '2026-07-19T00:00:00.000Z',
        }],
        assessments: [],
        question_cache: [{
            id: 'cache-1',
            user_id: 'user-1',
            word_id: 'word-1',
            level: ELEMENTARY,
            quality_status: 'ready',
        }],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const result = await adapter.updateUserLearningSettings('yusi', HIGH);

    assert.equal(result.success, true);
    assert.equal(result.settings.learningLevel, HIGH);
    assert.equal(client.db.users[0].learning_level, HIGH);
    assert.equal(client.db.question_cache.length, 1);
    assert.equal(client.db.question_cache[0].id, 'cache-1');
    assert.equal(client.db.question_cache[0].cache_state, 'retired');
});
test('updateUserLearningSettings repairs mistaken elementary level when migrated words already target high', async () => {
    const ELEMENTARY = String.fromCharCode(0x5c0f, 0x5b66);
    const HIGH = String.fromCharCode(0x9ad8, 0x4e2d);
    const client = createFakeSupabase({
        users: [{
            id: 'user-1',
            username: 'yusi',
            username_key: 'yusi',
            learning_level: ELEMENTARY,
            level_changed_at: new Date().toISOString(),
        }],
        words: [{
            id: 'word-1',
            feishu_record_id: 'rec-word-1',
            user_id: 'user-1',
            word: 'advanced',
            meaning_en: 'highly developed',
            level: HIGH,
            mastery_status: 'pending',
            entered_at: '2026-07-19T00:00:00.000Z',
        }],
        assessments: [],
        question_cache: [{
            id: 'cache-1',
            user_id: 'user-1',
            word_id: 'word-1',
            level: ELEMENTARY,
            quality_status: 'ready',
        }],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const result = await adapter.updateUserLearningSettings('yusi', HIGH);

    assert.equal(result.success, true);
    assert.equal(result.settings.learningLevel, HIGH);
    assert.equal(client.db.users[0].learning_level, HIGH);
    assert.equal(client.db.question_cache.length, 1);
    assert.equal(client.db.question_cache[0].id, 'cache-1');
    assert.equal(client.db.question_cache[0].cache_state, 'retired');
});
test('updateUserLearningSettings repairs mistaken elementary level when high words dominate', async () => {
    const ELEMENTARY = String.fromCharCode(0x5c0f, 0x5b66);
    const HIGH = String.fromCharCode(0x9ad8, 0x4e2d);
    const highWords = Array.from({ length: 10 }, (_, index) => ({
        id: `high-word-${index + 1}`,
        feishu_record_id: `rec-high-word-${index + 1}`,
        user_id: 'user-1',
        word: `advanced${index + 1}`,
        meaning_en: 'high-school vocabulary',
        level: HIGH,
        mastery_status: 'pending',
        entered_at: `2026-07-19T00:00:${String(index).padStart(2, '0')}.000Z`,
    }));
    const elementaryWords = Array.from({ length: 2 }, (_, index) => ({
        id: `elementary-word-${index + 1}`,
        feishu_record_id: `rec-elementary-word-${index + 1}`,
        user_id: 'user-1',
        word: `simple${index + 1}`,
        meaning_en: 'elementary vocabulary',
        level: ELEMENTARY,
        mastery_status: 'pending',
        entered_at: `2026-07-19T00:01:${String(index).padStart(2, '0')}.000Z`,
    }));
    const client = createFakeSupabase({
        users: [{
            id: 'user-1',
            username: 'yusi',
            username_key: 'yusi',
            learning_level: ELEMENTARY,
            level_changed_at: new Date().toISOString(),
        }],
        words: [...highWords, ...elementaryWords],
        assessments: [],
        question_cache: [{
            id: 'cache-1',
            user_id: 'user-1',
            word_id: 'high-word-1',
            level: ELEMENTARY,
            quality_status: 'ready',
        }],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const result = await adapter.updateUserLearningSettings('yusi', HIGH);

    assert.equal(result.success, true);
    assert.equal(result.settings.learningLevel, HIGH);
    assert.equal(client.db.users[0].learning_level, HIGH);
    assert.equal(client.db.question_cache.length, 1);
    assert.equal(client.db.question_cache[0].id, 'cache-1');
    assert.equal(client.db.question_cache[0].cache_state, 'retired');
});
test('updateUserLearningSettings blocks normal user level change inside 7-day cooldown and preserves active cache', async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const MIDDLE = String.fromCharCode(0x4e2d, 0x5b66);
    const HIGH = String.fromCharCode(0x9ad8, 0x4e2d);
    const lastChangedMs = Date.now() - 3 * DAY;
    const client = createFakeSupabase({
        users: [{
            id: 'user-1',
            username: 'qiuqiu',
            username_key: 'qiuqiu',
            learning_level: MIDDLE,
            level_changed_at: new Date(lastChangedMs).toISOString(),
        }],
        words: [],
        assessments: [],
        question_cache: [{
            id: 'cache-1',
            user_id: 'user-1',
            word_id: 'word-1',
            level: MIDDLE,
            cache_state: 'active',
            quality_status: 'ready',
        }],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const result = await adapter.updateUserLearningSettings('qiuqiu', HIGH);

    assert.equal(result.success, false);
    assert.equal(result.error, 'cooldown');
    assert.equal(result.settings.canChangeLevel, false);
    assert.equal(result.settings.nextLevelChangeAt, lastChangedMs + 7 * DAY);
    assert.equal(client.db.users[0].learning_level, MIDDLE);
    assert.equal(client.db.question_cache[0].cache_state, 'active');
});
test('updateUserLearningSettings allows normal user level change after 7 days (before 30 days) and schedules next change 7 days out', async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const MIDDLE = String.fromCharCode(0x4e2d, 0x5b66);
    const HIGH = String.fromCharCode(0x9ad8, 0x4e2d);
    const lastChangedMs = Date.now() - 8 * DAY;
    const client = createFakeSupabase({
        users: [{
            id: 'user-1',
            username: 'qiuqiu',
            username_key: 'qiuqiu',
            learning_level: MIDDLE,
            level_changed_at: new Date(lastChangedMs).toISOString(),
        }],
        words: [],
        assessments: [],
        question_cache: [{
            id: 'cache-1',
            user_id: 'user-1',
            word_id: 'word-1',
            level: MIDDLE,
            cache_state: 'active',
            quality_status: 'ready',
        }],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const beforeMs = Date.now();
    const result = await adapter.updateUserLearningSettings('qiuqiu', HIGH);
    const afterMs = Date.now();

    assert.equal(result.success, true);
    assert.equal(result.settings.learningLevel, HIGH);
    assert.ok(result.settings.nextLevelChangeAt >= beforeMs + 7 * DAY);
    assert.ok(result.settings.nextLevelChangeAt <= afterMs + 7 * DAY);
    assert.equal(client.db.users[0].learning_level, HIGH);
    assert.equal(client.db.question_cache[0].cache_state, 'retired');
});
test('updateUserLearningSettings admin override bypasses cooldown, clears level_changed_at, preserves target-level active cache, and resets retry_wait jobs', async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const HIGH = String.fromCharCode(0x9ad8, 0x4e2d);
    const lastChangedMs = Date.now() - 2 * DAY;
    const client = createFakeSupabase({
        users: [{
            id: 'user-yusi',
            username: 'yusi',
            username_key: 'yusi',
            learning_level: 'CET4_6_TOEFL',
            level_changed_at: new Date(lastChangedMs).toISOString(),
        }],
        words: [],
        assessments: [],
        question_cache: [
            {
                id: 'cache-cet',
                user_id: 'user-yusi',
                word_id: 'word-1',
                level: 'CET4_6_TOEFL',
                cache_state: 'active',
                quality_status: 'ready',
            },
            {
                id: 'cache-high',
                user_id: 'user-yusi',
                word_id: 'word-2',
                level: HIGH,
                cache_state: 'active',
                quality_status: 'ready',
            },
        ],
        question_generation_jobs: [
            {
                id: 'job-retry',
                user_id: 'user-yusi',
                word_id: 'word-1',
                status: 'retry_wait',
                attempt_count: 5,
                next_attempt_at: new Date(Date.now() + DAY).toISOString(),
                generation_checkpoint: { level: 'CET4_6_TOEFL' },
            },
        ],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const result = await adapter.updateUserLearningSettings('yusi', HIGH, {
        bypassCooldown: true,
        clearCooldown: true,
    });

    assert.equal(result.success, true);
    assert.equal(result.settings.learningLevel, HIGH);
    assert.equal(result.settings.levelChangedAt, null);
    assert.equal(result.settings.canChangeLevel, true);
    assert.equal(client.db.users[0].learning_level, HIGH);
    assert.equal(client.db.users[0].level_changed_at, null);
    assert.equal(client.db.question_cache.find(r => r.id === 'cache-cet').cache_state, 'retired');
    assert.equal(client.db.question_cache.find(r => r.id === 'cache-high').cache_state, 'active');
    assert.equal(client.db.question_generation_jobs[0].status, 'pending');
    assert.equal(client.db.question_generation_jobs[0].attempt_count, 0);
});
test('quiz session persistence saves and restores unexpired Supabase sessions', async () => {
    const client = seededClient();
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });
    const questions = [{ word: 'Apple', answer: 'A', options: ['A. Apple', 'B. Pear'] }];

    await adapter.saveQuizSession('qiuqiu', 'test-quiz-1', questions, {
        now: () => '2026-07-20T00:00:00.000Z',
    });
    const session = await adapter.getQuizSession('qiuqiu', 'test-quiz-1', {
        now: () => '2026-07-20T01:00:00.000Z',
    });

    assert.deepEqual(session.questions, questions);
    assert.equal(session.user_id, 'user-1');
    assert.equal(client.db.quiz_sessions[0].test_id, 'test-quiz-1');
    assert.equal(client.db.quiz_sessions[0].expires_at, '2026-07-21T00:00:00.000Z');
});

test('quiz session persistence stores progress and finds the latest unfinished session', async () => {
    const client = seededClient();
    const adapter = createSupabaseDataAdapter(client);
    const questions = [{ word: 'Apple', answer: 'A', options: ['A. Apple', 'B. Pear'] }];
    const progress = { currentQuestion: 1, answers: [0] };
    await adapter.saveQuizSession('qiuqiu', 'test-quiz-progress', questions, { progress, now: () => '2026-07-20T00:00:00.000Z' });
    await adapter.updateQuizSessionProgress('qiuqiu', 'test-quiz-progress', progress);
    const session = await adapter.getActiveQuizSession('qiuqiu', 'test', { now: () => '2026-07-20T01:00:00.000Z' });
    assert.deepEqual(session.progress, progress);
    assert.equal(session.test_id, 'test-quiz-progress');
});
test('quiz session persistence ignores expired sessions and deletes submitted sessions', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        quiz_sessions: [{
            test_id: 'expired-quiz',
            user_id: 'user-1',
            questions: [{ word: 'Apple' }],
            created_at: '2026-07-18T00:00:00.000Z',
            expires_at: '2026-07-19T00:00:00.000Z',
        }, {
            test_id: 'fresh-quiz',
            user_id: 'user-1',
            questions: [{ word: 'Pear' }],
            created_at: '2026-07-20T00:00:00.000Z',
            expires_at: '2026-07-21T00:00:00.000Z',
        }],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    assert.equal(await adapter.getQuizSession('qiuqiu', 'expired-quiz', {
        now: () => '2026-07-20T00:00:00.000Z',
    }), null);
    assert.deepEqual(await adapter.deleteQuizSession('qiuqiu', 'fresh-quiz'), { deleted: 1 });
    assert.deepEqual(client.db.quiz_sessions.map(row => row.test_id), ['expired-quiz']);
    assert.deepEqual(await adapter.cleanupExpiredQuizSessions({
        now: () => '2026-07-20T00:00:00.000Z',
    }), { deleted: 1 });
    assert.deepEqual(client.db.quiz_sessions, []);
});

test('getAssessmentsForTest returns only rows for one user and test id', async () => {
    const client = createFakeSupabase({
        users: [
            { id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' },
            { id: 'user-2', username: 'other', username_key: 'other' },
        ],
        assessments: [
            { id: 'a-1', user_id: 'user-1', test_id: 'real-target', word_snapshot: 'Apple', source_word_record_id: 'rec-word-1', question_type: '1', is_correct: 'correct', assessed_at: '2026-07-21T00:00:00.000Z', options: [] },
            { id: 'a-2', user_id: 'user-1', test_id: 'real-other', word_snapshot: 'Pear', source_word_record_id: 'rec-word-2', question_type: '1', is_correct: 'wrong', assessed_at: '2026-07-21T00:01:00.000Z', options: [] },
            { id: 'a-3', user_id: 'user-2', test_id: 'real-target', word_snapshot: 'Desk', source_word_record_id: 'rec-word-3', question_type: '1', is_correct: 'wrong', assessed_at: '2026-07-21T00:02:00.000Z', options: [] },
        ],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const rows = await adapter.getAssessmentsForTest('qiuqiu', 'real-target');

    assert.deepEqual(rows.map(row => row.id), ['a-1']);
});

test('createReviewRound builds a Supabase review round from wrong submitted assessments', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        words: [{
            id: 'word-1',
            feishu_record_id: 'rec-word-1',
            user_id: 'user-1',
            word: 'Apple',
            meaning_en: 'a fruit',
            meaning_zh: 'ƻ��',
            level: MIDDLE,
            mastery_status: 'pending',
            entered_at: '2026-07-18T00:00:00.000Z',
        }],
        assessments: [{
            id: 'a-1',
            user_id: 'user-1',
            word_id: 'word-1',
            source_word_record_id: 'rec-word-1',
            test_id: 'real-source',
            word_snapshot: 'Apple',
            question_type: '1',
            question_text: 'I ate an _____.',
            options: ['A. Apple', 'B. Pear', 'C. Chair', 'D. Desk'],
            correct_answer: 'A',
            submitted_answer: 'B',
            answer_confidence: 'sure',
            is_correct: 'wrong',
            assessed_at: '2026-07-21T00:00:00.000Z',
            learning_day: '2026-07-21',
            level: MIDDLE,
        }],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const round = await adapter.createReviewRound({ userId: 'qiuqiu', sourceTestId: 'real-source' });

    assert.equal(round.sourceTestId, 'real-source');
    assert.equal(round.questions.length, 1);
    assert.equal(round.questions[0].type, 4);
    assert.equal(round.questions[0].correctMeaning, 'ƻ��');
    const reviewRows = client.db.assessments.filter(row => row.test_id === round.reviewId);
    assert.equal(reviewRows.length, 1);
    assert.equal(reviewRows[0].assessment_kind, 'review');
    assert.equal(reviewRows[0].source, 'question_cache');
    assert.equal(reviewRows[0].source_test_id, 'real-source');
    assert.equal(reviewRows[0].review_status, 'active');
});


test('createReviewRound tolerates assessments without parent_review_id', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'draggy', username_key: 'draggy' }],
        words: [{
            id: 'word-1',
            feishu_record_id: 'rec-word-1',
            user_id: 'user-1',
            word: 'Attitude',
            meaning_en: 'a way of thinking',
            meaning_zh: 'attitude',
            level: MIDDLE,
            mastery_status: 'pending',
            entered_at: '2026-07-18T00:00:00.000Z',
        }],
        assessments: [{
            id: 'a-1',
            user_id: 'user-1',
            word_id: 'word-1',
            source_word_record_id: 'rec-word-1',
            test_id: 'real-source',
            word_snapshot: 'Attitude',
            question_type: '1',
            correct_answer: 'A',
            submitted_answer: 'B',
            is_correct: 'wrong',
            assessed_at: '2026-07-21T00:00:00.000Z',
            learning_day: '2026-07-21',
            level: MIDDLE,
        }],
    }, {
        missingColumns: { assessments: ['parent_review_id'] },
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const round = await adapter.createReviewRound({ userId: 'draggy', sourceTestId: 'real-source' });

    assert.equal(round.questions.length, 1);
    const retry = await adapter.createReviewRound({ userId: 'draggy', sourceTestId: 'real-source' });
    const reviewRows = client.db.assessments.filter(row => row.assessment_kind === 'review');
    assert.equal(retry.reviewId, round.reviewId);
    assert.equal(reviewRows.length, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(reviewRows[0], 'parent_review_id'), false);
});

test('concurrent review generation returns one active round', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        words: [{ id: 'word-1', feishu_record_id: 'rec-word-1', user_id: 'user-1', word: 'Apple', meaning_en: 'a fruit', meaning_zh: 'apple', level: MIDDLE, mastery_status: 'pending', entered_at: '2026-07-18T00:00:00.000Z' }],
        assessments: [{ id: 'a-1', user_id: 'user-1', word_id: 'word-1', source_word_record_id: 'rec-word-1', test_id: 'real-source', word_snapshot: 'Apple', question_type: '1', correct_answer: 'A', submitted_answer: 'B', is_correct: 'wrong', assessed_at: '2026-07-21T00:00:00.000Z', learning_day: '2026-07-21', level: MIDDLE }],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });
    const [first, second] = await Promise.all([
        adapter.createReviewRound({ userId: 'qiuqiu', sourceTestId: 'real-source' }),
        adapter.createReviewRound({ userId: 'qiuqiu', sourceTestId: 'real-source' }),
    ]);

    assert.equal(first.reviewId, second.reviewId);
    assert.equal(client.db.assessments.filter(row => row.assessment_kind === 'review').length, 1);
});

test('review active, defer, and summary flows use Supabase assessment metadata', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        words: [{id:'word-1',feishu_record_id:'rec-word-1',user_id:'user-1',word:'apple',meaning_zh:'苹果'}],
        assessments: [{ id: 'review-row-1', user_id: 'user-1', source_word_record_id: 'rec-word-1', test_id: 'real-review-r1', source_test_id: 'real-source', word_snapshot: 'Apple', question_type: '4', correct_answer: 'apple', submitted_answer: null, is_correct: null, assessed_at: '2026-07-21T00:00:00.000Z', review_status: 'active', assessment_kind: 'review' }],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const active = await adapter.getActiveReviewRound({ userId: 'qiuqiu', sourceTestId: 'real-source' });
    assert.equal(active.reviewId, 'real-review-r1');
    const deferred = await adapter.deferReviewRound({ userId: 'qiuqiu', reviewId: 'real-review-r1' });
    assert.deepEqual(deferred.remainingRecordIds, ['rec-word-1']);
    const summary = await adapter.getReviewSummary({ userId: 'qiuqiu', sourceTestId: 'real-source' });
    assert.deepEqual(summary.deferredRecordIds, ['rec-word-1']);
    assert.equal(summary.reviewed, 1);
});

test('submitReviewRound scores Supabase type-four review rows', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        words: [{id:'word-1',feishu_record_id:'rec-word-1',user_id:'user-1',word:'apple',meaning_zh:'苹果'}],
        assessments: [{
            id: 'review-row-1',
            user_id: 'user-1',
            word_id: 'word-1',
            source_word_record_id: 'rec-word-1',
            test_id: 'real-review-r1',
            word_snapshot: 'Apple',
            question_type: '4',
            question_text: '',
            options: [],
            correct_answer: 'apple',
            submitted_answer: null,
            answer_confidence: null,
            is_correct: null,
            assessed_at: '2026-07-21T00:00:00.000Z',
            learning_day: '2026-07-21',
            assessment_kind: 'review',
            review_round: '1',
            review_status: 'active',
            source_test_id: 'real-source',
            parent_review_id: '',
        }],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const result = await adapter.submitReviewRound({
        userId: 'qiuqiu',
        reviewId: 'real-review-r1',
        answers: [{ text: 'apple', confidence: 'sure' }],
    });

    assert.equal(result.reviewId, 'real-review-r1');
    assert.equal(result.correct, 1);
    assert.equal(result.total, 1);
    assert.equal(result.complete, true);
    assert.equal(client.db.assessments[0].submitted_answer, 'apple');
    assert.equal(client.db.assessments[0].is_correct, 'correct');
    assert.equal(client.db.assessments[0].review_status, 'complete');

    const retry = await adapter.submitReviewRound({
        userId: 'qiuqiu',
        reviewId: 'real-review-r1',
        answers: [{ text: 'apple', confidence: 'sure' }],
    });
    assert.equal(retry.total, 1);
    assert.equal(client.db.assessments.length, 1);
});

test('submitReviewRound uses semantic judge fallback for valid single-char Chinese recall answers', async () => {
    const previousFetch = global.fetch;
    const previousKey = process.env.MINIMAX_API_KEY;
    process.env.MINIMAX_API_KEY = 'test-key';
    global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
            choices: [{ message: { content: '{"correct": true}' } }],
        }),
    });
    try {
        const client = createFakeSupabase({
            users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
            words: [{ id: 'word-1', feishu_record_id: 'rec-word-1', user_id: 'user-1', word: 'poetry', meaning_zh: '诗歌' }],
            assessments: [{
                id: 'review-row-1',
                user_id: 'user-1',
                word_id: 'word-1',
                source_word_record_id: 'rec-word-1',
                test_id: 'real-review-poetry',
                word_snapshot: 'poetry',
                question_type: '4',
                question_text: '',
                options: [],
                correct_answer: '诗歌',
                submitted_answer: null,
                answer_confidence: null,
                is_correct: null,
                assessed_at: '2026-12-08T00:00:00.000Z',
                learning_day: '2026-12-08',
                assessment_kind: 'review',
                review_round: '1',
                review_status: 'active',
                source_test_id: 'real-source',
                parent_review_id: '',
            }],
        });
        const adapter = createSupabaseDataAdapter(client, {
            translateWords: async words => Object.fromEntries(words.map(word => [word, '诗歌'])),
        });

        const result = await adapter.submitReviewRound({
            userId: 'qiuqiu',
            reviewId: 'real-review-poetry',
            answers: [{ text: '诗', confidence: 'sure' }],
        });

        assert.equal(result.correct, 1);
        assert.equal(result.results[0].correct, true);
        assert.equal(client.db.assessments[0].is_correct, 'correct');
    } finally {
        global.fetch = previousFetch;
        if (previousKey === undefined) delete process.env.MINIMAX_API_KEY;
        else process.env.MINIMAX_API_KEY = previousKey;
    }
});

test('rebuildQuestionCacheForUser inherits level and uses word-specific distractors for unassigned words', async () => {
    const MIDDLE = String.fromCharCode(0x4e2d, 0x5b66);
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: ['apple', 'bridge', 'candle', 'dinner', 'engine', 'forest', 'garden', 'hammer', 'island', 'jacket'].map((word, index) => ({
            id: `word-${index + 1}`,
            feishu_record_id: `rec-word-${index + 1}`,
            user_id: 'user-1',
            word,
            meaning_en: `Meaning ${index + 1}`,
            meaning_zh: `Meaning ${index + 1}`,
            level: null,
            context_en: `This sentence contains ${word}.`,
            distractors: ['alpha', 'bravo', 'charlie'],
            old_distractors: [],
            mastery_status: 'pending',
            entered_at: `2026-07-19T00:00:${String(index).padStart(2, '0')}.000Z`,
        })),
        assessments: [],
        question_cache: [],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
        generateContext: async word => `A second sentence contains ${word}.`,
        generateDistractors: contextualDistractorsForTest,
    });

    const result = await adapter.rebuildQuestionCacheForUser('qiuqiu');

    assert.equal(result.level, MIDDLE);
    assert.equal(result.count, 20);
    assert.equal(client.db.question_cache.filter(row => row.level === MIDDLE && row.round_type === 'primary').length, 20);
});

test('rebuildQuestionCacheForUser skips an unknown elementary word instead of fabricating a meaning blank', async () => {
    const ELEMENTARY = String.fromCharCode(0x5c0f, 0x5b66);
    const words = ['corn', 'cheek', 'roll', 'puppy', 'kitten', 'chick', 'climb', 'sweater', 'clap', 'abstract'];
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'Draggy', username_key: 'draggy', learning_level: ELEMENTARY }],
        words: words.map((word, index) => ({
            id: `word-${index + 1}`,
            feishu_record_id: `rec-word-${index + 1}`,
            user_id: 'user-1',
            word,
            meaning_en: `Meaning of ${word}`,
            meaning_zh: `Meaning of ${word}`,
            level: null,
            context_en: word === 'abstract' ? null : '',
            distractors: [],
            old_distractors: [],
            mastery_status: 'pending',
            entered_at: `2026-07-19T00:00:${String(index).padStart(2, '0')}.000Z`,
        })),
        assessments: [],
        question_cache: [],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
        generateContext: async word => `A second friendly sentence uses ${word} today.`,
        generateDistractors: contextualDistractorsForTest,
    });

    const result = await adapter.rebuildQuestionCacheForUser('Draggy');

    assert.equal(result.level, ELEMENTARY);
    assert.equal(result.count, 18);
    assert.equal(client.db.question_cache.filter(row => row.round_type === 'primary' && row.quality_status === 'ready').length, 18);
    assert.equal(client.db.question_cache.some(row => row.word_id === 'word-10'), false)
    assert.equal(client.db.question_cache.some(row => row.question_text.includes('In class, the word')), false);
});

test('rebuildQuestionCacheForUser skips middle-school words without natural context and approved distractors', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: ['genaine', 'repair', 'draggy', 'straight'].map((word, index) => ({
            id: `word-${index + 1}`,
            feishu_record_id: `rec-word-${index + 1}`,
            user_id: 'user-1',
            word,
            meaning_en: `Meaning ${index + 1}`,
            meaning_zh: `Meaning ${index + 1}`,
            level: MIDDLE,
            context_en: null,
            distractors: [],
            old_distractors: [],
            mastery_status: 'pending',
            entered_at: `2026-07-19T00:00:${String(index).padStart(2, '0')}.000Z`,
        })),
        assessments: [],
        question_cache: [],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const result = await adapter.rebuildQuestionCacheForUser('qiuqiu');

    assert.equal(result.level, MIDDLE);
    assert.equal(result.count, 0);
    assert.equal(client.db.question_cache.length, 0);
});

test.skip('rebuildQuestionCacheForUser creates middle-school type 3 fallback cache when context is sparse', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [
            ['afford', '负担得起'],
            ['trick', '窍门'],
            ['whistle', '哨声'],
            ['stream', '小溪'],
        ].map(([word, meaning], index) => ({
            id: `word-${index + 1}`,
            feishu_record_id: `rec-word-${index + 1}`,
            user_id: 'user-1',
            word,
            meaning_en: `Meaning ${index + 1}`,
            meaning_zh: meaning,
            level: MIDDLE,
            context_en: null,
            distractors: [],
            old_distractors: [],
            mastery_status: 'pending',
            entered_at: `2026-07-19T00:00:0${index}.000Z`,
        })),
        assessments: [],
        question_cache: [],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
        generateDistractors: async () => ['support', 'shoulder', 'maintain'],
    });

    const result = await adapter.rebuildQuestionCacheForUser('qiuqiu');

    assert.equal(result.level, MIDDLE);
    assert.equal(result.count, 8);
    assert.equal(client.db.question_cache.filter(row => row.round_type === 'primary').length, 4);
    assert.equal(client.db.question_cache.every(row => row.question_type === '3'), true);
    assert.equal(client.db.question_cache.every(row => row.quality_status === 'ready'), true);
    assert.equal(client.db.question_cache.every(row => !String(row.question_text || '').includes('Meaning')), true);
    assert.equal(client.db.question_cache.every(row => row.cache_state === 'active'), true);
    assert.equal(client.db.question_cache.every(row => row.variant_slot === 1), true);
    assert.deepEqual(
        client.db.question_cache
            .filter(row => row.round_type === 'primary')
            .map(row => row.correct_meaning),
        ['负担得起', '窍门', '哨声', '小溪']
    );
});
test.skip('rebuildQuestionCacheForUser uses independently generated distractors instead of vocabulary words', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [
            ['afford', '负担得起；买得起'],
            ['liquid', '液体'],
            ['freeze', '冻结'],
            ['container', '容器'],
        ].map(([word, meaning], index) => ({
            id: `word-${index + 1}`,
            feishu_record_id: `rec-word-${index + 1}`,
            user_id: 'user-1',
            word,
            meaning_en: `Meaning ${index + 1}`,
            meaning_zh: meaning,
            level: MIDDLE,
            context_en: null,
            distractors: [],
            old_distractors: [],
            mastery_status: 'pending',
            entered_at: `2026-07-23T00:00:0${index}.000Z`,
        })),
        assessments: [],
        question_cache: [],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
        generateDistractors: async ({ word }) => word === 'afford'
            ? ['support', 'shoulder', 'maintain']
            : null,
    });

    await adapter.rebuildQuestionCacheForUser('qiuqiu');

    const affordRows = client.db.question_cache.filter(row => row.word_id === 'word-1');
    assert.equal(affordRows.length, 2);
    const options = affordRows[0].options.map(option => option.replace(/^[A-D]\.\s+/, ''));
    assert.deepEqual(options.filter(option => option !== 'afford').sort(), ['maintain', 'shoulder', 'support']);
    assert.equal(options.some(option => ['liquid', 'freeze', 'container'].includes(option)), false);
});

test.skip('rebuildQuestionCacheForUser writes Chinese meanings for generated options', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [{
            id: 'word-1',
            feishu_record_id: 'rec-word-1',
            user_id: 'user-1',
            word: 'attitude',
            meaning_en: 'a way of thinking or feeling',
            meaning_zh: '态度',
            level: MIDDLE,
            context_en: null,
            distractors: [],
            old_distractors: [],
            mastery_status: 'pending',
            entered_at: '2026-07-23T00:00:00.000Z',
        }],
        assessments: [],
        question_cache: [],
    });
    const adapter = createSupabaseDataAdapter(client, {
        generateDistractors: async () => ['explicit', 'disappointed', 'blond'],
        translateWords: async words => ({
            explicit: '明确的',
            disappointed: '失望的',
            blond: '金发的',
        }),
    });

    await adapter.rebuildQuestionCacheForUser('qiuqiu');

    const row = client.db.question_cache.find(item => item.round_type === 'primary');
    assert.deepEqual(row.option_meanings.sort(), ['失望的', '态度', '明确的', '金发的'].sort());
});
test('rebuildQuestionCacheForUser skips sparse type 3 questions when distractor generation fails', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [
            ['afford', '负担得起；买得起'],
            ['liquid', '液体'],
            ['freeze', '冻结'],
            ['container', '容器'],
        ].map(([word, meaning], index) => ({
            id: `word-${index + 1}`,
            feishu_record_id: `rec-word-${index + 1}`,
            user_id: 'user-1',
            word,
            meaning_en: `Meaning ${index + 1}`,
            meaning_zh: meaning,
            level: MIDDLE,
            context_en: null,
            distractors: [],
            old_distractors: [],
            mastery_status: 'pending',
            entered_at: `2026-07-23T00:00:0${index}.000Z`,
        })),
        assessments: [],
        question_cache: [],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
        generateDistractors: async () => null,
    });

    await adapter.rebuildQuestionCacheForUser('qiuqiu');

    assert.equal(client.db.question_cache.length, 0);
});
test('rebuildQuestionCacheForUser does not use candidate words when distractor generation fails', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [
            ['genaine', ''],
            ['bomb', ''],
            ['crowded', ''],
            ['afford', '负担得起'],
            ['trick', '窍门'],
            ['whistle', '哨声'],
            ['stream', '小溪'],
        ].map(([word, meaning], index) => ({
            id: `word-${index + 1}`,
            feishu_record_id: `rec-word-${index + 1}`,
            user_id: 'user-1',
            word,
            meaning_en: `Meaning ${index + 1}`,
            meaning_zh: meaning,
            level: MIDDLE,
            context_en: null,
            distractors: [],
            old_distractors: [],
            mastery_status: 'pending',
            entered_at: `2026-07-19T00:00:0${index}.000Z`,
        })),
        assessments: [],
        question_cache: [],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const result = await adapter.rebuildQuestionCacheForUser('qiuqiu');

    assert.equal(result.count, 0);
    const optionText = client.db.question_cache.flatMap(row => row.options).join(' ').toLowerCase();
    assert.equal(optionText.includes('genaine'), false);
    assert.equal(optionText.includes('bomb'), false);
    assert.equal(optionText.includes('crowded'), false);
});
test.skip('rebuildQuestionCacheForUser varies sparse middle-school fallback distractors by target word', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [
            ['bomb', '炸弹'],
            ['crowded', '拥挤的'],
            ['resilient', '有弹性的'],
            ['afford', '负担得起'],
            ['trick', '窍门'],
            ['whistle', '哨声'],
            ['stream', '小溪'],
        ].map(([word, meaning], index) => ({
            id: `word-${index + 1}`,
            feishu_record_id: `rec-word-${index + 1}`,
            user_id: 'user-1',
            word,
            meaning_en: `Meaning ${index + 1}`,
            meaning_zh: meaning,
            level: MIDDLE,
            context_en: null,
            distractors: [],
            old_distractors: [],
            mastery_status: 'pending',
            entered_at: `2026-07-19T00:00:0${index}.000Z`,
        })),
        assessments: [],
        question_cache: [],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
        generateDistractors: async ({ word }) => word === 'afford'
            ? ['support', 'shoulder', 'maintain']
            : ['select', 'reject', 'replace'],
    });

    await adapter.rebuildQuestionCacheForUser('qiuqiu');

    const wordById = new Map(client.db.words.map(word => [word.id, word.word]));
    const distractorSets = client.db.question_cache
        .filter(row => row.round_type === 'primary')
        .map(row => ({
            target: wordById.get(row.word_id),
            options: row.options.map(option => option.replace(/^[A-D]\.\s+/, '')),
        }))
        .filter(row => ['afford', 'trick', 'whistle', 'stream'].includes(row.target))
        .map(row => row.options.filter(option => option !== row.target).sort().join('|'));
    assert.ok(distractorSets.length >= 4);
    assert.ok(new Set(distractorSets).size > 1, distractorSets.join('; '));
});
test('rebuildQuestionCacheForUser does not use all candidate words as middle-school fallback distractors', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [
            {
                id: 'word-1',
                feishu_record_id: 'rec-word-1',
                user_id: 'user-1',
                word: 'repair',
                meaning_en: 'to fix something damaged',
                meaning_zh: 'to fix something damaged',
                level: MIDDLE,
                context_en: "After the storm, the carpenter's repair of the damaged roof kept the house dry.",
                distractors: [],
                old_distractors: [],
                mastery_status: 'pending',
                entered_at: '2026-07-19T00:00:00.000Z',
            },
            ...['crowded', 'bomb', 'straight'].map((word, index) => ({
                id: `word-${index + 2}`,
                feishu_record_id: `rec-word-${index + 2}`,
                user_id: 'user-1',
                word,
                meaning_en: `Meaning ${index + 2}`,
                meaning_zh: `Meaning ${index + 2}`,
                level: MIDDLE,
                context_en: `${word} appears in a separate sentence.`,
                distractors: [],
                old_distractors: [],
                mastery_status: 'pending',
                entered_at: `2026-07-19T00:00:0${index + 1}.000Z`,
            })),
        ],
        assessments: [],
        question_cache: [],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '中文释义'])),
    });

    const result = await adapter.rebuildQuestionCacheForUser('qiuqiu');

    assert.equal(result.count, 0);
    assert.equal(client.db.question_cache.length, 0);
});

test('rebuildQuestionCacheForUser respects saved mastery even without assessment evidence', async () => {
    const client = createFakeSupabase({ users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }], words: [{ id: 'word-1', feishu_record_id: 'rec-word-1', user_id: 'user-1', word: 'apple', meaning_en: 'a fruit', meaning_zh: '\u82f9\u679c', level: MIDDLE, context_en: 'The child ate an apple after school.', distractors: ['pear', 'desk', 'chair'], old_distractors: [], mastery_status: 'mastered', entered_at: '2026-07-30T00:00:00.000Z' }], assessments: [], question_cache: [] });
    const adapter = createSupabaseDataAdapter(client, { translateWords: async words => Object.fromEntries(words.map((word, index) => [word, ['梨子', '桌子', '椅子', '其他'][index]])), generateContext: async (word, meaning, level, previous) => previous ? 'The child packed an apple for the long trip.' : previous, generateDistractors: contextualDistractorsForTest });
    const result = await adapter.rebuildQuestionCacheForUser('qiuqiu');
    assert.equal(result.count, 0);
});
test('rebuildQuestionCacheForUser builds both variants for a hyphenated English word', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [{
            id: 'word-1', feishu_record_id: 'rec-word-1', user_id: 'user-1', word: 'brand-new',
            meaning_en: 'completely new', meaning_zh: '\u5d2d\u65b0\u7684', level: MIDDLE,
            context_en: 'She wore a brand-new coat to school.',
            distractors: ['ancient', 'broken', 'faded'], old_distractors: [],
            mastery_status: 'pending', entered_at: '2026-07-30T00:00:00.000Z',
        }],
        assessments: [],
        question_cache: [],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '\u4e2d\u6587\u91ca\u4e49'])),
        generateContext: async (word, meaning, level, previous) =>
            previous ? 'He opened a brand-new notebook in class.' : previous,
        generateDistractors: contextualDistractorsForTest,
    });

    const result = await adapter.rebuildQuestionCacheForUser('qiuqiu');

    assert.equal(result.count, 2);
    assert.deepEqual(client.db.question_cache.map(row => row.word_id), ['word-1', 'word-1']);
});
test('rebuildQuestionCacheForUser removes existing cache rows for mastered words', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [{ id: 'word-1', feishu_record_id: 'rec-word-1', user_id: 'user-1', word: 'apple', level: MIDDLE, mastery_status: 'mastered' }],
        assessments: [
            { id: 'assessment-1', user_id: 'user-1', word_id: 'word-1', source_word_record_id: 'rec-word-1', test_id: 'real-quiz-1', question_text: 'Distinct synthetic context 1 ____.', assessed_at: '2026-07-20T00:00:00.000Z', question_type: '1', is_correct: 'correct', submitted_answer: 'A|sure' },
            { id: 'assessment-2', user_id: 'user-1', word_id: 'word-1', source_word_record_id: 'rec-word-1', test_id: 'real-quiz-2', question_text: 'Distinct synthetic context 2 ____.', assessed_at: '2026-07-21T00:00:00.000Z', question_type: '1', is_correct: 'correct', submitted_answer: 'A|sure' },
        ],
        question_cache: [{ id: 'cache-1', user_id: 'user-1', word_id: 'word-1', level: MIDDLE, question_type: '1', quality_status: 'ready', cache_state: 'active' }],
    });
    const adapter = createSupabaseDataAdapter(client);

    const result = await adapter.rebuildQuestionCacheForUser('qiuqiu');

    assert.equal(result.count, 0);
    assert.equal(client.db.question_cache.length, 0);
});
test('rebuildQuestionCacheForUser creates two distinct ready type-one variants for every meaning', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [{
            id: 'word-1',
            feishu_record_id: 'rec-word-1',
            user_id: 'user-1',
            word: 'apple',
            meaning_en: 'a fruit',
            meaning_zh: '苹果',
            level: MIDDLE,
            context_en: 'The child ate an apple after school.',
            distractors: ['pear', 'desk', 'chair'],
            old_distractors: [],
            mastery_status: 'pending',
            entered_at: '2026-07-30T00:00:00.000Z',
        }],
        assessments: [],
        question_cache: [],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, word === 'apple' ? '苹果' : '干扰项'])),
        generateContext: async (word, meaning, level, previous) =>
            previous ? 'The child packed an apple for the long trip.' : previous,
        generateDistractors: contextualDistractorsForTest,
    });

    const result = await adapter.rebuildQuestionCacheForUser('qiuqiu');
    const rows = client.db.question_cache.filter(row => row.round_type === 'primary');

    assert.equal(result.count, 2);
    assert.equal(rows.length, 2);
    assert.equal(new Set(rows.map(row => row.question_text)).size, 2);
    assert.deepEqual(rows.map(row => row.cache_state), ['active', 'reserved_next_day']);
    assert.ok(rows.every(row => row.question_type === '1' && row.quality_status === 'ready'));
});
test('correct cache answer promotes the reserved next-day variant and retires the current one', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [{ id: 'word-1', user_id: 'user-1', word: 'apple', level: MIDDLE }],
        question_cache: [
            { id: 'cache-a', feishu_record_id: 'cache-a-ref', user_id: 'user-1', word_id: 'word-1', source_word_record_id: 'rec-word-1', level: MIDDLE, round_type: 'primary', cache_state: 'active', quality_status: 'ready', question_type: '1', question_text: 'The child ate an apple.', options: [], answer: 'A', option_meanings: [] },
            { id: 'cache-b', feishu_record_id: 'cache-b-ref', user_id: 'user-1', word_id: 'word-1', source_word_record_id: 'rec-word-1', level: MIDDLE, round_type: 'primary', cache_state: 'reserved_next_day', available_from: '2026-07-31T00:00:00.000Z', quality_status: 'ready', question_type: '1', question_text: 'The child packed an apple.', options: [], answer: 'A', option_meanings: [] },
        ],
    });
    const adapter = createSupabaseDataAdapter(client);

    await adapter.applyQuizCacheLifecycle({
        userId: 'qiuqiu',
        questions: [{ cacheRecordId: 'cache-a-ref' }],
        results: [{ correct: true }],
    });

    assert.equal(client.db.question_cache.find(row => row.id === 'cache-a').cache_state, 'retired');
    assert.equal(client.db.question_cache.find(row => row.id === 'cache-b').cache_state, 'active');
    assert.equal(client.db.question_cache.find(row => row.id === 'cache-b').available_from, null);
});
test('a ten-question paper with no due variants checks the cache in two reads', async () => {
    const current = Array.from({ length: 10 }, () => ({
        id: crypto.randomUUID(), word_id: crypto.randomUUID(), user_id: 'user-1',
        round_type: 'primary', cache_state: 'active',
    }));
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'student', username_key: 'student' }],
        question_cache: current,
    });
    await createSupabaseDataAdapter(client).applyQuizCacheLifecycle({
        userId: 'student',
        questions: current.map(row => ({ cacheRecordId: row.id })),
        results: current.map(() => ({ correct: true })),
    });
    assert.equal(client.readOperations.filter(op => op.table === 'question_cache').length, 2);
    assert.ok(client.db.question_cache.every(row => row.cache_state === 'active'));
});

test('correct cache answer does not promote a reserved variant before its availability time', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [{ id: 'word-1', user_id: 'user-1', word: 'apple', level: MIDDLE }],
        question_cache: [
            { id: 'cache-a', feishu_record_id: 'cache-a-ref', user_id: 'user-1', word_id: 'word-1', source_word_record_id: 'rec-word-1', level: MIDDLE, round_type: 'primary', cache_state: 'active', quality_status: 'ready', question_type: '1', question_text: 'The child ate an apple.', options: [], answer: 'A', option_meanings: [] },
            { id: 'cache-b', feishu_record_id: 'cache-b-ref', user_id: 'user-1', word_id: 'word-1', source_word_record_id: 'rec-word-1', level: MIDDLE, round_type: 'primary', cache_state: 'reserved_next_day', available_from: '2999-07-31T00:00:00.000Z', quality_status: 'ready', question_type: '1', question_text: 'The child packed an apple.', options: [], answer: 'A', option_meanings: [] },
        ],
    });
    const adapter = createSupabaseDataAdapter(client);

    await adapter.applyQuizCacheLifecycle({
        userId: 'qiuqiu',
        questions: [{ cacheRecordId: 'cache-a-ref' }],
        results: [{ correct: true }],
    });

    assert.equal(client.db.question_cache.find(row => row.id === 'cache-a').cache_state, 'active');
    assert.equal(client.db.question_cache.find(row => row.id === 'cache-b').cache_state, 'reserved_next_day');
    assert.equal(client.db.question_cache.find(row => row.id === 'cache-b').available_from, '2999-07-31T00:00:00.000Z');
});



test('rebuildQuestionCacheForUser preserves complete pairs beyond ten while repairing only the invalid pair', async () => {
    const existingWords = ['apple', 'brave', 'candle', 'dream', 'eager', 'forest', 'gentle', 'honest', 'island', 'jolly', 'kind']
        .map((word, index) => ({
            id: `word-${index + 1}`,
            feishu_record_id: `rec-word-${index + 1}`,
            user_id: 'user-1',
            word,
            meaning_en: `meaning ${index + 1}`,
            meaning_zh: '\u4e2d\u6587\u91ca\u4e49',
            level: MIDDLE,
            context_en: `The first ${word} sentence is ready.`,
            distractors: ['alpha', 'bravo', 'charlie'],
            old_distractors: [],
            mastery_status: 'pending',
            entered_at: `2026-07-19T00:00:${String(index).padStart(2, '0')}.000Z`,
        }));
    const repairWord = {
        id: 'word-12',
        feishu_record_id: 'rec-word-12',
        user_id: 'user-1',
        word: 'lucky',
        meaning_en: 'having good fortune',
        meaning_zh: '\u5e78\u8fd0\u7684',
        level: MIDDLE,
        context_en: 'The lucky child found a coin after school.',
        distractors: ['alpha', 'bravo', 'charlie'],
        old_distractors: [],
        mastery_status: 'pending',
        entered_at: '2026-07-19T00:00:11.000Z',
    };
    const cachePairFor = (word, { invalidTranslationSlot = null } = {}) => [1, 2].map(slot => {
        const distractors = slot === 1
            ? ['alpha', 'bravo', 'charlie']
            : ['delta', 'echo', 'foxtrot'];
        return {
            id: `cache-${word.id}-${slot}`,
            user_id: 'user-1',
            word_id: word.id,
            source_word_record_id: word.feishu_record_id,
            level: MIDDLE,
            round_type: 'primary',
            quality_status: 'ready',
            cache_state: slot === 1 ? 'active' : 'reserved_next_day',
            question_type: '1',
            question_fingerprint: `${word.id}-fingerprint-${slot}`,
            question_text: `The student saw _____ ${slot} after school.`,
            context_zh: slot === invalidTranslationSlot ? word.meaning_zh : DEFAULT_TEST_CONTEXT_TRANSLATION,
            options: [`A. ${word.word}`, ...distractors.map((value, index) => `${String.fromCharCode(66 + index)}. ${value}`)],
            answer: 'A',
            option_meanings: [word.meaning_zh, ...distractors.map(value => `\u91ca\u4e49-${value}`)],
            correct_meaning: word.meaning_zh,
        };
    });
    const retainedCacheIds = new Set(existingWords.flatMap(word =>
        cachePairFor(word).map(row => row.id)
    ));
    const repairCacheIds = new Set(['cache-word-12-1', 'cache-word-12-2']);
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [...existingWords, repairWord],
        assessments: [],
        question_cache: [
            ...existingWords.flatMap(word => cachePairFor(word)),
            ...cachePairFor(repairWord, { invalidTranslationSlot: 1 }),
        ],
    });
    client.db.question_cache=client.db.question_cache.map(r=>attestRow(r,client.db.words.find(w=>w.id===r.word_id)?.word));
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, '\u4e2d\u6587\u91ca\u4e49'])),
        generateContext: async word => `The second ${word} sentence is ready.`,
        generateDistractors: contextualDistractorsForTest,
    });

    const result = await adapter.rebuildQuestionCacheForUser('qiuqiu');

    const cacheDeletes = client.operations.filter(operation =>
        operation.table === 'question_cache' && operation.operation === 'delete'
    );
    const repairRows = client.db.question_cache.filter(row => row.word_id === repairWord.id);
    const oldRepairRows = repairRows.filter(row => repairCacheIds.has(row.id));
    const readyRepairRows = repairRows.filter(row =>
        row.quality_status === 'ready' && ['active', 'reserved_next_day'].includes(row.cache_state)
    );
    const rebuildUpsert = client.operations.find(operation =>
        operation.table === 'question_cache' && operation.operation === 'upsert'
    );

    assert.equal(cacheDeletes.length, 0);
    assert.equal(result.count, 2);
    assert.equal(result.status.ready, 2);
    assert.equal([...retainedCacheIds].every(id =>
        client.db.question_cache.some(row => row.id === id)
    ), true);
    assert.equal(existingWords.every(word =>
        client.db.question_cache.filter(row => row.word_id === word.id).length === 2
    ), true);
    assert.equal(oldRepairRows.length, 2);
    assert.equal(oldRepairRows.every(row => row.cache_state === 'retired'), true);
    assert.equal(readyRepairRows.length, 2);
    assert.equal(readyRepairRows
        .every(row => row.context_zh !== repairWord.meaning_zh), true);
    assert.equal(rebuildUpsert.selectColumns, '*');
});

test('rebuildQuestionCache repairs duplicate stem and distractor pairs', async () => {
    const word = {
        id: 'word-duplicate',
        feishu_record_id: 'rec-word-duplicate',
        user_id: 'user-1',
        word: 'lucky',
        meaning_en: 'having good fortune',
        meaning_zh: '\u5e78\u8fd0\u7684',
        level: MIDDLE,
        context_en: 'The lucky child found a coin after school.',
        distractors: ['alpha', 'bravo', 'charlie'],
        old_distractors: [],
        mastery_status: 'pending',
    };
    const oldIds = ['cache-duplicate-1', 'cache-duplicate-2'];
    const seed = {
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [word],
        assessments: [],
        question_cache: oldIds.map((id, index) => ({
            id,
            user_id: 'user-1',
            word_id: word.id,
            source_word_record_id: word.feishu_record_id,
            level: MIDDLE,
            round_type: 'primary',
            quality_status: 'ready',
            cache_state: index === 0 ? 'active' : 'reserved_next_day',
            question_type: '1',
            question_fingerprint: `duplicate-fingerprint-${index + 1}`,
            question_text: 'The lucky child found a coin after school.',
            context_zh: DEFAULT_TEST_CONTEXT_TRANSLATION,
            options: ['A. lucky', 'B. alpha', 'C. bravo', 'D. charlie'],
            answer: 'A',
            option_meanings: [word.meaning_zh, '\u4e2d\u6587\u91ca\u4e49', '\u4e2d\u6587\u91ca\u4e49', '\u4e2d\u6587\u91ca\u4e49'],
            correct_meaning: word.meaning_zh,
        })),
    };
    const createAdapter = client => createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(value => [value, '\u4e2d\u6587\u91ca\u4e49'])),
        generateContext: async value => `The second ${value} sentence is ready.`,
        generateDistractors: contextualDistractorsForTest,
    });

    const client = createFakeSupabase(seed);
    const result = await createAdapter(client).rebuildQuestionCacheForUser('qiuqiu');
    assert.equal(result.count, 2);
    const replacedOldRows = client.db.question_cache.filter(row => row.id && oldIds.includes(row.id));
    const readyRows = client.db.question_cache.filter(row =>
        row.word_id === word.id && ['active', 'reserved_next_day'].includes(row.cache_state)
    );
    assert.equal(replacedOldRows.length, 2);
    assert.equal(replacedOldRows.every(row => row.cache_state === 'retired'), true);
    assert.equal(readyRows.length, 2);
    assert.equal(client.operations.some(operation => operation.operation === 'delete'), false);

    const failedClient = createFakeSupabase(seed, {
        missingColumns: { question_cache: ['question_fingerprint'] },
    });
    await assert.rejects(
        createAdapter(failedClient).rebuildQuestionCacheForUser('qiuqiu'),
        /rebuildQuestionCache\.upsert/
    );
    assert.deepEqual(
        failedClient.db.question_cache.map(row => row.id).sort(),
        [...oldIds].sort()
    );
});

test('rebuildQuestionCacheForUser always backfills missing middle-school contexts', async () => {
    const previous = process.env.WORDBOT_CACHE_REBUILD_AI_CONTEXT;
    delete process.env.WORDBOT_CACHE_REBUILD_AI_CONTEXT;
    try {
        const client = createFakeSupabase({
            users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
            words: ['brake', 'frown'].map((word, index) => ({
                id: `word-${index + 1}`,
                feishu_record_id: `rec-word-${index + 1}`,
                user_id: 'user-1',
                word,
                meaning_en: `Meaning ${index + 1}`,
                meaning_zh: '\u4e2d\u6587\u91ca\u4e49',
                level: MIDDLE,
                context_en: null,
                distractors: ['repair', 'straight', 'attic'],
                old_distractors: [],
                mastery_status: 'pending',
                entered_at: `2026-07-19T00:00:0${index}.000Z`,
            })),
            assessments: [],
            question_cache: [],
        });
        const adapter = createSupabaseDataAdapter(client, {
            generateContext: async (word, meaning, level, previous) => previous ? `The student checked the ${word} before leaving.` : `The teacher asks the student to use ${word} in a sentence.`,
            generateDistractors: contextualDistractorsForTest,
            translateWords: async words => Object.fromEntries(words.map((word, index) => [word, ['修理', '笔直', '阁楼', '其他'][index]])),
        });

        const result = await adapter.rebuildQuestionCacheForUser('qiuqiu');
        const primary = client.db.question_cache.filter(row => row.round_type === 'primary');

        assert.equal(result.count, 4);
        assert.equal(primary.length, 4);
        assert.deepEqual([...new Set(primary.map(row => row.word_id))].sort(), ['word-1', 'word-2']);
        assert.equal(primary.every(row => row.question_type === '1'), true);
    } finally {
        if (previous === undefined) delete process.env.WORDBOT_CACHE_REBUILD_AI_CONTEXT;
        else process.env.WORDBOT_CACHE_REBUILD_AI_CONTEXT = previous;
    }
});

test('rebuildQuestionCacheForUser never seeds mastered words when pending words are available', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [
            {
                id: 'mastered-word', feishu_record_id: 'rec-mastered-word', user_id: 'user-1', word: 'groan',
                meaning_en: 'make a sound', meaning_zh: '\u4e2d\u6587\u91ca\u4e49', level: MIDDLE,
                context_en: 'The child began to groan.', distractors: ['repair', 'straight', 'attic'],
                old_distractors: [], mastery_status: 'mastered', entered_at: '2026-07-19T00:00:00.000Z',
            },
            {
                id: 'pending-word', feishu_record_id: 'rec-pending-word', user_id: 'user-1', word: 'brake',
                meaning_en: 'a device for stopping', meaning_zh: '\u4e2d\u6587\u91ca\u4e49', level: MIDDLE,
                context_en: 'The driver pressed the brake.', distractors: ['repair', 'straight', 'attic'],
                old_distractors: [], mastery_status: 'pending', entered_at: '2026-07-20T00:00:00.000Z',
            },
        ],
        assessments: [
            { id: 'mastered-1', user_id: 'user-1', word_id: 'mastered-word', source_word_record_id: 'rec-mastered-word', test_id: 'real-quiz-1', question_text: 'Distinct synthetic context 1 ____.', assessed_at: '2026-07-20T00:00:00.000Z', question_type: '1', is_correct: 'correct', submitted_answer: 'A|sure' },
            { id: 'mastered-2', user_id: 'user-1', word_id: 'mastered-word', source_word_record_id: 'rec-mastered-word', test_id: 'real-quiz-2', question_text: 'Distinct synthetic context 2 ____.', assessed_at: '2026-07-21T00:00:00.000Z', question_type: '1', is_correct: 'correct', submitted_answer: 'A|sure' },
        ],
        question_cache: [{ id: 'existing-cache' }],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map((word, index) => [word, ['修理', '笔直', '阁楼', '其他'][index]])),
        generateContext: async word => `A second sentence contains ${word}.`,
        generateDistractors: contextualDistractorsForTest,
    });

    const result = await adapter.rebuildQuestionCacheForUser('qiuqiu');
    const primary = client.db.question_cache.filter(row => row.round_type === 'primary');

    assert.equal(result.count, 2);
    assert.deepEqual(primary.map(row => row.word_id), ['pending-word', 'pending-word']);
});

test('addWord persists a generation job for the inserted meaning', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        question_generation_jobs: [],
    });
    const adapter = createSupabaseDataAdapter(client);

    const inserted = await adapter.addWord({
        username: 'qiuqiu',
        word: 'bank',
        meaning: 'a financial institution',
        meaningZh: '银行',
        level: MIDDLE,
    });

    assert.equal(client.db.question_generation_jobs.length, 1);
    assert.deepEqual(client.db.question_generation_jobs[0], {
        user_id: 'user-1',
        word_id: inserted.id,
        status: 'pending',
        reason: 'word_entry',
        attempt_count: 0,
        next_attempt_at: inserted.entered_at,
    });
});

test('wrong-answer cache prebuild uses injected generators for both replacement stems', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [{
            id: 'word-1', feishu_record_id: 'rec-word-1', user_id: 'user-1', word: 'apple',
            meaning_en: 'a fruit', meaning_zh: '苹果', level: MIDDLE, mastery_status: 'pending',
        }],
        assessments: [{
            id: 'assessment-1', user_id: 'user-1', word_id: 'word-1', source_word_record_id: 'rec-word-1',
            test_id: 'real-quiz-1', assessed_at: '2026-08-01T00:00:00.000Z', question_type: '1',
            question_text: 'The child saw an _____.', is_correct: 'wrong', submitted_answer: 'B|sure',
        }],
        question_cache: [{
            id: 'cache-old', user_id: 'user-1', word_id: 'word-1', source_word_record_id: 'rec-word-1',
            round_type: 'primary', question_text: 'The child saw an _____.',
        }],
    });
    const contextCalls = [];
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [word, word === 'apple' ? '苹果' : '干扰项'])),
        semanticAudit: async question => approveAudit(question),
        requireSemanticAudit: true,
        generateDistractors: contextualDistractorsForTest,
        generateContext: async (word, meaning, level, previous) => {
            contextCalls.push(previous);
            return contextCalls.length === 1 ? 'The child ate an apple after school.' : 'The child packed an apple for the long trip.';
        },
    });
    const previousKey = process.env.MINIMAX_API_KEY;
    delete process.env.MINIMAX_API_KEY;
    try {
        const result = await adapter.prebuildWrongQuestionCache({
            userId: 'qiuqiu', testId: 'real-quiz-1',
            result: { results: [{ recordId: 'rec-word-1', correct: false }] },
        });
        assert.equal(result.prepared, 1);
        assert.equal(contextCalls.length, 2);
        assert.equal(client.db.question_cache.some(row => row.id === 'cache-old'), false);
        assert.equal(client.db.question_cache.some(row => row.source_version?.includes('|unique-answer-v3')), true);
    } finally {
        if (previousKey === undefined) delete process.env.MINIMAX_API_KEY;
        else process.env.MINIMAX_API_KEY = previousKey;
    }
});
test('context generation uses the shared bounded MiniMax request', async () => {
    const previousKey = process.env.MINIMAX_API_KEY;
    const previousModel = process.env.MINIMAX_MODEL;
    const previousFetch = global.fetch;
    let request;
    process.env.MINIMAX_API_KEY = 'test-key';
    process.env.MINIMAX_MODEL = 'MiniMax-M2.5';
    global.fetch = async (url, options) => {
        request = { url, options };
        return {
            ok: true,
            json: async () => ({
                choices: [{ message: { content: '{"context":"The child used an abacus during math class."}' } }],
            }),
        };
    };
    try {
        const result = await generateReplacementContextWithAI('abacus', '算盘', '小学', '');
        const body = JSON.parse(request.options.body);
        assert.equal(result, 'The child used an abacus during math class.');
        assert.equal(body.model, 'MiniMax-M2.5');
        assert.equal(body.max_tokens, 2048);
        assert.equal(body.temperature, 0.1);
        assert.match(body.messages[0].content, /grades 4–6/);
        assert.ok(body.messages[0].content.length < 5000, 'include the bounded rubric without the full wordlist');
    } finally {
        if (previousKey === undefined) delete process.env.MINIMAX_API_KEY;
        else process.env.MINIMAX_API_KEY = previousKey;
        if (previousModel === undefined) delete process.env.MINIMAX_MODEL;
        else process.env.MINIMAX_MODEL = previousModel;
        global.fetch = previousFetch;
    }
});

test('rebuildQuestionCacheForUser translates each completed type-one stem independently', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [{
            id: 'word-1',
            feishu_record_id: 'rec-word-1',
            user_id: 'user-1',
            word: 'apple',
            meaning_en: 'a fruit',
            meaning_zh: '苹果',
            context_en: 'The child ate an apple after school.',
            context_zh: '苹果',
            level: MIDDLE,
            mastery_status: 'pending',
            entered_at: '2026-07-30T00:00:00.000Z',
        }],
        assessments: [],
        question_cache: [],
    });
    const translationCalls = [];
    const translations = new Map([
        ['The child ate an apple after school.', '放学后，这个孩子吃了一个苹果'],
        ['The child packed an apple for the long trip.', '这个孩子为长途旅行装了一个苹果'],
    ]);
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [
            word,
            word === 'apple' ? '苹果' : '干扰项',
        ])),
        translateContext: async sentence => {
            translationCalls.push(sentence);
            return translations.get(sentence) || '';
        },
        generateContext: async (word, meaning, level, previous) =>
            previous ? 'The child packed an apple for the long trip.' : previous,
        generateDistractors: contextualDistractorsForTest,
    });

    const result = await adapter.rebuildQuestionCacheForUser('qiuqiu');
    const rows = client.db.question_cache.filter(row => row.round_type === 'primary');

    assert.equal(result.count, 2);
    assert.deepEqual(translationCalls, [...translations.keys()]);
    assert.deepEqual(rows.map(row => row.context_zh), [...translations.values()]);
    assert.equal(rows.every(row => row.context_zh !== row.correct_meaning), true);
});

test('rebuildQuestionCacheForUser publishes no ready rows when sentence translation fails', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [{
            id: 'word-1',
            feishu_record_id: 'rec-word-1',
            user_id: 'user-1',
            word: 'apple',
            meaning_en: 'a fruit',
            meaning_zh: '苹果',
            context_en: 'The child ate an apple after school.',
            context_zh: '放学后，这个孩子吃了一个苹果',
            level: MIDDLE,
            mastery_status: 'pending',
            entered_at: '2026-07-30T00:00:00.000Z',
        }],
        assessments: [],
        question_cache: [],
    });
    const adapter = createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map(word => [
            word,
            word === 'apple' ? '苹果' : '干扰项',
        ])),
        translateContext: async () => '',
        generateContext: async (word, meaning, level, previous) =>
            previous ? 'The child packed an apple for the long trip.' : previous,
        generateDistractors: contextualDistractorsForTest,
    });

    const result = await adapter.rebuildQuestionCacheForUser('qiuqiu');

    assert.equal(result.count, 0);
    assert.equal(client.db.question_cache.length, 0);
});

test('rebuildQuestionCacheForUser retains translation-invalid cache rows when no replacement pair can publish', async () => {
    const words = Array.from({ length: 10 }, (_, index) => ({
        id: `word-${index + 1}`,
        feishu_record_id: `rec-word-${index + 1}`,
        user_id: 'user-1',
        word: `word${index + 1}`,
        meaning_en: `meaning ${index + 1}`,
        meaning_zh: `\u91ca\u4e49${index + 1}`,
        context_en: `The child learned word${index + 1} after school.`,
        level: MIDDLE,
        mastery_status: 'pending',
        entered_at: '2026-07-30T00:00:00.000Z',
    }));
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words,
        assessments: [],
        question_cache: [{
            id: 'bad-cache',
            user_id: 'user-1',
            word_id: 'word-1',
            source_word_record_id: 'rec-word-1',
            level: MIDDLE,
            round_type: 'primary',
            quality_status: 'ready',
            cache_state: 'active',
            question_type: '1',
            question_text: 'The child learned word1 after school.',
            context_zh: '\u91ca\u4e49',
            options: ['A. word1', 'B. pear', 'C. desk', 'D. chair'],
            answer: 'A',
            option_meanings: ['\u91ca\u4e49', '\u68a8', '\u4e66\u684c', '\u6905\u5b50'],
            correct_meaning: '\u91ca\u4e49',
        }],
    });
    const adapter = createSupabaseDataAdapter(client, {
        generateDistractors: async () => null,
        translateWords: async () => ({}),
    });

    const result = await adapter.rebuildQuestionCacheForUser('qiuqiu');

    assert.equal(result.count, 0);
    assert.equal(result.retainedExisting, undefined);
    assert.deepEqual(client.db.question_cache.map(row => row.id), ['bad-cache']);
});

function rebuildCoverageWord(id, word, enteredAt = '2026-07-01T00:00:00.000Z') {
    return {
        id,
        feishu_record_id: `rec-${id}`,
        user_id: 'user-1',
        word,
        meaning_en: `meaning for ${word}`,
        meaning_zh: '\u4e2d\u6587\u91ca\u4e49',
        context_en: `The ${word} child found a coin after school.`,
        distractors: ['alpha', 'bravo', 'charlie'],
        old_distractors: [],
        level: MIDDLE,
        mastery_status: 'pending',
        entered_at: enteredAt,
    };
}

function rebuildCoverageInvalidPair(word) {
    return [1, 2].map(slot => ({
        id: `old-${word.id}-${slot}`,
        user_id: 'user-1',
        word_id: word.id,
        source_word_record_id: word.feishu_record_id,
        level: MIDDLE,
        round_type: 'primary',
        quality_status: 'ready',
        cache_state: slot === 1 ? 'active' : 'reserved_next_day',
        question_type: '1',
        question_fingerprint: `old-${word.id}-fingerprint-${slot}`,
        question_text: `The student saw _____ ${slot} after school.`,
        context_zh: word.meaning_zh,
        options: [`A. ${word.word}`, 'B. alpha', 'C. bravo', 'D. charlie'],
        answer: 'A',
        option_meanings: [word.meaning_zh, '\u4e2d\u6587\u91ca\u4e49', '\u4e2d\u6587\u91ca\u4e49', '\u4e2d\u6587\u91ca\u4e49'],
        correct_meaning: word.meaning_zh,
    }));
}

function createRebuildCoverageAdapter(client, options = {}) {
    return createSupabaseDataAdapter(client, {
        translateWords: async words => Object.fromEntries(words.map((word, index) => [word, ['甲项', '乙项', '丙项', '丁项'][index]])),
        generateContext: async word => `The second ${word} sentence is ready.`,
        generateDistractors: contextualDistractorsForTest,
        ...options,
    });
}

test('cache builder replaces a displayed entry context before spending on translation or audit', async () => {
    const contexts=[];
    const rows=await buildCacheQuestionRowsForWord({
        user:{id:'user-1'},word:{id:'fresh',user_id:'user-1',word:'lucky',meaning_zh:'幸运的',context_en:'She felt lucky before the game.',excludedQuestionStems:['She felt _____ before the game.']},
        level:MIDDLE, requiredCount:1,
        generateContext:async()=> 'They were lucky to find the lost book.',
        generateDistractors:async request=>{contexts.push(request.context);return null;},
    });
    assert.deepEqual(rows,[]);
    assert.ok(contexts.length>0);
    assert.ok(contexts.every(context=>!context.includes('before the game')));
});

test('new cache generation fails closed when semantic audit is unavailable', async () => {
    const word = rebuildCoverageWord('semantic-audit', 'lucky');
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [word], assessments: [], question_cache: rebuildCoverageInvalidPair(word),
    });
    const result = await createRebuildCoverageAdapter(client, {
        semanticAudit: async () => ({ approved: false, status: 'unavailable' }),
    }).rebuildQuestionCacheForUser('qiuqiu');

    assert.equal(result.count, 0);
    assert.equal(client.db.question_cache.some(row => row.source_version === 'supabase-contextual-variant-v3'), false);
});

test('mandatory new cache generation returns no ready rows when semantic auditor is missing', async () => {
    const rows = await buildCacheQuestionRowsForWord({
        user: { id: 'user-1' },
        word: rebuildCoverageWord('semantic-missing', 'lucky'),
        level: MIDDLE,
        generateContext: async () => 'The second lucky sentence is ready.',
        generateDistractors: contextualDistractorsForTest,
        translateWords: async words => Object.fromEntries(words.map((word, index) => [word, ['甲项', '乙项', '丙项', '丁项'][index]])),
        translateContext: async () => DEFAULT_TEST_CONTEXT_TRANSLATION,
        requireSemanticAudit: true,
    });

    assert.deepEqual(rows, []);
});

test('new cache generation rejects malformed option shapes before semantic AI',async()=>{
 let calls=0;
 const rows=await buildCacheQuestionRowsForWord({user:{id:'u'},word:{id:'w',word:'lucky',meaning_zh:'幸运的',context_en:'She felt lucky before the game.'},level:MIDDLE,
 generateContext:async()=>'',generateDistractors:async()=>['aaa--bbb','ccc--ddd','eee--fff'],translateWords:async()=>({}),translateContext:async()=>DEFAULT_TEST_CONTEXT_TRANSLATION,
 semanticAudit:async()=>{calls++;return {approved:true};}});
 assert.deepEqual(rows,[]);assert.equal(calls,0);
});

test('new cache generation records approved semantic audit before ready publication', async () => {
    const word = rebuildCoverageWord('semantic-approved', 'lucky');
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [word], assessments: [], question_cache: rebuildCoverageInvalidPair(word),
    });
    const result = await createRebuildCoverageAdapter(client, {
        semanticAudit: async question => approveAudit(question),
    }).rebuildQuestionCacheForUser('qiuqiu');
    const published = client.db.question_cache.filter(row => String(row.source_version).includes('unique-answer-v3'));

    assert.equal(result.count, 2);
    assert.equal(published.length, 2);
    assert.equal(published.every(row => row.ai_audit_status === 'approved' && row.quality_status === 'ready'), true);
});

test('cache generation retains approved candidates while replacing a rejected sibling', async () => {
    const generatedContexts = [
        'He felt lucky when he found his missing book.',
        'They were lucky to catch the final bus home.',
        'I was lucky to receive help before the deadline.',
    ];
    let auditCalls = 0;
    let renewals = 0;
    const rows = await buildCacheQuestionRowsForWord({
        user: { id: 'user-1' },
        word: {
            id: 'word-context-retry',
            user_id: 'user-1',
            word: 'lucky',
            meaning_zh: '幸运的',
            context_en: 'She felt lucky before the game.',
        },
        level: MIDDLE,
        generateContext: async () => generatedContexts.shift() || '',
        generateDistractors: contextualDistractorsForTest,
        translateWords: async words => Object.fromEntries(words.map(word => [word, {
            alpha: '甲项', bravo: '乙项', charlie: '丙项',
            delta: '丁项', echo: '戊项', foxtrot: '己项',
        }[word]])),
        translateContext: async () => DEFAULT_TEST_CONTEXT_TRANSLATION,
        semanticAudit: async question => {
            auditCalls += 1;
            const approved = auditCalls !== 2;
            return approved ? approveAudit(question) : {approved:false,status:'rejected',validLetters:['A','B']};
        },
        renewLease: async () => { renewals += 1; },
        requireSemanticAudit: true,
    });

    assert.ok(auditCalls >= 3);
    assert.ok(renewals >= 2);
    assert.equal(rows.length, 2);
    assert.match(rows[0].question_text, /before the game/);
    assert.equal(rows.every(row => row.ai_audit_status === 'approved'), true);
    assert.equal(new Set(rows.map(row => row.question_fingerprint)).size, 2);
});

test('cache generation publishes zero rows when only one of four candidates is approved', async () => {
    let auditCalls = 0;
    const contexts = [
        'He felt lucky when he found his missing book.',
        'They were lucky to catch the final bus home.',
        'I was lucky to receive help before the deadline.',
    ];
    const rows = await buildCacheQuestionRowsForWord({
        user: { id: 'user-1' },
        word: {
            id: 'word-partial-approval', user_id: 'user-1', word: 'lucky',
            meaning_zh: '幸运的', context_en: 'She felt lucky before the game.',
        },
        level: MIDDLE,
        generateContext: async () => contexts.shift() || '',
        generateDistractors: contextualDistractorsForTest,
        translateWords: async words => Object.fromEntries(words.map(word => [word, {
            alpha: '甲项', bravo: '乙项', charlie: '丙项',
            delta: '丁项', echo: '戊项', foxtrot: '己项',
        }[word]])),
        translateContext: async () => DEFAULT_TEST_CONTEXT_TRANSLATION,
        semanticAudit: async question => {
            auditCalls += 1;
            const approved = auditCalls === 1;
            return approved ? approveAudit(question) : {approved:false,status:'rejected',validLetters:[]};
        },
        requireSemanticAudit: true,
    });

    assert.deepEqual(rows, []);
    assert.equal(auditCalls, 4);
});

test('cache generation rejects an inconsistent semantic approval response', async () => {
    const rows = await buildCacheQuestionRowsForWord({
        user: { id: 'user-1' },
        word: rebuildCoverageWord('semantic-inconsistent', 'lucky'),
        level: MIDDLE,
        generateContext: async () => 'The second lucky sentence is ready.',
        generateDistractors: contextualDistractorsForTest,
        translateWords: async words => Object.fromEntries(words.map((word, index) => [word, ['甲项', '乙项', '丙项', '丁项'][index]])),
        translateContext: async () => DEFAULT_TEST_CONTEXT_TRANSLATION,
        semanticAudit: async () => ({ approved: true, status: 'unavailable', validLetters: [] }),
        requireSemanticAudit: true,
    });

    assert.deepEqual(rows, []);
});

test('rebuildQuestionCacheForUser covers every unmastered meaning beyond the formal quiz seed size', async () => {
    const names = ['amber', 'basic', 'cider', 'daisy', 'ember', 'fable', 'glade', 'honey', 'ivory', 'jolly', 'karma', 'lilac'];
    const words = names.map((word, index) => rebuildCoverageWord(
        `coverage-${index + 1}`,
        word,
        `2026-07-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`
    ));
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words,
        assessments: [],
        question_cache: [],
    });

    const result = await createRebuildCoverageAdapter(client).rebuildQuestionCacheForUser('qiuqiu');
    const primaryRows = client.db.question_cache.filter(row =>
        row.round_type === 'primary'
        && row.quality_status === 'ready'
        && ['active', 'reserved_next_day'].includes(row.cache_state)
    );

    assert.equal(result.count, 24);
    assert.equal(primaryRows.length, 24);
    for (const word of words) {
        const rows = primaryRows.filter(row => row.word_id === word.id);
        assert.equal(rows.length, 2, word.id);
        assert.equal(new Set(rows.map(row => row.question_text)).size, 2, word.id);
    }
});

test('rebuildQuestionCacheForUser keeps a bad pair isolated when replacement writing fails', async () => {
    const word = rebuildCoverageWord('write-failure', 'lucky');
    const oldRows = rebuildCoverageInvalidPair(word);
    oldRows[0].context_zh = DEFAULT_TEST_CONTEXT_TRANSLATION;
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [word],
        assessments: [],
        question_cache: oldRows,
    }, {
        missingColumns: { question_cache: ['question_fingerprint'] },
    });

    await assert.rejects(
        createRebuildCoverageAdapter(client).rebuildQuestionCacheForUser('qiuqiu'),
        /rebuildQuestionCache\.(?:insert|upsert)/
    );

    assert.equal(client.db.question_cache.every(row => row.cache_state === 'replace_pending'), true);
});

test('rebuildQuestionCacheForUser upserts a matching fingerprint and atomically retires the other old row', async () => {
    const word = rebuildCoverageWord('conflict', 'lucky');
    const oldRows = rebuildCoverageInvalidPair(word);
    oldRows[0] = {
        ...oldRows[0],
        id: 'matching-old-row',
        question_fingerprint: crypto.createHash('sha256').update(JSON.stringify({
            wordId: word.id,
            questionText: 'the _____ child found a coin after school.',
            questionType: '1',
            meaning: word.meaning_zh,
        })).digest('hex'),
        question_text: 'The _____ child found a coin after school.',
        context_zh: DEFAULT_TEST_CONTEXT_TRANSLATION,
        used_count: 7,
        last_used_at: '2026-08-01T00:00:00.000Z',
    };
    oldRows[1].id = 'translation-invalid-old-row';
    delete oldRows[0].source_word_record_id;
    delete oldRows[1].source_word_record_id;
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [word],
        assessments: [],
        question_cache: oldRows,
    });

    const result = await createRebuildCoverageAdapter(client).rebuildQuestionCacheForUser('qiuqiu');
    const finalRows = client.db.question_cache.filter(row => row.word_id === word.id);
    const readyRows = finalRows.filter(row => ['active', 'reserved_next_day'].includes(row.cache_state));
    const retiredRow = finalRows.find(row => row.id === 'translation-invalid-old-row');
    const matchingRow = finalRows.find(row => row.id === 'matching-old-row');
    const upsertOperation = client.operations.find(operation => operation.operation === 'upsert');

    assert.equal(result.count, 2);
    assert.equal(result.status.ready, 2);
    assert.equal(finalRows.length, 3);
    assert.equal(readyRows.length, 2);
    assert.equal(new Set(readyRows.map(row => row.question_fingerprint)).size, 2);
    assert.equal(matchingRow.used_count, 7);
    assert.equal(matchingRow.last_used_at, '2026-08-01T00:00:00.000Z');
    assert.equal(retiredRow.cache_state, 'retired');
    assert.equal(readyRows.every(row => row.context_zh !== word.meaning_zh), true);
    assert.equal(client.operations.some(operation => operation.operation === 'delete'), false);
    assert.equal(upsertOperation.selectColumns, '*');
    assert.equal(upsertOperation.upsertOptions.onConflict, 'user_id,word_id,question_fingerprint');
    assert.equal(upsertOperation.upsertOptions.defaultToNull, false);
    assert.equal(upsertOperation.payload.filter(row =>
        row.word_id === word.id && row.quality_status === 'ready' && ['active', 'reserved_next_day'].includes(row.cache_state)
    ).length, 2);
    assert.equal(upsertOperation.payload.some(row =>
        row.id === 'translation-invalid-old-row' && row.cache_state === 'retired'
    ), true);
});

test('rebuildQuestionCacheForUser publishes completed pairs while retaining unrebuildable meanings', async () => {
    const words = ['amber', 'basic', 'cider', 'daisy', 'ember', 'fable', 'glade', 'honey', 'ivory', 'jolly']
        .map((word, index) => rebuildCoverageWord('partial-' + (index + 1), word));
    const successfulWordIds = new Set(words.slice(0, 2).map(word => word.id));
    const oldRows = words.flatMap(word => {
        const pair = rebuildCoverageInvalidPair(word);
        pair[0].context_zh = DEFAULT_TEST_CONTEXT_TRANSLATION;
        return pair;
    });
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words,
        assessments: [],
        question_cache: oldRows,
    });
    const adapter = createRebuildCoverageAdapter(client, {
        generateContext: async (word, meaning, level, previous) => {
            const current = words.find(candidate => candidate.word === word);
            if (!current || !successfulWordIds.has(current.id)) return '';
            return previous
                ? 'The second ' + word + ' sentence is ready.'
                : 'The first ' + word + ' sentence is ready.';
        },
    });

    const result = await adapter.rebuildQuestionCacheForUser('qiuqiu');
    const rebuiltRows = client.db.question_cache.filter(row => successfulWordIds.has(row.word_id));
    const unrebuildableRows = client.db.question_cache.filter(row => !successfulWordIds.has(row.word_id));

    assert.equal(result.count, 4);
    assert.equal(rebuiltRows.filter(row => ['active', 'reserved_next_day'].includes(row.cache_state)).length, 4);
    assert.equal(rebuiltRows.filter(row => row.cache_state === 'retired').length, 4);
    assert.deepEqual(unrebuildableRows, oldRows.filter(row => !successfulWordIds.has(row.word_id)));
});

test('rebuildQuestionCacheForUser prioritizes previously tested meanings before untested and today-tested meanings', async () => {
    const names = ['amber', 'basic', 'cider', 'daisy', 'ember', 'fable', 'glade', 'honey', 'ivory', 'jolly', 'karma', 'lilac'];
    const words = names.map((word, index) => rebuildCoverageWord(
        `priority-${index + 1}`,
        word,
        `2026-01-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`
    ));
    const untested = words.slice(0, 7);
    const testedToday = words.slice(7, 8);
    const testedBeforeToday = words.slice(8);
    const now = Date.now();
    const assessments = [
        ...testedBeforeToday.map((word, index) => ({
            id: `past-${index + 1}`,
            user_id: 'user-1',
            word_id: word.id,
            source_word_record_id: word.feishu_record_id,
            test_id: `real-past-${index + 1}`,
            assessed_at: new Date(now - (48 * 60 * 60 * 1000)).toISOString(),
            question_type: '1',
            is_correct: 'wrong',
            submitted_answer: 'B|sure',
        })),
        ...testedToday.map((word, index) => ({
            id: `today-${index + 1}`,
            user_id: 'user-1',
            word_id: word.id,
            source_word_record_id: word.feishu_record_id,
            test_id: `real-today-${index + 1}`,
            assessed_at: new Date(now).toISOString(),
            question_type: '1',
            is_correct: 'wrong',
            submitted_answer: 'B|sure',
        })),
    ];
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words,
        assessments,
        question_cache: words.flatMap(rebuildCoverageInvalidPair),
    });

    const result = await createRebuildCoverageAdapter(client).rebuildQuestionCacheForUser('qiuqiu');
    const publishedSourceIds = [...new Set(client.db.question_cache
        .filter(row => row.context_zh === DEFAULT_TEST_CONTEXT_TRANSLATION)
        .map(row => row.source_word_record_id))];

    assert.equal(result.count, 24);
    assert.deepEqual(publishedSourceIds, [
        ...testedBeforeToday.map(word => word.feishu_record_id),
        ...untested.map(word => word.feishu_record_id),
        testedToday[0].feishu_record_id,
    ]);
});


test('rebuildQuestionCacheForUser regenerates an unmastered meaning at the user learning level', async () => {
    const highLevel = String.fromCharCode(0x9ad8, 0x4e2d);
    const word = { ...rebuildCoverageWord('cross-level', 'lucky'), level: highLevel };
    const oldRows = rebuildCoverageInvalidPair(word).map(row => ({ ...row, level: highLevel }));
    oldRows[0].options = ['A. lucky', 'B. alpha', 'C. bravo', 'D. charlie'];
    oldRows[1].options = ['A. lucky', 'B. delta', 'C. echo', 'D. foxtrot'];
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [word],
        assessments: [],
        question_cache: oldRows,
    });

    const result = await createRebuildCoverageAdapter(client).rebuildQuestionCacheForUser('qiuqiu');
    const activeRows = client.db.question_cache.filter(row =>
        row.word_id === word.id && ['active', 'reserved_next_day'].includes(row.cache_state)
    );

    assert.equal(result.count, 2);
    assert.equal(activeRows.length, 2);
    assert.equal(activeRows.every(row => row.level === MIDDLE), true);
    assert.equal(client.db.question_cache.filter(row => row.id && oldRows.some(old => old.id === row.id))
        .every(row => row.cache_state === 'retired'), true);
});

test('rebuildQuestionCacheForUser isolates a duplicate-stem pair before scheduling its durable repair job', async () => {
    const word = rebuildCoverageWord('durable-retry', 'lucky');
    const oldRows = rebuildCoverageInvalidPair(word).map(row => ({
        ...row,
        context_zh: DEFAULT_TEST_CONTEXT_TRANSLATION,
        question_text: 'The lucky student saw _____ after school.',
    }));
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [word],
        assessments: [],
        question_cache: oldRows,
        question_generation_jobs: [],
    });

    const result = await createRebuildCoverageAdapter(client, {
        generateDistractors: async () => null,
    }).rebuildQuestionCacheForUser('qiuqiu');

    assert.equal(result.count, 0);
    assert.equal(client.db.question_cache.every(row => row.cache_state === 'replace_pending'), true);
    assert.deepEqual(client.operations.filter(operation => operation.table === 'rpc' || operation.table === 'question_cache')
        .map(operation => `${operation.table}:${operation.operation}`), [
            'question_cache:update',
            'rpc:rpc',
        ]);
    assert.deepEqual(client.db.question_generation_jobs.map(job => ({
        user_id: job.user_id,
        word_id: job.word_id,
        status: job.status,
        reason: job.reason,
    })), [{
        user_id: 'user-1',
        word_id: word.id,
        status: 'pending',
        reason: 'cache_backfill',
    }]);
});

test('rebuildQuestionCacheForUser confirms a false enqueue response against an executable durable job', async () => {
    const word = rebuildCoverageWord('durable-existing', 'lucky');
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [word],
        assessments: [],
        question_cache: rebuildCoverageInvalidPair(word),
        question_generation_jobs: [{ id: 'job-1', user_id: 'user-1', word_id: word.id, status: 'generating' }],
    }, { rpcDataFalseAlways: true });

    await createRebuildCoverageAdapter(client, {
        generateDistractors: async () => null,
    }).rebuildQuestionCacheForUser('qiuqiu');

    assert.equal(client.db.question_cache.every(row => row.cache_state === 'replace_pending'), true);
    assert.equal(client.queries.includes('question_generation_jobs'), true);
});

test('deleteWord archives only the owned meaning and retires its supply', async () => {
    const client = seededClient();
    client.db.quiz_challenge_questions = [];
    client.db.quiz_display_events = [];
    client.db.words.push({
        id: 'word-2', feishu_record_id: 'rec-word-2', user_id: 'user-1',
        word: 'banana', meaning_en: 'a fruit', mastery_status: 'pending',
    });
    client.db.question_cache.push({
        id: 'cache-word-2', user_id: 'user-1', word_id: 'word-2',
        source_word_record_id: 'rec-word-2',
    });

    const result = await createSupabaseDataAdapter(client).deleteWord('qiuqiu', 'banana', {
        recordId: 'rec-word-2',
    });

    assert.deepEqual(result, { success: true, recordId: 'rec-word-2' });
    assert.ok(client.db.words.find(row => row.id === 'word-2').deleted_at);
    assert.equal(client.db.question_cache.find(row => row.id === 'cache-word-2').cache_state, 'retired');
});

test('deleteWord archives a meaning referenced by formal history without erasing it', async () => {
    const client = seededClient();
    client.db.quiz_challenge_questions = [{
        id: 'challenge-question-1', meaning_id: 'word-1', cache_question_id: 'cache-1',
    }];

    const result = await createSupabaseDataAdapter(client).deleteWord('qiuqiu', 'Apple', {
        recordId: 'rec-word-1',
    });

    assert.equal(result.success, true);
    assert.ok(client.db.words.find(row => row.id === 'word-1').deleted_at);
    assert.equal(client.db.quiz_challenge_questions.length, 1);
    assert.equal(client.db.words.some(row => row.id === 'word-1'), true);
});

test('updateMultiDefinition marks every selected owned meaning in Supabase', async () => {
    const client = seededClient();
    client.db.words.push({
        id: 'word-bank', feishu_record_id: 'rec-bank', user_id: 'user-1',
        word: 'bank', meaning_en: 'river edge', mastery_status: 'pending',
    });

    const result = await createSupabaseDataAdapter(client).updateMultiDefinition('qiuqiu', ['Apple', 'bank']);

    assert.deepEqual(result, { success: true, updated: 2 });
    assert.equal(client.db.words.find(row => row.id === 'word-1').multi_definition, 'yes');
    assert.equal(client.db.words.find(row => row.id === 'word-bank').multi_definition, 'yes');
});

test('validateWords checks Supabase-owned duplicates and malformed words without Feishu', async () => {
    const client = seededClient();
    client.db.words.push({
        id: 'word-bank', user_id: 'user-1', word: 'bank', meaning_en: 'river edge',
    });

    const result = await createSupabaseDataAdapter(client).validateWords('qiuqiu', [
        { word: 'Apple', meaning: 'another meaning' },
        { word: 'bank', meaning: 'river edge' },
        { word: 'bad!word', meaning: 'invalid' },
    ]);

    assert.deepEqual(result.errors, [{ word: 'bad!word', meaning: 'invalid' }]);
    assert.deepEqual(result.duplicateWords.map(item => item.word).sort(), ['apple', 'bank']);
    assert.deepEqual(result.multiMeanings, []);
});

test('word entry and spelling edits reject generation-ineligible input before writing any data', async () => {
    for (const spelling of ['bad_word', 'genaine', 'bank\n', '\tbank\t']) {
        const client = seededClient();
        const adapter = createSupabaseDataAdapter(client);
        const before = JSON.stringify(client.db);
        let translations = 0;
        await assert.rejects(adapter.addWord({ username: 'qiuqiu', word: spelling, meaning: 'meaning', selectedSenseFlow: true,
            translateMeaning: async () => { translations++; return '词义'; } }), { code: 'INVALID_GENERATION_WORD' });
        await assert.rejects(adapter.updateWord('qiuqiu', 'apple', { recordId: 'rec-word-1', word: spelling }), { code: 'INVALID_GENERATION_WORD' });
        assert.equal(JSON.stringify(client.db), before);
        assert.equal(translations, 0);
        const validation = await adapter.validateWords('qiuqiu', [spelling]);
        assert.equal(validation.errors.length, 1);
    }
});

test('cache repair excludes invalid meanings while keeping their historical jobs observable', async () => {
    const client = seededClient();
    client.db.quiz_display_events = [];
    client.db.words.push({ id: 'invalid', user_id: 'user-1', word: 'bad_word', mastery_status: 'pending', question_generation_version: 1 });
    client.db.question_generation_jobs = [{ id: 'job-invalid', user_id: 'user-1', word_id: 'invalid', word_version: 1, status: 'pending', attempt_count: 0, created_at: '2026-08-01T00:00:00Z' }];
    const oldInvalid = JSON.stringify(client.db.question_generation_jobs[0]);
    const adapter = createSupabaseDataAdapter(client);
    const repair = await adapter.requestQuestionCacheRebuildForUser('qiuqiu');
    assert.equal(repair.requested, 1);
    assert.equal(repair.blockedInvalidWord, 1);
    assert.equal(JSON.stringify(client.db.question_generation_jobs.find(j => j.word_id === 'invalid')), oldInvalid);
    const status = await adapter.getQuestionCacheStatus('qiuqiu');
    assert.equal(status.generation.counts.blockedInvalidWord, 1);
    assert.equal(status.readiness.queue.blockedInvalidWordCount, 1);
    assert.equal(status.readiness.status, 'needs_attention');
    const jobsRead = client.readOperations.find(op => op.table === 'question_generation_jobs' && op.operation === 'select' && op.selectColumns !== '*');
    for (const column of ['user_id', 'word_id', 'word_version']) assert.ok(jobsRead.selectColumns.split(',').map(s => s.trim()).includes(column));
    const failure = status.generation.failures.find(f => f.wordId === 'invalid');
    assert.equal(failure.status, 'blocked_invalid_word');
    assert.equal(failure.lastErrorCode, 'INVALID_GENERATION_WORD');
    const diagnostics = await adapter.getQuestionCacheDiagnostics('qiuqiu');
    assert.equal(diagnostics.generation.counts.blockedInvalidWord, 1);
    assert.equal(diagnostics.generation.failures.find(f => f.wordId === 'invalid').lastErrorCode, 'INVALID_GENERATION_WORD');
    const wordRead = client.readOperations.find(op => op.table === 'words' && op.selectColumns.includes('feishu_record_id'));
    for (const column of ['user_id', 'mastery_status', 'question_generation_version']) assert.ok(wordRead.selectColumns.split(',').map(s => s.trim()).includes(column), `diagnostics word projection requires ${column}`);
});

test('diagnostics word lookup splits long ID lists without losing blocked jobs', async () => {
    const client = seededClient();
    client.db.question_cache = [];
    const words = Array.from({length:121}, (_,i) => ({id:`blocked-${i}`,user_id:'user-1',word:'bad_word',mastery_status:'pending',question_generation_version:1}));
    client.db.words.push(...words);
    client.db.question_generation_jobs = words.map(w=>({id:`j-${w.id}`,user_id:'user-1',word_id:w.id,word_version:1,status:'pending'}));
    const originalFrom = client.from.bind(client);
    const batchSizes = [];
    client.from = table => {
        const query = originalFrom(table);
        const originalIn = query.in.bind(query);
        query.in = (column, ids) => {
            if (table === 'words' && column === 'id') {
                batchSizes.push(ids.length);
                if (ids.length > 100) throw new Error('simulated query size limit');
            }
            return originalIn(column, ids);
        };
        return query;
    };
    const result = await createSupabaseDataAdapter(client).getQuestionCacheDiagnostics('qiuqiu');
    assert.equal(result.generation.counts.blockedInvalidWord,121);
    assert.equal(result.generation.failures.length,121);
    assert.deepEqual(batchSizes,[100,21]);
});

test('parent word library consolidating filter includes both saved learning stages', async () => {
    const stages = ['Pending', 'Recognized', 'Consolidating', 'Mastered'];
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        words: stages.map((status, index) => ({ id: `stage-${index}`, feishu_record_id: `stage-${index}`, user_id: 'user-1', word: `word${index}`, mastery_status: status.toLowerCase() })),
    });
    const adapter = createSupabaseDataAdapter(client);
    for (const status of stages) {
        const page = await adapter.listUserWords('qiuqiu', { status });
        const expected = status === 'Consolidating' ? ['Recognized', 'Consolidating'] : [status];
        assert.equal(page.total, expected.length, `${status} filter`);
        assert.deepEqual(page.words.map(word => word.status), expected);
    }
    assert.equal((await adapter.listUserWords('qiuqiu', { status: 'optF5P0W3O' })).total, 1);
    for (const status of stages) {
        await adapter.updateWord('qiuqiu', 'word0', { recordId: 'stage-0', status });
        assert.equal((await adapter.getWordByRecordId('stage-0', 'qiuqiu')).status, status);
    }
});

test('Supabase word editor reads newly entered words from the authoritative words table', async () => {
    const client = seededClient();
    client.db.words.push({
        id: 'word-new',
        feishu_record_id: 'rec-word-new',
        user_id: 'user-1',
        word: 'cushion',
        meaning_en: 'a soft support',
        meaning_zh: '垫子',
        context_en: 'The student used a cushion.',
        context_zh: '学生用了一个垫子。',
        distractors: ['pillow'],
        mastery_status: 'pending',
        entered_at: '2026-08-10T10:00:00.000Z',
    });
    const adapter = createSupabaseDataAdapter(client);

    const found = await adapter.getWord('qiuqiu', 'cushion');
    assert.equal(found.word, 'cushion');
    assert.equal(found.meaning, 'a soft support');
    assert.equal(found.cnMeaning, '垫子');
    assert.equal(found.record_id, 'rec-word-new');

    const page = await adapter.listUserWords('qiuqiu', { page: 1, pageSize: 20 });
    assert.equal(page.total, 2);
    assert.equal(page.words.some(word => word.word === 'cushion'), true);
});

test('Supabase formal history keeps the exact submitted stem and options', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        question_cache: [{
            id: 'cache-citizen-1', user_id: 'user-1', word_id: 'meaning-citizen',
            question_text: 'Every good _____ obeys the law.',
            context_zh: '每一个好公民都应遵守法律。',
            options: ['A. citizen', 'B. visitor', 'C. teacher', 'D. singer'], answer: 'A',
            option_meanings: ['公民', '访客', '老师', '歌手'],
        }],
        assessments: [
            {
                id: 'assessment-1', user_id: 'user-1', word_id: 'meaning-citizen', test_id: 'real-history-1',
                assessed_at: '2026-08-09T08:00:00.000Z', word_snapshot: 'citizen',
                question_type: '1', question_text: 'Every good _____ obeys the law.',
                options: ['A. citizen', 'B. visitor', 'C. teacher', 'D. singer'],
                correct_answer: 'A', submitted_answer: 'B|sure', is_correct: 'wrong',
            },
            {
                id: 'assessment-preview', user_id: 'user-1', test_id: 'test-history-1',
                assessed_at: '2026-08-09T08:01:00.000Z', word_snapshot: 'preview',
                question_type: '1', question_text: 'Preview _____ only.',
                options: ['A. preview'], correct_answer: 'A', submitted_answer: 'A|sure', is_correct: 'correct',
            },
            {
                id: 'assessment-non-formal', user_id: 'user-1', test_id: 'real-history-preview', is_real_assessment: false,
                assessed_at: '2026-08-09T08:03:00.000Z', word_snapshot: 'preview',
                question_type: '1', question_text: 'Not a formal result.', options: ['A. preview'], submitted_answer: 'A|sure', is_correct: 'correct',
            },
        ],
    });
    const adapter = createSupabaseDataAdapter(client);

    assert.deepEqual(await adapter.getQuizHistory('qiuqiu', 'real'), [{
        testId: 'real-history-1',
        mode: 'real',
        time: Date.parse('2026-08-09T08:00:00.000Z'),
        correct: 0,
        total: 1,
        questions: [{
            assessmentId: 'assessment-1',
            meaningId: 'meaning-citizen',
            word: 'citizen',
            question: 'Every good _____ obeys the law.',
            contextCN: '每一个好公民都应遵守法律。',
            type: 1,
            options: ['A. citizen', 'B. visitor', 'C. teacher', 'D. singer'],
            optionMeanings: ['公民', '访客', '老师', '歌手'],
            yourAnswer: 'B',
            confidence: 'sure',
            correctAnswer: 'A',
            isCorrect: false,
            contentState: 'complete',
            missingFields: [],
        }],
    }]);
});

test('Supabase history treats migrated empty option meanings as missing and hydrates from cache', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        words: [{ id: 'word-apple', user_id: 'user-1', word: 'apple', meaning_zh: '苹果' }],
        question_cache: [{
            id: 'cache-apple', user_id: 'user-1', word_id: 'word-apple',
            question_text: 'The student ate an _____ after lunch.',
            context_zh: '这个学生午饭后吃了一个苹果。',
            options: ['A. apple', 'B. pear', 'C. chair', 'D. road'], answer: 'A',
            option_meanings: ['苹果', '梨', '椅子', '道路'],
        }],
        assessments: [{
            id: 'assessment-empty-default', user_id: 'user-1', word_id: 'word-apple',
            test_id: 'real-history-empty-default', assessed_at: '2026-08-17T00:00:00.000Z',
            word_snapshot: 'apple', question_type: '1',
            question_text: 'The student ate an _____ after lunch.',
            context_zh: null, option_meanings: [],
            options: ['A. apple', 'B. pear', 'C. chair', 'D. road'],
            correct_answer: 'A', submitted_answer: 'A|sure', is_correct: 'correct',
        }],
    });

    const history = await createSupabaseDataAdapter(client).getQuizHistory('qiuqiu', 'real');

    assert.deepEqual(history[0].questions[0].optionMeanings, ['苹果', '梨', '椅子', '道路']);
    assert.equal(history[0].questions[0].contextCN, '这个学生午饭后吃了一个苹果。');
    assert.equal(history[0].questions[0].contentState, 'complete');
    const wordRead = client.readOperations.find(operation => operation.table === 'words');
    assert.match(wordRead.selectColumns, /meaning_zh/);
    assert.match(wordRead.selectColumns, /context_zh/);
});

test('Supabase history does not hydrate analysis from a same-stem cache with different options', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        words: [{ id: 'word-apple', user_id: 'user-1', word: 'apple', meaning_zh: '苹果' }],
        question_cache: [{
            id: 'cache-other-options', user_id: 'user-1', word_id: 'word-apple',
            question_text: 'The student ate an _____ after lunch.',
            options: ['A. apple', 'B. banana', 'C. desk', 'D. road'], answer: 'A',
            context_zh: '这个学生午饭后吃了一个苹果。',
            option_meanings: ['苹果', '香蕉', '课桌', '道路'],
        }],
        assessments: [{
            id: 'assessment-original-options', user_id: 'user-1', word_id: 'word-apple',
            test_id: 'real-history-original-options', assessed_at: '2026-08-17T00:00:00.000Z',
            word_snapshot: 'apple', question_type: '1',
            question_text: 'The student ate an _____ after lunch.',
            options: ['A. apple', 'B. pear', 'C. chair', 'D. road'],
            correct_answer: 'A', submitted_answer: 'A|sure', is_correct: 'correct',
            context_zh: null, option_meanings: [],
        }],
    });

    const question = (await createSupabaseDataAdapter(client).getQuizHistory('qiuqiu', 'real'))[0].questions[0];

    assert.deepEqual(question.optionMeanings, []);
    assert.equal(question.contextCN, '');
    assert.equal(question.contentState, 'legacy_incomplete');
});

test('non-mastered stage changes preserve cache and do not fence generation', async () => {
    const client = seededClient();
    client.db.question_cache.push({ id: 'cache-stage', user_id: 'user-1', word_id: 'word-1' });
    client.db.question_generation_jobs.push({ id: 'job-stage', user_id: 'user-1', word_id: 'word-1', status: 'ready' });
    const adapter = createSupabaseDataAdapter(client);

    await adapter.updateWordMastery('qiuqiu', 'Apple', 'recognized');

    assert.equal(client.db.words[0].mastery_status, 'recognized');
    assert.ok(client.db.question_cache.some(row => row.id === 'cache-stage'));
    assert.equal(client.db.question_generation_jobs.find(row => row.id === 'job-stage').status, 'ready');
    assert.equal(client.operations.filter(operation => operation.table === 'rpc').length, 0);
});

test('Supabase history excludes ungraded placeholder rows instead of showing them as wrong', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        assessments: [
            {
                id: 'assessment-graded', user_id: 'user-1', word_id: 'word-1', test_id: 'real-history-filter',
                assessed_at: '2026-08-09T08:00:00.000Z', word_snapshot: 'citizen',
                question_type: '1', question_text: 'A _____ obeys the law.', options: ['A. citizen'],
                correct_answer: 'A', submitted_answer: 'A|sure', is_correct: 'correct',
            },
            {
                id: 'assessment-ungraded', user_id: 'user-1', word_id: 'word-2', test_id: 'real-history-filter',
                assessed_at: '2026-08-09T08:01:00.000Z', word_snapshot: 'draft',
                question_type: '1', question_text: 'An unfinished _____ row.', options: ['A. draft'],
                correct_answer: 'A', submitted_answer: null, is_correct: null,
            },
            {
                id: 'review-ungraded', user_id: 'user-1', word_id: 'word-3', test_id: 'real-review-filter',
                assessment_kind: 'review', assessed_at: '2026-08-09T08:02:00.000Z', word_snapshot: 'review',
                question_type: '1', question_text: 'An unfinished review row.', options: ['A. review'],
                correct_answer: 'A', submitted_answer: 'A', is_correct: null,
            },
        ],
    });

    const history = await createSupabaseDataAdapter(client).getQuizHistory('qiuqiu', 'real');

    assert.deepEqual(history.map(group => group.testId), ['real-history-filter']);
    assert.equal(history[0].total, 1);
    assert.deepEqual(history[0].questions.map(row => row.assessmentId), ['assessment-graded']);
});

test('Supabase stats do not attach an unmatched null word_id assessment to a current meaning', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        words: [{
            id: 'word-current', user_id: 'user-1', feishu_record_id: 'rec-current',
            word: 'bank', mastery_status: 'pending',
        }],
        assessments: [
            {
                id: 'legacy-1', user_id: 'user-1', word_id: null, source_word_record_id: 'rec-deleted',
                word_snapshot: 'bank', test_id: 'real-legacy-1', is_correct: 'correct', submitted_answer: 'A|sure',
            },
            {
                id: 'legacy-2', user_id: 'user-1', word_id: null, source_word_record_id: 'rec-deleted',
                word_snapshot: 'bank', test_id: 'real-legacy-2', is_correct: 'correct', submitted_answer: 'A|sure',
            },
        ],
    });

    const stats = await createSupabaseDataAdapter(client).getStats('qiuqiu');

    assert.equal(stats.masteredWords, 0);
    assert.equal(stats.unseenWords, 1);
});

test('Supabase history retains completed real review results instead of hiding them', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        assessments: [{
            id: 'assessment-review', user_id: 'user-1', word_id: 'meaning-review',
            test_id: 'real-review-history', assessment_kind: 'review', assessed_at: '2026-08-09T09:00:00.000Z',
            word_snapshot: 'citizen', question_type: '1', question_text: 'A _____ has legal rights.',
            options: ['A. citizen', 'B. visitor', 'C. singer', 'D. teacher'],
            correct_answer: 'A', submitted_answer: 'A|sure', is_correct: 'correct',
        }],
    });

    const history = await createSupabaseDataAdapter(client).getQuizHistory('qiuqiu', 'real');
    assert.equal(history.length, 1);
    assert.equal(history[0].questions[0].word, 'citizen');
    assert.equal(history[0].questions[0].question, 'A _____ has legal rights.');
});

test('Supabase history preserves a legally scored legacy row even when its submitted answer is missing', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        assessments: [{
            id: 'legacy-scored-no-answer', user_id: 'user-1', word_id: null,
            source_word_record_id: 'deleted-source', test_id: 'real-legacy-no-answer',
            assessed_at: '2026-08-09T11:00:00.000Z', word_snapshot: 'legacy', question_type: '1',
            question_text: 'Legacy _____ remains scored.', options: [],
            correct_answer: 'A', submitted_answer: null, is_correct: 'wrong',
        }],
    });

    const history = await createSupabaseDataAdapter(client).getQuizHistory('qiuqiu', 'real');

    assert.equal(history.length, 1);
    assert.equal(history[0].testId, 'real-legacy-no-answer');
    assert.equal(history[0].correct, 0);
    assert.equal(history[0].total, 1);
});

test('rebuildQuestionCacheForUser requeues a manual-review job before continuing repair', async () => {
    const word = rebuildCoverageWord('durable-manual-review', 'lucky');
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [word],
        assessments: [],
        question_cache: rebuildCoverageInvalidPair(word),
        question_generation_jobs: [{ id: 'job-manual', user_id: 'user-1', word_id: word.id, status: 'needs_manual_review' }],
    }, { rpcDataFalseAlways: true });

    await createRebuildCoverageAdapter(client, {
        generateDistractors: async () => null,
    }).rebuildQuestionCacheForUser('qiuqiu');

    assert.equal(client.db.question_generation_jobs[0].status, 'pending');
    assert.equal(client.db.question_generation_jobs[0].attempt_count, 0);
});

test('requestQuestionCacheRebuildForUser persists jobs without changing cache rows', async () => {
    const word = rebuildCoverageWord('durable-request', 'lucky');
    const cacheRows = rebuildCoverageInvalidPair(word);
    const cacheRowsBeforeRequest = structuredClone(cacheRows);
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [word],
        assessments: [],
        question_cache: cacheRows,
        question_generation_jobs: [],
    });

    const result = await createSupabaseDataAdapter(client).requestQuestionCacheRebuildForUser('qiuqiu');

    assert.deepEqual(result, { accepted: true, userId: 'qiuqiu', requested: 1, blockedInvalidWord: 0 });
    assert.deepEqual(client.db.question_cache, cacheRowsBeforeRequest);
    assert.equal(client.db.question_generation_jobs.length, 1);
    assert.equal(client.db.question_generation_jobs[0].status, 'pending');
});

test('rebuildQuestionCacheForUser creates a pending job when conditional enqueue returns no row', async () => {
    const word = rebuildCoverageWord('durable-missing', 'lucky');
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [word],
        assessments: [],
        question_cache: rebuildCoverageInvalidPair(word),
        question_generation_jobs: [],
    }, { rpcDataFalseAlways: true });

    await createRebuildCoverageAdapter(client, {
        generateDistractors: async () => null,
    }).rebuildQuestionCacheForUser('qiuqiu');

    assert.equal(client.db.question_cache.every(row => row.cache_state === 'replace_pending'), true);
    assert.equal(client.db.question_generation_jobs[0].status, 'pending');
});

test('rebuildQuestionCacheForUser keeps a bad pair isolated when enqueue itself fails', async () => {
    const word = rebuildCoverageWord('durable-rpc-error', 'lucky');
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [word],
        assessments: [],
        question_cache: rebuildCoverageInvalidPair(word),
        question_generation_jobs: [],
    }, { failRpcName: 'enqueue_question_generation_job_if_needed' });

    await assert.rejects(
        createRebuildCoverageAdapter(client, {
            generateDistractors: async () => null,
        }).rebuildQuestionCacheForUser('qiuqiu'),
        /rebuildQuestionCache\.enqueueJob/
    );

    assert.equal(client.db.question_cache.every(row => row.cache_state === 'replace_pending'), true);
});

test('rebuildQuestionCacheForUser does not retire a review cache row for a rebuilt primary pair', async () => {
    const word = rebuildCoverageWord('primary-only-retirement', 'lucky');
    const oldPrimaryRows = rebuildCoverageInvalidPair(word);
    const reviewRow = {
        id: 'review-cache-row',
        user_id: 'user-1',
        word_id: word.id,
        source_word_record_id: word.feishu_record_id,
        level: MIDDLE,
        round_type: 'review',
        quality_status: 'ready',
        cache_state: 'active',
        question_type: '4',
        question_fingerprint: 'review-fingerprint',
        question_text: 'Review the meaning of lucky.',
        answer: word.meaning_zh,
        used_count: 3,
        last_used_at: '2026-08-01T00:00:00.000Z',
    };
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu', learning_level: MIDDLE }],
        words: [word],
        assessments: [],
        question_cache: [...oldPrimaryRows, reviewRow],
    });

    await createRebuildCoverageAdapter(client).rebuildQuestionCacheForUser('qiuqiu');

    const finalReviewRow = client.db.question_cache.find(row => row.id === reviewRow.id);
    const reviewRetirement = client.operations
        .flatMap(operation => operation.payload || [])
        .find(row => row.id === reviewRow.id && row.cache_state === 'retired');
    assert.equal(finalReviewRow.cache_state, 'active');
    assert.equal(finalReviewRow.used_count, 3);
    assert.equal(finalReviewRow.last_used_at, reviewRow.last_used_at);
    assert.equal(reviewRetirement, undefined);
});


test('quiz session persistence isolates real and test sessions by requested mode', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        quiz_sessions: [
            {
                test_id: 'test-newer', user_id: 'user-1', questions: [{ word: 'test' }],
                created_at: '2026-07-20T02:00:00.000Z', expires_at: '2026-07-21T00:00:00.000Z',
            },
            {
                test_id: 'legacy-real', user_id: 'user-1', questions: [{ word: 'real' }],
                created_at: '2026-07-20T01:00:00.000Z', expires_at: '2026-07-21T00:00:00.000Z',
            },
        ],
    });
    const adapter = createSupabaseDataAdapter(client);
    const now = { now: () => '2026-07-20T03:00:00.000Z' };

    assert.equal((await adapter.getActiveQuizSession('qiuqiu', 'real', now)).test_id, 'legacy-real');
    assert.equal((await adapter.getActiveQuizSession('qiuqiu', 'test', now)).test_id, 'test-newer');
});

test('active quiz session pushes mode filtering and row limit into Supabase', async () => {
    const newerTestSessions = Array.from({ length: 1001 }, (_, index) => ({
        test_id: 'test-' + index,
        user_id: 'user-1',
        questions: [{ word: 'test' }],
        created_at: new Date(Date.parse('2026-07-20T01:00:00.000Z') + index * 1000).toISOString(),
        expires_at: '2026-07-21T00:00:00.000Z',
    }));
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        quiz_sessions: [
            { test_id: 'legacy-real', user_id: 'user-1', questions: [{ word: 'real' }], created_at: '2026-07-20T00:00:00.000Z', expires_at: '2026-07-21T00:00:00.000Z' },
            ...newerTestSessions,
        ],
    }, { maxSelectRows: 1000 });
    const adapter = createSupabaseDataAdapter(client);
    const now = { now: () => '2026-07-20T03:00:00.000Z' };

    const realSession = await adapter.getActiveQuizSession('qiuqiu', 'real', now);
    const testSession = await adapter.getActiveQuizSession('qiuqiu', 'test', now);

    assert.equal(realSession?.test_id, 'legacy-real');
    assert.equal(testSession?.test_id, 'test-1000');

    const sessionQueries = client.readOperations.filter(operation => operation.table === 'quiz_sessions');
    assert.equal(sessionQueries.length, 2);
    assert.deepEqual(sessionQueries[0].filters.at(-1),
        { type: 'not', column: 'test_id', operator: 'like', value: 'test-%' });
    assert.equal(sessionQueries[0].limitCount, 1);
    assert.deepEqual(sessionQueries[1].filters.at(-1),
        { type: 'like', column: 'test_id', value: 'test-%' });
    assert.equal(sessionQueries[1].limitCount, 1);
});

test('quiz session persistence rejects legacy real sessions that cannot be formally resumed', async () => {
    const client = seededClient();
    const adapter = createSupabaseDataAdapter(client);
    const incompleteQuestions = [{ type: 1, record_id: 'meaning-1', cacheRecordId: 'cache-1', source: 'question_cache' }];

    await assert.rejects(
        adapter.saveQuizSession('qiuqiu', 'legacy-real', incompleteQuestions),
        /FORMAL_QUIZ_INCOMPLETE/
    );
    client.db.quiz_sessions.push({
        test_id: 'legacy-real', user_id: 'user-1', questions: incompleteQuestions,
        created_at: '2026-07-20T00:00:00.000Z', expires_at: '2026-07-21T00:00:00.000Z',
    });
    await assert.rejects(
        adapter.updateQuizSessionProgress('qiuqiu', 'legacy-real', { currentQuestion: 1, answers: [0] }),
        /FORMAL_QUIZ_INCOMPLETE/
    );
});
test('formal challenge adapter creates the authoritative Supabase challenge through the canonical RPC', async () => {
    const baseClient = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
    });
    const calls = [];
    const client = {
        ...baseClient,
        rpc: async (name, args) => {
            calls.push({ name, args });
            return { data: { challenge_id: 'challenge-1', question_count: 10 }, error: null };
        },
    };
    const adapter = createSupabaseDataAdapter(client);
    const questions = Array.from({ length: 10 }, (_, index) => ({
        meaningId: `meaning-${index + 1}`,
        cacheRecordId: `cache-${index + 1}`,
        context: `Sentence ${index + 1} with _____.`,
        questionFingerprint: `fingerprint-${index + 1}`,
        type: 1,
        word: 'bank',
        source: 'question_cache',
        options: ['A. bank', 'B. river', 'C. road', 'D. desk'],
        answer: 'A',
        contextCN: '\u8fd9\u662f\u4e00\u4e2a\u5b8c\u6574\u7684\u4e2d\u6587\u53e5\u5b50\u3002',
        optionMeanings: ['\u91ca\u4e49', '\u6cb3\u6d41', '\u9053\u8def', '\u684c\u5b50'],
    }));

    for (const q of questions) {q.level=MIDDLE;q.correctMeaning=q.optionMeanings[0];const p=attestRow(q);q.aiAuditStatus=p.ai_audit_status;q.sourceVersion=p.source_version;q.teachingAnalysis=p.teaching_analysis;}
    const result = await adapter.createFormalQuizChallenge({
        username: 'qiuqiu',
        testId: 'real-challenge-1',
        level: MIDDLE,
        questions,
        now: '2026-08-07T00:00:00.000Z',
    });

    assert.deepEqual(result, { challenge_id: 'challenge-1', question_count: 10 });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, 'create_formal_quiz_challenge');
    assert.equal(calls[0].args.p_user_id, 'user-1');
    assert.equal(calls[0].args.p_test_id, 'real-challenge-1');
    assert.equal(calls[0].args.p_level, MIDDLE);
    assert.equal(calls[0].args.p_now, '2026-08-07T00:00:00.000Z');
    assert.deepEqual(calls[0].args.p_questions, questions.map(question => ({
        ...question,
        meaning_id: question.meaningId,
        cache_question_id: question.cacheRecordId,
        stem: question.context,
        question_fingerprint: question.questionFingerprint,
        ai_audit_status: question.aiAuditStatus,
    })));
});

test('strict formal challenge accepts approved AI-audited cache questions', async () => {
    const previous = process.env.WORDBOT_REQUIRE_AI_AUDIT;
    process.env.WORDBOT_REQUIRE_AI_AUDIT = '1';
    try {
        const baseClient = createFakeSupabase({
            users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        });
        const calls = [];
        const adapter = createSupabaseDataAdapter({
            ...baseClient,
            rpc: async (name, args) => {
                calls.push({ name, args });
                return { data: { challenge_id: 'challenge-approved', question_count: 10 }, error: null };
            },
        });
        const questions = Array.from({ length: 10 }, (_, index) => ({
            meaningId: `meaning-approved-${index + 1}`,
            cacheRecordId: `cache-approved-${index + 1}`,
            context: `Approved sentence ${index + 1} with _____.`,
            questionFingerprint: `fingerprint-approved-${index + 1}`,
            type: 1,
            word: 'bank',
            source: 'question_cache',
            options: ['A. bank', 'B. river', 'C. road', 'D. desk'],
            answer: 'A',
            contextCN: '这是一个完整的中文句子。',
            optionMeanings: ['释义', '河流', '道路', '桌子'],
            aiAuditStatus: 'approved',
            sourceVersion: 'supabase-contextual-variant-v3|unique-answer-v3',
        }));

        for (const q of questions) {q.level=MIDDLE;q.correctMeaning=q.optionMeanings[0];const p=attestRow(q);q.aiAuditStatus=p.ai_audit_status;q.sourceVersion=p.source_version;q.teachingAnalysis=p.teaching_analysis;}
    const result = await adapter.createFormalQuizChallenge({
            username: 'qiuqiu', testId: 'real-approved-audit', level: MIDDLE, questions,
        });

        assert.equal(result.challenge_id, 'challenge-approved');
        assert.equal(calls.length, 1);
        assert.equal(calls[0].args.p_questions.every(question => question.ai_audit_status === 'approved'), true);
    } finally {
        if (previous === undefined) delete process.env.WORDBOT_REQUIRE_AI_AUDIT;
        else process.env.WORDBOT_REQUIRE_AI_AUDIT = previous;
    }
});

test('strict formal challenge rejects cache questions without approved AI audit', async () => {
    const previous = process.env.WORDBOT_REQUIRE_AI_AUDIT;
    process.env.WORDBOT_REQUIRE_AI_AUDIT = '1';
    try {
        const baseClient = createFakeSupabase({
            users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        });
        const calls = [];
        const adapter = createSupabaseDataAdapter({
            ...baseClient,
            rpc: async (name, args) => {
                calls.push({ name, args });
                return { data: null, error: null };
            },
        });
        const questions = Array.from({ length: 10 }, (_, index) => ({
            meaningId: `meaning-skipped-${index + 1}`,
            cacheRecordId: `cache-skipped-${index + 1}`,
            context: `Skipped sentence ${index + 1} with _____.`,
            questionFingerprint: `fingerprint-skipped-${index + 1}`,
            type: 1,
            word: 'bank',
            source: 'question_cache',
            options: ['A. bank', 'B. river', 'C. road', 'D. desk'],
            answer: 'A',
            contextCN: '这是一个完整的中文句子。',
            optionMeanings: ['释义', '河流', '道路', '桌子'],
            aiAuditStatus: 'skipped',
        }));

        await assert.rejects(
            adapter.createFormalQuizChallenge({
                username: 'qiuqiu', testId: 'real-skipped-audit', level: MIDDLE, questions,
            }),
            /ai_audit_not_approved/
        );
        assert.equal(calls.length, 0);
    } finally {
        if (previous === undefined) delete process.env.WORDBOT_REQUIRE_AI_AUDIT;
        else process.env.WORDBOT_REQUIRE_AI_AUDIT = previous;
    }
});

test('formal challenge adapter refuses to persist a cache question without four renderable options', async () => {
    const baseClient = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
    });
    const calls = [];
    const adapter = createSupabaseDataAdapter({
        ...baseClient,
        rpc: async (name, args) => {
            calls.push({ name, args });
            return { data: { challenge_id: 'challenge-1', question_count: 10 }, error: null };
        },
    });
    const questions = Array.from({ length: 10 }, (_, index) => ({
        meaningId: `meaning-${index + 1}`,
        cacheRecordId: `cache-${index + 1}`,
        context: `Sentence ${index + 1} with _____.`,
        type: 1,
        word: `word-${index + 1}`,
        source: 'question_cache',
        options: ['A. answer', 'B. option', 'C. choice', 'D. other'],
        answer: 'A',
        contextCN: '\u8fd9\u662f\u4e00\u4e2a\u5b8c\u6574\u7684\u4e2d\u6587\u53e5\u5b50\u3002',
        optionMeanings: ['\u91ca\u4e49', '\u9009\u9879', '\u9009\u62e9', '\u5176\u4ed6'],
    }));
    delete questions[4].options;

    await assert.rejects(
        adapter.createFormalQuizChallenge({
            username: 'qiuqiu', testId: 'real-challenge-invalid-options', level: MIDDLE, questions,
        }),
        /FORMAL_QUIZ_RENDERABLE_REQUIRED/
    );
    assert.equal(calls.length, 0);
});

test('formal challenge second gate rejects duplicate option meanings', async () => {
    const baseClient = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
    });
    const calls = [];
    const adapter = createSupabaseDataAdapter({
        ...baseClient,
        rpc: async (name, args) => {
            calls.push({ name, args });
            return { data: { challenge_id: 'challenge-1', question_count: 10 }, error: null };
        },
    });
    const questions = Array.from({ length: 10 }, (_, index) => ({
        meaningId: `meaning-${index + 1}`,
        cacheRecordId: `cache-${index + 1}`,
        context: `Sentence ${index + 1} with _____.`,
        contextCN: '\u8fd9\u662f\u4e00\u4e2a\u5b8c\u6574\u7684\u4e2d\u6587\u53e5\u5b50\u3002',
        questionFingerprint: `fingerprint-${index + 1}`,
        type: 1,
        word: 'bank',
        source: 'question_cache',
        options: ['A. bank', 'B. river', 'C. road', 'D. desk'],
        optionMeanings: ['\u91ca\u4e49', '\u91ca\u4e49', '\u9053\u8def', '\u684c\u5b50'],
        answer: 'A',
    }));
    await assert.rejects(
        adapter.createFormalQuizChallenge({ username: 'qiuqiu', testId: 'real-duplicate-options', level: MIDDLE, questions }),
        /FORMAL_QUIZ_QUALITY_REQUIRED/
    );
    assert.equal(calls.length, 0);
});

test('formal challenge second gate rejects English meanings and incomplete sentence translation', async () => {
    const baseClient = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
    });
    const calls = [];
    const adapter = createSupabaseDataAdapter({
        ...baseClient,
        rpc: async (name, args) => {
            calls.push({ name, args });
            return { data: { challenge_id: 'challenge-1', question_count: 10 }, error: null };
        },
    });
    const questions = Array.from({ length: 10 }, (_, index) => ({
        meaningId: `meaning-${index + 1}`,
        cacheRecordId: `cache-${index + 1}`,
        context: `The student selected the correct _____ in question ${index + 1}.`,
        contextCN: '释义',
        questionFingerprint: `fingerprint-${index + 1}`,
        type: 1,
        word: 'bank',
        source: 'question_cache',
        options: ['A. bank', 'B. river', 'C. road', 'D. desk'],
        optionMeanings: ['bank', 'river', 'road', 'desk'],
        correctMeaning: 'bank',
        answer: 'A',
    }));

    await assert.rejects(
        adapter.createFormalQuizChallenge({ username: 'qiuqiu', testId: 'real-non-chinese-analysis', level: MIDDLE, questions }),
        /FORMAL_QUIZ_QUALITY_REQUIRED/
    );
    assert.equal(calls.length, 0);
});

test('formal challenge adapter reads authoritative questions and updates challenge progress', async () => {
    const baseClient = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        quiz_challenges: [{
            id: 'challenge-1', test_id: 'real-challenge-1', user_id: 'user-1',
            mode: 'real', level: MIDDLE, status: 'active',
            session_state: { currentQuestion: 2, answers: [{ option: 0 }] },
        }],
        quiz_challenge_questions: [{
            id: 'challenge-question-1', challenge_id: 'challenge-1', ordinal: 1,
            meaning_id: 'meaning-1', cache_question_id: 'cache-1',
            stem: 'Sentence with _____.', question_snapshot: {
                meaning_id: 'meaning-1', cache_question_id: 'cache-1', stem: 'Sentence with _____.',
                question_snapshot: {
                    word: 'bank', context: 'Sentence with _____.', answer: 'A',
                    source: 'question_cache', cacheRecordId: 'cache-1', meaningId: 'meaning-1', type: 1,
                    optionMeanings: [],
                },
            },
        }],
        question_cache: [{
            id: 'cache-1', question_type: '1', question_text: 'Sentence with _____.',
            options: ['A. bank', 'B. river', 'C. road', 'D. desk'], answer: 'A',
            option_meanings: ['银行', '河流', '道路', '书桌'],
            context_zh: '这是一个完整的中文句子。', correct_meaning: '银行',
        }],
    });
    const adapter = createSupabaseDataAdapter(baseClient);

    const challenge = await adapter.getFormalQuizChallenge('qiuqiu', 'real-challenge-1');
    assert.equal(challenge.test_id, 'real-challenge-1');
    assert.equal(challenge.challenge_id, 'challenge-1');
    assert.deepEqual(challenge.questions, [{
        id: 'challenge-question-1', ordinal: 1, meaningId: 'meaning-1',
        cacheRecordId: 'cache-1', stem: 'Sentence with _____.',
        ...baseClient.db.quiz_challenge_questions[0].question_snapshot.question_snapshot,
        contextCN: '这是一个完整的中文句子。',
        optionMeanings: ['银行', '河流', '道路', '书桌'],
        correctMeaning: '银行',
        options: ['A. bank', 'B. river', 'C. road', 'D. desk'],
    }]);

    const progress = await adapter.updateFormalQuizChallengeProgress('qiuqiu', 'real-challenge-1', {
        baseRevision: 0, currentQuestion: 3, answers: [{ option: 0 }, { option: 1 }],
    });
    assert.equal(progress.session_state.currentQuestion, 3);
    assert.deepEqual(baseClient.db.quiz_challenges[0].session_state, progress.session_state);
});

test('formal challenge adapter can read the active challenge through the default adapter method', async () => {
    const baseClient = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        quiz_challenges: [{
            id: 'challenge-1', test_id: 'real-challenge-1', user_id: 'user-1',
            mode: 'real', level: MIDDLE, status: 'active',
            created_at: '2026-08-08T00:00:00.000Z', expires_at: '2026-08-09T00:00:00.000Z',
            session_state: { currentQuestion: 0, answers: [] },
        }],
        quiz_challenge_questions: [{
            id: 'challenge-question-1', challenge_id: 'challenge-1', ordinal: 1,
            meaning_id: 'meaning-1', cache_question_id: 'cache-1',
            stem: 'Sentence with _____.', question_snapshot: {
                word: 'bank', context: 'Sentence with _____.', answer: 'A',
                source: 'question_cache', cacheRecordId: 'cache-1', meaningId: 'meaning-1', type: 1,
            },
        }],
        question_cache: [{
            id: 'cache-1', question_type: '1', question_text: 'Sentence with _____.',
            options: ['A. bank', 'B. river', 'C. road', 'D. desk'], answer: 'A',
        }],
    });
    const adapter = createSupabaseDataAdapter(baseClient);

    const challenge = await adapter.getActiveFormalQuizChallenge('qiuqiu', {
        now: () => '2026-08-08T01:00:00.000Z',
    });

    assert.equal(challenge.test_id, 'real-challenge-1');
    assert.equal(challenge.challenge_id, 'challenge-1');
});

test('formal challenge adapter invalidates a bad displayed question through the canonical RPC', async () => {
    const baseClient = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
    });
    const calls = [];
    const client = {
        ...baseClient,
        rpc: async (name, args) => {
            calls.push({ name, args });
            return { data: { invalidated: true, replacement_required: true }, error: null };
        },
    };
    const adapter = createSupabaseDataAdapter(client);

    const result = await adapter.invalidateFormalQuizQuestion({
        username: 'qiuqiu',
        testId: 'real-challenge-1',
        challengeQuestionId: 'challenge-question-1',
        reason: 'NO_VALID_ANSWER',
    });

    assert.deepEqual(result, { invalidated: true, replacement_required: true });
    assert.deepEqual(calls, [{
        name: 'invalidate_formal_quiz_question',
        args: {
            p_user_id: 'user-1',
            p_test_id: 'real-challenge-1',
            p_challenge_question_id: 'challenge-question-1',
            p_reason: 'NO_VALID_ANSWER',
        },
    }]);
});

test('formal challenge adapter replaces an invalidated question through the canonical RPC', async () => {
    const baseClient = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
    });
    const calls = [];
    const client = {
        ...baseClient,
        rpc: async (name, args) => {
            calls.push({ name, args });
            return { data: { replaced: true, cache_question_id: 'cache-question-2' }, error: null };
        },
    };
    const adapter = createSupabaseDataAdapter(client);

    const snapshot = { word: 'bank', answer: 'A', options: ['A', 'B', 'C', 'D'] };
    const result = await adapter.replaceFormalQuizQuestion({
        username: 'qiuqiu',
        testId: 'real-challenge-1',
        challengeQuestionId: 'challenge-question-1',
        cacheQuestionId: 'cache-question-2',
        stem: 'The children sat on the _____.',
        questionFingerprint: 'fingerprint-2',
        questionSnapshot: snapshot,
    });

    assert.deepEqual(result, { replaced: true, cache_question_id: 'cache-question-2' });
    assert.deepEqual(calls[0], {
        name: 'replace_formal_quiz_question',
        args: {
            p_user_id: 'user-1',
            p_test_id: 'real-challenge-1',
            p_challenge_question_id: 'challenge-question-1',
            p_cache_question_id: 'cache-question-2',
            p_stem: 'The children sat on the _____.',
            p_question_fingerprint: 'fingerprint-2',
            p_question_snapshot: snapshot,
        },
    });
});
test('durable candidate generation retains a single approved row for the next attempt', async () => {
    let auditCalls = 0;
    const rejections = [];
    const contexts = [
        'He felt lucky when he found his missing book.',
        'They were lucky to catch the final bus home.',
        'I was lucky to receive help before the deadline.',
    ];
    const rows = await buildCacheQuestionRowsForWord({
        user: { id: 'user-1' },
        word: {
            id: 'word-partial-approval', user_id: 'user-1', word: 'lucky',
            meaning_zh: '幸运的', context_en: 'She felt lucky before the game.',
        },
        level: MIDDLE,
        generateContext: async () => contexts.shift() || '',
        generateDistractors: contextualDistractorsForTest,
        translateWords: async words => Object.fromEntries(words.map(word => [word, {
            alpha: '甲项', bravo: '乙项', charlie: '丙项',
            delta: '丁项', echo: '戊项', foxtrot: '己项',
        }[word]])),
        translateContext: async () => DEFAULT_TEST_CONTEXT_TRANSLATION,
        semanticAudit: async question => {
            auditCalls += 1;
            const approved = auditCalls === 1;
            return approved ? approveAudit(question) : {approved:false,status:'rejected',validLetters:[]};
        },
        requireSemanticAudit: true,
        allowPartialCandidates: true,
        reportRejection: code => rejections.push(code),
    });

    assert.equal(rows.length, 1);
    assert.equal(rows[0].ai_audit_status, 'approved');
    assert.equal(auditCalls, 4);
    assert.deepEqual(rejections, ['semantic_audit_rejected', 'semantic_audit_rejected', 'semantic_audit_rejected']);
});

test('readiness selects the audit source version from the database', async () => {
    const client=seededClient();
    client.db.quiz_display_events=[];
    await createSupabaseDataAdapter(client).getQuestionCacheStatus('qiuqiu');
    const reads=client.readOperations.filter(row=>row.table==='question_cache');
    assert.ok(reads.length);
    assert.ok(reads.every(row=>row.selectColumns==='*' || row.selectColumns.includes('source_version')));
});
for (const [label,kinds,answers,expected] of [
 ['wrong resets selected sense', ['context_evidence','context_evidence','context_evidence'],['correct','wrong','correct'],0],
 ['preparation is not mastery evidence',['initial_context','context_evidence'],['correct','correct'],0],
 ['distinct evidence masters',['context_evidence','context_evidence'],['correct','correct'],1],
]) test(`stats use evidence when legacy saved status is absent: ${label}`,async()=>{
 const client=createFakeSupabase({users:[{id:'user-1',username:'synthetic',username_key:'synthetic'}],words:[{id:'word-1',user_id:'user-1',word:'apple',mastery_status:'pending'}],assessments:answers.map((answer,i)=>({id:`a-${i}`,user_id:'user-1',word_id:'word-1',source_word_record_id:'word-1',test_id:`real-${i}`,assessment_kind:kinds[i],assessed_at:new Date(Date.UTC(2026,8,i+1)).toISOString(),question_text:`Context ${i} ____.`,is_correct:answer,submitted_answer:'A|sure'}))});
 delete client.db.words[0].mastery_status;
 assert.equal((await createSupabaseDataAdapter(client).getStats('synthetic')).masteredWords,expected);
});
test('game state rejects stale devices and missing revisions without overwriting the cloud balance', async () => {
    const client = createFakeSupabase({users:[{id:'user-sync',username:'sync',username_key:'sync'}],game_states:[{user_id:'user-sync',game_time_minutes:10,reward_claim_ids:[],garden_state:{},updated_at:'2026-09-01T00:00:00.000Z'}]});
    const adapter = createSupabaseDataAdapter(client);
    const deviceA = await adapter.getGameState('sync');
    const deviceB = await adapter.getGameState('sync');
    const saved = await adapter.saveGameState('sync',{...deviceA,minutes:9,baseRevision:deviceA.revision});
    assert.ok(saved.revision && saved.revision !== deviceA.revision);
    await assert.rejects(adapter.saveGameState('sync',{...deviceB,minutes:10,baseRevision:deviceB.revision}),{code:'GAME_STATE_CONFLICT'});
    await assert.rejects(adapter.saveGameState('sync',{minutes:100}),{code:'SYNC_VERSION_REQUIRED'});
    assert.equal((await adapter.getGameState('sync')).minutes,9);
});

test('formal rewards and penalties are credited once on the server even when a submission is replayed',async()=>{
    const client=createFakeSupabase({users:[{id:'user-sync',username:'sync',username_key:'sync'}]});
    const adapter=createSupabaseDataAdapter(client);
    const reward={eligible:true,minutes:10};
    const first=await adapter.creditGameReward('sync','real-perfect',reward);
    assert.equal(first.minutes,10);
    assert.equal((await adapter.creditGameReward('sync','real-perfect',reward)).minutes,10);
    assert.equal((await adapter.creditGameReward('sync','real-penalty',{eligible:true,minutes:-5})).minutes,5);
    assert.equal((await adapter.creditGameReward('sync','real-penalty',{eligible:true,minutes:-5})).minutes,5);
});

test('formal progress cannot be overwritten by another device holding an older revision',async()=>{
    const client=createFakeSupabase({users:[{id:'user-sync',username:'sync',username_key:'sync'}],quiz_challenges:[{id:'challenge',test_id:'real-sync',user_id:'user-sync',status:'active',session_state:{currentQuestion:0,answers:[]}}]});
    const adapter=createSupabaseDataAdapter(client);
    const first=await adapter.updateFormalQuizChallengeProgress('sync','real-sync',{currentQuestion:2,answers:[0,1,2],baseRevision:0});
    assert.equal(first.progress.revision,1);
    await assert.rejects(adapter.updateFormalQuizChallengeProgress('sync','real-sync',{currentQuestion:0,answers:[0],baseRevision:0}),{code:'QUIZ_PROGRESS_CONFLICT'});
    await assert.rejects(adapter.updateFormalQuizChallengeProgress('sync','real-sync',{currentQuestion:0,answers:[0]}),{code:'SYNC_VERSION_REQUIRED'});
    assert.equal(client.db.quiz_challenges[0].session_state.currentQuestion,2);
});

test('formal progress preserves server mastery feedback and ignores a client supplied replacement', async () => {
    const snapshot = { version: 1, baseline: [{ meaningId: 'meaning', mastered: true }] };
    const client = createFakeSupabase({ users: [{ id: 'user-sync', username: 'sync', username_key: 'sync' }],
        quiz_challenges: [{ id: 'challenge', test_id: 'real-sync', user_id: 'user-sync', status: 'active',
            session_state: { revision: 0, currentQuestion: 0, answers: [], submissionMastery: snapshot } }] });
    const result = await createSupabaseDataAdapter(client).updateFormalQuizChallengeProgress('sync', 'real-sync',
        { baseRevision: 0, currentQuestion: 2, answers: [0], submissionMastery: { baseline: [] } });
    assert.deepEqual(client.db.quiz_challenges[0].session_state.submissionMastery, snapshot);
    assert.deepEqual(result.progress, { revision: 1, currentQuestion: 2, answers: [0] });
});

test('server mastery snapshot retries a CAS conflict and freezes baseline and result once persisted', async () => {
    let injected = false;
    const client = createFakeSupabase({ users: [{ id: 'user-sync', username: 'sync', username_key: 'sync' }],
        quiz_challenges: [{ id: 'challenge', test_id: 'real-sync', user_id: 'user-sync', status: 'active',
            session_state: { revision: 0, currentQuestion: 0, answers: [] } }] }, {
        beforeOperation: ({ table, operation, db }) => {
            if (table === 'quiz_challenges' && operation === 'update' && !injected) {
                injected = true;
                db.quiz_challenges[0].session_state = { revision: 1, currentQuestion: 2, answers: [0] };
            }
        },
    });
    const adapter = createSupabaseDataAdapter(client);
    const baseline = [{ meaningId: 'meaning', recordId: 'record', word: 'bank', meaningZh: '银行', mastered: false }];
    const snapshot = await adapter.ensureQuizSubmissionMastery('sync', 'real-sync', baseline);
    assert.deepEqual(snapshot.baseline, baseline);
    assert.equal(client.db.quiz_challenges[0].session_state.revision, 1);
    assert.equal(client.db.quiz_challenges[0].session_state.currentQuestion, 2);
    assert.deepEqual((await adapter.ensureQuizSubmissionMastery('sync', 'real-sync', [])).baseline, baseline);
    const feedback = { newlyMasteredMeanings: baseline.map(({ mastered, ...meaning }) => meaning), masteredWords: ['bank'] };
    await adapter.saveQuizSubmissionMasteryResult('sync', 'real-sync', feedback);
    assert.deepEqual(await adapter.saveQuizSubmissionMasteryResult('sync', 'real-sync', { newlyMasteredMeanings: [], masteredWords: [] }), feedback);
    assert.deepEqual((await adapter.getQuizSubmissionMastery('sync', 'real-sync')).result, feedback);
    assert.equal(await adapter.getQuizSubmissionMastery('sync', 'real-missing'), null);
});

test('Chinese gloss overlap does not invoke a separate distractor regeneration gate',async()=>{
 assert.equal(require('../supabase-data').resolveDistinctOptionDistractors,undefined);
 const meanings=await buildOptionMeanings({optionWords:['apple','desk','table','pear'],correctWord:'apple',correctMeaning:'苹果',translateWords:async()=>({desk:'桌子',table:'桌子',pear:'梨'})});
 assert.deepEqual(meanings,['苹果','桌子','桌子','梨']);
});

test('option meanings already translated by the gate are not paid for a second time', async () => {
    const requested = [];
    const translateWords = async words => {
        requested.push([...words]);
        return Object.fromEntries(words.map(word =>
            [word, { desk: '\u684c\u5b50', chair: '\u6905\u5b50', pear: '\u68a8\u5b50' }[word] || '']));
    };

    const meanings = await buildOptionMeanings({
        optionWords: ['apple', 'desk', 'chair', 'pear'],
        correctWord: 'apple',
        correctMeaning: '\u82f9\u679c',
        translateWords,
        knownMeanings: { desk: '\u684c\u5b50', chair: '\u6905\u5b50' },
    });

    assert.deepEqual(meanings, ['\u82f9\u679c', '\u684c\u5b50', '\u6905\u5b50', '\u68a8\u5b50']);
    // Only the still-unknown word costs a provider call.
    assert.deepEqual(requested, [['pear']]);
});

test('challenge demand adapter uses canonical user and exposes only safe generation states',async()=>{
 const client=createFakeSupabase({users:[{id:'user-1',username:'child',username_key:'child'}]});
 const calls=[];client.rpc=async(name,args)=>{calls.push({name,args});return {data:[
  {word_id:'one',status:'retry_wait',next_attempt_at:'2026-10-10T13:00:00Z',lease_token:'private',last_error_detail:'provider-private'},
  {word_id:'two',status:'validating',generation_checkpoint:{secret:'internal'}}
 ],error:null};};
 const result=await createSupabaseDataAdapter(client).ensureQuizQuestionSupply('CHILD',['one','two','three']);
 assert.deepEqual(calls,[{name:'request_challenge_question_supply',args:{p_user_id:'user-1',p_word_ids:['one','two','three']}}]);
 assert.deepEqual(result,{words:[{meaningId:'one',state:'retry_wait',retryAt:'2026-10-10T13:00:00Z'},{meaningId:'two',state:'generating',retryAt:null},{meaningId:'three',state:'unavailable',retryAt:null}]});
});

test('deleted meanings leave the current library, quiz and stats but retain historical word lookup', async () => {
    const client = seededClient();
    Object.assign(client.db.question_cache[0], {quality_status:'ready',question_fingerprint:'history-only'});
    client.db.assessments.push({id:'past',user_id:'user-1',word_id:'word-1',test_id:'real-past',word_snapshot:'Apple',assessed_at:'2026-10-01T00:00:00Z',question_type:'1',question_text:'I ate an _____.',options:['A. apple'],correct_answer:'A',submitted_answer:'A|sure',is_correct:'correct'});
    const before = await createSupabaseDataAdapter(client).getQuizHistory('qiuqiu');
    client.db.words[0].deleted_at = '2026-10-12T00:00:00Z';
    const adapter = createSupabaseDataAdapter(client);
    assert.equal((await adapter.getWordsForUser('qiuqiu')).length, 0);
    assert.equal((await adapter.getQuizWordsForUser('qiuqiu')).length, 0);
    assert.equal((await adapter.listUserWords('qiuqiu')).total, 0);
    assert.equal((await adapter.getStats('qiuqiu')).totalMeanings, 0);
    assert.equal((await adapter.getStats('qiuqiu')).totalTests, 1);
    assert.equal((await adapter.getQuestionCache('qiuqiu')).length, 0);
    assert.deepEqual(await adapter.getQuizHistory('qiuqiu'), before);
    assert.equal(client.db.words.filter(row => row.id === 'word-1').length, 1);
});

test('in-flight mastery persistence cannot modify an archived meaning or recreate its job', async () => {
    const client = createFakeSupabase({
        users:[{id:'user-1',username:'qiuqiu',username_key:'qiuqiu'}],
        words:[{id:'word-1',user_id:'user-1',word:'apple',mastery_status:'pending'}],
    }, {beforeOperation:({table,operation,db})=>{
        if(table==='words'&&operation==='update')db.words[0].deleted_at='2026-10-12T00:00:00Z';
    }});
    const updated=await createSupabaseDataAdapter(client).updateWordMastery('qiuqiu','apple','recognized');
    assert.equal(updated.length,0);
    assert.equal(client.db.words[0].mastery_status,'pending');
    assert.equal(client.db.question_generation_jobs.length,0);
});

test('deletion racing a mastery fence lets the old assessment finish without restoring the word',async()=>{
    const client=seededClient();const originalRpc=client.rpc.bind(client);
    client.rpc=async(name,args)=>{
        if(name==='fence_word_question_generation') {client.db.words[0].deleted_at='2026-10-12T00:00:00Z';return {data:null,error:null};}
        return originalRpc(name,args);
    };
    const result=await createSupabaseDataAdapter(client).updateWordMastery('qiuqiu','Apple','mastered');
    assert.deepEqual(result,[]);
    assert.equal(client.db.question_generation_jobs.length,0);
});


test('long Chinese meaning cannot enter the word library or its generation queue', async () => {
    const client = seededClient();
    const beforeWords = structuredClone(client.db.words);
    const beforeJobs = structuredClone(client.db.question_generation_jobs);
    await assert.rejects(createRawSupabaseDataAdapter(client).addWord({
        username: 'qiuqiu', word: 'citizen', meaning: 'a resident or national',
        cnMeaning: '城市或城镇的居民，尤指拥有法律承认的权利或义务的居民',
    }), error => error.code === 'CHINESE_MEANING_TOO_LONG');
    assert.deepEqual(client.db.words, beforeWords);
    assert.deepEqual(client.db.question_generation_jobs, beforeJobs);
});

test('a long parent edit fails before the question-generation fence or any word write', async () => {
    const client = seededClient();
    const before = structuredClone(client.db);
    const adapter = createRawSupabaseDataAdapter(client);
    await assert.rejects(adapter.updateWord('qiuqiu', 'apple', {
        cnMeaning: '这是一种通常在树上生长而且可以作为食物食用的水果',
    }), error => error.code === 'CHINESE_MEANING_TOO_LONG');
    assert.deepEqual(client.db, before);
});

test('word creation preserves a qualified concise label without changing meaning identity', async () => {
    const client = seededClient();
    const adapter = createRawSupabaseDataAdapter(client);
    const label = '首领；（纹章）上部；主要部分、顶部';
    const result = await adapter.addWord({ username: 'qiuqiu', word: 'chief', meaning: 'a leader or upper part', cnMeaning: label });
    assert.equal(result.meaning_zh, label);
    assert.equal(result.meaning_en, 'a leader or upper part');
});

test('getWordsForUser chunks parts_of_speech queries when a learner has more than 100 words', async () => {
    const words = Array.from({ length: 205 }, (_, i) => ({
        id: `word-${i + 1}`,
        user_id: 'user-1',
        word: `word${i + 1}`,
        meaning_zh: `释义${i + 1}`,
        mastery_status: 'pending',
    }));
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'yusi', username_key: 'yusi' }],
        words,
        word_parts_of_speech: [
            { word_id: 'word-1', position: 0, parts_of_speech: { code: 'n', display_name: '名词' } },
            { word_id: 'word-205', position: 0, parts_of_speech: { code: 'v', display_name: '动词' } },
        ],
    });
    const inSizes = [];
    const originalFrom = client.from.bind(client);
    client.from = (table) => {
        const builder = originalFrom(table);
        if (table !== 'word_parts_of_speech') return builder;
        const originalIn = builder.in.bind(builder);
        builder.in = (column, values) => {
            if (column === 'word_id') inSizes.push(values.length);
            return originalIn(column, values);
        };
        return builder;
    };
    const loaded = await createSupabaseDataAdapter(client).getWordsForUser('yusi');
    assert.equal(loaded.length, 205);
    assert.deepEqual(inSizes, [100, 100, 5]);
    assert.equal(loaded.find(w => w.id === 'word-1').POS, '名词');
    assert.equal(loaded.find(w => w.id === 'word-205').POS, '动词');
});

test('submitReviewRound updates rows in a single pass and is idempotent on retry', async () => {
    const client = createFakeSupabase({
        users: [{ id: 'user-1', username: 'qiuqiu', username_key: 'qiuqiu' }],
        words: [
            { id: 'w1', user_id: 'user-1', word: 'assembly', meaning_zh: '集会；装配' },
            { id: 'w2', user_id: 'user-1', word: 'explode', meaning_zh: '爆炸' },
        ],
        assessments: [
            { id: 'r1', user_id: 'user-1', word_id: 'w1', source_word_record_id: 'w1', test_id: 'real-review-r1', source_test_id: 'real-1', word_snapshot: 'assembly', question_type: '4', correct_answer: '集会；装配', submitted_answer: null, is_correct: null, assessed_at: '2026-12-13T00:00:01Z', review_status: 'active', review_round: '1', assessment_kind: 'review' },
            { id: 'r2', user_id: 'user-1', word_id: 'w2', source_word_record_id: 'w2', test_id: 'real-review-r1', source_test_id: 'real-1', word_snapshot: 'explode', question_type: '4', correct_answer: '爆炸', submitted_answer: null, is_correct: null, assessed_at: '2026-12-13T00:00:02Z', review_status: 'active', review_round: '1', assessment_kind: 'review' },
        ],
    });
    let updateCalls = 0;
    const originalFrom = client.from.bind(client);
    client.from = (table) => {
        const builder = originalFrom(table);
        if (table !== 'assessments') return builder;
        const originalUpdate = builder.update.bind(builder);
        builder.update = (values) => {
            updateCalls++;
            return originalUpdate(values);
        };
        return builder;
    };
    const adapter = createSupabaseDataAdapter(client);
    const first = await adapter.submitReviewRound({
        userId: 'qiuqiu',
        reviewId: 'real-review-r1',
        answers: [{ text: '装配；集会' }, { text: '爆炸' }],
    });
    assert.equal(first.correct, 2);
    assert.equal(first.total, 2);
    assert.equal(updateCalls, 2);

    const retry = await adapter.submitReviewRound({
        userId: 'qiuqiu',
        reviewId: 'real-review-r1',
        answers: [{ text: 'wrong' }, { text: 'wrong' }],
    });
    assert.equal(retry.correct, 2);
    assert.equal(updateCalls, 2);
});
