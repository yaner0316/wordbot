const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const BACKEND_DIR = path.join(__dirname, '..');
const SERVER_PATH = path.join(BACKEND_DIR, 'server.js');
const DATA_SOURCE_PATH = path.join(BACKEND_DIR, 'data-source.js');
const SUPABASE_CLIENT_PATH = path.join(BACKEND_DIR, 'supabase-client.js');
const QUESTION_GENERATION_BOOTSTRAP_PATH = path.join(BACKEND_DIR, 'question-generation-bootstrap.js');
const FEISHU_PATH = path.join(BACKEND_DIR, 'feishu.js');

function selectedTestWord(word, user = 'student') {
    const sense = { definition: 'a selected meaning of ' + word, cnMeaning: '选定义项', partOfSpeech: 'noun' };
    return { word, selectionToken: require('../dictionary-selection').issueSenseSelection(word, sense, user) };
}

test('all word entry endpoints reject unselected or handwritten senses before storage', async () => {
    const writes=[];
    const app=loadServerWithFeishu(createFakeFeishu({
        addWord:async (...args)=>{writes.push(args);return {success:true};},
        addWords:async (...args)=>{writes.push(args);return {success:true,count:1};},
    }));
    await withServer(app,async base=>{
        for(const route of ['/api/words','/api/admin/addWords','/api/admin/addWord']) {
            const response=await fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({targetUser:'student',word:'course',meaning:'原因',words:[{word:'course',meaning:'原因',cnMeaning:'原因'}],selectedSenseFlow:true})});
            assert.equal(response.status,422,route);
            assert.equal((await response.json()).code,'SELECTED_SENSE_REQUIRED');
        }
    });
    assert.equal(writes.length,0);
});

test('a mixed batch and handwritten edit fail before any adapter mutation', async () => {
    const writes=[];
    const app=loadServerWithFeishu(createFakeFeishu({addWords:async(...args)=>{writes.push(args);return {success:true};},updateWord:async(...args)=>{writes.push(args);return {success:true};}}));
    await withServer(app,async base=>{
        const response=await fetch(base+'/api/words',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({targetUser:'student',words:[selectedTestWord('bank'),{word:'course',cnMeaning:'原因'}]})});
        assert.equal(response.status,422);
        const edited=await fetch(base+'/api/word',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({userId:'student',word:'course',recordId:'existing',cnMeaning:'原因'})});
        assert.equal(edited.status,422);
        assert.equal(writes.length,0);
    });
});

test('the supported batch size accepts signed choices larger than the default JSON limit', async () => {
    const app=loadServerWithFeishu(createFakeFeishu());
    const {issueSenseSelection}=require('../dictionary-selection');
    const words=Array.from({length:400},(_,i)=>({word:'bank',selectionToken:issueSenseSelection('bank',{
        definition:'A selected definition with contextual details. '.repeat(5)+i,cnMeaning:'选定义项',partOfSpeech:'noun'},'student')}));
    const body=JSON.stringify({targetUser:'student',words});
    assert.ok(Buffer.byteLength(body)>100*1024);
    await withServer(app,async base=>{
        const response=await fetch(base+'/api/words',{method:'POST',headers:{'Content-Type':'application/json'},body});
        assert.equal(response.status,200);
        assert.equal((await response.json()).count,400);
    });
});

test('parent batch delete validates IDs and passes the owned scope to the adapter', async () => {
    const calls = [];
    const app = loadServerWithFeishu(createFakeFeishu({
        deleteWords: async (...args) => { calls.push(args); return { success: true, deleted: 2 }; },
    }));
    await withServer(app, async base => {
        const send = body => fetch(`${base}/api/admin/words/delete`, { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) });
        assert.equal((await send({userId:'student',recordIds:[]})).status,400);
        assert.equal((await send({userId:'student',recordIds:['valid',{}]})).status,400);
        assert.equal((await send({userId:'student',recordIds:Array.from({length:101},(_,i)=>`id-${i}`)})).status,400);
        assert.equal(calls.length,0);
        const result = await send({userId:'student',recordIds:['meaning-one','meaning-two']});
        assert.equal(result.status,200);
        assert.deepEqual(calls,[['student',['meaning-one','meaning-two']]]);
    });
});

test('batch delete requires a parent session and rejects another child scope', async () => {
    const calls=[];
    await withEnv({NODE_ENV:'test',WORDBOT_SESSION_SECRET:'archive-contract-session'}, async()=>{
        const app=loadServerWithFeishu(createFakeFeishu({
            loginUser:async input=>({success:true,user:input.username}),
            verifyParentLogin:async input=>({success:true,user:input.user}),
            deleteWords:async (...args)=>{calls.push(args);return {success:true,deleted:1};},
        }));
        process.env.NODE_ENV='production';
        const {sessionStore}=require('../auth-middleware');
        await withServer(app,async base=>{
            const send=(cookie,userId='student')=>fetch(`${base}/api/admin/words/delete`,{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify({userId,recordIds:['owned']})});
            assert.equal((await send('')).status,401);
            const child=sessionStore.cookie(sessionStore.issue('student','user'));
            assert.equal((await send(child)).status,403);
            const parent=sessionStore.cookie(sessionStore.issue('student','parent'));
            assert.equal((await send(parent,'other-child')).status,403);
            assert.equal((await send(parent)).status,200);
        });
    });
    assert.deepEqual(calls,[['student',['owned']]]);
});

