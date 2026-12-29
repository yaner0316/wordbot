const express = require('express');
const { issueSenseSelection } = require('./dictionary-selection');
const cors = require('cors');
const { createAuthRateLimiter } = require('./auth-rate-limit');
const { requireUserSession: defaultRequireUserSession } = require('./auth-middleware');
const {
    FORMAL_QUIZ_REQUIRED_COUNT,
    isResumableQuizSession,
} = require('./formal-quiz-session');
const DEFAULT_CORS_ALLOWED_ORIGINS = Object.freeze([
    'https://wordbot-web.onrender.com',
]);


function isCompleteCacheOnlyFormalSession(session, mode = 'real') {
    const questions = Array.isArray(session?.questions) ? session.questions : [];
    return isResumableQuizSession(session, mode)
        && questions.every(question => String(question?.source || '').trim().toLowerCase() === 'question_cache'
            && String(question?.cacheRecordId || '').trim());
}
function getCorsAllowedOrigins(environment = process.env) {
    const configuredOrigins = String(environment.WORDBOT_CORS_ALLOWED_ORIGINS || '')
        .split(',')
        .map(origin => origin.trim())
        .filter(Boolean);

    return new Set([
        ...DEFAULT_CORS_ALLOWED_ORIGINS,
        ...configuredOrigins,
    ]);
}

function isDevelopmentLocalOrigin(origin, environment = process.env) {
    if (environment.NODE_ENV !== 'development') return false;

    try {
        const url = new URL(origin);
        return url.protocol === 'http:'
            && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
    } catch {
        return false;
    }
}

function createCorsOptions(environment = process.env) {
    const allowedOrigins = getCorsAllowedOrigins(environment);

    return {
        credentials: true,
        origin(origin, callback) {
            const allowed = Boolean(origin)
                && (allowedOrigins.has(origin) || isDevelopmentLocalOrigin(origin, environment));
            callback(null, allowed ? origin : false);
        },
    };
}

const CLIENT_ERROR_PATTERNS = [
    /缺少参数/,
    /答案必须是数组/,
    /答案数量必须与题目数量一致/,
    /答案只能是 0 到 3/,
    /未找到测试记录/,
    /考试不属于当前用户/,
    /考试提交状态不完整/,
];

function isClientError(error) {
    return CLIENT_ERROR_PATTERNS.some(pattern => pattern.test(error.message));
}

function errorCodeForStatus(status) {
    return status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST';
}

function addErrorContract(req, res, next) {
    const sendJson = res.json.bind(res);
    res.json = body => {
        if (body && body.error && !body.code) {
            return sendJson({
                ...body,
                code: errorCodeForStatus(res.statusCode),
            });
        }
        return sendJson(body);
    };
    next();
}

function hasWrongAnswers(result) {
    return Array.isArray(result?.results) && result.results.some(item => item && item.correct === false);
}

function startReviewPrebuild({ createReviewRound, user, testId, result }) {
    if (typeof createReviewRound !== 'function') return;
    try {
        Promise.resolve(createReviewRound({
            userId: user,
            sourceTestId: testId,
            parentReviewId: '',
        })).catch(error => {
            console.warn('review prebuild failed:', error.message);
        });
    } catch (error) {
        console.warn('review prebuild failed:', error.message);
    }
}
function startNextReviewPrebuild({ createReviewRound, user, reviewId, result }) {
    if (typeof createReviewRound !== 'function') return;
    if (!Array.isArray(result?.remainingRecordIds) || result.remainingRecordIds.length === 0) return;
    if (!result?.sourceTestId) return;
    try {
        Promise.resolve(createReviewRound({
            userId: user,
            sourceTestId: result.sourceTestId,
            parentReviewId: reviewId,
        })).catch(error => {
            console.warn('review next-round prebuild failed:', error.message);
        });
    } catch (error) {
        console.warn('review next-round prebuild failed:', error.message);
    }
}
function startWrongQuestionCachePrebuild({ prebuildWrongQuestionCache, user, testId, result }) {
    if (typeof prebuildWrongQuestionCache !== 'function' || !Array.isArray(result?.results) || result.results.length === 0) return;
    try {
        Promise.resolve(prebuildWrongQuestionCache({
            userId: user,
            testId,
            result,
        })).catch(error => {
            console.warn('question variant prebuild failed:', error.message);
        });
    } catch (error) {
        console.warn('wrong-question cache prebuild failed:', error.message);
    }
}

function authRateLimitRequest(req, route, account) {
    return {
        route,
        account: String(account || '').trim(),
        ip: String(req.ip || req.socket?.remoteAddress || '').trim(),
    };
}

