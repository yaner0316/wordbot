const {
    buildMiniMaxRequestBody,
    getMiniMaxSettings,
    assertMiniMaxHttpStatus,
    assertMiniMaxResponse,
} = require('./minimax-settings');
const { startMiniMaxCall } = require('./minimax-call-log');

const JUDGE_CACHE_MAX_SIZE = 500;
const JUDGE_TIMEOUT_CAP_MS = 8000;
const meaningJudgeCache = new Map();

function normalizeMeaningText(value) {
    return String(value || '')
        .toLowerCase()
        .replace(/[()\[\]{}\uFF08\uFF09\u3010\u3011\u300A\u300B]/g, '')
        .replace(/[\uFF0C,\u3002.!\uFF01\uFF1F?;\uFF1B:\uFF1A\u3001\/\\|"'\u201C\u201D\u2018\u2019\s-]+/g, '');
}

function splitMeaningParts(value) {
    return String(value || '')
        .replace(/(?:^|\s)(?:[1-9]\d*[.．、)]|[\u2460-\u2473])/g, ' ')
        .replace(/\b(?:n|v|vt|vi|adj|adv|prep|pron|conj|int|interj|det|art|num|aux|pl)\.\s*/gi, ' ')
        .split(/[\uFF1B;\uFF0C,\u3002\u3001\/\\|\s]+/)
        .map(part => part.trim())
        .filter(Boolean);
}

function zh(...codes) {
    return String.fromCharCode(...codes);
}

const SEMANTIC_TOKEN_EQUIVALENCES = [
    [zh(0x7075, 0x9b42), zh(0x7cbe, 0x795e), zh(0x5fc3, 0x7075)],
    [zh(0x4f34, 0x4fa3), zh(0x7231, 0x4eba), zh(0x604b, 0x4eba), zh(0x914d, 0x5076)],
];

function hasSemanticTokenCoverage(answer, expectedMeaning) {
    const normalizedAnswer = normalizeMeaningText(answer);
    const normalizedExpected = normalizeMeaningText(expectedMeaning);
    const relevantGroups = SEMANTIC_TOKEN_EQUIVALENCES.filter(group =>
        group.some(term => normalizedAnswer.includes(normalizeMeaningText(term)))
    );
    if (relevantGroups.length < 2) return false;
    return relevantGroups.every(group =>
        group.some(term => normalizedExpected.includes(normalizeMeaningText(term)))
    );
}

function isMeaningAnswerCorrect(answer, expectedMeaning) {
    const normalizedAnswer = normalizeMeaningText(answer);
    if (!normalizedAnswer) return false;
    const normalizedExpected = normalizeMeaningText(expectedMeaning);
    if (!normalizedExpected) return false;
    if (normalizedAnswer === normalizedExpected) return true;
    if (normalizedAnswer.length < 2) return false;
    if (
        normalizedAnswer.includes(normalizedExpected) ||
        normalizedExpected.includes(normalizedAnswer)
    ) {
        return true;
    }
    if (hasSemanticTokenCoverage(answer, expectedMeaning)) {
        return true;
    }
    return splitMeaningParts(expectedMeaning).some(part => {
        const normalizedPart = normalizeMeaningText(part);
        return normalizedPart.length >= 2 && (
            normalizedAnswer.includes(normalizedPart) ||
            normalizedPart.includes(normalizedAnswer)
        );
    });
}

function getPermutations(arr) {
    if (arr.length <= 1) return [arr];
    return arr.flatMap((item, i) =>
        getPermutations([...arr.slice(0, i), ...arr.slice(i + 1)])
            .map(perm => [item, ...perm])
    );
}

// All submitted texts must match all expected meanings in any order.
function isMultiMeaningCorrect(submittedTexts, expectedMeanings) {
    if (!Array.isArray(submittedTexts) || !Array.isArray(expectedMeanings)) return false;
    if (submittedTexts.length !== expectedMeanings.length) return false;
    return getPermutations(expectedMeanings).some(perm =>
        perm.every((expected, i) => isMeaningAnswerCorrect(submittedTexts[i], expected))
    );
}

function buildMeaningJudgePrompt({ word, answer, expectedMeaning }) {
    return [
        'Judge whether a student\'s Chinese answer accurately expresses the core meaning of the English word and reference Chinese meaning.',
        'Return strict JSON only: {"correct": true} or {"correct": false}.',
        'Accept valid single-character or concise core Chinese translations (for example: word="poetry", reference="诗歌", answer="诗" -> true) and close synonyms (for example: "开心" for "高兴的" -> true).',
        'When the reference meaning lists multiple senses, accept them in any order (for example: reference="集会；装配", answer="装配；集会" -> true).',
        'Reject unrelated meanings, opposite meanings, or incomplete single-character fragments of a longer concept that do not stand alone (for example: word="pupil", reference="学生，尤指小学生。", answer="小" -> false).',
        `Word: ${JSON.stringify(String(word || '').trim())}`,
        `Reference meaning: ${JSON.stringify(String(expectedMeaning || '').trim())}`,
        `Student answer: ${JSON.stringify(String(answer || '').trim())}`,
    ].join('\n');
}

function parseMeaningJudgeResponse(text) {
    const match = String(text || '').match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
        const parsed = JSON.parse(match[0]);
        return typeof parsed?.correct === 'boolean' ? parsed.correct : null;
    } catch {
        return null;
    }
}

