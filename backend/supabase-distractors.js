const {startMiniMaxCall}=require('./minimax-call-log');
const { selectContextualDistractors } = require('./generate-distractors');
const { buildMiniMaxRequestBody, getMiniMaxSettings, assertMiniMaxHttpStatus, isMiniMaxProviderError, assertMiniMaxResponse } = require('./minimax-settings');

async function callMiniMax(prompt, timeout) {
    const apiKey = process.env.MINIMAX_API_KEY;
    if (!apiKey || typeof fetch !== 'function') throw new Error('MiniMax client unavailable');
    const settings = getMiniMaxSettings(process.env, { stage: 'distractor_generation' });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout || settings.timeoutMs);
    const callLog=startMiniMaxCall('distractor_generation',settings.model);
    try {
        const response = await fetch('https://api.minimax.chat/v1/text/chatcompletion_v2', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
            body: JSON.stringify(buildMiniMaxRequestBody(prompt, process.env, { stage: 'distractor_generation' })),
            signal: controller.signal,
        });
        callLog.http(response.status);
        if (!response.ok) assertMiniMaxHttpStatus(response.status);
        const result = await response.json();
        callLog.payload(result);
        assertMiniMaxResponse(result);
        return result.choices?.[0]?.message?.content || '';
    } catch(error) {
        callLog.finish(error);
        throw error;
    } finally {
        callLog.finish();
        clearTimeout(timer);
    }
}

async function generateSupabaseDistractors({ word, meaning, level, context, candidates = [], excludedDistractors = [], hardExcludedDistractors = [], repairFeedback = [], rejectedAlternatives = [], levelFitFeedback = [], retryFeedback = [], onRejected }) {
    const actualContext = String(context || '').trim();
    if (!actualContext) return null;
    return selectContextualDistractors({
        word,
        meaning,
        level,
        context: actualContext,
        candidates,
        excludedDistractors,
        hardExcludedDistractors,
        repairFeedback,
        rejectedAlternatives,
        levelFitFeedback,
        retryFeedback,
        onRejected,
        callLLM: prompt => callMiniMax(prompt),
    });
}

module.exports = { generateSupabaseDistractors };