async function withServer(app, run) {
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const { port } = server.address();
    try {
        await run(`http://127.0.0.1:${port}`);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
}

function clearBackendModules() {
    for (const key of Object.keys(require.cache)) {
        if (key.startsWith(BACKEND_DIR)) {
            delete require.cache[key];
        }
    }
}

async function withEnv(patch, run) {
    const keys = Object.keys(patch);
    const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    try {
        for (const [key, value] of Object.entries(patch)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        return await run();
    } finally {
        for (const key of keys) {
            if (previous[key] === undefined) delete process.env[key];
            else process.env[key] = previous[key];
        }
        clearBackendModules();
    }
}

function loadServerWithFeishu(fakeFeishu) {
    clearBackendModules();
    Object.assign(process.env, {
        NODE_ENV: 'test',
        WORDBOT_AUTH_TEST_BYPASS: '1',
        DATA_SOURCE: 'supabase',
        WORDBOT_CACHE_SOURCE: 'db',
        SUPABASE_URL: 'https://wordbot.invalid',
        SUPABASE_SERVICE_ROLE_KEY: 'test-key',
    });
    require.cache[DATA_SOURCE_PATH] = {
        id: DATA_SOURCE_PATH,
        filename: DATA_SOURCE_PATH,
        loaded: true,
        exports: {
            ...fakeFeishu,
            DATA_SOURCE: 'supabase',
            name: 'supabase',
            WORD_TABLE: { dataSourceTable: 'words', tableId: 'word-table' },
            TEST_TABLE: { dataSourceTable: 'assessments', tableId: 'test-table' },
            OPTION_IDS: { IS_CORRECT: 'optHGT7gYf', IS_WRONG: 'optbe4bsQk' },
        },
    };
    const query = {
        select() { return this; },
        limit() { return Promise.resolve({ data: [], error: null }); },
    };
    require.cache[SUPABASE_CLIENT_PATH] = {
        id: SUPABASE_CLIENT_PATH,
        filename: SUPABASE_CLIENT_PATH,
        loaded: true,
        exports: {
            from() { return query; },
            rpc() { return Promise.resolve({ data: null, error: null }); },
        },
    };
    require.cache[QUESTION_GENERATION_BOOTSTRAP_PATH] = {
        id: QUESTION_GENERATION_BOOTSTRAP_PATH,
        filename: QUESTION_GENERATION_BOOTSTRAP_PATH,
        loaded: true,
        exports: {
            createDefaultQuestionGenerationRuntime() {
                return {
                    worker: {
                        start() { return true; },
                        stop() { return Promise.resolve(); },
                        isRunning() { return true; },
                        getObservability() { return { startedAt: new Date().toISOString() }; },
                    },
                };
            },
        },
    };
    return require(SERVER_PATH).app;
}

const protectedRoutes = [
    'POST /api/quiz',
    'POST /api/submit',
    'POST /api/admin/addWords',
    'PUT /api/word',
    'GET /api/history/:user',
    'GET /api/stats/:user',
    'POST /api/reviews',
    'GET /api/reviews/active',
    'POST /api/reviews/:reviewId/submit',
    'POST /api/reviews/:reviewId/defer',
    'GET /api/reviews/summary',
];

function createFakeFeishu(overrides = {}) {
    return {
        registerUser: async () => ({ success: true }),
        loginUser: async () => ({ success: true }),
        generateQuiz: async (user, level, mode) => ({
            testId: 'real-contract-quiz',
            mode,
            level,
            questions: [{ word: 'apple', options: ['A. apple'] }],
        }),
        submitAnswers: async (user, testId, answers) => ({
            alreadySubmitted: false,
            results: [],
            correct: 0,
            total: answers.length,
            accuracy: '0.0%',
        }),
        createReviewRound: async input => ({ reviewId: 'real-review-r1', input, questions: [] }),
        getActiveReviewRound: async () => ({ active: false }),
        submitReviewRound: async input => ({ success: true, input }),
        deferReviewRound: async input => ({ success: true, input }),
        getReviewSummary: async () => ({ active: false, pending: 0 }),
        getStats: async user => ({
            user,
            totalWords: 2,
            masteredWords: 1,
            pendingWords: 1,
            totalTests: 1,
            totalQuestions: 10,
            correctCount: 8,
            accuracyRate: '80.0%',
            lastTestTime: 123,
        }),
        addWord: async () => ({ success: true }),
        getAllUsers: async () => ['student'],
        getAllStats: async () => [],
        getUserLearningSettings: async () => ({ learningLevel: '中学' }),
        updateUserLearningSettings: async () => ({ success: true }),
        getQuestionCacheStatus: async () => ({ ready: 0 }),
        rebuildQuestionCacheForUser: async () => ({ success: true }),
        validateWords: async words => ({ valid: words }),
        addWords: async (targetUser, words) => ({ success: true, targetUser, count: words.length }),
        updateMultiDefinition: async () => ({ success: true }),
        getWord: async (userId, word) => ({ exists: true, userId, word }),
        updateWord: async (userId, word, fields) => ({ success: true, userId, word, fields }),
        deleteWord: async () => ({ success: true }),
        deleteUserTestData: async () => ({ success: true }),
        getWordByRecordId: async recordId => ({ exists: true, recordId }),
        getReviewWords: async () => [],
        markWordForReview: async () => ({ success: true }),
        clearWordReview: async () => ({ success: true }),
        searchRecords: async () => [],
        getRecords: async () => [],
        ...overrides,
    };
}

test('protected route manifest stays explicit during data-layer migration', () => {
    assert.deepEqual(protectedRoutes, [
        'POST /api/quiz',
        'POST /api/submit',
        'POST /api/admin/addWords',
        'PUT /api/word',
        'GET /api/history/:user',
        'GET /api/stats/:user',
        'POST /api/reviews',
        'GET /api/reviews/active',
        'POST /api/reviews/:reviewId/submit',
        'POST /api/reviews/:reviewId/defer',
        'GET /api/reviews/summary',
    ]);
});

test('server initializes dotenv before loading data-source or question-generation worker dependencies', () => {
    const serverSource = require('node:fs').readFileSync(SERVER_PATH, 'utf8');
    const envBootstrap = serverSource.indexOf("require('./startup-env')");
    const dataSource = serverSource.indexOf("require('./data-source');");
    const workerBootstrap = serverSource.indexOf("require('./question-generation-bootstrap')");

    assert.ok(envBootstrap >= 0, 'server must load the startup environment bootstrap');
    assert.ok(dataSource > envBootstrap, 'dotenv must load before data-source is required');
    assert.ok(workerBootstrap > envBootstrap, 'dotenv must load before worker dependencies are required');
});

test('quiz endpoint preserves request delegation and response shape', async () => {
    const calls = [];
    const app = loadServerWithFeishu(createFakeFeishu({
        generateQuiz: async (...args) => {
            calls.push(args);
            return {
                testId: 'real-contract-quiz',
                mode: args[2],
                level: args[1],
                questions: [{ word: 'apple', answer: 'A' }],
            };
        },
    }));

    await withServer(app, async baseUrl => {
        const response = await fetch(`${baseUrl}/api/quiz`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ user: 'student', level: '中学', mode: 'real' }),
        });
        const body = await response.json();

        assert.equal(response.status, 200);
        assert.deepEqual(calls, [['student', '中学', 'real']]);
        assert.equal(body.testId, 'real-contract-quiz');
        assert.equal(body.mode, 'real');
        assert.equal(body.level, '中学');
        assert.ok(Array.isArray(body.questions));
    });
});

