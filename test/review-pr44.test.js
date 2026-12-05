'use strict';

// Reviewer proofs for PR #44 (usage bar: multi-org, 0-1 utilization).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load, jsonRes } = require('./helpers/harness');

// D1: the real /usage payload reports utilization on a 0-100 scale (see
// test/fixtures/usage.json "legacy": 12.5, 68.49). Early in a window every
// value is below 1, e.g. 0% session and 0.4% weekly. The fraction heuristic
// then reads 0.4 as 40%. Before this PR the same payload showed 0% / 0%.
test('D1 low 0-100 utilization (all values < 1) is not inflated 100x', () => {
  const { api } = load();
  const rows = api.normalizeUsage({
    five_hour: { utilization: 0.0, resets_at: '2030-01-08T18:00:00Z' },
    seven_day: { utilization: 0.4, resets_at: '2030-01-12T16:00:00Z' },
    seven_day_opus: null,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(rows.map((r) => r.percent))), [0, 0]);
});

// D2: when the active org's usage request fails (403/500) but another org
// succeeds, groups[0] is the other org and USAGE.rows is set to its rows. With
// one group no org header is drawn, so the other org's usage is shown as if it
// were the active org's.
test('D2 active org failure never shows another org as the active usage', async () => {
  const fetch = async (url) => {
    if (url === '/api/organizations') {
      return jsonRes(200, [{ uuid: 'org-1', name: 'Active' }, { uuid: 'org-2', name: 'Other' }]);
    }
    if (url === '/api/organizations/org-1/usage') return jsonRes(500, {});
    return jsonRes(200, { limits: [{ kind: 'session', percent: 88 }] });
  };
  const { api } = load({ cookie: 'lastActiveOrg=org-1', fetch });
  await api.refreshUsage(true);
  const activeRows = api.USAGE.rows;
  const firstGroup = api.USAGE.groups?.[0]?.orgId ?? null;
  assert.ok(activeRows === null || firstGroup === 'org-1',
    `USAGE.rows holds org ${firstGroup}'s usage while the active org is org-1`);
});

// D3 (round 2): limits[] whose rows all have an unknown percent now wins over
// legacy buckets that hold real values, so the bar shows "—" / "—" where the
// base showed Session 30% / Weekly 60% (base dropped null-percent limits and
// fell back to five_hour / seven_day).
test('D3 all-unknown limits[] does not hide known legacy usage', () => {
  const { api } = load();
  const rows = api.normalizeUsage({
    limits: [{ kind: 'session', percent: null }, { kind: 'weekly_all', percent: null }],
    five_hour: { utilization: 30, resets_at: null },
    seven_day: { utilization: 60, resets_at: null },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(rows.map((r) => [r.label, r.percent]))),
    [['Session', 30], ['Weekly', 60]]);
});
