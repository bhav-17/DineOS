// Stateful, deterministic Supabase/PostgREST/RPC/Storage test double for Playwright E2E tests.
// Supports two isolated tenants (Spice Bistro and Coastal Kitchen), real scrypt PIN hashes,
// persistent order/payment/receipt/menu/feedback mutations, tenant scoping, and fast resets.
import { randomUUID, scryptSync } from 'node:crypto';
import { createServer } from 'node:http';

// Deterministic fixed UUIDs so every route's Zod uuid() validation passes.
export const IDS = {
  // Tenant A — Spice Bistro
  tenantA: '11111111-1111-4111-8111-111111111111',
  tableA1: '11111111-1111-4111-8111-222222222201',
  tableA2: '11111111-1111-4111-8111-222222222202',
  catAMains: '11111111-1111-4111-8111-333333333301',
  itemABiryani: '11111111-1111-4111-8111-444444444401',
  itemAPaneer: '11111111-1111-4111-8111-444444444402',
  userAManager: '11111111-1111-4111-8111-555555555501',
  userAWaiter: '11111111-1111-4111-8111-555555555502',
  userAKitchen: '11111111-1111-4111-8111-555555555503',
  memberAManager: '11111111-1111-4111-8111-666666666601',
  memberAWaiter: '11111111-1111-4111-8111-666666666602',
  memberAKitchen: '11111111-1111-4111-8111-666666666603',

  // Tenant B — Coastal Kitchen (used strictly to verify tenant isolation)
  tenantB: '99999999-9999-4999-8999-999999999999',
  tableB1: '99999999-9999-4999-8999-222222222201',
  sessionB1: '99999999-9999-4999-8999-777777777701',
  orderB1: '99999999-9999-4999-8999-888888888801',
  receiptB1: '99999999-9999-4999-8999-aaaaaaaaaa01',
  catBMains: '99999999-9999-4999-8999-333333333301',
  itemBCurry: '99999999-9999-4999-8999-444444444401',
  userBManager: '99999999-9999-4999-8999-555555555501',
  memberBManager: '99999999-9999-4999-8999-666666666601',
  feedbackB1: '99999999-9999-4999-8999-bbbbbbbbbb01',
};

const TEST_PIN = '1234';
const PIN_SALT = '0123456789abcdef0123456789abcdef';
const TEST_PIN_HASH = `${PIN_SALT}:${scryptSync(TEST_PIN, PIN_SALT, 64).toString('hex')}`;
const OPEN_ALL_DAY = {
  mon: '00:00-23:59',
  tue: '00:00-23:59',
  wed: '00:00-23:59',
  thu: '00:00-23:59',
  fri: '00:00-23:59',
  sat: '00:00-23:59',
  sun: '00:00-23:59',
};

function nowIso() {
  return new Date().toISOString();
}

