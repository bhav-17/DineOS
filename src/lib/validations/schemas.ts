import { z } from 'zod';
import { validateAvailabilitySchedule, type Weekday } from '@/services/menu/availability';

export const slugRegex = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const registerRestaurantSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name must be at least 2 characters').max(120),
  restaurantName: z.string().trim().min(2, 'Restaurant name must be at least 2 characters').max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(3, 'Slug must be at least 3 characters')
    .max(60)
    .regex(slugRegex, 'Slug may only contain lowercase letters, numbers, and hyphens'),
  address: z.string().trim().min(5, 'Address is required').max(300),
  phone: z.string().trim().min(7, 'Valid phone number is required').max(25),
  email: z.string().trim().email('Invalid email').optional().or(z.literal('')),
  currency: z.string().trim().min(3).max(6).default('INR'),
  timezone: z.string().trim().min(2).max(64).default('Asia/Kolkata'),
  restaurantType: z.enum(['DINE_IN', 'CAFE', 'QSR', 'BAR', 'FINE_DINING', 'CLOUD_KITCHEN']).default('DINE_IN'),
  taxRatePercent: z.coerce.number().min(0).max(50).default(5),
  serviceChargePercent: z.coerce.number().min(0).max(30).default(0),
});

export const languageConfigSchema = z.object({
  defaultLocale: z.enum(['en', 'hi', 'es']),
  supportedLocales: z.array(z.enum(['en', 'hi', 'es'])).min(1).max(3)
    .refine((values) => new Set(values).size === values.length, 'Duplicate languages are not allowed'),
}).refine((value) => value.supportedLocales.includes(value.defaultLocale), {
  message: 'Default language must be enabled',
});

export const menuTranslationsSchema = z.object({
  en: z.object({ name: z.string().trim().max(120).optional(), description: z.string().trim().max(500).optional(), groupName: z.string().trim().max(60).optional() }).optional(),
  hi: z.object({ name: z.string().trim().max(120).optional(), description: z.string().trim().max(500).optional(), groupName: z.string().trim().max(60).optional() }).optional(),
  es: z.object({ name: z.string().trim().max(120).optional(), description: z.string().trim().max(500).optional(), groupName: z.string().trim().max(60).optional() }).optional(),
}).strict();

export const menuTranslationUpdateSchema = z.object({
  kind: z.enum(['category', 'item', 'customization']),
  id: z.string().uuid(),
  translations: menuTranslationsSchema,
});