test('submit endpoint starts wrong-question cache prebuild in the background', async () => {
    const calls = [];
    const app = loadServerWithFeishu(createFakeFeishu({
        submitAnswers: async () => ({
            results: [{ correct: false, recordId: 'word-1' }],
            correct: 0,
            total: 1,
            accuracy: '0.0%',
        }),
        prebuildWrongQuestionCache: async input => {
            calls.push(input);
        },
    }));

    await withServer(app, async baseUrl => {
        const response = await fetch(baseUrl + '/api/submit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                user: 'student',
                testId: 'real-contract-quiz',
                answers: [{ option: 1 }],
            }),
        });

        assert.equal(response.status, 200);
        assert.equal((await response.json()).correct, 0);
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(calls, [{
            userId: 'student',
            testId: 'real-contract-quiz',
            result: {
                results: [{ correct: false, recordId: 'word-1' }],
                correct: 0,
                total: 1,
                accuracy: '0.0%',
            },
        }]);
    });
});

test('production server rejects missing session on createApp private routes before data adapters run', async () => {
    const calls = [];
    await withEnv({
        NODE_ENV: 'test',
        WORDBOT_SESSION_SECRET: 'contract-session-secret',
    }, async () => {
        const app = loadServerWithFeishu(createFakeFeishu({
            submitAnswers: async () => {
                calls.push('submitAnswers');
                return {};
            },
            getActiveFormalQuizChallenge: async () => {
                calls.push('getActiveFormalQuizChallenge');
                return null;
            },
            updateQuizSessionProgress: async () => {
                calls.push('updateQuizSessionProgress');
                return {};
            },
            createReviewRound: async () => {
                calls.push('createReviewRound');
                return {};
            },
            getActiveReviewRound: async () => {
                calls.push('getActiveReviewRound');
                return {};
            },
            submitReviewRound: async () => {
                calls.push('submitReviewRound');
                return {};
            },
            deferReviewRound: async () => {
                calls.push('deferReviewRound');
                return {};
            },
            getReviewSummary: async () => {
                calls.push('getReviewSummary');
                return {};
            },
        }));
        process.env.NODE_ENV = 'production';

        await withServer(app, async baseUrl => {
            const responses = await Promise.all([
                fetch(`${baseUrl}/api/quiz/session?user=student`),
                fetch(`${baseUrl}/api/quiz/session/progress`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ user: 'student', testId: 'real-1', answers: [] }),
                }),
                fetch(`${baseUrl}/api/submit`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ user: 'student', testId: 'real-1', answers: [] }),
                }),
                fetch(`${baseUrl}/api/reviews`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ user: 'student', sourceTestId: 'real-1' }),
                }),
                fetch(`${baseUrl}/api/reviews/active?user=student&sourceTestId=real-1`),
                fetch(`${baseUrl}/api/reviews/real-review-r1/submit`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ user: 'student', answers: [] }),
                }),
                fetch(`${baseUrl}/api/reviews/real-review-r1/defer`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ user: 'student' }),
                }),
                fetch(`${baseUrl}/api/reviews/summary?user=student&sourceTestId=real-1`),
            ]);

            assert.deepEqual(responses.map(response => response.status), Array(8).fill(401));
        });
    });

    assert.deepEqual(calls, []);
});

test('production server rejects anonymous game state access before business adapters run', async () => {
    await withEnv({
        NODE_ENV: 'test',
        WORDBOT_SESSION_SECRET: 'contract-session-secret',
    }, async () => {
        const app = loadServerWithFeishu(createFakeFeishu());
        process.env.NODE_ENV = 'production';
        await withServer(app, async baseUrl => {
            const read = await fetch(`${baseUrl}/api/game/state/student`);
            const write = await fetch(`${baseUrl}/api/game/state/student`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ state: {} }),
            });
            assert.equal(read.status, 401);
            assert.equal(write.status, 401);
        });
    });
});