function createInitialDb() {
  const ts = nowIso();
  return {
    orderSeq: { [IDS.tenantA]: 100, [IDS.tenantB]: 200 },
    storage: new Map(),
    tables: {
      restaurants: [
        {
          id: IDS.tenantA,
          slug: 'spice-bistro',
          name: 'Spice Bistro',
          logo_url: null,
          cover_image_url: null,
          address: '42 Residency Road, Bengaluru',
          phone: '+919000000001',
          email: 'hello@spicebistro.test',
          currency: 'INR',
          timezone: 'Asia/Kolkata',
          restaurant_type: 'DINE_IN',
          opening_hours: OPEN_ALL_DAY,
          tax_config: {
            taxRatePercent: 5,
            serviceChargePercent: 0,
            gstin: null,
            legalName: null,
            pricesIncludeTax: false,
            serviceChargeApplyAfterDiscount: true,
            discountRules: [],
          },
          payment_config: {
            allowCash: true,
            allowOnline: true,
            upiId: 'spicebistro@upi',
            razorpayKeyId: null,
            razorpayKeySecretEncrypted: null,
          },
          language_config: { defaultLocale: 'en', supportedLocales: ['en'] },
          ordering_preferences: {
            autoAcceptOrders: false,
            allowGuestOrders: true,
            enableGames: false,
            autoOutOfStockOnZeroInventory: false,
            overdueThresholdMinutes: 15,
          },
          onboarding_progress: {
            profileCompleted: true,
            menuAdded: true,
            tablesConfigured: true,
            qrGenerated: true,
            staffInvited: true,
            paymentsConfigured: true,
            inventoryConfigured: true,
          },
          is_active: true,
          created_at: ts,
          updated_at: ts,
        },
        {
          id: IDS.tenantB,
          slug: 'coastal-kitchen',
          name: 'Coastal Kitchen',
          logo_url: null,
          cover_image_url: null,
          address: '10 Beach Road, Kochi',
          phone: '+919000000002',
          email: 'hello@coastalkitchen.test',
          currency: 'INR',
          timezone: 'Asia/Kolkata',
          restaurant_type: 'DINE_IN',
          opening_hours: OPEN_ALL_DAY,
          tax_config: {
            taxRatePercent: 5,
            serviceChargePercent: 0,
            pricesIncludeTax: false,
            serviceChargeApplyAfterDiscount: true,
            discountRules: [],
          },
          payment_config: {
            allowCash: true,
            allowOnline: true,
            upiId: 'coastal@upi',
          },
          language_config: { defaultLocale: 'en', supportedLocales: ['en'] },
          ordering_preferences: {
            autoAcceptOrders: false,
            allowGuestOrders: true,
            enableGames: false,
            autoOutOfStockOnZeroInventory: false,
            overdueThresholdMinutes: 15,
          },
          onboarding_progress: {},
          is_active: true,
          created_at: ts,
          updated_at: ts,
        },
      ],
      profiles: [
        { id: IDS.userAManager, full_name: 'Meera Manager', email: 'manager@spicebistro.test', phone: '+919000000011', avatar_url: null, created_at: ts, updated_at: ts },
        { id: IDS.userAWaiter, full_name: 'Ravi Waiter', email: 'waiter@spicebistro.test', phone: '+919000000012', avatar_url: null, created_at: ts, updated_at: ts },
        { id: IDS.userAKitchen, full_name: 'Chef Arjun', email: 'kitchen@spicebistro.test', phone: '+919000000013', avatar_url: null, created_at: ts, updated_at: ts },
        { id: IDS.userBManager, full_name: 'Coastal Manager', email: 'manager@coastalkitchen.test', phone: '+919000000021', avatar_url: null, created_at: ts, updated_at: ts },
      ],
      restaurant_members: [
        { id: IDS.memberAManager, restaurant_id: IDS.tenantA, user_id: IDS.userAManager, role: 'MANAGER', status: 'ACTIVE', department: 'Management', assigned_section: null, permissions: [], pin_hash: TEST_PIN_HASH, pin_failed_attempts: 0, pin_locked_until: null, joined_at: ts, last_active_at: ts, created_at: ts, updated_at: ts },
        { id: IDS.memberAWaiter, restaurant_id: IDS.tenantA, user_id: IDS.userAWaiter, role: 'WAITER', status: 'ACTIVE', department: 'Floor', assigned_section: 'Main', permissions: [], pin_hash: TEST_PIN_HASH, pin_failed_attempts: 0, pin_locked_until: null, joined_at: ts, last_active_at: ts, created_at: ts, updated_at: ts },
        { id: IDS.memberAKitchen, restaurant_id: IDS.tenantA, user_id: IDS.userAKitchen, role: 'KITCHEN', status: 'ACTIVE', department: 'Kitchen', assigned_section: null, permissions: [], pin_hash: TEST_PIN_HASH, pin_failed_attempts: 0, pin_locked_until: null, joined_at: ts, last_active_at: ts, created_at: ts, updated_at: ts },
        { id: IDS.memberBManager, restaurant_id: IDS.tenantB, user_id: IDS.userBManager, role: 'MANAGER', status: 'ACTIVE', department: 'Management', assigned_section: null, permissions: [], pin_hash: TEST_PIN_HASH, pin_failed_attempts: 0, pin_locked_until: null, joined_at: ts, last_active_at: ts, created_at: ts, updated_at: ts },
      ],
      staff_pin_sessions: [],
      restaurant_tables: [
        { id: IDS.tableA1, restaurant_id: IDS.tenantA, table_number: 'T1', section: 'Main', capacity: 4, qr_token: 'spice-t1-qr-token', qr_revoked_at: null, is_active: true, assigned_waiter_id: IDS.memberAWaiter, created_at: ts, updated_at: ts },
        { id: IDS.tableA2, restaurant_id: IDS.tenantA, table_number: 'T2', section: 'Patio', capacity: 2, qr_token: 'spice-t2-qr-token', qr_revoked_at: null, is_active: true, assigned_waiter_id: null, created_at: ts, updated_at: ts },
        { id: IDS.tableB1, restaurant_id: IDS.tenantB, table_number: 'B1', section: 'Deck', capacity: 4, qr_token: 'coastal-b1-qr-token', qr_revoked_at: null, is_active: true, assigned_waiter_id: null, created_at: ts, updated_at: ts },
      ],
      table_sessions: [
        { id: IDS.sessionB1, restaurant_id: IDS.tenantB, table_id: IDS.tableB1, status: 'ACTIVE', opened_at: ts, closed_at: null, created_at: ts, updated_at: ts },
      ],
      table_session_participants: [],
      menu_categories: [
        { id: IDS.catAMains, restaurant_id: IDS.tenantA, name: 'Mains', description: 'Signature main courses', display_order: 1, is_active: true, translations: {}, created_at: ts, updated_at: ts },
        { id: IDS.catBMains, restaurant_id: IDS.tenantB, name: 'Seafood', description: 'Coastal mains', display_order: 1, is_active: true, translations: {}, created_at: ts, updated_at: ts },
      ],
      menu_items: [
        { id: IDS.itemABiryani, restaurant_id: IDS.tenantA, category_id: IDS.catAMains, name: 'Hyderabadi Biryani', description: 'Fragrant basmati rice with spices', price_paise: 30000, image_url: null, dietary_type: 'VEG', spice_level: 'MEDIUM', prep_time_minutes: 15, is_available: true, is_popular: true, is_recommended: true, is_archived: false, display_order: 1, availability_windows: null, translations: {}, created_at: ts, updated_at: ts },
        { id: IDS.itemAPaneer, restaurant_id: IDS.tenantA, category_id: IDS.catAMains, name: 'Paneer Tikka Masala', description: 'Charred cottage cheese in tomato gravy', price_paise: 26000, image_url: null, dietary_type: 'VEG', spice_level: 'MEDIUM', prep_time_minutes: 12, is_available: true, is_popular: false, is_recommended: true, is_archived: false, display_order: 2, availability_windows: null, translations: {}, created_at: ts, updated_at: ts },
        { id: IDS.itemBCurry, restaurant_id: IDS.tenantB, category_id: IDS.catBMains, name: 'Secret Coastal Curry', description: 'Tenant B exclusive dish', price_paise: 45000, image_url: null, dietary_type: 'NON_VEG', spice_level: 'MEDIUM', prep_time_minutes: 20, is_available: true, is_popular: true, is_recommended: false, is_archived: false, display_order: 1, availability_windows: null, translations: {}, created_at: ts, updated_at: ts },
      ],
      menu_item_customizations: [],
      orders: [
        {
          id: IDS.orderB1,
          restaurant_id: IDS.tenantB,
          table_id: IDS.tableB1,
          table_session_id: IDS.sessionB1,
          customer_id: null,
          guest_session_id: 'coastal-guest-1',
          order_number: 200,
          status: 'SERVED',
          subtotal_paise: 45000,
          tax_amount_paise: 2250,
          service_charge_paise: 0,
          discount_amount_paise: 0,
          total_amount_paise: 47250,
          payment_status: 'SUCCESS',
          preferred_payment_method: 'CASH',
          special_instructions: 'TENANT_B_SECRET_NOTE',
          idempotency_key: null,
          pricing_snapshot: {},
          inventory_deducted_at: null,
          inventory_restored_at: null,
          created_at: ts,
          updated_at: ts,
        },
      ],
      order_items: [
        {
          id: '99999999-9999-4999-8999-ccccccccccc1',
          restaurant_id: IDS.tenantB,
          order_id: IDS.orderB1,
          menu_item_id: IDS.itemBCurry,
          item_name_snapshot: 'Secret Coastal Curry',
          quantity: 1,
          voided_quantity: 0,
          void_status: 'ACTIVE',
          unit_price_snapshot_paise: 45000,
          customization_snapshot: [],
          special_instructions: null,
          total_price_paise: 45000,
          created_at: ts,
        },
      ],
      order_status_history: [],
      order_idempotency_keys: [],
      payments: [],
      receipts: [
        {
          id: IDS.receiptB1,
          restaurant_id: IDS.tenantB,
          order_id: IDS.orderB1,
          customer_id: null,
          receipt_number: 'RCP-200-COASTAL',
          document_type: 'PAYMENT_RECEIPT',
          snapshot_data: {
            restaurant: { name: 'Coastal Kitchen', address: '10 Beach Road', phone: '+919000000002', currency: 'INR' },
            order: { id: IDS.orderB1, orderNumber: 200, tableNumber: 'B1', createdAt: ts },
            customer: {},
            items: [{ name: 'Secret Coastal Curry', quantity: 1, unitPricePaise: 45000, totalPricePaise: 45000 }],
            financials: { subtotalPaise: 45000, taxPaise: 2250, taxRatePercent: 5, serviceChargePaise: 0, serviceChargePercent: 0, discountPaise: 0, totalPaise: 47250, paidPaise: 47250, paymentMethod: 'CASH', paymentStatus: 'SUCCESS' },
          },
          storage_path: null,
          generated_at: ts,
          created_at: ts,
        },
      ],
      feedback: [
        {
          id: IDS.feedbackB1,
          restaurant_id: IDS.tenantB,
          order_id: IDS.orderB1,
          customer_id: null,
          guest_session_id: 'coastal-guest-1',
          overall_rating: 5,
          food_rating: 5,
          service_rating: 5,
          wait_time_rating: 5,
          review: 'TENANT_B_SECRET_FEEDBACK',
          is_complaint: false,
          edit_count: 0,
          created_at: ts,
          updated_at: ts,
        },
      ],
      alerts: [],
      notifications: [],
      staff_audit_logs: [],
      preparation_stations: [],
      preparation_station_members: [],
      preparation_station_tickets: [],
      preparation_station_ticket_items: [],
      order_item_voids: [],
      support_requests: [],
      support_request_events: [],
      recipes: [],
      recipe_ingredients: [],
      inventory: [],
      promo_codes: [],
      promo_code_redemptions: [],
      receipt_email_deliveries: [],
    },
  };
}