export const restaurantSettingsSchema = z.object({
  name: z.string().trim().min(2).max(120),
  address: z.string().trim().min(5).max(300),
  phone: z.string().trim().min(7).max(25),
  email: z.string().trim().email().nullable().optional().or(z.literal('')),
  logoUrl: z.string().url().nullable().optional().or(z.literal('')),
  coverImageUrl: z.string().url().nullable().optional().or(z.literal('')),
  currency: z.string().trim().min(3).max(6),
  timezone: z.string().trim().min(2).max(64),
  restaurantType: z.string().trim().min(2).max(40),
  openingHours: z.record(z.string(), z.string()),
  taxConfig: z.object({
    taxRatePercent: z.coerce.number().min(0).max(50),
    serviceChargePercent: z.coerce.number().min(0).max(30),
    gstin: z.string().trim().max(20).nullable().optional().or(z.literal('')),
    legalName: z.string().trim().max(150).nullable().optional().or(z.literal('')),
    cgstPercent: z.coerce.number().min(0).max(25).optional(),
    sgstPercent: z.coerce.number().min(0).max(25).optional(),
    pricesIncludeTax: z.boolean().optional(),
    serviceChargeApplyAfterDiscount: z.boolean().optional(),
    discountRules: z.array(z.object({
      id: z.string().trim().min(1).max(80),
      label: z.string().trim().min(1).max(80),
      enabled: z.boolean(),
      type: z.enum(['PERCENTAGE', 'FIXED']),
      value: z.coerce.number().positive().max(100000000),
      priority: z.coerce.number().int().min(0).max(10000),
      startsAt: z.string().datetime().nullable().optional(),
      endsAt: z.string().datetime().nullable().optional(),
      minimumSubtotalPaise: z.coerce.number().int().nonnegative().optional(),
      menuItemIds: z.array(z.string().uuid()).max(100).optional(),
      categoryIds: z.array(z.string().uuid()).max(100).optional(),
      requiresCustomer: z.boolean().optional(),
    }).refine(rule => rule.type !== 'PERCENTAGE' || rule.value <= 100, {
      message: 'Percentage discounts cannot exceed 100%',
      path: ['value'],
    }).refine(rule => rule.type !== 'FIXED' || Number.isInteger(rule.value), {
      message: 'Fixed discounts must be whole paise',
      path: ['value'],
    }).refine(rule => !rule.startsAt || !rule.endsAt || new Date(rule.endsAt) > new Date(rule.startsAt), {
      message: 'Discount end time must be after its start time',
      path: ['endsAt'],
    })).max(20).optional(),
  }),
  paymentConfig: z.object({
    allowCash: z.boolean(),
    allowOnline: z.boolean(),
    upiId: z.string().trim().max(100).nullable().optional().or(z.literal('')),
    razorpayKeyId: z.string().trim().max(80).nullable().optional().or(z.literal('')),
    razorpayKeySecret: z.string().trim().max(120).optional(),
  }),
  languageConfig: languageConfigSchema.optional(),
  orderingPreferences: z.object({
    autoAcceptOrders: z.boolean(),
    allowGuestOrders: z.boolean(),
    enableGames: z.boolean(),
    autoOutOfStockOnZeroInventory: z.boolean(),
    overdueThresholdMinutes: z.coerce.number().int().min(3).max(120),
  }),
});

export const pricingRulesUpdateSchema = z.object({
  serviceChargePercent: z.coerce.number().min(0).max(30),
  serviceChargeApplyAfterDiscount: z.boolean(),
  discountRules: z.array(z.object({
    id: z.string().trim().min(1).max(80),
    label: z.string().trim().min(1).max(80),
    enabled: z.boolean(),
    type: z.enum(['PERCENTAGE', 'FIXED']),
    value: z.coerce.number().positive().max(100000000),
    priority: z.coerce.number().int().min(0).max(10000),
    startsAt: z.string().datetime().nullable().optional(),
    endsAt: z.string().datetime().nullable().optional(),
    minimumSubtotalPaise: z.coerce.number().int().nonnegative().optional(),
    menuItemIds: z.array(z.string().uuid()).max(100).optional(),
    categoryIds: z.array(z.string().uuid()).max(100).optional(),
    requiresCustomer: z.boolean().optional(),
  }).refine(rule => rule.type !== 'PERCENTAGE' || rule.value <= 100, {
    message: 'Percentage discounts cannot exceed 100%',
    path: ['value'],
  }).refine(rule => rule.type !== 'FIXED' || Number.isInteger(rule.value), {
    message: 'Fixed discounts must be whole paise',
    path: ['value'],
  }).refine(rule => !rule.startsAt || !rule.endsAt || new Date(rule.endsAt) > new Date(rule.startsAt), {
    message: 'Discount end time must be after its start time',
    path: ['endsAt'],
  })).max(20),
});

export const staffInviteSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Full name is required').max(120),
    email: z.string().trim().email('Valid email required').optional().or(z.literal('')),
    phone: z.string().trim().min(7).max(25).optional().or(z.literal('')),
    role: z.enum(['OWNER', 'MANAGER', 'WAITER', 'KITCHEN']),
    department: z.string().trim().max(80).optional().or(z.literal('')),
    assignedSection: z.string().trim().max(80).optional().or(z.literal('')),
    permissions: z.array(z.string()).default([]),
  })
  .refine((data) => Boolean(data.email || data.phone), {
    message: 'Either email or phone number is required',
  });

