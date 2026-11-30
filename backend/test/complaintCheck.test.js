/**
 * Complaint text screening and review routing (no database or running stack needed).
 *   node --test test/complaintCheck.test.js
 *
 * The AI service's /screen answer is stubbed here; the real model is exercised in api.e2e.test.js.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

let screenAnswer = null;
const mlPath = require.resolve(path.join(__dirname, '../src/services/mlClient'));
require.cache[mlPath] = { id: mlPath, filename: mlPath, loaded: true, exports: { screen: async () => screenAnswer } };
const {
  checkComplaintText, meaninglessCharacters, screenReason, reviewRouting,
} = require('../src/services/complaintCheck');

// signals as the AI service returns them (values measured on the trained models)
const REAL = { known_words: 8, content_words: 5, smalltalk: null, intent: 'report_problem', problem_probability: 0.9 };

test('repeated characters, digits only and too few letters are meaningless (no AI needed)', () => {
  for (const t of ['aaaaaaaaaaaa', '12345 67890', 'hhhhhhh jjjjjj', '!!!!!!!!!!', 'ab ab ab ab ab', 'zzzzzzzzzz ok']) {
    assert.equal(meaninglessCharacters(t), true, t);
  }
  for (const t of ['big pothole on the main road', 'الكهربا مقطوعة من مبارح', 'el kahraba ma2tou3a men 3 iyem', 'fuite de gaz']) {
    assert.equal(meaninglessCharacters(t), false, t);
  }
});

test('AI signals: no known word, small talk or chit-chat are refused; real complaints pass', () => {
  // keyboard mashing, "test test", "lorem ipsum": no word from the complaint vocabulary
  assert.equal(screenReason({ ...REAL, known_words: 0, content_words: 0 }), 'meaningless');
  // "hello how are you", "who are you": the chatbot's small-talk rules
  assert.equal(screenReason({ ...REAL, smalltalk: 'how_are_you' }), 'not_a_problem');
  // "thank you very much": only polite and function words
  assert.equal(screenReason({ ...REAL, content_words: 0, problem_probability: 0.56 }), 'not_a_problem');
  // "what a beautiful day today": intent model says out_of_scope and a problem report is unlikely
  assert.equal(screenReason({ ...REAL, intent: 'out_of_scope', problem_probability: 0.06 }), 'not_a_problem');
  // out_of_scope but a problem report is still plausible: not refused (a person reviews it instead)
  assert.equal(screenReason({ ...REAL, intent: 'out_of_scope', problem_probability: 0.3 }), null);
  assert.equal(screenReason(REAL), null);
  assert.equal(screenReason(null), null, 'AI service down: never block the citizen');
});

test('refusal messages are clear and in the citizen\'s language', async () => {
  screenAnswer = { ...REAL, smalltalk: 'greeting' };
  const en = await checkComplaintText('good morning everyone', 'en');
  assert.deepEqual([en.ok, en.reason], [false, 'not_a_problem']);
  assert.match(en.message, /does not look like a problem report/);
  assert.match((await checkComplaintText('صباح الخير', 'ar')).message, /بلاغ عن مشكلة/);
  assert.match((await checkComplaintText('bonjour à tous', 'fr')).message, /signalement/);
  assert.match((await checkComplaintText('aaaaaaaaaaa', 'en')).message, /describe the problem in words/);
  screenAnswer = REAL;
  assert.deepEqual(await checkComplaintText('big pothole on the main road near the school', 'en'), { ok: true });
  screenAnswer = null;   // AI service unreachable
  assert.deepEqual(await checkComplaintText('big pothole on the main road near the school', 'en'), { ok: true });
});

test('gas is sent to General Services, and a gas leak or smell is urgent (en / ar / arabizi / fr)', () => {
  const cls = { category: 'illegal_construction', confidence: 0.97, source: 'ai' };
  for (const t of ['gas leak smell in the building', 'there is a strong smell of gas in our street',
    'ريحة غاز قوية بالبناية', 'تسرب غاز بالطابق التاني', 'fi ri7et ghaz 2awiye bel binaye', 'fuite de gaz dans l\'immeuble']) {
    assert.deepEqual(reviewRouting(t, cls), { category: 'other', review_reason: 'gas', urgent: true }, t);
  }
  // gas without a leak or smell: General Services decides, urgency left to the model
  assert.deepEqual(reviewRouting('the gas station blocks the sidewalk', cls), { category: 'other', review_reason: 'gas', urgent: false });
  // also when the AI service is down (fallback)
  assert.equal(reviewRouting('gas leak', { category: 'other', confidence: null, source: 'fallback' }).urgent, true);
  // words that only contain "gas" are not gas
  assert.equal(reviewRouting('the gasket of the water pipe broke, Vegas style flooding', { category: 'water', confidence: 0.9, source: 'ai' }), null);
});

test('an unsure category goes to General Services for review instead of being refused', () => {
  assert.deepEqual(reviewRouting('sakkaro el darj el 3am w 3emlouh parking ilon', { category: 'parking', confidence: 0.54, source: 'ai' }),
    { category: 'other', review_reason: 'low_confidence', urgent: false });
  assert.equal(reviewRouting('water pipe burst flooding the street', { category: 'water', confidence: 0.99, source: 'ai' }), null);
  assert.equal(reviewRouting('something', { category: 'other', confidence: 0.3, source: 'ai' }), null, 'already other');
  assert.equal(reviewRouting('something', { category: 'other', confidence: null, source: 'fallback' }), null);
});