let db = createInitialDb();

function parseFilterValue(raw) {
  if (raw === 'null') return null;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return raw;
}

function validateFilterExpression(column, expr) {
  if (!column || typeof expr !== 'string' || expr.length === 0) {
    throw new Error(`Invalid PostgREST filter expression for column "${column}": "${expr}"`);
  }
  if (expr.startsWith('not.')) {
    return validateFilterExpression(column, expr.slice(4));
  }
  if (
    expr.startsWith('eq.') ||
    expr.startsWith('neq.') ||
    expr.startsWith('is.') ||
    (expr.startsWith('in.(') && expr.endsWith(')')) ||
    expr.startsWith('gt.') ||
    expr.startsWith('gte.') ||
    expr.startsWith('lt.') ||
    expr.startsWith('lte.')
  ) {
    return;
  }
  throw new Error(`Unsupported PostgREST filter expression for column "${column}": "${expr}"`);
}

function validateOrExpression(expr) {
  const parts = splitTopLevelCommas(expr);
  if (parts.length === 0) {
    throw new Error(`Invalid empty PostgREST or() expression: "${expr}"`);
  }
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) {
      throw new Error(`Invalid empty branch in PostgREST or() expression: "${expr}"`);
    }
    if (trimmed.startsWith('and(') && trimmed.endsWith(')')) {
      const subs = splitTopLevelCommas(trimmed.slice(4, -1));
      if (subs.length === 0) {
        throw new Error(`Invalid empty PostgREST and() expression: "${trimmed}"`);
      }
      for (const rawSub of subs) {
        const sub = rawSub.trim();
        const idx = sub.indexOf('.');
        if (idx <= 0) {
          throw new Error(`Invalid PostgREST and() filter expression: "${sub}"`);
        }
        validateFilterExpression(sub.slice(0, idx), sub.slice(idx + 1));
      }
      continue;
    }
    const idx = trimmed.indexOf('.');
    if (idx <= 0) {
      throw new Error(`Invalid PostgREST or() filter expression: "${trimmed}"`);
    }
    validateFilterExpression(trimmed.slice(0, idx), trimmed.slice(idx + 1));
  }
}