test('authenticated user can read and save their own game state', async () => {
    const calls = [];
    await withEnv({
        NODE_ENV: 'test',
        WORDBOT_SESSION_SECRET: 'contract-session-secret',
    }, async () => {
        const app = loadServerWithFeishu(createFakeFeishu({
            loginUser: async input => ({ success: true, user: input.username }),
            getGameState: async user => {
                calls.push(['get', user]);
                return { minutes: 3 };
            },
            saveGameState: async (user, state) => {
                calls.push(['save', user, state]);
                return state;
            },
        }));
        process.env.NODE_ENV = 'production';

        await withServer(app, async baseUrl => {
            const login = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username: 'student', password: 'secret' }),
            });
            const cookie = login.headers.get('set-cookie');
            const read = await fetch(`${baseUrl}/api/game/state/student`, { headers: { Cookie: cookie } });
            const write = await fetch(`${baseUrl}/api/game/state/student`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Cookie: cookie },
                body: JSON.stringify({ minutes: 4 }),
            });
            assert.equal(read.status, 200);
            assert.equal(write.status, 200);
            const crossUser = await fetch(`${baseUrl}/api/game/state/qiuqiu`, { headers: { Cookie: cookie } });
            assert.equal(crossUser.status, 403);
            const crossUserWrite = await fetch(`${baseUrl}/api/game/state/qiuqiu`, {
                method: 'PUT',
                headers: { Cookie: cookie, 'Content-Type': 'application/json' },
                body: JSON.stringify({ minutes: 999, user: 'student' }),
            });
            assert.equal(crossUserWrite.status, 403);
        });
    });
    assert.deepEqual(calls, [['get', 'student'], ['save', 'student', { minutes: 4 }]]);
});

test('production server keeps health and auth login public without a session', async () => {
    const calls = [];
    await withEnv({
        NODE_ENV: 'test',
        WORDBOT_SESSION_SECRET: 'contract-session-secret',
    }, async () => {
        const app = loadServerWithFeishu(createFakeFeishu({
            loginUser: async input => {
                calls.push(['loginUser', input]);
                return { success: true, user: input.username };
            },
            verifyParentLogin: async input => {
                calls.push(['verifyParentLogin', input]);
                return { success: true, user: input.user };
            },
        }));
        process.env.NODE_ENV = 'production';

        await withServer(app, async baseUrl => {
            const health = await fetch(`${baseUrl}/api/health`);
            assert.equal(health.status, 200);

            const login = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username: 'student', password: 'secret' }),
            });
            assert.equal(login.status, 200);

            const parentLogin = await fetch(`${baseUrl}/api/auth/parent/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ user: 'student', parentUsername: 'parent', password: 'secret' }),
            });
            assert.equal(parentLogin.status, 200);
        });
    });

    assert.deepEqual(calls, [
        ['loginUser', { username: 'student', password: 'secret' }],
        ['verifyParentLogin', { user: 'student', parentUsername: 'parent', password: 'secret' }],
    ]);
});

test('production cleanup accepts the authenticated parent and rejects cross-user cleanup', async () => {
    const calls = [];
    await withEnv({
        NODE_ENV: 'test',
        WORDBOT_SESSION_SECRET: 'contract-session-secret',
        WORDBOT_ADMIN_TOKEN: 'contract-admin-token',
    }, async () => {
        const app = loadServerWithFeishu(createFakeFeishu({
            verifyParentLogin: async input => ({ success: true, user: input.user }),
            deleteUserTestData: async (user, days) => {
                calls.push([user, days]);
                return { success: true, deleted: 0 };
            },
        }));
        process.env.NODE_ENV = 'production';

        await withServer(app, async baseUrl => {
            const login = await fetch(`${baseUrl}/api/auth/parent/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ user: 'student', parentUsername: 'parent', password: 'secret' }),
            });
            const cookie = login.headers.get('set-cookie');
            assert.ok(cookie);

            const ownCleanup = await fetch(`${baseUrl}/api/admin/cleanup`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Cookie: cookie },
                body: JSON.stringify({ user: 'student', days: 3 }),
            });
            assert.equal(ownCleanup.status, 200);

            const crossUserCleanup = await fetch(`${baseUrl}/api/admin/cleanup`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Cookie: cookie },
                body: JSON.stringify({ user: 'other-student', days: 3 }),
            });
            assert.equal(crossUserCleanup.status, 403);
        });
    });

    assert.deepEqual(calls, [['student', 3]]);
});
test('student word entry accepts own session and rejects other users without parent privileges', async () => {
    const calls = [];
    const app = loadServerWithFeishu(createFakeFeishu({ addWords: async (...args) => { calls.push(args); return { success: true, count: 1 }; } }));
    delete process.env.WORDBOT_AUTH_TEST_BYPASS;
    const { sessionStore } = require('../auth-middleware');
    const cookie = sessionStore.cookie(sessionStore.issue('qiuqiu', 'user'));
    await withServer(app, async baseUrl => {
        for (const [targetUser, expected] of [['qiuqiu', 200], ['other', 403]]) {
            const response = await fetch(`${baseUrl}/api/words`, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ targetUser, words: [selectedTestWord('bank','qiuqiu')], selectedSenseFlow: true }) });
            assert.equal(response.status, expected);
        }
        assert.equal((await fetch(`${baseUrl}/api/words`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][2].selectedSenseFlow, true);
});

test('parent addWords endpoint preserves payload contract', async () => {
    const calls = [];
    const app = loadServerWithFeishu(createFakeFeishu({
        addWords: async (...args) => {
            calls.push(args);
            return { success: true, count: args[1].length };
        },
    }));

    await withServer(app, async baseUrl => {
        const response = await fetch(`${baseUrl}/api/admin/addWords`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ targetUser: 'student', words: [selectedTestWord('apple'), selectedTestWord('banana')] }),
        });

        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { success: true, count: 2 });
        assert.deepEqual(calls, [['student', ['apple','banana'].map(word=>({word,meaning:'a selected meaning of '+word,cnMeaning:'选定义项',POS:'noun'})), { selectedSenseFlow: true, confirmNewMeanings: true }]]);
    });
});

test('parent addWords endpoint does not return HTTP 200 when the data source reports failure', async () => {
    const app = loadServerWithFeishu(createFakeFeishu({
        addWords: async () => ({
            success: false,
            code: 'ADD_WORDS_PARTIAL_FAILURE',
            count: 0,
            duplicateWords: [{ word: 'apple' }],
        }),
    }));

    await withServer(app, async baseUrl => {
        const response = await fetch(`${baseUrl}/api/admin/addWords`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ targetUser: 'student', words: [selectedTestWord('apple')] }),
        });

        assert.equal(response.status, 422);
        assert.equal((await response.json()).success, false);
    });
});

