import { sql } from 'drizzle-orm';
import {
  pgTable, pgEnum, uuid, text, boolean, integer, numeric, timestamp, date, jsonb,
uniqueIndex, index, primaryKey, check,
} from 'drizzle-orm/pg-core';

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).defaultNow().notNull();

// ───────── ENUMS ─────────
export const roleCode = pgEnum('role_code', ['SUPER_ADMIN','COLLEGE_ADMIN','STUDENT','TEACHER','GUEST','FOOD_COUNTER','KITCHEN','COLLECTION','CANTEEN_OPERATIONS']);
export const accountStatus = pgEnum('account_status', ['PENDING','ACTIVE','REJECTED','DEACTIVATED']);
export const orderStatus = pgEnum('order_status', ['PLACED','ACCEPTED','PREPARING','READY','COLLECTED','CANCELLED']);
export const orderType = pgEnum('order_type', ['PREBOOK','WALKIN','GUEST']);
export const paymentMethod = pgEnum('payment_method', ['CASH','UPI']);
export const paymentStatus = pgEnum('payment_status', ['PENDING','PAID','FAILED','REFUNDED','REFUND_REQUIRED']);
export const tokenStatus = pgEnum('token_status', ['ACTIVE','COLLECTED','EXPIRED','CANCELLED']);
export const stockTxType = pgEnum('stock_tx_type', ['OPENING','RECEIVED','USED','SOLD','WASTAGE','ADJUSTMENT','RESERVED','RELEASED']);
export const orderStockReservationStatus = pgEnum(
  'order_stock_reservation_status',
  ['ACTIVE', 'COMMITTED', 'RELEASED'],
);
export const purchaseStatus = pgEnum('purchase_status', ['DRAFT','ORDERED','RECEIVED','CANCELLED']);
export const collectionResult = pgEnum('collection_result', ['SUCCESS','INVALID_TOKEN','EXPIRED','ALREADY_COLLECTED','NOT_READY','PAYMENT_PENDING','WRONG_CANTEEN','UNAUTHORISED']);

// ───────── TENANCY ─────────
export const colleges = pgTable('colleges', {
  id: id(), name: text('name').notNull(), code: text('code').notNull().unique(),
  logoUrl: text('logo_url'), emailDomain: text('email_domain'), address: text('address'),
  isActive: boolean('is_active').default(true).notNull(), createdAt: createdAt(),
});

export const collegeThemes = pgTable('college_themes', {
  id: id(),
  collegeId: uuid('college_id').notNull().unique().references(() => colleges.id, { onDelete: 'cascade' }),
  primary: text('primary_color').default('#263AA8').notNull(),
  navy: text('navy').default('#14265C').notNull(),
  background: text('background').default('#FFE2D2').notNull(),
  surface: text('surface').default('#FFF0E8').notNull(),
  accent: text('accent').default('#E52E20').notNull(),
  gold: text('gold').default('#F4C542').notNull(),
  text: text('text_color').default('#252638').notNull(),
});

export const departments = pgTable('departments', {
  id: id(),
  collegeId: uuid('college_id').notNull().references(() => colleges.id, { onDelete: 'cascade' }),
  name: text('name').notNull(), code: text('code').notNull(),
}, (t) => [uniqueIndex('dept_college_code').on(t.collegeId, t.code)]);