export const staffUpdateSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  role: z.enum(['OWNER', 'MANAGER', 'WAITER', 'KITCHEN']).optional(),
  department: z.string().trim().max(80).nullable().optional(),
  assignedSection: z.string().trim().max(80).nullable().optional(),
  permissions: z.array(z.string()).optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED', 'REVOKED']).optional(),
});

export const setStaffPinSchema = z.object({
  pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 numeric digits'),
});

export const pinLoginSchema = z.object({
  restaurantSlug: z.string().trim().min(2).max(60),
  memberId: z.string().uuid('Valid staff selection required'),
  pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits'),
  deviceId: z.string().trim().min(4).max(120).default('shared-terminal'),
});

export const createTableSchema = z.object({
  tableNumber: z.string().trim().min(1, 'Table number is required').max(24),
  section: z.string().trim().max(60).default('Main'),
  capacity: z.coerce.number().int().min(1).max(40).default(4),
});

export const updateTableSchema = z.object({
  tableNumber: z.string().trim().min(1).max(24).optional(),
  section: z.string().trim().max(60).optional(),
  capacity: z.coerce.number().int().min(1).max(40).optional(),
  isActive: z.boolean().optional(),
  assignedWaiterId: z.string().uuid().nullable().optional(),
});

export const placeOrderItemSchema = z.object({
  menuItemId: z.string().uuid('Valid menu item required'),
  quantity: z.coerce.number().int().min(1).max(50),
  customizationIds: z.array(z.string().uuid()).default([]),
  specialInstructions: z.string().trim().max(250).optional(),
});

export const idempotencyKeyRegex = /^[A-Za-z0-9:_-]+$/;

export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(8, 'Idempotency key must be at least 8 characters')
  .max(128, 'Idempotency key may not exceed 128 characters')
  .regex(
    idempotencyKeyRegex,
    'Idempotency key may only contain letters, numbers, colons, hyphens, and underscores'
  );

export const placeOrderSchema = z.object({
  items: z.array(placeOrderItemSchema).min(1, 'Cart cannot be empty').max(50),
  specialInstructions: z.string().trim().max(500).optional(),
  paymentMethod: z.enum(['CASH', 'UPI']).default('CASH'),
  idempotencyKey: idempotencyKeySchema.optional(),
});

export const updateOrderStatusSchema = z.object({
  status: z.enum(['ACCEPTED', 'PREPARING', 'READY', 'SERVED', 'COMPLETED', 'CANCELLED']),
  notes: z.string().trim().max(300).optional(),
});

export const confirmCashPaymentSchema = z.object({
  collectedAmountPaise: z.coerce.number().int().positive().optional(),
  notes: z.string().trim().max(300).optional(),
});

export const customerRequestSchema = z.object({
  type: z.enum(['CALL_WAITER', 'BILL_REQUEST']),
  note: z.string().trim().max(240).optional(),
});

export const alertActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('ACKNOWLEDGE'),
  }),
  z.object({
    action: z.literal('RESOLVE'),
  }),
  z.object({
    action: z.literal('ASSIGN'),
    assigneeUserId: z.string().uuid('Valid assignee user ID required'),
    expectedAssigneeId: z
      .string()
      .uuid('Valid expected assignee user ID required')
      .nullable(),
  }),
]);

export const createSupportRequestSchema = z.object({
  category: z.enum(['MISSING_ITEM', 'INCORRECT_ITEM', 'DELAY', 'PAYMENT', 'OTHER']),
  description: z.string().trim().min(1, 'Describe the problem').max(500),
  idempotencyKey: idempotencyKeySchema,
});

const supportRequestVersion = z.number().int().positive();
export const supportRequestActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('ASSIGN'),
    expectedVersion: supportRequestVersion,
    assigneeUserId: z.string().uuid('Valid assignee user ID required'),
  }),
  z.object({
    action: z.enum(['RESPOND', 'ADD_NOTE']),
    expectedVersion: supportRequestVersion,
    message: z.string().trim().min(1, 'Enter a message').max(1000),
  }),
  z.object({
    action: z.literal('RESOLVE'),
    expectedVersion: supportRequestVersion,
    message: z.string().trim().max(1000).optional(),
  }),
  z.object({ action: z.literal('REOPEN'), expectedVersion: supportRequestVersion }),
]);