test('legacy singular entry verifies and forwards a selected sense through the common path', async () => {
    const calls=[];
    const app=loadServerWithFeishu(createFakeFeishu({ addWords:async (...args)=>{calls.push(args);return {success:true,count:1};} }));
    await withServer(app,async base=>{
        const response=await fetch(base+'/api/admin/addWord',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({targetUser:'student',...selectedTestWord('orange')})});
        assert.equal(response.status,200);
        assert.equal(calls.length,1);
        assert.deepEqual(calls[0],[ 'student', [{word:'orange',meaning:'a selected meaning of orange',cnMeaning:'选定义项',POS:'noun'}], {selectedSenseFlow:true,confirmNewMeanings:true} ]);
    });
});

test('word update endpoint preserves status and field update payload', async () => {
    const calls = [];
    const app = loadServerWithFeishu(createFakeFeishu({
        updateWord: async (...args) => {
            calls.push(args);
            return { success: true };
        },
    }));

    await withServer(app, async baseUrl => {
        const response = await fetch(`${baseUrl}/api/word`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                userId: 'student',
                word: 'apple',
                status: 'Mastered',
                context: 'I ate an apple.',
                distractors: ['orange', 'pear', 'peach'],
            }),
        });

        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { success: true });
        assert.deepEqual(calls, [[
            'student',
            'apple',
            {
                recordId: undefined,
                meaning: undefined,
                cnMeaning: undefined,
                pos: undefined,
                context: 'I ate an apple.',
                distractors: ['orange', 'pear', 'peach'],
                status: 'Mastered',
                qualityFlags: undefined,
                qualityNote: undefined,
            },
        ]]);
    });
});


test('word delete endpoint can delete a selected duplicate row by record id', async () => {
    const calls = [];
    const app = loadServerWithFeishu(createFakeFeishu({
        deleteWord: async (...args) => {
            calls.push(args);
            return { success: true };
        },
    }));

    await withServer(app, async baseUrl => {
        const response = await fetch(baseUrl + '/api/word?recordId=rec-promotion-2', {
            method: 'DELETE',
        });

        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { success: true });
        assert.deepEqual(calls, [['', '', { recordId: 'rec-promotion-2' }]]);
    });
});

test('stats endpoint preserves response passthrough', async () => {
    const app = loadServerWithFeishu(createFakeFeishu());

    await withServer(app, async baseUrl => {
        const response = await fetch(`${baseUrl}/api/stats/student`);
        const body = await response.json();

        assert.equal(response.status, 200);
        assert.equal(body.user, 'student');
        assert.equal(body.totalWords, 2);
        assert.equal(body.masteredWords, 1);
        assert.equal(body.pendingWords, 1);
    });
});

test('history endpoint preserves grouped history response shape', async () => {
    const app = loadServerWithFeishu(createFakeFeishu({
        getRecords: async table => {
            if (table.tableId === 'test-table') {
                return [{
                    record_id: 'test-row-1',
                    fields: {
                        user: 'student',
                        test_id: 'real-contract-quiz',
                        test_time: 123,
                        question_type: 2,
                        word: 'apple',
                        options: JSON.stringify(['A. apple', 'B. banana']),
                        your_answer: 'A|sure',
                        correct_answer: 'A',
                        is_correct: 'optHGT7gYf',
                    },
                }];
            }
            if (table.tableId === 'word-table') {
                return [{
                    record_id: 'word-1',
                    fields: {
                        user: 'student',
                        Word: 'apple',
                        Meaning: 'a fruit',
                        CN_Meaning: '苹果',
                        Context: 'I ate an apple.',
                    },
                }];
            }
            return [];
        },
    }));

    await withServer(app, async baseUrl => {
        const response = await fetch(`${baseUrl}/api/history/student?mode=real`);
        const body = await response.json();

        assert.equal(response.status, 200);
        assert.ok(Array.isArray(body.history));
        assert.equal(body.history.length, 1);
        assert.equal(body.history[0].testId, 'real-contract-quiz');
        assert.ok(Array.isArray(body.history[0].questions));
        assert.equal(body.history[0].questions[0].word, 'apple');
        assert.equal(body.history[0].questions[0].question, 'a fruit');
        assert.deepEqual(body.history[0].questions[0].options, ['A. apple', 'B. banana']);
        assert.equal(body.history[0].questions[0].yourAnswer, 'A');
        assert.equal(body.history[0].questions[0].correctAnswer, 'A');
        assert.equal(body.history[0].questions[0].isCorrect, true);
    });
});

test('admin history diagnostics reports only aggregate adapter counts', async () => {
    const previousAdminToken = process.env.WORDBOT_ADMIN_TOKEN;
    process.env.WORDBOT_ADMIN_TOKEN = 'history-diagnostic-test-token';
    const app = loadServerWithFeishu(createFakeFeishu({
        getAssessmentsForUser: async () => [
            { fields: { user: 'student', test_id: 'real-diagnostic-1', is_correct: 'correct' } },
            { fields: { user: 'student', test_id: 'test-diagnostic-1', is_correct: 'wrong' } },
        ],
        getRecords: async table => table.tableId === 'test-table' ? [
            { fields: { user: 'student', test_id: 'real-diagnostic-1', is_correct: 'correct' } },
            { fields: { user: 'student', test_id: 'test-diagnostic-1', is_correct: 'wrong' } },
        ] : [],
        getQuizHistory: async () => [{
            testId: 'real-diagnostic-1',
            questions: [{ assessmentId: 'private-assessment-id' }],
        }],
    }));

    try {
        await withServer(app, async baseUrl => {
            const response = await fetch(`${baseUrl}/api/admin/history/diagnostics?userId=student`, {
                headers: { 'x-wordbot-admin-token': 'history-diagnostic-test-token' },
            });
            const body = await response.json();

            assert.equal(response.status, 200);
            assert.deepEqual(body, {
                userId: 'student',
                assessmentRows: 2,
                submittedRows: 2,
                realRows: 1,
                testRows: 1,
                historyTests: 1,
                historyQuestions: 1,
            });
        });
    } finally {
        if (previousAdminToken === undefined) delete process.env.WORDBOT_ADMIN_TOKEN;
        else process.env.WORDBOT_ADMIN_TOKEN = previousAdminToken;
    }
});