function matchSingleCondition(row, column, expr) {
  const value = row[column];
  if (expr.startsWith('not.')) {
    return !matchSingleCondition(row, column, expr.slice(4));
  }
  if (expr.startsWith('eq.')) {
    return String(value) === expr.slice(3);
  }
  if (expr.startsWith('neq.')) {
    return String(value) !== expr.slice(4);
  }
  if (expr.startsWith('is.')) {
    const target = parseFilterValue(expr.slice(3));
    return target === null ? value === null || value === undefined : value === target;
  }
  if (expr.startsWith('in.(') && expr.endsWith(')')) {
    const list = expr
      .slice(4, -1)
      .split(',')
      .map((item) => item.trim().replace(/^"(.*)"$/, '$1'))
      .filter(Boolean);
    return list.includes(String(value));
  }
  if (expr.startsWith('gt.')) {
    return String(value ?? '') > expr.slice(3);
  }
  if (expr.startsWith('gte.')) {
    return String(value ?? '') >= expr.slice(4);
  }
  if (expr.startsWith('lt.')) {
    return String(value ?? '') < expr.slice(3);
  }
  if (expr.startsWith('lte.')) {
    return String(value ?? '') <= expr.slice(4);
  }
  throw new Error(`Unsupported PostgREST filter expression for column "${column}": "${expr}"`);
}

function splitTopLevelCommas(expr) {
  const out = [];
  let depth = 0;
  let current = '';
  for (const ch of expr) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      out.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current) out.push(current);
  return out;
}

function matchOrExpr(row, expr) {
  return splitTopLevelCommas(expr).some((part) => {
    const trimmed = part.trim();
    if (trimmed.startsWith('and(') && trimmed.endsWith(')')) {
      return splitTopLevelCommas(trimmed.slice(4, -1)).every((rawSub) => {
        const sub = rawSub.trim();
        const idx = sub.indexOf('.');
        if (idx <= 0) {
          throw new Error(`Invalid PostgREST and() filter expression: "${sub}"`);
        }
        return matchSingleCondition(row, sub.slice(0, idx), sub.slice(idx + 1));
      });
    }
    const idx = trimmed.indexOf('.');
    if (idx <= 0) {
      throw new Error(`Invalid PostgREST or() filter expression: "${trimmed}"`);
    }
    return matchSingleCondition(row, trimmed.slice(0, idx), trimmed.slice(idx + 1));
  });
}

function applyQuery(rows, searchParams) {
  let out = [...rows];
  for (const [key, val] of searchParams.entries()) {
    if (['select', 'order', 'limit', 'offset', 'on_conflict'].includes(key)) continue;
    if (key === 'or') {
      const inner = val.startsWith('(') && val.endsWith(')') ? val.slice(1, -1) : val;
      validateOrExpression(inner);
      out = out.filter((r) => matchOrExpr(r, inner));
      continue;
    }
    validateFilterExpression(key, val);
    out = out.filter((r) => matchSingleCondition(r, key, val));
  }
  const orderParam = searchParams.get('order');
  if (orderParam) {
    const clauses = orderParam.split(',').map((c) => {
      const [col, dir] = c.split('.');
      return { col, desc: dir === 'desc' };
    });
    out.sort((a, b) => {
      for (const { col, desc } of clauses) {
        const av = a[col];
        const bv = b[col];
        if (av === bv) continue;
        if (av === null || av === undefined) return 1;
        if (bv === null || bv === undefined) return -1;
        const cmp = typeof av === 'number' && typeof bv === 'number'
          ? av - bv
          : String(av).localeCompare(String(bv));
        return desc ? -cmp : cmp;
      }
      return 0;
    });
  }
  const offset = Number(searchParams.get('offset') || 0);
  if (offset > 0) out = out.slice(offset);
  const limitRaw = searchParams.get('limit');
  if (limitRaw !== null) out = out.slice(0, Number(limitRaw));
  return out;
}

