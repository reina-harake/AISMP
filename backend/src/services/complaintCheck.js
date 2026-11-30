/**
 * Is a text really a complaint, and where should an uncertain one go?
 *
 * Refused (400, nothing is saved):
 *   - meaningless: hardly any letters, or one or two letters repeated ("aaaaaaa", "12345 67890"),
 *     or no word the AI has ever seen in a complaint (keyboard mashing, "test test", "lorem ipsum")
 *   - not_a_problem: small talk or chit-chat ("hello how are you", "thank you very much", "I love Beirut"),
 *     recognized by the chatbot's small-talk rules and intent model, or a text with no content word at all
 * Accepted but sent to General Services ("other") for a person to review:
 *   - the category model is unsure (a real complaint can be unusual; it is never refused for that)
 *   - gas: there is no gas team, so the model always picks an unrelated one (water, waste, ...).
 *     A gas leak or smell is also at least "high" urgency.
 * If the AI service is down, only the character check applies: citizens are never blocked by an outage.
 */
const ml = require('./mlClient');

// intents that mean "this is not a problem report"
const NON_PROBLEM_INTENTS = new Set([
  'out_of_scope', 'greeting', 'thanks', 'goodbye', 'how_are_you', 'bot_identity', 'capabilities', 'acknowledge',
]);
// ...but only when the intent model also finds a problem report unlikely
const MIN_PROBLEM_PROBABILITY = 0.25;
// below this category confidence, a person decides the team
const REVIEW_CONFIDENCE = 0.6;

const GAS_RE = /(^|[^\p{L}])(gas|gaz|ghaz)([^\p{L}]|$)|غاز/iu;
const LEAK_RE = /leak|smell|odou?r|fuite|odeur|ri7a|ri7et|re7a|re7et|tasarrob|tasrib|ريح|رائح|تسرب|تسريب/iu;

const MESSAGES = {
  meaningless: {
    en: 'Please describe the problem in words: what is wrong and where (for example: "a large pothole in front of the school").',
    ar: 'اكتب المشكلة بكلمات واضحة: شو الخلل ووين (مثلاً: «جورة كبيرة قدام المدرسة»).',
    fr: 'Décrivez le problème avec des mots : ce qui ne va pas et où (par exemple : « un grand nid-de-poule devant l’école »).',
  },
  not_a_problem: {
    en: 'This does not look like a problem report. Please describe what needs to be fixed (for example: "the street light in front of my building is off").',
    ar: 'هيدا ما بيبيّن إنو بلاغ عن مشكلة. اكتب شو لازم ينصلح (مثلاً: «ضو الشارع قدام بنايتي طافي»).',
    fr: 'Ceci ne ressemble pas à un signalement. Décrivez ce qui doit être réparé (par exemple : « le lampadaire devant mon immeuble est éteint »).',
  },
};

/** true for text with hardly any letters or one or two letters repeated ("aaaaaaa", "hhhh jjjj", "12345") */
function meaninglessCharacters(text) {
  const letters = [...String(text).toLowerCase()].filter((ch) => /\p{L}/u.test(ch));
  if (letters.length < 3) return true;
  const counts = new Map();
  for (const ch of letters) counts.set(ch, (counts.get(ch) || 0) + 1);
  return counts.size <= 2 || Math.max(...counts.values()) / letters.length > 0.6;
}

/** Reason to refuse, from the AI service's /screen signals (null = looks like a complaint, or no signals). */
function screenReason(s) {
  if (!s) return null;
  if (s.known_words === 0) return 'meaningless';
  if (s.smalltalk) return 'not_a_problem';
  if (s.content_words === 0) return 'not_a_problem';
  if (NON_PROBLEM_INTENTS.has(s.intent) && (s.problem_probability ?? 1) < MIN_PROBLEM_PROBABILITY) return 'not_a_problem';
  return null;
}

/** { ok: true } or { ok: false, reason, message } with the message in the citizen's language. */
async function checkComplaintText(text, lang = 'en') {
  const reason = meaninglessCharacters(text) ? 'meaningless' : screenReason(await ml.screen(text));
  if (!reason) return { ok: true };
  return { ok: false, reason, message: MESSAGES[reason][lang] || MESSAGES[reason].en };
}

/**
 * Category/priority adjustments for an accepted complaint.
 * @returns { category, confidence, review_reason } when the category changes, else null;
 *          plus { urgent: true } when the priority must be at least "high".
 */
function reviewRouting(text, cls) {
  const gas = GAS_RE.test(text);
  if (gas) return { category: 'other', review_reason: 'gas', urgent: LEAK_RE.test(text) };
  if (cls.source === 'ai' && cls.category !== 'other' && cls.confidence != null && cls.confidence < REVIEW_CONFIDENCE) {
    return { category: 'other', review_reason: 'low_confidence', urgent: false };
  }
  return null;
}

module.exports = {
  checkComplaintText, meaninglessCharacters, screenReason, reviewRouting, REVIEW_CONFIDENCE, MIN_PROBLEM_PROBABILITY,
};
