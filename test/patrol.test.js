import test from 'node:test';
import assert from 'node:assert/strict';
import { runPatrol } from '../src/patrol.js';

const finding = (fingerprint, tool, pkg, severity = 'MAJOR') => ({ fingerprint, tool, package: pkg, severity });

test('patrol runs scout, triage, and queue in order with the queue rules', async () => {
  const order = [];
  const findings = [
    finding('o1', 'osv', 'a', 'CRITICAL'),
    finding('s1', 'sonar', null, 'MAJOR'),
    finding('o2', 'osv', 'a', 'BLOCKER'),
    finding('s2', 'sonar', null, 'CRITICAL'),
    finding('o3', 'osv', 'b'),
    finding('human', 'sonar', null, 'BLOCKER'),
  ];
  const result = await runPatrol({
    directory: '/repo', projectKey: 'project', log: async () => {},
    scout: async (options) => { order.push('scout'); assert.equal(options.directory, '/repo'); return findings; },
    triage: async (items) => {
      order.push('triage');
      assert.equal(items, findings);
      return items.map((item) => ({ fingerprint: item.fingerprint, decision: item.fingerprint === 'human' ? 'needs-human' : 'auto-fix' }));
    },
  });
  order.push('queue');
  assert.deepEqual(order, ['scout', 'triage', 'queue']);
  assert.deepEqual(result.queue.map((item) => item.fingerprint), ['s2', 's1', 'o2', 'o3']);
  assert.equal(result.findings, findings);
});