test('history endpoint prefers the saved quiz context for fill-in records', async () => {
    const app = loadServerWithFeishu(createFakeFeishu({
        getRecords: async table => {
            if (table.tableId === 'test-table') {
                return [{
                    record_id: 'test-row-fill-in',
                    fields: {
                        user: 'student',
                        test_id: 'real-fill-in-quiz',
                        test_time: 456,
                        question_type: 1,
                        word: 'punish',
                        context: 'He was _____ for the mistake.',
                        options: JSON.stringify(['A. punished', 'B. rewarded']),
                        your_answer: 'A|sure',
                        correct_answer: 'A',
                        is_correct: 'optHGT7gYf',
                    },
                }];
            }
            if (table.tableId === 'word-table') {
                return [{
                    record_id: 'word-1',
                    fields: {
                        user: 'student',
                        Word: 'punish',
                        Meaning: 'to make someone suffer for doing wrong',
                        CN_Meaning: 'punish meaning in Chinese',
                        Context: 'The teacher may punish students for bad behavior.',
                    },
                }];
            }
            return [];
        },
    }));

    await withServer(app, async baseUrl => {
        const response = await fetch(`${baseUrl}/api/history/student?mode=real`);
        const body = await response.json();

        assert.equal(response.status, 200);
        assert.equal(body.history[0].questions[0].question, 'He was _____ for the mistake.');
    });
});
test('saving unchanged learning level starts rebuild when selected level cache is not ready', async () => {
    const middleLevel = String.fromCharCode(0x4e2d, 0x5b66);
    const calls = [];
    let resolveRebuild;
    const rebuildPromise = new Promise(resolve => { resolveRebuild = resolve; });
    const app = loadServerWithFeishu(createFakeFeishu({
        updateUserLearningSettings: async (userId, learningLevel) => ({
            success: true,
            settings: { userId, learningLevel, questionCacheStatus: 'not_started' },
        }),
        getQuestionCacheStatus: async () => ({
            configured: true,
            byLevel: { [middleLevel]: { ready: 4, total: 4 } },
        }),
        rebuildQuestionCacheForUser: async userId => {
            calls.push(userId);
            return rebuildPromise;
        },
    }));

    await withServer(app, async baseUrl => {
        try {
            const response = await fetch(baseUrl + '/api/admin/userSettings', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ userId: 'Yusi', learningLevel: middleLevel }),
            });
            const body = await response.json();

            assert.equal(response.status, 200);
            assert.equal(body.success, true);
            await new Promise(resolve => setTimeout(resolve, 0));
            assert.deepEqual(calls, ['Yusi']);
        } finally {
            resolveRebuild({ success: true });
        }
    });
});
test('admin userSettings override endpoint requires WORDBOT_ADMIN_TOKEN and passes bypassCooldown and clearCooldown', async () => {
    const previousAdminToken = process.env.WORDBOT_ADMIN_TOKEN;
    process.env.WORDBOT_ADMIN_TOKEN = 'operator-override-secret';
    const highLevel = String.fromCharCode(0x9ad8, 0x4e2d);
    const updateCalls = [];
    const rebuildCalls = [];
    const app = loadServerWithFeishu(createFakeFeishu({
        updateUserLearningSettings: async (userId, learningLevel, options) => {
            updateCalls.push({ userId, learningLevel, options });
            return {
                success: true,
                settings: {
                    userId,
                    learningLevel,
                    levelChangedAt: null,
                    canChangeLevel: true,
                    questionCacheStatus: 'building',
                },
            };
        },
        rebuildQuestionCacheForUser: async userId => {
            rebuildCalls.push(userId);
            return { accepted: true };
        },
    }));

    try {
        await withServer(app, async baseUrl => {
            const unauthRes = await fetch(baseUrl + '/api/admin/userSettings/override', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ userId: 'yusi', learningLevel: highLevel, clearCooldown: true }),
            });
            assert.equal(unauthRes.status, 401);
            assert.equal(updateCalls.length, 0);

            const authRes = await fetch(baseUrl + '/api/admin/userSettings/override', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-wordbot-admin-token': 'operator-override-secret',
                },
                body: JSON.stringify({ userId: 'yusi', learningLevel: highLevel, clearCooldown: true }),
            });
            const body = await authRes.json();
            assert.equal(authRes.status, 200);
            assert.equal(body.success, true);
            assert.equal(body.settings.canChangeLevel, true);
            assert.deepEqual(updateCalls, [{
                userId: 'yusi',
                learningLevel: highLevel,
                options: { bypassCooldown: true, clearCooldown: true },
            }]);
            assert.deepEqual(rebuildCalls, ['yusi']);
        });
    } finally {
        if (previousAdminToken === undefined) delete process.env.WORDBOT_ADMIN_TOKEN;
        else process.env.WORDBOT_ADMIN_TOKEN = previousAdminToken;
    }
});
test('question cache rebuild endpoint starts background job without waiting for completion', async () => {
    let calledWith = null;
    let resolveRebuild;
    const rebuildPromise = new Promise(resolve => { resolveRebuild = resolve; });
    const app = loadServerWithFeishu(createFakeFeishu({
        rebuildQuestionCacheForUser: async userId => {
            calledWith = userId;
            return rebuildPromise;
        },
    }));

    await withServer(app, async baseUrl => {
        try {
            const responsePromise = fetch(`${baseUrl}/api/admin/questionCache/rebuild`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ userId: 'Draggy' }),
            });
            const response = await Promise.race([
                responsePromise,
                new Promise((_, reject) => setTimeout(() => reject(new Error('timed out waiting for rebuild response')), 100)),
            ]);
            const body = await response.json();

            assert.equal(response.status, 202);
            assert.equal(body.started, true);
            assert.equal(body.userId, 'Draggy');
            assert.equal(calledWith, 'Draggy');
        } finally {
            resolveRebuild({ success: true });
        }
    });
});