function rpcError(res, message) {
  res.statusCode = 400;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ code: 'P0001', message, details: null, hint: null }));
}

function handleRpc(name, body, res) {
  const send = (payload) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(payload));
  };

  if (name === 'rpc_resolve_table_qr_session') {
    const restaurant = db.tables.restaurants.find(
      (r) => r.slug === body.p_restaurant_slug && r.is_active
    );
    if (!restaurant) return rpcError(res, 'RESTRO_ERR:404:Invalid or inactive table QR code.');
    const table = db.tables.restaurant_tables.find(
      (t) =>
        t.restaurant_id === restaurant.id &&
        t.qr_token === body.p_qr_token &&
        t.is_active &&
        !t.qr_revoked_at
    );
    if (!table) return rpcError(res, 'RESTRO_ERR:404:Invalid or inactive table QR code.');

    let session = db.tables.table_sessions.find((s) => s.table_id === table.id && s.status === 'ACTIVE');
    const ts = nowIso();
    if (!session) {
      session = {
        id: randomUUID(),
        restaurant_id: restaurant.id,
        table_id: table.id,
        status: 'ACTIVE',
        opened_at: ts,
        closed_at: null,
        created_at: ts,
        updated_at: ts,
      };
      db.tables.table_sessions.push(session);
    }

    let participant = db.tables.table_session_participants.find(
      (p) =>
        p.table_session_id === session.id &&
        ((body.p_customer_id && p.customer_id === body.p_customer_id) ||
          (body.p_guest_session_id && p.guest_session_id === body.p_guest_session_id))
    );
    if (!participant) {
      participant = {
        id: randomUUID(),
        restaurant_id: restaurant.id,
        table_session_id: session.id,
        customer_id: body.p_customer_id ?? null,
        guest_session_id: body.p_guest_session_id ?? null,
        display_name: body.p_display_name || 'Guest Diner',
        joined_at: ts,
      };
      db.tables.table_session_participants.push(participant);
    }
    return send({ session, participant });
  }

  if (name === 'rpc_complete_pin_login') {
    const member = db.tables.restaurant_members.find(
      (m) => m.id === body.p_member_id && m.restaurant_id === body.p_restaurant_id
    );
    if (!member || member.status !== 'ACTIVE' || !member.pin_hash) {
      return send({ outcome: 'UNAVAILABLE' });
    }
    if (member.pin_locked_until && new Date(member.pin_locked_until).getTime() > Date.now()) {
      return send({ outcome: 'LOCKED' });
    }
    member.pin_failed_attempts = 0;
    member.pin_locked_until = null;
    member.last_active_at = nowIso();
    db.tables.staff_pin_sessions.push({
      id: randomUUID(),
      restaurant_id: body.p_restaurant_id,
      member_id: body.p_member_id,
      device_id: body.p_device_id,
      token_hash: body.p_token_hash,
      expires_at: body.p_expires_at,
      revoked_at: null,
      created_at: nowIso(),
    });
    db.tables.staff_audit_logs.push({
      id: randomUUID(),
      restaurant_id: body.p_restaurant_id,
      actor_user_id: body.p_user_id,
      actor_member_id: body.p_member_id,
      action: 'PIN_LOGIN_SUCCESS',
      entity_type: 'staff_pin_session',
      entity_id: body.p_member_id,
      metadata: { deviceId: body.p_device_id },
      ip_address: body.p_ip_address ?? null,
      created_at: nowIso(),
    });
    return send({ outcome: 'COMPLETED' });
  }

  if (name === 'rpc_record_pin_login_failure') {
    const member = db.tables.restaurant_members.find(
      (m) => m.id === body.p_member_id && m.restaurant_id === body.p_restaurant_id
    );
    if (!member || member.status !== 'ACTIVE' || !member.pin_hash) {
      return send({ outcome: 'UNAVAILABLE', failed_attempts: 0 });
    }
    member.pin_failed_attempts = (member.pin_failed_attempts || 0) + 1;
    const max = body.p_max_attempts || 5;
    if (member.pin_failed_attempts >= max) {
      member.pin_locked_until = new Date(Date.now() + (body.p_lock_minutes || 15) * 60_000).toISOString();
      return send({ outcome: 'LOCKED_NOW', failed_attempts: member.pin_failed_attempts });
    }
    return send({ outcome: 'RECORDED', failed_attempts: member.pin_failed_attempts });
  }

  if (name === 'rpc_place_customer_order_with_pricing_snapshot' || name === 'rpc_place_customer_order') {
    const actorKey = body.p_customer_id
      ? `customer:${body.p_customer_id}`
      : body.p_guest_session_id
      ? `guest:${body.p_guest_session_id}`
      : `session:${body.p_table_session_id}`;

    if (body.p_idempotency_key) {
      const existing = db.tables.order_idempotency_keys.find(
        (k) =>
          k.restaurant_id === body.p_restaurant_id &&
          k.table_session_id === body.p_table_session_id &&
          k.actor_key === actorKey &&
          k.idempotency_key === body.p_idempotency_key
      );
      if (existing) {
        if (existing.payload_hash !== body.p_payload_hash) {
          return rpcError(res, 'RESTRO_ERR:409:Idempotency key cannot be reused with different order details.');
        }
        const order = db.tables.orders.find((o) => o.id === existing.order_id);
        return send({ order, lowStockTriggered: [], idempotentReplay: true });
      }
    }

    const ts = nowIso();
    const orderNumber = (db.orderSeq[body.p_restaurant_id] || 100) + 1;
    db.orderSeq[body.p_restaurant_id] = orderNumber;
    const order = {
      id: randomUUID(),
      restaurant_id: body.p_restaurant_id,
      table_id: body.p_table_id,
      table_session_id: body.p_table_session_id,
      customer_id: body.p_customer_id ?? null,
      guest_session_id: body.p_guest_session_id ?? null,
      order_number: orderNumber,
      status: body.p_initial_status || 'PLACED',
      subtotal_paise: body.p_subtotal_paise,
      tax_amount_paise: body.p_tax_amount_paise,
      service_charge_paise: body.p_service_charge_paise,
      discount_amount_paise: body.p_discount_amount_paise,
      total_amount_paise: body.p_total_amount_paise,
      payment_status: 'PENDING',
      preferred_payment_method: body.p_payment_method,
      special_instructions: body.p_special_instructions ?? null,
      idempotency_key: body.p_idempotency_key ?? null,
      pricing_snapshot: body.p_pricing_snapshot ?? {},
      inventory_deducted_at: null,
      inventory_restored_at: null,
      created_at: ts,
      updated_at: ts,
    };
    db.tables.orders.push(order);

    for (const item of body.p_items || []) {
      db.tables.order_items.push({
        id: randomUUID(),
        restaurant_id: body.p_restaurant_id,
        order_id: order.id,
        menu_item_id: item.menuItemId,
        item_name_snapshot: item.itemNameSnapshot,
        quantity: item.quantity,
        voided_quantity: 0,
        void_status: 'ACTIVE',
        unit_price_snapshot_paise: item.unitPriceSnapshotPaise,
        customization_snapshot: item.customizations ?? [],
        special_instructions: item.specialInstructions ?? null,
        total_price_paise: item.totalPricePaise,
        created_at: ts,
      });
    }

    db.tables.order_status_history.push({
      id: randomUUID(),
      restaurant_id: body.p_restaurant_id,
      order_id: order.id,
      previous_status: null,
      new_status: order.status,
      changed_by: body.p_customer_id ?? null,
      notes: 'Order placed',
      created_at: ts,
    });

    db.tables.payments.push({
      id: randomUUID(),
      restaurant_id: body.p_restaurant_id,
      order_id: order.id,
      split_participant_id: null,
      amount_paise: order.total_amount_paise,
      refunded_amount_paise: 0,
      method: body.p_payment_method,
      status: 'PENDING',
      provider: body.p_payment_method === 'CASH' ? 'CASH' : 'RAZORPAY',
      confirmed_by: null,
      confirmed_at: null,
      created_at: ts,
      updated_at: ts,
    });

    if (body.p_idempotency_key) {
      db.tables.order_idempotency_keys.push({
        id: randomUUID(),
        restaurant_id: body.p_restaurant_id,
        table_session_id: body.p_table_session_id,
        actor_key: actorKey,
        idempotency_key: body.p_idempotency_key,
        payload_hash: body.p_payload_hash,
        status: 'COMPLETED',
        order_id: order.id,
        expires_at: new Date(Date.now() + (body.p_ttl_seconds || 86400) * 1000).toISOString(),
        created_at: ts,
        updated_at: ts,
      });
    }

    return send({ order, lowStockTriggered: [], idempotentReplay: false });
  }

  if (name === 'rpc_transition_order_status') {
    const order = db.tables.orders.find(
      (o) => o.id === body.p_order_id && o.restaurant_id === body.p_restaurant_id
    );
    if (!order) return rpcError(res, 'RESTRO_ERR:404:Order not found.');
    if (order.status !== body.p_expected_status) {
      return rpcError(res, 'RESTRO_ERR:409:Order status changed concurrently. Refresh and try again.');
    }
    const prev = order.status;
    const ts = nowIso();
    order.status = body.p_next_status;
    order.updated_at = ts;
    db.tables.order_status_history.push({
      id: randomUUID(),
      restaurant_id: body.p_restaurant_id,
      order_id: order.id,
      previous_status: prev,
      new_status: body.p_next_status,
      changed_by: body.p_actor_user_id ?? null,
      notes: body.p_notes ?? null,
      created_at: ts,
    });
    db.tables.staff_audit_logs.push({
      id: randomUUID(),
      restaurant_id: body.p_restaurant_id,
      actor_user_id: body.p_actor_user_id,
      actor_member_id: body.p_actor_member_id,
      action: `ORDER_STATUS_${body.p_next_status}`,
      entity_type: 'order',
      entity_id: order.id,
      metadata: { orderNumber: order.order_number, from: prev, to: body.p_next_status },
      ip_address: body.p_ip_address ?? null,
      created_at: ts,
    });
    const table = db.tables.restaurant_tables.find((t) => t.id === order.table_id);
    return send({ order, tableNumber: table?.table_number ?? '—', lowStockTriggered: [] });
  }

  if (name === 'rpc_confirm_cash_payment') {
    const order = db.tables.orders.find(
      (o) => o.id === body.p_order_id && o.restaurant_id === body.p_restaurant_id
    );
    if (!order) return rpcError(res, 'RESTRO_ERR:404:Order not found.');
    if (order.status === 'CANCELLED') return rpcError(res, 'RESTRO_ERR:409:Cannot confirm cash for cancelled order.');
    if (order.payment_status === 'SUCCESS') return rpcError(res, 'RESTRO_ERR:409:Order already paid.');
    const ts = nowIso();
    const amount = body.p_collected_amount_paise ?? order.total_amount_paise;
    let payment = db.tables.payments.find(
      (p) => p.order_id === order.id && p.status === 'PENDING' && p.method === 'CASH'
    );
    if (payment) {
      payment.status = 'SUCCESS';
      payment.amount_paise = amount;
      payment.confirmed_by = body.p_actor_user_id;
      payment.confirmed_at = ts;
      payment.updated_at = ts;
    } else {
      payment = {
        id: randomUUID(),
        restaurant_id: order.restaurant_id,
        order_id: order.id,
        split_participant_id: null,
        amount_paise: amount,
        refunded_amount_paise: 0,
        method: 'CASH',
        status: 'SUCCESS',
        provider: 'CASH',
        confirmed_by: body.p_actor_user_id,
        confirmed_at: ts,
        created_at: ts,
        updated_at: ts,
      };
      db.tables.payments.push(payment);
    }
    const settled = db.tables.payments
      .filter((p) => p.order_id === order.id && p.status === 'SUCCESS')
      .reduce((sum, p) => sum + p.amount_paise, 0);
    if (settled >= order.total_amount_paise) {
      order.payment_status = 'SUCCESS';
    }
    order.updated_at = ts;
    db.tables.staff_audit_logs.push({
      id: randomUUID(),
      restaurant_id: order.restaurant_id,
      actor_user_id: body.p_actor_user_id,
      actor_member_id: body.p_actor_member_id,
      action: 'PAYMENT_CASH_CONFIRMED',
      entity_type: 'order',
      entity_id: order.id,
      metadata: { orderNumber: order.order_number, amountPaise: amount },
      ip_address: body.p_ip_address ?? null,
      created_at: ts,
    });
    return send({ order, payment });
  }

  if (name === 'rpc_update_menu_item') {
    const item = db.tables.menu_items.find(
      (m) => m.id === body.p_item_id && m.restaurant_id === body.p_restaurant_id && !m.is_archived
    );
    if (!item) return rpcError(res, 'RESTRO_ERR:404:Menu item not found.');
    if (
      body.p_expected_updated_at !== null &&
      body.p_expected_updated_at !== undefined &&
      item.updated_at !== body.p_expected_updated_at
    ) {
      return rpcError(
        res,
        'RESTRO_ERR:409:This menu item was changed by another staff member since you loaded it. Refresh to review the latest values before saving.'
      );
    }
    const prevMs = Date.parse(item.updated_at);
    const nextUpdatedAt = new Date(
      Number.isFinite(prevMs) ? Math.max(Date.now(), prevMs + 1) : Date.now()
    ).toISOString();
    const patch = {
      name: body.p_name !== null && body.p_name !== undefined ? body.p_name : item.name,
      description: body.p_update_description ? body.p_description : item.description,
      price_paise: body.p_price_paise !== null && body.p_price_paise !== undefined ? body.p_price_paise : item.price_paise,
      is_available: body.p_is_available !== null && body.p_is_available !== undefined ? body.p_is_available : item.is_available,
      is_popular: body.p_is_popular !== null && body.p_is_popular !== undefined ? body.p_is_popular : item.is_popular,
      is_recommended: body.p_is_recommended !== null && body.p_is_recommended !== undefined ? body.p_is_recommended : item.is_recommended,
      prep_time_minutes: body.p_prep_time_minutes !== null && body.p_prep_time_minutes !== undefined ? body.p_prep_time_minutes : item.prep_time_minutes,
      category_id: body.p_category_id !== null && body.p_category_id !== undefined ? body.p_category_id : item.category_id,
      availability_windows: body.p_update_availability_windows ? body.p_availability_windows : item.availability_windows,
      updated_at: nextUpdatedAt,
    };
    Object.assign(item, patch);
    db.tables.staff_audit_logs.push({
      id: randomUUID(),
      restaurant_id: body.p_restaurant_id,
      actor_user_id: body.p_actor_user_id,
      actor_member_id: body.p_actor_member_id,
      action: 'MENU_ITEM_UPDATED',
      entity_type: 'menu_item',
      entity_id: item.id,
      metadata: { name: item.name, isAvailable: item.is_available, pricePaise: item.price_paise },
      ip_address: body.p_ip_address ?? null,
      created_at: nowIso(),
    });
    const customizations = db.tables.menu_item_customizations.filter((c) => c.menu_item_id === item.id);
    return send({ item, customizations });
  }

  console.error(`[e2e backend] Unhandled RPC: ${name}`);
  return rpcError(res, `RPC not mocked in tests/e2e/backend.mjs: ${name}`);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');

  if (url.pathname === '/health') {
    res.setHeader('content-type', 'text/plain');
    return res.end('ok');
  }

  // Realtime WebSockets are not used in the deterministic test double;
  // refuse cleanly so clients fall back to polling without dangling sockets.
  if (url.pathname.startsWith('/realtime/v1/')) {
    res.statusCode = 404;
    res.setHeader('content-type', 'application/json');
    res.setHeader('connection', 'close');
    return res.end(JSON.stringify({ message: 'Realtime disabled in E2E backend' }));
  }

  // Test control plane endpoints (never used by the app itself)
  if (url.pathname === '/__e2e/reset' && req.method === 'POST') {
    db = createInitialDb();
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ ok: true }));
  }
  if (url.pathname === '/__e2e/state' && req.method === 'GET') {
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ ids: IDS, tables: db.tables, storedFiles: Array.from(db.storage.keys()) }));
  }

  // Storage endpoints for receipt PDF persistence
  if (url.pathname.startsWith('/storage/v1/object/sign/')) {
    const objectPath = url.pathname.replace('/storage/v1/object/sign/', '');
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ signedURL: `/storage/v1/object/public/${objectPath}?token=e2e-stub` }));
  }
  if (url.pathname.startsWith('/storage/v1/object/') && (req.method === 'POST' || req.method === 'PUT')) {
    const objectPath = url.pathname.replace('/storage/v1/object/', '');
    const raw = await readBody(req);
    db.storage.set(objectPath, raw.length);
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ Key: objectPath }));
  }

  // RPC dispatch
  if (url.pathname.startsWith('/rest/v1/rpc/') && req.method === 'POST') {
    const fnName = url.pathname.replace('/rest/v1/rpc/', '');
    const raw = await readBody(req);
    const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
    return handleRpc(fnName, body, res);
  }

  // PostgREST table endpoints
  if (url.pathname.startsWith('/rest/v1/')) {
    const tableName = url.pathname.replace('/rest/v1/', '');
    const rows = db.tables[tableName];
    if (!rows) {
      res.statusCode = 404;
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ message: `Table not mocked: ${tableName}` }));
    }

    const wantObject = Boolean(req.headers.accept?.includes('vnd.pgrst.object'));
    const prefer = String(req.headers.prefer || '');

    const sendFilterError = (err) => {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[e2e backend] ${message}`);
      res.statusCode = 400;
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ code: 'PGRST100', message }));
    };

    if (req.method === 'GET' || req.method === 'HEAD') {
      let matched;
      try {
        matched = applyQuery(rows, url.searchParams);
      } catch (err) {
        return sendFilterError(err);
      }
      if (prefer.includes('count=exact')) {
        res.setHeader('content-range', matched.length ? `0-${matched.length - 1}/${matched.length}` : '*/0');
      }
      if (wantObject && matched.length === 0) {
        res.statusCode = 406;
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ code: 'PGRST116', message: 'The result contains 0 rows' }));
      }
      res.setHeader('content-type', 'application/json');
      if (req.method === 'HEAD') return res.end();
      return res.end(JSON.stringify(wantObject ? matched[0] : matched));
    }

    const raw = await readBody(req);
    const payload = raw.length ? JSON.parse(raw.toString('utf8')) : {};

    if (req.method === 'POST') {
      const items = Array.isArray(payload) ? payload : [payload];
      const inserted = items.map((item) => {
        const ts = nowIso();
        const row = {
          id: item.id || randomUUID(),
          created_at: item.created_at || ts,
          updated_at: item.updated_at || ts,
          ...item,
        };
        rows.push(row);
        return row;
      });
      res.statusCode = 201;
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify(wantObject ? inserted[0] : inserted));
    }

    if (req.method === 'PATCH') {
      let matched;
      try {
        matched = applyQuery(rows, url.searchParams);
      } catch (err) {
        return sendFilterError(err);
      }
      for (const row of matched) Object.assign(row, payload);
      if (wantObject && matched.length === 0) {
        res.statusCode = 406;
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ code: 'PGRST116', message: 'The result contains 0 rows' }));
      }
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify(wantObject ? matched[0] : matched));
    }

    if (req.method === 'DELETE') {
      let matched;
      try {
        matched = applyQuery(rows, url.searchParams);
      } catch (err) {
        return sendFilterError(err);
      }
      const matchedIds = new Set(matched);
      db.tables[tableName] = rows.filter((r) => !matchedIds.has(r));
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify(wantObject ? matched[0] : matched));
    }
  }

  console.error(`[e2e backend] Unhandled request: ${req.method} ${req.url}`);
  res.statusCode = 404;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ message: 'Not mocked in tests/e2e/backend.mjs' }));
});

server.on('upgrade', (_req, socket) => {
  socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
  socket.destroy();
});

server.listen(Number(process.env.PORT || 3201), '127.0.0.1');