export const customerProfileUpdateSchema = z.object({
  fullName: z.string().trim().min(2, 'Name must be at least 2 characters').max(120),
  phone: z.string().trim().min(7).max(25).optional().or(z.literal('')),
});

export const menuCategorySchema = z.object({
  name: z.string().trim().min(2, 'Category name is required').max(80),
  description: z.string().trim().max(240).optional().or(z.literal('')),
  displayOrder: z.coerce.number().int().min(0).default(0),
  isActive: z.boolean().default(true),
});

export const reorderCategoriesSchema = z.object({
  orderedIds: z.array(z.string().uuid()).min(1),
});

export const menuCustomizationInputSchema = z.object({
  groupName: z.string().trim().min(1).max(60),
  optionType: z.enum(['VARIANT', 'ADDON']),
  name: z.string().trim().min(1).max(80),
  priceDeltaPaise: z.coerce.number().int(),
  isRequired: z.boolean().default(false),
  maxSelections: z.coerce.number().int().min(1).max(20).default(1),
  isAvailable: z.boolean().default(true),
  displayOrder: z.coerce.number().int().min(0).default(0),
});

export const availabilityWindowSchema = z.object({
  day: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6)]) as z.ZodType<Weekday>,
  start: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  end: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
}).strict();

export const availabilityScheduleSchema = z.array(availabilityWindowSchema).min(1).max(56)
  .refine((windows) => validateAvailabilitySchedule(windows).valid, {
    message: 'Invalid or overlapping weekly schedule',
  }).nullable();

export const menuItemSchema = z.object({
  categoryId: z.string().uuid('Valid category required'),
  name: z.string().trim().min(2, 'Dish name is required').max(120),
  description: z.string().trim().max(500).optional().or(z.literal('')),
  pricePaise: z.coerce.number().int().min(0, 'Price must be non-negative'),
  imageUrl: z.string().trim().url('Valid image URL required').optional().or(z.literal('')),
  dietaryType: z.enum(['VEG', 'NON_VEG', 'EGG', 'VEGAN']).default('VEG'),
  prepTimeMinutes: z.coerce.number().int().min(0).max(240).default(15),
  availabilityWindows: availabilityScheduleSchema.optional(),
  isAvailable: z.boolean().default(true),
  isPopular: z.boolean().default(false),
  isRecommended: z.boolean().default(false),
  customizations: z.array(menuCustomizationInputSchema).optional(),
});

export const createBillSplitSchema = z.object({
  splitType: z.enum(['EQUAL', 'ITEM_BASED', 'CUSTOM']),
  participants: z
    .array(
      z.object({
        participantName: z.string().trim().min(1, 'Participant name required').max(80),
        amountDuePaise: z.coerce.number().int().positive().optional(),
        items: z
          .array(
            z.object({
              orderItemId: z.string().uuid(),
              quantityAllocated: z.coerce.number().positive(),
            })
          )
          .optional(),
      })
    )
    .min(2, 'At least 2 participants required to split a bill')
    .max(20),
});

export const createRazorpayOrderSchema = z.object({
  orderId: z.string().uuid('Valid order ID required'),
  splitParticipantId: z.string().uuid().optional(),
});

export const verifyRazorpayPaymentSchema = z.object({
  razorpayOrderId: z.string().min(4),
  razorpayPaymentId: z.string().min(4),
  razorpaySignature: z.string().min(16),
});

export const refundPaymentSchema = z.object({
  requestKey: z.string().uuid('Invalid refund request key'),
  amountPaise: z.coerce.number().int().positive('Refund amount must be positive'),
  reason: z.string().trim().min(3, 'Refund reason required').max(300),
});