test('question cache rebuild endpoint persists the request without invoking the legacy rebuilder', async () => {
    const calls = [];
    const app = loadServerWithFeishu(createFakeFeishu({
        requestQuestionCacheRebuildForUser: async userId => {
            calls.push(['request', userId]);
            return { accepted: true, userId, requested: 2 };
        },
        rebuildQuestionCacheForUser: async () => {
            calls.push(['legacy-rebuild']);
            throw new Error('legacy rebuild must not run from the request path');
        },
    }));

    await withServer(app, async baseUrl => {
        const response = await fetch(`${baseUrl}/api/admin/questionCache/rebuild`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId: 'Draggy' }),
        });
        const body = await response.json();

        assert.equal(response.status, 202);
        assert.deepEqual(body, { accepted: true, userId: 'Draggy', requested: 2, flushed: null });
        assert.deepEqual(calls, [['request', 'Draggy']]);
    });
});

test('question cache rebuild endpoint can flush selected cache type before rebuilding', async () => {
    const calls = [];
    let resolveRebuild;
    const rebuildPromise = new Promise(resolve => { resolveRebuild = resolve; });
    const app = loadServerWithFeishu(createFakeFeishu({
        deleteQuestionCacheRows: async (userId, type) => {
            calls.push(['flush', userId, type]);
            return { deleted: 7 };
        },
        rebuildQuestionCacheForUser: async userId => {
            calls.push(['rebuild', userId]);
            return rebuildPromise;
        },
    }));

    await withServer(app, async baseUrl => {
        try {
            const response = await fetch(`${baseUrl}/api/admin/questionCache/rebuild`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ userId: 'draggy', flush: true, type: 1 }),
            });
            const body = await response.json();

            assert.equal(response.status, 202);
            assert.deepEqual(body.flushed, { deleted: 7 });
            assert.equal(body.started, true);
            assert.deepEqual(calls, [
                ['flush', 'draggy', 1],
                ['rebuild', 'draggy'],
            ]);
        } finally {
            resolveRebuild({ success: true });
        }
    });
});


test('quiz endpoint returns cache hit diagnostics', async () => {
    const app = loadServerWithFeishu(createFakeFeishu({
        generateQuiz: async () => ({
            testId: 'real-cache-hit',
            mode: 'real',
            level: '中学',
            source: 'question_cache',
            diagnostics: {
                cacheConfigured: true,
                cacheAttempted: true,
                level: '中学',
                readyCount: 12,
                requiredCount: 10,
                fallbackUsed: false,
                cacheReadLatencyMs: 42,
                liveGenerationLatencyMs: null,
                testRecordWriteLatencyMs: 123,
                cacheUsageWriteLatencyMs: 45,
            },
            questions: [{ word: 'apple', answer: 'A' }],
        }),
    }));

    await withServer(app, async baseUrl => {
        const response = await fetch(`${baseUrl}/api/quiz`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ user: 'student', level: '中学', mode: 'real' }),
        });
        const body = await response.json();

        assert.equal(response.status, 200);
        assert.equal(body.source, 'question_cache');
        assert.equal(body.diagnostics.fallbackUsed, false);
        assert.equal(body.diagnostics.readyCount, 12);
    });
});

test('quiz endpoint returns live fallback diagnostics', async () => {
    const app = loadServerWithFeishu(createFakeFeishu({
        generateQuiz: async () => ({
            testId: 'real-live-generation',
            mode: 'real',
            level: '中学',
            source: 'live_generation',
            diagnostics: {
                cacheConfigured: true,
                cacheAttempted: true,
                level: '中学',
                readyCount: 7,
                requiredCount: 10,
                fallbackUsed: true,
                cacheReadLatencyMs: 30,
                liveGenerationLatencyMs: 15800,
            },
            questions: [{ word: 'apple', answer: 'A' }],
        }),
    }));

    await withServer(app, async baseUrl => {
        const response = await fetch(`${baseUrl}/api/quiz`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ user: 'student', level: '中学', mode: 'real' }),
        });
        const body = await response.json();

        assert.equal(response.status, 200);
        assert.equal(body.source, 'live_generation');
        assert.equal(body.diagnostics.fallbackUsed, true);
        assert.equal(body.diagnostics.readyCount, 7);
        assert.equal(body.diagnostics.liveGenerationLatencyMs, 15800);
    });
});

test('quiz endpoint preserves cache-not-ready diagnostics on 503', async () => {
    const app = loadServerWithFeishu(createFakeFeishu({
        generateQuiz: async () => ({
            error: 'Question cache is still preparing. Please rebuild the question cache and try again.',
            code: 'QUESTION_CACHE_NOT_READY',
            source: 'question_cache',
            diagnostics: {
                cacheConfigured: true,
                cacheAttempted: true,
                level: '小学',
                readyCount: 3,
                requiredCount: 10,
                fallbackUsed: false,
                cacheReadLatencyMs: 18,
                liveGenerationLatencyMs: null,
                testRecordWriteLatencyMs: 123,
                cacheUsageWriteLatencyMs: 45,
            },
        }),
    }));

    await withServer(app, async baseUrl => {
        const response = await fetch(`${baseUrl}/api/quiz`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ user: 'student', level: '小学', mode: 'real' }),
        });
        const body = await response.json();

        assert.equal(response.status, 503);
        assert.equal(body.code, 'QUESTION_CACHE_NOT_READY');
        assert.equal(body.source, 'question_cache');
        assert.equal(body.diagnostics.readyCount, 3);
        assert.equal(body.diagnostics.requiredCount, 10);
        assert.equal(body.diagnostics.fallbackUsed, false);
    });
});
test('validateWords endpoint forwards target user for duplicate-word checks', async () => {
    const calls = [];
    const app = loadServerWithFeishu(createFakeFeishu({
        validateWords: async (...args) => {
            calls.push(args);
            return { errors: [], multiMeanings: [], duplicateWords: [] };
        },
    }));

    await withServer(app, async baseUrl => {
        const response = await fetch(`${baseUrl}/api/admin/validateWords`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ targetUser: 'student', words: [{ word: 'promotion', cnMeaning: '促销活动' }] }),
        });

        assert.equal(response.status, 200);
        assert.deepEqual(calls, [['student', [{ word: 'promotion', cnMeaning: '促销活动' }]]]);
    });
});