async function judgeMeaningWithMiniMax({ word, answer, expectedMeaning }) {
    const apiKey = process.env.MINIMAX_API_KEY;
    if (!apiKey || typeof fetch !== 'function') return null;
    const settings = getMiniMaxSettings();
    const timeoutMs = Math.min(settings.timeoutMs, JUDGE_TIMEOUT_CAP_MS);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const callLog = startMiniMaxCall('meaning_review_judge', settings.model);
    try {
        const response = await fetch('https://api.minimax.chat/v1/text/chatcompletion_v2', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + apiKey,
            },
            body: JSON.stringify(buildMeaningJudgeRequestBody({ word, answer, expectedMeaning })),
            signal: controller.signal,
        });
        callLog.http(response.status);
        if (!response.ok) assertMiniMaxHttpStatus(response.status);
        const payload = await response.json();
        callLog.payload(payload);
        assertMiniMaxResponse(payload);
        return parseMeaningJudgeResponse(payload?.choices?.[0]?.message?.content || '');
    } catch (error) {
        callLog.finish(error);
        return null;
    } finally {
        callLog.finish();
        clearTimeout(timer);
    }
}

function buildMeaningJudgeRequestBody(input) {
    return buildMiniMaxRequestBody(buildMeaningJudgePrompt(input));
}

function getMeaningJudgeCacheKey(word, normalizedExpected, normalizedAnswer) {
    return `${String(word || '').trim().toLowerCase()}||${normalizedExpected}||${normalizedAnswer}`;
}

function setMeaningJudgeCache(key, value) {
    if (meaningJudgeCache.size >= JUDGE_CACHE_MAX_SIZE) {
        const oldestKey = meaningJudgeCache.keys().next().value;
        if (oldestKey !== undefined) meaningJudgeCache.delete(oldestKey);
    }
    meaningJudgeCache.set(key, value);
}

async function evaluateMeaningAnswer({
    word = '',
    answer,
    expectedMeaning,
    judgeMeaning = judgeMeaningWithMiniMax,
} = {}) {
    if (isMeaningAnswerCorrect(answer, expectedMeaning)) return true;
    const normalizedAnswer = normalizeMeaningText(answer);
    const normalizedExpected = normalizeMeaningText(expectedMeaning);
    if (!normalizedAnswer || !normalizedExpected) return false;
    if (typeof judgeMeaning !== 'function') return false;

    const useDefaultCache = judgeMeaning === judgeMeaningWithMiniMax;
    const cacheKey = getMeaningJudgeCacheKey(word, normalizedExpected, normalizedAnswer);
    if (useDefaultCache && meaningJudgeCache.has(cacheKey)) {
        return meaningJudgeCache.get(cacheKey);
    }

    let judged = null;
    try {
        judged = await judgeMeaning({ word, answer, expectedMeaning });
    } catch {
        judged = null;
    }
    if (typeof judged !== 'boolean') return false;
    if (useDefaultCache) {
        setMeaningJudgeCache(cacheKey, judged);
    }
    return judged;
}

async function evaluateMultiMeaningCorrect({
    word = '',
    submittedTexts,
    expectedMeanings,
    judgeMeaning = judgeMeaningWithMiniMax,
} = {}) {
    if (!Array.isArray(submittedTexts) || !Array.isArray(expectedMeanings) || !expectedMeanings.length) return false;
    let candidateTexts = submittedTexts;
    if (candidateTexts.length === 1 && expectedMeanings.length > 1) {
        const splitParts = splitMeaningParts(candidateTexts[0]);
        if (splitParts.length === expectedMeanings.length) {
            candidateTexts = splitParts;
        } else {
            const singleInputMatchesAll = await Promise.all(
                expectedMeanings.map(expected => evaluateMeaningAnswer({
                    word,
                    answer: candidateTexts[0],
                    expectedMeaning: expected,
                    judgeMeaning,
                }))
            );
            if (singleInputMatchesAll.every(Boolean)) return true;
            return false;
        }
    }
    if (isMultiMeaningCorrect(candidateTexts, expectedMeanings)) return true;
    if (candidateTexts.length !== expectedMeanings.length) return false;

    const pairMemo = new Map();
    const checkPair = async (submittedText, expectedMeaning) => {
        const key = `${String(submittedText || '')}||${String(expectedMeaning || '')}`;
        if (!pairMemo.has(key)) {
            pairMemo.set(
                key,
                evaluateMeaningAnswer({
                    word,
                    answer: submittedText,
                    expectedMeaning,
                    judgeMeaning,
                })
            );
        }
        return pairMemo.get(key);
    };

    for (const perm of getPermutations(expectedMeanings)) {
        const outcomes = await Promise.all(
            perm.map((expected, i) => checkPair(candidateTexts[i], expected))
        );
        if (outcomes.every(Boolean)) return true;
    }
    return false;
}

module.exports = {
    evaluateMeaningAnswer,
    evaluateMultiMeaningCorrect,
    isMeaningAnswerCorrect,
    isMultiMeaningCorrect,
    judgeMeaningWithMiniMax,
    normalizeMeaningText,
    splitMeaningParts,
};