function rejectRateLimitedAuth(res, outcome) {
    const retryAfter = Math.max(1, Number(outcome?.retryAfterSeconds) || 1);
    res.set('Retry-After', String(retryAfter));
    return res.status(429).json({
        error: `登录尝试过于频繁，请在 ${Math.ceil(retryAfter / 60)} 分钟后重试。`,
        code: 'AUTH_RATE_LIMITED',
    });
}

async function runProtectedAuth({ req, res, limiter, route, account, recordCredentialFailure = false, action }) {
    const request = authRateLimitRequest(req, route, account);
    const outcome = limiter.consume(request);
    if (!outcome?.allowed) return rejectRateLimitedAuth(res, outcome);
    try {
        const result = await action();
        limiter.recordSuccess(request);
        return res.json(result);
    } catch (error) {
        if (recordCredentialFailure) limiter.recordFailure(request);
        return res.status(400).json({ error: error.message });
    }
}

function createApp({
    submitAnswers,
    registerUser,
    loginUser,
    verifyParentLogin,
    getParentCredentialStatus,
    setParentCredentials,
    resetChildPassword,
    getActiveFormalQuizChallenge,
    updateQuizSessionProgress,
    createReviewRound,
    prebuildWrongQuestionCache,
    getActiveReviewRound,
    submitReviewRound,
    deferReviewRound,
    getReviewSummary,
    lookupDictionarySenses,
    getRuntimeHealth,
    onUserLogin,
    onParentLogin,
    requireUserSession,
    corsEnvironment = process.env,
    authRateLimiter = createAuthRateLimiter(),
    trustedProxyHops = 1,
}) {
    if (typeof submitAnswers !== 'function') {
        throw new Error('createApp requires submitAnswers');
    }

    const app = express();
    app.set('trust proxy', trustedProxyHops);
    app.use(cors(createCorsOptions(corsEnvironment)));
    // A batch can contain up to 50 words with eight signed sense choices each.
    app.use(['/api/words', '/api/admin/addWords', '/api/admin/addWord'], express.json({ limit: '1mb' }));
    app.use(express.json());
    app.use(addErrorContract);

    if (typeof registerUser === 'function') {
        app.post('/api/auth/register', async (req, res) => {
            const { username, password } = req.body;
            await runProtectedAuth({
                req,
                res,
                limiter: authRateLimiter,
                route: 'register',
                account: username,
                action: async () => {
                    const result = await registerUser({ username, password });
                    if (typeof onUserLogin === 'function') await onUserLogin({ req, res, result });
                    return result;
                },
            });
        });
    }

    if (typeof loginUser === 'function') {
        app.post('/api/auth/login', async (req, res) => {
            const { identifier, username, password } = req.body;
            const account = identifier || username;
            await runProtectedAuth({
                req,
                res,
                limiter: authRateLimiter,
                route: 'child-login',
                account,
                recordCredentialFailure: true,
                action: async () => {
                    const result = await loginUser({ username: account, password });
                    if (typeof onUserLogin === 'function') await onUserLogin({ req, res, result });
                    return result;
                },
            });
        });
    }
    if (typeof verifyParentLogin === 'function') {
        app.post('/api/auth/parent/login', async (req, res) => {
            const { user, parentUsername, password } = req.body;
            await runProtectedAuth({
                req,
                res,
                limiter: authRateLimiter,
                route: 'parent-login',
                account: `${user || ''}:${parentUsername || ''}`,
                recordCredentialFailure: true,
                action: async () => {
                    const result = await verifyParentLogin({ user, parentUsername, password });
                    if (typeof onParentLogin === 'function') await onParentLogin({ req, res, result });
                    return result;
                },
            });
        });
    }

    if (typeof requireUserSession === 'function') {
        app.use(['/api/quiz/session', '/api/submit', '/api/reviews', '/api/word-senses'], requireUserSession);
    }

    const parentAccountSession = requireUserSession || defaultRequireUserSession;
    if (typeof getParentCredentialStatus === 'function') {
        app.get('/api/auth/parent/status', parentAccountSession, async (req, res) => {
            try {
                const result = await getParentCredentialStatus({ user: req.wordbotSession.user });
                return res.json({ hasParentCredentials: Boolean(result.hasParentCredentials) });
            } catch {
                return res.status(503).json({ error: 'Unable to check parent account', code: 'AUTH_STATUS_UNAVAILABLE' });
            }
        });
    }

    if (typeof onUserLogin === 'function') {
        app.post('/api/auth/parent/logout', parentAccountSession, async (req, res) => {
            try {
                const result = { ok: true, user: req.wordbotSession.user };
                await onUserLogin({ req, res, result });
                return res.json(result);
            } catch {
                return res.status(503).json({ error: 'Unable to leave parent mode', code: 'AUTH_SESSION_UNAVAILABLE' });
            }
        });
    }

    if (typeof setParentCredentials === 'function') {
        app.post('/api/auth/parent/setup', parentAccountSession, async (req, res) => {
            const { user, childPassword, parentUsername, parentPassword, currentParentUsername, currentParentPassword } = req.body;
            await runProtectedAuth({
                req,
                res,
                limiter: authRateLimiter,
                route: 'parent-setup',
                account: `${user || ''}:${parentUsername || ''}`,
                recordCredentialFailure: true,
                action: () => setParentCredentials({ user, childPassword, parentUsername, parentPassword, currentParentUsername, currentParentPassword }),
            });
        });
    }

    if (typeof resetChildPassword === 'function') {
        app.post('/api/auth/parent/reset-child-password', async (req, res) => {
            const { user, parentUsername, parentPassword, newPassword } = req.body;
            await runProtectedAuth({
                req,
                res,
                limiter: authRateLimiter,
                route: 'parent-reset',
                account: `${user || ''}:${parentUsername || ''}`,
                recordCredentialFailure: true,
                action: async () => {
                    const result = await resetChildPassword({ user, parentUsername, parentPassword, newPassword });
                    authRateLimiter.clearAccountFailures({ route: 'child-login', account: result.user });
                    return result;
                },
            });
        });
    }

    if (typeof getActiveFormalQuizChallenge === 'function') {
        app.get('/api/quiz/session', async (req, res) => {
            try {
                const { user } = req.query;
                if (!user) return res.status(400).json({ error: '缺少用户ID' });
                const mode = req.query.mode === 'practice' ? 'practice' : 'real';
                const session = await getActiveFormalQuizChallenge(user, {mode});
                if (!isCompleteCacheOnlyFormalSession(session, mode)) return res.json({ active: false });
                const questions = session.questions;
                const readyCount = questions.length;
                res.json({
                    active: true,
                    testId: session.test_id,
                    level: session.level,
                    source: 'question_cache',
                    mode,
                    partialFormalChallenge: readyCount < FORMAL_QUIZ_REQUIRED_COUNT,
                    readyCount,
                    requiredCount: readyCount,
                    diagnostics: {
                        fallbackUsed: false,
                        resumed: true,
                        requiredCount: readyCount,
                        readyCount,
                        finalQuestionCount: readyCount,
                    },
                    questions,
                    progress: session.progress,
                });
            } catch (error) {
                res.status(500).json({ error: error.message });
            }
        });
    }

    if (typeof updateQuizSessionProgress === 'function') {
        app.post('/api/quiz/session/progress', async (req, res) => {
            try {
                const { user, testId, currentQuestion, answers, baseRevision } = req.body;
                if (!user || !testId || !Array.isArray(answers)) {
                    return res.status(400).json({ error: '缺少参数' });
                }
                const session = await updateQuizSessionProgress(user, testId, { currentQuestion, answers, ...(baseRevision === undefined ? {} : { baseRevision }) });
                if (!session) return res.status(409).json({ saved: false, code: 'QUIZ_SESSION_INACTIVE', error: '这份试卷已结束，请刷新进度' });
                res.json({ saved: true, testId, ...(session.progress ? { progress: session.progress } : {}) });
            } catch (error) {
                res.status(error.statusCode || 500).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
            }
        });
    }

    app.get('/api/health', async (req, res) => {
        const health = typeof getRuntimeHealth === 'function'
            ? await getRuntimeHealth()
            : { ok: true, service: 'wordbot-backend' };
        res.status(health.ok ? 200 : 503).json(health);
    });

    if (typeof lookupDictionarySenses === 'function') {
        app.get('/api/word-senses', async (req, res) => {
            try {
                const word = String(req.query.word || '').trim();
                if (!word) return res.status(400).json({ error: '缺少单词' });
                const user = req.wordbotSession?.user;
                const offer = (headword, senses) => senses.map(sense => user
                    ? { ...sense, selectionToken: issueSenseSelection(headword, sense, user) } : sense);
                try {
                    const senses = await lookupDictionarySenses(word);
                    return res.json({ word, senses: offer(word, senses) });
                } catch (error) {
                    if (error.code !== 'DICTIONARY_SPELLING_SUGGESTION') throw error;
                    const suggestion = error.suggestion;
                    return res.json({ word, senses: [], suggestion: { word: suggestion.word,
                        senses: offer(suggestion.word, suggestion.senses) } });
                }
            } catch (error) {
                if (error.message === 'DICTIONARY_SENSES_NOT_FOUND') {
                    return res.status(404).json({ code: error.message, error: '未找到可靠的词义或拼写建议，请检查输入' });
                }
                const status = isClientError(error) || error.message === 'DICTIONARY_WORD_REQUIRED' ? 400 : 502;
                res.status(status).json({ error: error.message });
            }
        });
    }

    app.post('/api/submit', async (req, res) => {
        const startedAt = Date.now();
        const { user, testId, answers } = req.body || {};
        try {
            if (!user || !testId) {
                return res.status(400).json({ error: '缺少参数' });
            }
            if (!Array.isArray(answers)) {
                return res.status(400).json({ error: '答案必须是数组' });
            }

            const data = await submitAnswers(user, testId, answers);
            const elapsedMs = Date.now() - startedAt;
            if (elapsedMs >= 5000) {
                console.warn('[submit] slow /api/submit', JSON.stringify({
                    user,
                    testId,
                    answerCount: answers.length,
                    elapsedMs,
                    alreadySubmitted: Boolean(data?.alreadySubmitted),
                    replacementRequired: Boolean(data?.replacementRequired),
                }));
            }
            startReviewPrebuild({ createReviewRound, user, testId, result: data });
            startWrongQuestionCachePrebuild({ prebuildWrongQuestionCache, user, testId, result: data });
            res.json(data);
        } catch (error) {
            const elapsedMs = Date.now() - startedAt;
            const status = isClientError(error) ? 400 : 500;
            if (status >= 500) {
                console.error('[submit] /api/submit failed', JSON.stringify({
                    user,
                    testId,
                    status,
                    code: error?.code || '',
                    message: error?.message || String(error),
                    elapsedMs,
                }), error?.stack || '');
            }
            res.status(status).json({ error: error.message });
        }
    });

    if (typeof createReviewRound === 'function') {
        app.post('/api/reviews', async (req, res) => {
            try {
                const { user, sourceTestId, parentReviewId = '' } = req.body;
                if (!user || !sourceTestId) {
                    return res.status(400).json({ error: '缺少参数' });
                }
                res.json(await createReviewRound({
                    userId: user,
                    sourceTestId,
                    parentReviewId,
                }));
            } catch (error) {
                const status = isClientError(error) ? 400 : 500;
                res.status(status).json({ error: error.message });
            }
        });
    }

    if (typeof getActiveReviewRound === 'function') {
        app.get('/api/reviews/active', async (req, res) => {
            try {
                const { user, sourceTestId } = req.query;
                if (!user || !sourceTestId) {
                    return res.status(400).json({ error: '缺少参数' });
                }
                res.json(await getActiveReviewRound({
                    userId: user,
                    sourceTestId,
                }) || { active: false });
            } catch (error) {
                res.status(500).json({ error: error.message });
            }
        });
    }

    if (typeof submitReviewRound === 'function') {
        app.post('/api/reviews/:reviewId/submit', async (req, res) => {
            const startedAt = Date.now();
            const reviewId = req.params.reviewId;
            const { user, answers } = req.body || {};
            try {
                if (!user || !Array.isArray(answers)) {
                    return res.status(400).json({ error: '缺少参数' });
                }
                const result = await submitReviewRound({
                    userId: user,
                    reviewId,
                    answers,
                });
                const elapsedMs = Date.now() - startedAt;
                if (elapsedMs >= 5000) {
                    console.warn('[submit] slow /api/reviews/:reviewId/submit', JSON.stringify({
                        user,
                        reviewId,
                        answerCount: answers.length,
                        elapsedMs,
                    }));
                }
                startNextReviewPrebuild({
                    createReviewRound,
                    user,
                    reviewId,
                    result,
                });
                res.json(result);
            } catch (error) {
                const elapsedMs = Date.now() - startedAt;
                const status = isClientError(error) ? 400 : 500;
                if (status >= 500) {
                    console.error('[submit] /api/reviews/:reviewId/submit failed', JSON.stringify({
                        user,
                        reviewId,
                        status,
                        code: error?.code || '',
                        message: error?.message || String(error),
                        elapsedMs,
                    }), error?.stack || '');
                }
                res.status(status).json({ error: error.message });
            }
        });
    }

    if (typeof deferReviewRound === 'function') {
        app.post('/api/reviews/:reviewId/defer', async (req, res) => {
            try {
                const { user } = req.body;
                if (!user) return res.status(400).json({ error: '缺少参数' });
                res.json(await deferReviewRound({
                    userId: user,
                    reviewId: req.params.reviewId,
                }));
            } catch (error) {
                const status = isClientError(error) ? 400 : 500;
                res.status(status).json({ error: error.message });
            }
        });
    }

    if (typeof getReviewSummary === 'function') {
        app.get('/api/reviews/summary', async (req, res) => {
            try {
                const { user, sourceTestId } = req.query;
                if (!user || !sourceTestId) {
                    return res.status(400).json({ error: '缺少参数' });
                }
                res.json(await getReviewSummary({
                    userId: user,
                    sourceTestId,
                }));
            } catch (error) {
                res.status(500).json({ error: error.message });
            }
        });
    }

    return app;
}

module.exports = {
    addErrorContract,
    createApp,
    errorCodeForStatus,
    createCorsOptions,
    getCorsAllowedOrigins,
    isDevelopmentLocalOrigin,
};