test('parent addWords endpoint returns 409 when duplicate confirmation is required', async () => {
    const app = loadServerWithFeishu(createFakeFeishu({
        addWords: async () => ({
            success: false,
            code: 'DUPLICATE_WORD_CONFIRMATION_REQUIRED',
            error: 'Duplicate word confirmation required',
            duplicateWords: [{ word: 'promotion', existing: [{ recordId: 'rec-1', cnMeaning: '晋升' }] }],
        }),
    }));

    await withServer(app, async baseUrl => {
        const response = await fetch(`${baseUrl}/api/admin/addWords`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ targetUser: 'student', words: [selectedTestWord('promotion')] }),
        });
        const body = await response.json();

        assert.equal(response.status, 409);
        assert.equal(body.code, 'DUPLICATE_WORD_CONFIRMATION_REQUIRED');
        assert.equal(body.duplicateWords[0].word, 'promotion');
    });
});


test('parent word library endpoint returns paginated words', async () => {
    const calls = [];
    const app = loadServerWithFeishu(createFakeFeishu({
        listUserWords: async (...args) => {
            calls.push(args);
            return {
                words: [
                    { record_id: 'rec-1', word: 'swing', cnMeaning: '秋千', status: 'Pending' },
                    { record_id: 'rec-2', word: 'climb', cnMeaning: '攀爬', status: 'Mastered' },
                ],
                page: 2,
                pageSize: 20,
                total: 31,
                totalPages: 2,
            };
        },
    }));

    await withServer(app, async baseUrl => {
        const response = await fetch(`${baseUrl}/api/admin/words?userId=Draggy&page=2&pageSize=20&status=Pending`);
        const body = await response.json();

        assert.equal(response.status, 200);
        assert.deepEqual(calls, [['Draggy', { page: 2, pageSize: 20, status: 'Pending' }]]);
        assert.equal(body.total, 31);
        assert.equal(body.totalPages, 2);
        assert.equal(body.words.length, 2);
        assert.equal(body.words[1].status, 'Mastered');
    });
});

test('admin review mark forwards the explicit owner instead of relying on a child session', async () => {
    const calls = [];
    const app = loadServerWithFeishu(createFakeFeishu({
        markWordForReview: async (...args) => {
            calls.push(args);
            return { success: true };
        },
    }));

    await withServer(app, async baseUrl => {
        const response = await fetch(`${baseUrl}/api/admin/reviewWords/mark`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ recordId: 'rec-1', userId: 'yusi', flags: ['manual_review'], note: 'check' }),
        });

        assert.equal(response.status, 200);
        assert.deepEqual(calls, [['rec-1', ['manual_review'], 'check', 'yusi']]);
    });
});

test('admin review mutations reject requests without an explicit owner', async () => {
    const app = loadServerWithFeishu(createFakeFeishu());

    await withServer(app, async baseUrl => {
        for (const route of ['mark', 'clear']) {
            const response = await fetch(`${baseUrl}/api/admin/reviewWords/${route}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ recordId: 'rec-1' }),
            });
            assert.equal(response.status, 400);
        }
    });
});

test('review submit endpoint starts the next round prebuild in the background', async () => {
    const calls = [];
    const app = loadServerWithFeishu(createFakeFeishu({
        submitReviewRound: async () => ({
            reviewId: 'real-review-r1',
            sourceTestId: 'real-q1',
            remainingRecordIds: ['word-1'],
            reviewed: 1,
            correct: 0,
            total: 1,
        }),
        createReviewRound: async input => {
            calls.push(input);
            return { reviewId: 'real-review-r2', input, questions: [] };
        },
    }));

    await withServer(app, async baseUrl => {
        const response = await fetch(baseUrl + '/api/reviews/real-review-r1/submit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ user: 'student', answers: [{ text: 'wrong' }] }),
        });

        assert.equal(response.status, 200);
        assert.equal((await response.json()).reviewId, 'real-review-r1');
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(calls, [{
            userId: 'student',
            sourceTestId: 'real-q1',
            parentReviewId: 'real-review-r1',
        }]);
    });
});

test('new self-selection endpoint is child-readable and quiz selection survives a preparing response', async () => {
    const calls = [];
    const app = loadServerWithFeishu(createFakeFeishu({
        getChallengeCandidates: async user => ({candidates:[{meaningId:'owned',eligible:true}],availableCount:1}),
        generateQuiz: async (...args) => { calls.push(args); return {pending:true,code:'CHALLENGE_PREPARING',meaningIds:['owned'],requiredCount:1,questions:[]}; },
    }));
    await withServer(app, async baseUrl => {
        const candidates = await fetch(`${baseUrl}/api/quiz/candidates?user=student`);
        assert.equal(candidates.status,200);
        assert.equal((await candidates.json()).availableCount,1);
        const selection = {mode:'custom',meaningIds:['owned']};
        const response = await fetch(`${baseUrl}/api/quiz`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({user:'student',mode:'real',selection})});
        assert.equal(response.status,202);
        assert.deepEqual(calls[0][3],selection);
        assert.deepEqual((await response.json()).meaningIds,['owned']);
    });
});