export const canteens = pgTable('canteens', {
  id: id(),
  collegeId: uuid('college_id').notNull().references(() => colleges.id, { onDelete: 'cascade' }),
  name: text('name').notNull(), slug: text('slug').notNull(), location: text('location'),
  imageUrl: text('image_url'), description: text('description'),
  isActive: boolean('is_active').default(true).notNull(),
  isOpen: boolean('is_open').default(true).notNull(),
  regularOpeningTime: text('regular_opening_time').default('08:30').notNull(),
  regularClosingTime: text('regular_closing_time').default('17:00').notNull(),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex('canteen_college_slug').on(t.collegeId, t.slug),
  index('canteen_college').on(t.collegeId),
  check('canteens_regular_opening_time_fmt', sql`${t.regularOpeningTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
  check('canteens_regular_closing_time_fmt', sql`${t.regularClosingTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
  check('canteens_regular_hours_order', sql`${t.regularOpeningTime} < ${t.regularClosingTime}`),
]);

export const canteenDailyHours = pgTable('canteen_daily_hours', {
  id: id(),
  canteenId: uuid('canteen_id').notNull().references(() => canteens.id, { onDelete: 'cascade' }),
  scheduleDate: date('schedule_date').notNull(),
  openingTime: text('opening_time').notNull(),
  closingTime: text('closing_time').notNull(),
  updatedById: uuid('updated_by_id').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex('canteen_daily_hours_canteen_date').on(t.canteenId, t.scheduleDate),
  index('canteen_daily_hours_date').on(t.scheduleDate),
  check('cdh_opening_time_fmt', sql`${t.openingTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
  check('cdh_closing_time_fmt', sql`${t.closingTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
  check('cdh_hours_order', sql`${t.openingTime} < ${t.closingTime}`),
]);

// ───────── USERS & ROLES ─────────
export const roles = pgTable('roles', {
  id: id(), code: roleCode('code').notNull().unique(), name: text('name').notNull(),
});

export const users = pgTable('users', {
  id: id(),
  collegeId: uuid('college_id').references(() => colleges.id),
  departmentId: uuid('department_id').references(() => departments.id),
  fullName: text('full_name').notNull(),
  email: text('email').notNull().unique(),
  phone: text('phone'),
  passwordHash: text('password_hash'),
  status: accountStatus('status').default('PENDING').notNull(),
  registerNo: text('register_no'), yearOfStudy: integer('year_of_study'), section: text('section'),
  employeeId: text('employee_id'), designation: text('designation'),
  assignedCanteenId: uuid('assigned_canteen_id').references(() => canteens.id),
  requestedRole: roleCode('requested_role'),
  approvedById: uuid('approved_by_id'), approvedAt: timestamp('approved_at', { withTimezone: true }),
  emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex('user_college_regno').on(t.collegeId, t.registerNo),
  uniqueIndex('user_college_empid').on(t.collegeId, t.employeeId),
  index('user_college_status').on(t.collegeId, t.status),
]);

export const userRoles = pgTable('user_roles', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  roleId: uuid('role_id').notNull().references(() => roles.id),
  grantedById: uuid('granted_by_id'), grantedAt: timestamp('granted_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.roleId] })]);

export const staffCanteenPermissions = pgTable('staff_canteen_permissions', {
  id: id(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  canteenId: uuid('canteen_id').notNull().references(() => canteens.id, { onDelete: 'cascade' }),
  canBill: boolean('can_bill').default(true).notNull(),
  canManageMenu: boolean('can_manage_menu').default(false).notNull(),
  canManageStock: boolean('can_manage_stock').default(false).notNull(),
  canCollect: boolean('can_collect').default(false).notNull(),
  canKitchen: boolean('can_kitchen').default(false).notNull(),
}, (t) => [uniqueIndex('perm_user_canteen').on(t.userId, t.canteenId)]);

// ───────── MENU ─────────
export const foodCategories = pgTable('food_categories', {
  id: id(),
  collegeId: uuid('college_id').notNull().references(() => colleges.id, { onDelete: 'cascade' }),
  name: text('name').notNull(), sortOrder: integer('sort_order').default(0).notNull(),
}, (t) => [uniqueIndex('cat_college_name').on(t.collegeId, t.name)]);

export const foodItems = pgTable('food_items', {
  id: id(),
  canteenId: uuid('canteen_id').notNull().references(() => canteens.id, { onDelete: 'cascade' }),
  categoryId: uuid('category_id').references(() => foodCategories.id),
  name: text('name').notNull(), description: text('description'),
  price: numeric('price', { precision: 10, scale: 2 }).notNull(),
  imageUrl: text('image_url'),
  isVeg: boolean('is_veg').default(true).notNull(),
  isPublished: boolean('is_published').default(false).notNull(),
  isSoldOut: boolean('is_sold_out').default(false).notNull(),
  availableQty: integer('available_qty').default(0).notNull(),
  lowStockThreshold: integer('low_stock_threshold').default(5).notNull(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex('food_canteen_name').on(t.canteenId, t.name), index('food_canteen_pub').on(t.canteenId, t.isPublished)]);

export const dailyMenus = pgTable('daily_menus', {
  id: id(),
  canteenId: uuid('canteen_id').notNull().references(() => canteens.id, { onDelete: 'cascade' }),
  menuDate: date('menu_date').notNull(),
  isPublished: boolean('is_published').default(false).notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true }),
}, (t) => [uniqueIndex('menu_canteen_date').on(t.canteenId, t.menuDate)]);

export const dailyMenuItems = pgTable('daily_menu_items', {
  id: id(),
  dailyMenuId: uuid('daily_menu_id').notNull().references(() => dailyMenus.id, { onDelete: 'cascade' }),
  foodItemId: uuid('food_item_id').notNull().references(() => foodItems.id, { onDelete: 'cascade' }),
  quantity: integer('quantity').notNull(),
  priceOverride: numeric('price_override', { precision: 10, scale: 2 }),
}, (t) => [uniqueIndex('dmi_menu_food').on(t.dailyMenuId, t.foodItemId)]);

// ───────── ORDERS ─────────
export const orders = pgTable('orders', {
  id: id(), orderNo: text('order_no').notNull().unique(),
  canteenId: uuid('canteen_id').notNull().references(() => canteens.id),
  queueDate: date('queue_date').notNull(),
  queueNumber: integer('queue_number').notNull(),
  userId: uuid('user_id').references(() => users.id),
  guestName: text('guest_name'), guestPhone: text('guest_phone'),
  type: orderType('type').default('PREBOOK').notNull(),
  status: orderStatus('status').default('PLACED').notNull(),
  pickupTime: timestamp('pickup_time', { withTimezone: true }),
  subtotal: numeric('subtotal', { precision: 10, scale: 2 }).notNull(),
  total: numeric('total', { precision: 10, scale: 2 }).notNull(),
  notes: text('notes'), createdByStaffId: uuid('created_by_staff_id'),
  placedAt: timestamp('placed_at', { withTimezone: true }).defaultNow().notNull(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  preparingAt: timestamp('preparing_at', { withTimezone: true }),
  readyAt: timestamp('ready_at', { withTimezone: true }),
  collectedAt: timestamp('collected_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
}, (t) => [
  index('order_canteen_status').on(t.canteenId, t.status),
  index('order_user').on(t.userId),
  uniqueIndex('order_canteen_queue').on(t.canteenId, t.queueDate, t.queueNumber),
]);

export const canteenDailyQueues = pgTable('canteen_daily_queues', {
  canteenId: uuid('canteen_id').notNull().references(() => canteens.id, { onDelete: 'cascade' }),
  queueDate: date('queue_date').notNull(),
  lastNumber: integer('last_number').default(0).notNull(),
}, (t) => [primaryKey({ columns: [t.canteenId, t.queueDate] })]);

export const orderIdempotency = pgTable('order_idempotency', {
  idempotencyKey: text('idempotency_key').primaryKey(),
  requestHash: text('request_hash').notNull(),
  orderId: uuid('order_id').unique().references(() => orders.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
});

export const orderItems = pgTable('order_items', {
  id: id(),
  orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  foodItemId: uuid('food_item_id').notNull().references(() => foodItems.id),
  nameSnapshot: text('name_snapshot').notNull(),
  unitPrice: numeric('unit_price', { precision: 10, scale: 2 }).notNull(),
  quantity: integer('quantity').notNull(),
  lineTotal: numeric('line_total', { precision: 10, scale: 2 }).notNull(),
});

export const stationOrders = pgTable('station_orders', {
  id: id(),
  orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  station: text('station').notNull(),
  status: orderStatus('status').default('PLACED').notNull(),
  updatedById: uuid('updated_by_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [uniqueIndex('station_order_station').on(t.orderId, t.station)]);

export const payments = pgTable('payments', {
  id: id(),
  orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  method: paymentMethod('method').notNull(),
  status: paymentStatus('status').default('PENDING').notNull(),
  amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
  isDemo: boolean('is_demo').default(false).notNull(),
  gatewayRef: text('gateway_ref'), recordedById: uuid('recorded_by_id'),
  paidAt: timestamp('paid_at', { withTimezone: true }), createdAt: createdAt(),
}, (t) => [
  index('payment_order').on(t.orderId),
  uniqueIndex('payment_gateway_ref_unique').on(t.gatewayRef).where(sql`${t.gatewayRef} IS NOT NULL`),
]);

export const collectionTokens = pgTable('collection_tokens', {
  id: id(),
  orderId: uuid('order_id').notNull().unique().references(() => orders.id, { onDelete: 'cascade' }),
  canteenId: uuid('canteen_id').notNull(),
  tokenCode: text('token_code').notNull().unique(),
  tokenCipher: text('token_cipher'),
  status: tokenStatus('status').default('ACTIVE').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).default(sql`now() + interval '24 hours'`).notNull(),
  collectedById: uuid('collected_by_id'),
  collectedAt: timestamp('collected_at', { withTimezone: true }), createdAt: createdAt(),
}, (t) => [
  index('token_canteen_status').on(t.canteenId, t.status),
  index('token_status_expires').on(t.status, t.expiresAt),
]);

export const collectionLogs = pgTable('collection_logs', {
  id: id(),
  orderId: uuid('order_id').references(() => orders.id),
  canteenId: uuid('canteen_id'),
  staffId: uuid('staff_id').references(() => users.id),
  tokenInput: text('token_input').notNull(),
  result: collectionResult('result').notNull(), createdAt: createdAt(),
}, (t) => [index('collog_canteen_time').on(t.canteenId, t.createdAt)]);

// ───────── INVENTORY ─────────
export const ingredients = pgTable('ingredients', {
  id: id(),
  canteenId: uuid('canteen_id').notNull().references(() => canteens.id, { onDelete: 'cascade' }),
  name: text('name').notNull(), unit: text('unit').default('kg').notNull(),
  currentQty: numeric('current_qty', { precision: 12, scale: 3 }).default('0').notNull(),
  minThreshold: numeric('min_threshold', { precision: 12, scale: 3 }).default('0').notNull(),
}, (t) => [uniqueIndex('ing_canteen_name').on(t.canteenId, t.name)]);

export const recipes = pgTable('recipes', {
  id: id(),
  foodItemId: uuid('food_item_id').notNull().references(() => foodItems.id, { onDelete: 'cascade' }),
  ingredientId: uuid('ingredient_id').notNull().references(() => ingredients.id, { onDelete: 'cascade' }),
  qtyPerServing: numeric('qty_per_serving', { precision: 12, scale: 3 }).notNull(),
}, (t) => [uniqueIndex('recipe_food_ing').on(t.foodItemId, t.ingredientId)]);

export const inventoryBatches = pgTable('inventory_batches', {
  id: id(),
  ingredientId: uuid('ingredient_id').notNull().references(() => ingredients.id, { onDelete: 'cascade' }),
  quantity: numeric('quantity', { precision: 12, scale: 3 }).notNull(),
  receivedOn: timestamp('received_on', { withTimezone: true }).defaultNow().notNull(),
  expiresOn: timestamp('expires_on', { withTimezone: true }),
  costPerUnit: numeric('cost_per_unit', { precision: 10, scale: 2 }),
});

// Append-only history: corrections create new rows.
export const dailyStockEntries = pgTable('daily_stock_entries', {
  id: id(),
  canteenId: uuid('canteen_id').notNull().references(() => canteens.id),
  foodItemId: uuid('food_item_id').references(() => foodItems.id),
  ingredientId: uuid('ingredient_id').references(() => ingredients.id),
  stockDate: date('stock_date').notNull(),
  openingStock: numeric('opening_stock', { precision: 12, scale: 3 }).notNull(),
  received: numeric('received', { precision: 12, scale: 3 }).default('0').notNull(),
  used: numeric('used', { precision: 12, scale: 3 }).default('0').notNull(),
  wastage: numeric('wastage', { precision: 12, scale: 3 }).default('0').notNull(),
  closingStock: numeric('closing_stock', { precision: 12, scale: 3 }).notNull(),
  minThreshold: numeric('min_threshold', { precision: 12, scale: 3 }).default('0').notNull(),
  remarks: text('remarks'),
  enteredById: uuid('entered_by_id').notNull().references(() => users.id),
  createdAt: createdAt(),
}, (t) => [index('dse_canteen_date').on(t.canteenId, t.stockDate)]);

export const stockTransactions = pgTable('stock_transactions', {
  id: id(), canteenId: uuid('canteen_id').notNull(),
  foodItemId: uuid('food_item_id'), ingredientId: uuid('ingredient_id'),
  type: stockTxType('type').notNull(),
  quantity: numeric('quantity', { precision: 12, scale: 3 }).notNull(),
  balanceAfter: numeric('balance_after', { precision: 12, scale: 3 }),
  referenceId: text('reference_id'), userId: uuid('user_id').references(() => users.id),
  createdAt: createdAt(),
}, (t) => [index('stx_canteen_time').on(t.canteenId, t.createdAt)]);

export const suppliers = pgTable('suppliers', {
  id: id(),
  collegeId: uuid('college_id').notNull().references(() => colleges.id, { onDelete: 'cascade' }),
  name: text('name').notNull(), phone: text('phone'), email: text('email'),
});

export const purchaseOrders = pgTable('purchase_orders', {
  id: id(),
  canteenId: uuid('canteen_id').notNull().references(() => canteens.id),
  supplierId: uuid('supplier_id').notNull().references(() => suppliers.id),
  status: purchaseStatus('status').default('DRAFT').notNull(),
  orderedOn: timestamp('ordered_on', { withTimezone: true }).defaultNow().notNull(),
});

export const purchaseOrderItems = pgTable('purchase_order_items', {
  id: id(),
  purchaseOrderId: uuid('purchase_order_id').notNull().references(() => purchaseOrders.id, { onDelete: 'cascade' }),
  ingredientId: uuid('ingredient_id').notNull().references(() => ingredients.id),
  quantity: numeric('quantity', { precision: 12, scale: 3 }).notNull(),
  unitCost: numeric('unit_cost', { precision: 10, scale: 2 }),
});
export const orderStockReservations = pgTable('order_stock_reservations', {
  id: id(),
  orderId: uuid('order_id').notNull().unique().references(() => orders.id, { onDelete: 'cascade' }),
  canteenId: uuid('canteen_id').notNull().references(() => canteens.id),
  status: orderStockReservationStatus('status').default('ACTIVE').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: createdAt(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index('order_stock_reservation_expiry').on(t.status, t.expiresAt),
]);
export const orderStockReservationItems = pgTable('order_stock_reservation_items', {
  id: id(),
  reservationId: uuid('reservation_id')
    .notNull()
    .references(() => orderStockReservations.id, { onDelete: 'cascade' }),
  foodItemId: uuid('food_item_id').references(() => foodItems.id, { onDelete: 'cascade' }),
  ingredientId: uuid('ingredient_id').references(() => ingredients.id, { onDelete: 'cascade' }),
  quantity: numeric('quantity', { precision: 12, scale: 3 }).notNull(),
}, (t) => [
  check(
    'order_stock_reservation_item_resource_check',
    sql`(${t.foodItemId} IS NOT NULL AND ${t.ingredientId} IS NULL)
      OR (${t.foodItemId} IS NULL AND ${t.ingredientId} IS NOT NULL)`,
  ),
  uniqueIndex('order_stock_reservation_food_unique')
    .on(t.reservationId, t.foodItemId),
  uniqueIndex('order_stock_reservation_ingredient_unique')
    .on(t.reservationId, t.ingredientId),
]);
// ───────── MISC ─────────
export const notifications = pgTable('notifications', {
  id: id(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  canteenId: uuid('canteen_id').references(() => canteens.id, { onDelete: 'cascade' }),
  title: text('title').notNull(), body: text('body').notNull(),
  kind: text('kind').default('INFO').notNull(), isRead: boolean('is_read').default(false).notNull(),
  createdAt: createdAt(),
}, (t) => [index('notif_user_read').on(t.userId, t.isRead)]);

export const feedback = pgTable('feedback', {
  id: id(),
  orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').references(() => users.id),
  rating: integer('rating').notNull(), comment: text('comment'), createdAt: createdAt(),
}, (t) => [uniqueIndex('feedback_order_user_unique').on(t.orderId, t.userId)]);

export const auditLogs = pgTable('audit_logs', {
  id: id(),
  collegeId: uuid('college_id').references(() => colleges.id),
  userId: uuid('user_id').references(() => users.id),
  action: text('action').notNull(), entity: text('entity'), entityId: text('entity_id'),
  meta: jsonb('meta'), createdAt: createdAt(),
}, (t) => [index('audit_college_time').on(t.collegeId, t.createdAt)]);

export const loginAttempts = pgTable('login_attempts', {
  key: text('key').primaryKey(), count: integer('count').notNull(), windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
});

export const emailOtps = pgTable('email_otps', {
  id: id(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  otpHash: text('otp_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [index('email_otp_user').on(t.userId)]);
