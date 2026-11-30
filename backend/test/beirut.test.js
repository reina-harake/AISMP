/**
 * Chatbot location detection (no database or running stack needed).
 *   node --test test/beirut.test.js
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { areaInText, outsidePlaceInText } = require('../src/config/beirut');

const check = (text, { area, outside }) => {
  assert.equal(outsidePlaceInText(text), outside, `outside place for: ${text}`);
  assert.equal(areaInText(text), area, `district for: ${text}`);
};

test('everyday words that are also town names no longer refuse Beirut complaints', () => {
  check('My car tyre was destroyed in Achrafieh', { area: 'Achrafieh', outside: null });
  check('My car tyre was destroyed by a pothole in Achrafieh', { area: 'Achrafieh', outside: null });
  check('chouf el zbele b ashrafiye', { area: 'Achrafieh', outside: null });
  check('aley el may bel hamra', { area: 'Ras Beirut', outside: null });
  // no district named: still not taken for a town outside Beirut (the bot then asks for the district)
  check('I have a flat tyre because of the potholes', { area: null, outside: null });
  check('chouf hal zbele', { area: null, outside: null });
});

test('verified neighbourhoods map to their official district', () => {
  check('the sidewalk in Gemmayzeh is broken', { area: 'Rmeil', outside: null });
  check('الرصيف مكسور بالجميزة', { area: 'Rmeil', outside: null });
  check('streetlight out in Mar Mikhael', { area: 'Medawar', outside: null });
  check('الضو طافي بمار مخايل', { area: 'Medawar', outside: null });
  check('garbage near Verdun street', { area: 'Mousseitbeh', outside: null });
  check('زبالة بفردان', { area: 'Mousseitbeh', outside: null });
});

test('unverified neighbourhoods are not rejected and not guessed (the bot asks for the district)', () => {
  check('water cut in Badaro', { area: null, outside: null });
  check('pothole in Tariq el Jdideh', { area: null, outside: null });
});

test('genuine places outside Beirut are still refused', () => {
  check('pothole in Jounieh', { area: null, outside: 'jounieh' });
  check('حفرة كبيرة بجونية', { area: null, outside: 'جونية' });
  check('zbele ktir b jounieh', { area: null, outside: 'jounieh' });
  check('pothole in Tyre near the old souk', { area: null, outside: 'tyre' });
  check('the road to Tyre is broken', { area: null, outside: 'tyre' });
  check('power cut in the Chouf mountains', { area: null, outside: 'chouf' });
  check('no water in Aley since Monday', { area: null, outside: 'aley' });
  check('انقطاع المياه في الشوف', { area: null, outside: 'الشوف' });
  // an unambiguous town outside Beirut is refused even next to a Beirut district name
  check('pothole in Jounieh, not in Hamra', { area: 'Ras Beirut', outside: 'jounieh' });
});

test('existing district detection is unchanged', () => {
  check('noise at the port of Beirut', { area: 'Port', outside: null });
  check('مشكلة بالأشرفية', { area: 'Achrafieh', outside: null });
  check('7ofra kbire bel mazra3a', { area: 'Mazraa', outside: null });
  check('I want to report a broken lamp', { area: null, outside: null });
});
