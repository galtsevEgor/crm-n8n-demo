const test = require('node:test');
const assert = require('node:assert/strict');
const {auditDelivery, deliveryCsv} = require('./public/audit.js');

const lead = {id: 'A', channel: 'site', source: 'Search', phone: '12345678', name: 'Client'};
const deal = {id: 1, submissionId: 'A', contactId: 42};
const note = {submissionId: 'A', dealId: 1, contactId: 42, text: 'Private'};
const audit = (deals, notifications, submissions = [lead]) => auditDelivery({submissions, deals, notifications});

test('two submissions from one contact, exactly one delivered, even with stale flags', () => {
  const report = audit([deal], [note], [{...lead, status: 'queued'}, {...lead, id: 'B', status: 'sent'}]);
  assert.deepEqual(report.sources, [{channel: 'site', source: 'Search', received: 2, saved: 1, delivered: 1}]);
  assert.deepEqual(report.exceptions.map(r => [r.id, r.retry]), [['B', 'replay']]);
});
test('only the missing notification may be retried, never an in-flight request', () => {
  assert.equal(audit([deal], []).exceptions[0].retry, 'retry-alert');
  assert.equal(audit([deal], [], [{...lead, alertStatus: 'processing'}]).exceptions[0].retry, null);
  assert.equal(audit([], [], [{...lead, status: 'processing'}]).exceptions[0].retry, null);
});
test('duplicates and broken associations require inspection', () => {
  for (const report of [audit([deal, deal], [note]), audit([deal], [note, note]), audit([deal], [note], [lead, lead]),
    audit([deal], [{...note, contactId: 43}]), audit([deal], [{...note, dealId: 99}]), audit([], [note]),
    audit([deal], [note], [])]) {
    assert.equal(report.exceptions.length, 1);
    assert.equal(report.exceptions[0].retry, null);
    assert.equal(report.sources[0]?.delivered ?? 0, 0);
  }
});
test('crossed links block retries for both submissions', () => {
  const report = audit([deal], [{...note, submissionId: 'B'}], [lead, {...lead, id: 'B'}]);
  assert.deepEqual(report.exceptions.map(r => r.status), ['mismatch', 'mismatch']);
  assert.ok(report.exceptions.every(r => !r.retry));
});
test('channel attribution survives same source, spreadsheet export omits contact data and escapes formulas', () => {
  const source = '\t=1;"test"\r\n';
  const report = audit([deal], [note], [{...lead, source}, {...lead, source, channel: 'telegram', id: 'B'}]);
  const csv = deliveryCsv(report);
  assert.equal(report.sources.length, 2);
  assert.equal(csv.split('\r\n').length, 4);
  assert.ok(csv.includes("\"' =1;\"\"test\"\" \""));
  assert.doesNotMatch(csv, /Client|12345678|Private/);
  assert.equal(csv.charCodeAt(0), 0xfeff);
});