export const createIngredientSchema = z.object({
  name: z.string().trim().min(2, 'Ingredient name is required').max(100),
  sku: z.string().trim().max(40).optional().or(z.literal('')),
  unit: z.string().trim().min(1, 'Unit is required').max(20),
  costPerUnitPaise: z.coerce.number().int().min(0).default(0),
  supplier: z.string().trim().max(120).optional().or(z.literal('')),
  initialQuantity: z.coerce.number().min(0).default(0),
  lowStockThreshold: z.coerce.number().min(0).default(0),
});

const stockQuantity = z
  .number()
  .min(0, 'A count cannot be negative')
  .max(999999999.999)
  .refine((value) => Math.abs(value * 1000 - Math.round(value * 1000)) < 0.0001, 'Use at most three decimal places');

export const createStocktakeSchema = z.object({
  requestId: z.string().uuid(),
  // Left out: count every active ingredient.
  ingredientIds: z.array(z.string().uuid()).min(1, 'Choose at least one ingredient').max(5000).optional(),
  notes: z.string().trim().max(500).optional(),
});

const stocktakeVersion = z.number().int().positive();
export const stocktakeActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('SAVE_COUNTS'),
    counts: z
      .array(
        z
          .object({
            lineId: z.string().uuid(),
            expectedVersion: stocktakeVersion,
            countedQuantity: stockQuantity.nullable().optional(),
            note: z.string().trim().max(300).nullable().optional(),
          })
          .refine((c) => c.countedQuantity !== undefined || c.note !== undefined, 'Nothing to save')
      )
      .min(1, 'Nothing to save')
      .max(5000)
      .refine((counts) => new Set(counts.map((c) => c.lineId)).size === counts.length, 'Each ingredient can only be saved once'),
  }),
  z.object({ action: z.enum(['SUBMIT', 'REOPEN', 'CANCEL']), expectedVersion: stocktakeVersion }),
  z.object({
    action: z.literal('POST'),
    expectedVersion: stocktakeVersion,
    confirmMaterialVariances: z.boolean().default(false),
  }),
]);
export type StocktakeAction = z.infer<typeof stocktakeActionSchema>;

export const adjustStockSchema = z
  .object({
    movementType: z.enum(['RESTOCK', 'ADJUSTMENT', 'WASTAGE']),
    quantityDelta: z.coerce.number().finite(),
    lowStockThreshold: z.coerce.number().min(0).optional(),
    notes: z.string().trim().max(300).optional(),
    wastageReason: z.enum([
      'SPOILAGE',
      'EXPIRY',
      'DAMAGE',
      'PREPARATION_ERROR',
      'OTHER',
    ]).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.quantityDelta === 0) {
      ctx.addIssue({ code: 'custom', path: ['quantityDelta'], message: 'Quantity must be greater than zero' });
    }
    if (value.movementType !== 'ADJUSTMENT' && value.quantityDelta < 0) {
      ctx.addIssue({ code: 'custom', path: ['quantityDelta'], message: 'Quantity must be positive' });
    }
    if (value.movementType === 'WASTAGE' && !value.wastageReason) {
      ctx.addIssue({ code: 'custom', path: ['wastageReason'], message: 'Select a wastage reason' });
    }
    if (value.movementType !== 'WASTAGE' && value.wastageReason) {
      ctx.addIssue({ code: 'custom', path: ['wastageReason'], message: 'Wastage reason is only valid for wastage movements' });
    }
  });

export const marginTargetSchema = z.object({
  targetCostPercent: z.number().finite().min(0).max(100),
}).strict();

export const upsertRecipeSchema = z.object({
  menuItemId: z.string().uuid('Valid menu item required'),
  instructions: z.string().trim().max(1000).optional().or(z.literal('')),
  ingredients: z.array(
    z.object({
      ingredientId: z.string().uuid(),
      quantityRequired: z.coerce.number().positive('Quantity must be greater than zero'),
      quantityUnit: z.string().trim().min(1).max(20).optional(),
    })
  ),
});

