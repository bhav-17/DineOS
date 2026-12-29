import { createClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PATCH } from '@/app/api/staff/alerts/[alertId]/route';
import { buildStaffMember, fixtureId } from '../fixtures/factories';

const access = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth/session', () => ({ requireRestaurantAccess: access, AuthError: class extends Error {} }));

const member = buildStaffMember();
const alertId = '11111111-1111-4111-8111-111111111111';
const secondUser = fixtureId('profile', 1, 2);
const http = vi.fn<typeof fetch>();

function act(action: 'ACKNOWLEDGE' | 'RESOLVE', userId = member.user_id) {
  access.mockResolvedValueOnce({ restaurantId: member.restaurant_id, memberId: member.id, userId });
  return PATCH(new Request('https://example.test/api/staff/alerts/' + alertId, {
    method: 'PATCH', body: JSON.stringify({ action }),
  }), { params: Promise.resolve({ alertId }) });
}

beforeEach(() => {
  http.mockReset();
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.test');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test');
  vi.stubGlobal('__restroSupabaseAdmin', createClient('https://example.test', 'test', {
    global: { fetch: http }, auth: { persistSession: false, autoRefreshToken: false },
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([
  ['RESOLVE', 'ACKNOWLEDGE'],
  ['ACKNOWLEDGE', 'RESOLVE'],
  ['ACKNOWLEDGE', 'ACKNOWLEDGE'],
  ['RESOLVE', 'RESOLVE'],
] as const)('handles concurrent %s and %s requests reading OPEN', async (first, second) => {
  let row = { id: alertId, restaurant_id: member.restaurant_id, status: 'OPEN', assigned_to: null };
  const audit: string[] = [];
  const reads: string[] = [];
  const writes: URLSearchParams[] = [];
  http.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/profiles')) {
      return Response.json([{ id: member.user_id, full_name: 'Alex' }]);
    }
    if (url.pathname.endsWith('/staff_audit_logs')) {
      audit.push(JSON.parse(String(init?.body)).action);
      return new Response(null, { status: 201 });
    }
    if (init?.method === 'GET') {
      reads.push(row.status);
      return Response.json([row]);
    }
    writes.push(url.searchParams);
    const status = url.searchParams.get('status');
    if (status === 'neq.' + row.status || (status?.startsWith('eq.') && status !== 'eq.' + row.status)) {
      return Response.json([]);
    }
    if (url.searchParams.get('assigned_to') === 'is.null' && row.assigned_to !== null) {
      return Response.json([]);
    }
    row = { ...row, ...JSON.parse(String(init?.body)) };
    return Response.json([row]);
  });

  const [winner, loser] = await Promise.all([act(first), act(second, secondUser)]);
  expect(reads.slice(0, 2)).toEqual(['OPEN', 'OPEN']);
  expect(winner.status).toBe(200);
  expect(writes.map(params => params.get('assigned_to'))).toEqual(['is.null', 'is.null', null]);
  for (const params of writes) {
    expect(params.get('id')).toBe('eq.' + alertId);
    expect(params.get('restaurant_id')).toBe('eq.' + member.restaurant_id);
    expect(params.get('status')).toBe('eq.OPEN');
  }
  expect(audit).toEqual([first === 'RESOLVE' ? 'ALERT_RESOLVED' : 'ALERT_ACKNOWLEDGED']);
  const original = await winner.json();
  expect(original.alert.assignedToName).toBe('Alex');
  if (first === second) {
    expect(loser.status).toBe(200);
    expect(await loser.json()).toEqual(original);
    return;
  }
  expect(loser.status).toBe(409);
  expect(await loser.json()).toEqual({ error: 'Alert changed. Refresh and try again.' });
  const repeated = await act(first, secondUser);
  expect(repeated.status).toBe(200);
  expect(await repeated.json()).toEqual(original);
  expect(writes).toHaveLength(3);

  const retry = await act(second, secondUser);
  expect(retry.status).toBe(200);
  expect(row).toMatchObject({
    status: 'RESOLVED', assigned_to: member.user_id, acknowledged_by: member.user_id,
    acknowledged_at: original.alert.acknowledgedAt,
    resolved_by: first === 'RESOLVE' ? member.user_id : secondUser,
    resolved_at: original.alert.resolvedAt ?? expect.any(String),
  });
  expect(audit).toEqual(first === 'RESOLVE' ? ['ALERT_RESOLVED'] : ['ALERT_ACKNOWLEDGED', 'ALERT_RESOLVED']);
});

it('does not update or audit an alert outside the active restaurant', async () => {
  http.mockResolvedValueOnce(Response.json([]));
  expect((await act('RESOLVE')).status).toBe(404);
  expect(http).toHaveBeenCalledTimes(1);
  const params = new URL(String(http.mock.calls[0][0])).searchParams;
  expect(params.get('restaurant_id')).toBe('eq.' + member.restaurant_id);
  expect(params.get('id')).toBe('eq.' + alertId);
});