export const submitFeedbackSchema = z.object({
  orderId: z.string().uuid('Valid order ID required'),
  overallRating: z.coerce.number().int().min(1).max(5),
  foodRating: z.coerce.number().int().min(1).max(5),
  serviceRating: z.coerce.number().int().min(1).max(5),
  waitTimeRating: z.coerce.number().int().min(1).max(5),
  review: z.string().trim().max(1000).optional().or(z.literal('')),
  isComplaint: z.boolean().default(false),
});

export const createGameSchema = z.object({
  gameType: z.enum(['TIC_TAC_TOE', 'TRIVIA', 'ROCK_PAPER_SCISSORS', 'CONNECT_FOUR']),
  mode: z.enum(['SAME_TABLE', 'CROSS_TABLE']).default('SAME_TABLE'),
  invitedTableId: z.string().uuid().optional(),
  displayName: z.string().trim().min(1).max(40).optional(),
});

export const respondGameSchema = z.object({
  action: z.enum(['ACCEPT', 'DECLINE']),
  displayName: z.string().trim().min(1).max(40).optional(),
});

export const staffAuditLogActions = [
  'ALERT_ACKNOWLEDGED',
  'ALERT_ASSIGNED',
  'ALERT_RESOLVED',
  'CASH_PAYMENT_CONFIRMED',
  'INGREDIENT_CREATED',
  'INVENTORY_ADJUSTMENT',
  'INVENTORY_ORDER_CANCEL_RESTORE',
  'INVENTORY_ORDER_DEDUCTION',
  'INVENTORY_RESTOCK',
  'INVENTORY_WASTAGE',
  'MENU_CATEGORY_ARCHIVED',
  'MENU_CATEGORY_CREATED',
  'MENU_CATEGORY_UPDATED',
  'MENU_ITEM_ARCHIVED',
  'MENU_ITEM_CREATED',
  'MENU_ITEM_UPDATED',
  'ORDER_STATUS_ACCEPTED',
  'ORDER_STATUS_CANCELLED',
  'ORDER_STATUS_COMPLETED',
  'ORDER_STATUS_PLACED',
  'ORDER_STATUS_PREPARING',
  'ORDER_STATUS_READY',
  'ORDER_STATUS_SERVED',
  'PAYMENT_REFUNDED',
  'PIN_LOCKED',
  'PIN_LOGIN_FAILED',
  'PIN_LOGIN_SUCCESS',
  'RECIPE_UPSERTED',
  'RESTAURANT_CREATED_WITH_OWNER',
  'RESTAURANT_PRICING_RULES_UPDATED',
  'RESTAURANT_SETTINGS_UPDATED',
  'RESTAURANT_TAX_CONFIG_UPDATED',
  'SPLIT_CASH_CONFIRMED',
  'STAFF_INVITATION_ACCEPTED',
  'STAFF_INVITATION_CREATED',
  'STAFF_INVITATION_REVOKED',
  'STAFF_MEMBER_UPDATED',
  'STAFF_PIN_UPDATED',
  'STAFF_STATUS_ACTIVE',
  'STAFF_STATUS_INVITED',
  'STAFF_STATUS_REVOKED',
  'STAFF_STATUS_SUSPENDED',
  'SUPPORT_REQUEST_ASSIGNED',
  'SUPPORT_REQUEST_CREATED',
  'SUPPORT_REQUEST_NOTE_ADDED',
  'SUPPORT_REQUEST_REOPENED',
  'SUPPORT_REQUEST_RESOLVED',
  'SUPPORT_REQUEST_RESPONDED',
  'TABLE_CREATED',
  'TABLE_QR_REGENERATED',
  'TABLE_SESSION_CLOSED',
  'TABLE_SESSION_TRANSFERRED',
  'TABLE_UPDATED',
  'USER_LOGIN_PASSWORD',
] as const;

const auditLogDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates must use YYYY-MM-DD format')
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, 'Invalid calendar date');

export const staffAuditLogQuerySchema = z
  .object({
    from: auditLogDateSchema.optional(),
    to: auditLogDateSchema.optional(),
    action: z.enum(staffAuditLogActions).optional(),
    actorUserId: z.string().uuid('Valid actor user ID required').optional(),
    page: z.coerce
      .number()
      .int('Page must be an integer')
      .min(1, 'Page must be at least 1')
      .max(100000, 'Page is too large')
      .default(1),
    pageSize: z.coerce
      .number()
      .int('Page size must be an integer')
      .min(10, 'Page size must be between 10 and 100')
      .max(100, 'Page size must be between 10 and 100')
      .default(25),
  })
  .strict()
  .refine((value) => !value.from || !value.to || value.from <= value.to, {
    message: 'From date must be on or before to date',
    path: ['from'],
  });

export type StaffAuditLogQuery = z.infer<typeof staffAuditLogQuerySchema>;

export const itemTaxRuleSchema = z
  .object({
    id: z.string().trim().min(1).max(60),
    label: z.string().trim().min(1).max(80),
    enabled: z.boolean().default(true),
    taxCategory: z.enum(['STANDARD', 'REDUCED', 'ZERO_RATED', 'EXEMPT']).default('STANDARD'),
    ratePercent: z.coerce.number().min(0).max(50),
    cgstPercent: z.coerce.number().min(0).max(25).optional(),
    sgstPercent: z.coerce.number().min(0).max(25).optional(),
    menuItemIds: z.array(z.string().uuid()).optional(),
    categoryIds: z.array(z.string().uuid()).optional(),
    effectiveFrom: z.string().datetime().nullable().optional(),
    effectiveTo: z.string().datetime().nullable().optional(),
  })
  .refine(
    (rule) =>
      rule.taxCategory === 'ZERO_RATED' || rule.taxCategory === 'EXEMPT'
        ? rule.ratePercent === 0
        : true,
    { message: 'ZERO_RATED and EXEMPT tax rules must have a 0% rate.' }
  )
  .refine(
    (rule) =>
      rule.cgstPercent == null ||
      rule.sgstPercent == null ||
      Math.abs(rule.cgstPercent + rule.sgstPercent - rule.ratePercent) < 0.001,
    { message: 'CGST + SGST must equal ratePercent.' }
  )
  .refine(
    (rule) =>
      !rule.effectiveFrom ||
      !rule.effectiveTo ||
      new Date(rule.effectiveFrom).getTime() <= new Date(rule.effectiveTo).getTime(),
    { message: 'Tax rule effectiveFrom must be on or before effectiveTo.' }
  );

export const taxConfigUpdateSchema = z
  .object({
    taxRatePercent: z.coerce.number().min(0).max(50),
    cgstPercent: z.coerce.number().min(0).max(25).optional(),
    sgstPercent: z.coerce.number().min(0).max(25).optional(),
    pricesIncludeTax: z.boolean().default(false),
    roundingMode: z.enum(['HALF_UP', 'HALF_EVEN', 'FLOOR', 'CEIL']).default('HALF_UP'),
    gstin: z
      .string()
      .trim()
      .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/, 'Invalid 15-character GSTIN format')
      .nullable()
      .optional()
      .or(z.literal('')),
    legalName: z.string().trim().max(150).nullable().optional(),
    effectiveFrom: z.string().datetime().nullable().optional(),
    effectiveTo: z.string().datetime().nullable().optional(),
    taxRules: z.array(itemTaxRuleSchema).max(50).default([]),
  })
  .refine(
    (cfg) =>
      cfg.cgstPercent == null ||
      cfg.sgstPercent == null ||
      Math.abs(cfg.cgstPercent + cfg.sgstPercent - cfg.taxRatePercent) < 0.001,
    { message: 'CGST + SGST must equal taxRatePercent.' }
  )
  .refine(
    (cfg) =>
      !cfg.effectiveFrom ||
      !cfg.effectiveTo ||
      new Date(cfg.effectiveFrom).getTime() <= new Date(cfg.effectiveTo).getTime(),
    { message: 'effectiveFrom must be on or before effectiveTo.' }
  );
