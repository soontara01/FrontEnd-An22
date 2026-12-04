import { Category } from './category.model';
import {
  PricingContext,
  cartError,
  manualDiscountError,
  noPromotionError,
  priceCart,
  promotionConflicts,
} from './pos-pricing.model';
import { PRODUCT_DEFAULTS, Product, vatBreakdown } from './product.model';
import { PROMOTION_DEFAULTS, Promotion } from './promotion.model';
import { CartItem } from './sale.model';

const TODAY = '2026-10-04';

const product = (id: number, over: Partial<Product> = {}): Product => ({
  ...PRODUCT_DEFAULTS,
  id,
  sku: `SKU-${id}`,
  name: `สินค้า ${id}`,
  categoryId: 3,
  currentPrice: 107,
  stock: 100,
  ...over,
});

const promo = (id: number, over: Partial<Promotion> = {}): Promotion => ({
  ...PROMOTION_DEFAULTS,
  id,
  code: `P${id}`,
  name: `โปร ${id}`,
  startDate: '2026-10-01',
  scope: { all: true, productIds: [], categoryIds: [] },
  ...over,
});

const freePromo = (id: number, over: Partial<Promotion> = {}): Promotion =>
  promo(id, {
    type: 'free_goods',
    discount: null,
    minQty: 2,
    freeGoods: { items: [{ productId: 9, qty: 1 }], repeat: true, maxSets: null },
    ...over,
  });

const billPromo = (id: number, over: Partial<Promotion> = {}): Promotion =>
  promo(id, {
    type: 'bill_discount',
    minQty: 0,
    minAmount: 1000,
    discount: { kind: 'amount', value: 100, maxDiscount: null },
    ...over,
  });

const categories: Category[] = [
  { id: 1, code: 'IT', name: 'ไอที', parentId: null, level: 1, active: true, productCount: 0 },
  { id: 2, code: 'IT-A', name: 'อุปกรณ์', parentId: 1, level: 2, active: true, productCount: 0 },
  { id: 3, code: 'IT-A-M', name: 'เมาส์', parentId: 2, level: 3, active: true, productCount: 0 },
];

const item = (productId: number, qty = 1, over: Partial<CartItem> = {}): CartItem => ({
  productId,
  factor: 1,
  qty,
  serial: null,
  ...over,
});

const ctx = (products: Product[], promotions: Promotion[] = []): PricingContext => ({
  products,
  promotions,
  categories,
  date: TODAY,
  vatRegistered: true,
  branchId: 1,
});

describe('priceCart', () => {
  it('prices at list price × factor with VAT per line', () => {
    const p = product(1, {
      currentPrice: 10.7,
      packUnits: [{ unit: 'กล่อง', factor: 10, barcode: 'B10' }],
    });
    const cart = priceCart([item(1, 2), item(1, 1, { factor: 10 })], ctx([p]));
    expect(cart.lines.map((l) => [l.unit, l.unitPrice, l.amount])).toEqual([
      ['ชิ้น', 10.7, 21.4],
      ['กล่อง', 107, 107],
    ]);
    expect(cart.subtotal).toBe(128.4);
    expect(cart.total).toBe(128.4);
    expect(cart.vat).toBe(1.4 + 7);
    expect(cart.itemCount).toBe(12);
    expect(cart.issues).toEqual([]);
    expect(cartError(cart)).toBeNull();
  });

  it('keeps prices but takes no VAT when the store is not VAT-registered (B20)', () => {
    const p = product(1, { currentPrice: 10.7 });
    const priced = priceCart([item(1, 2)], ctx([p]));
    const cart = priceCart([item(1, 2)], { ...ctx([p]), vatRegistered: false });
    expect(cart.total).toBe(priced.total);
    expect(priced.vat).toBe(1.4);
    expect(cart.vat).toBe(0);
    expect(cart.lines.map((l) => l.vat)).toEqual([0]);
  });

  it('applies item discounts per base unit once the line reaches minQty', () => {
    const p = product(1, { currentPrice: 1000 });
    const discount = promo(1, {
      minQty: 2,
      discount: { kind: 'percent', value: 10, maxDiscount: 50 },
    });
    expect(priceCart([item(1, 1)], ctx([p], [discount])).itemDiscount).toBe(0);
    const cart = priceCart([item(1, 3)], ctx([p], [discount]));
    // 10% of 1000 = 100, capped at 50 per unit
    expect(cart.lines[0].itemDiscount).toBe(150);
    expect(cart.lines[0].promotionIds).toEqual([1]);
    expect(cart.total).toBe(2850);
  });

  it('walks promotions by priority: non-stackable stops, stackable ones compound', () => {
    const p = product(1, { currentPrice: 1000 });
    const pct = (value: number) => ({ kind: 'percent' as const, value, maxDiscount: null });
    const high = promo(1, { priority: 9, stackable: true, discount: pct(10) });
    const nonStack = promo(2, { priority: 5, discount: pct(50) });
    const low = promo(3, { priority: 1, stackable: true, discount: pct(10) });

    // stackable 10% then (non-stackable skipped) stackable 10% → 1000 → 900 → 810
    let cart = priceCart([item(1)], ctx([p], [low, nonStack, high]));
    expect(cart.lines[0].promotionIds).toEqual([1, 3]);
    expect(cart.lines[0].itemDiscount).toBe(190);

    // a non-stackable top promotion stops the rest
    cart = priceCart([item(1)], ctx([p], [{ ...nonStack, priority: 10 }, high, low]));
    expect(cart.lines[0].promotionIds).toEqual([2]);
    expect(cart.lines[0].itemDiscount).toBe(500);
  });

  it('ignores disabled, expired and out-of-scope promotions', () => {
    const p = product(1, { currentPrice: 1000 });
    const promos = [
      promo(1, { enabled: false }),
      promo(2, { endDate: '2026-10-03' }),
      promo(3, { startDate: '2026-10-05' }),
      promo(4, { scope: { all: false, productIds: [2], categoryIds: [] } }),
    ];
    expect(priceCart([item(1)], ctx([p], promos)).itemDiscount).toBe(0);
    const byCategory = promo(5, { scope: { all: false, productIds: [], categoryIds: [1] } });
    expect(priceCart([item(1)], ctx([p], [byCategory])).itemDiscount).toBe(100);
  });

  it('adds free lines per set of qualifying pieces (repeat, maxSets)', () => {
    const products = [product(1), product(9, { stock: 50 })];
    let cart = priceCart([item(1, 5)], ctx(products, [freePromo(1)]));
    const free = cart.lines.filter((l) => l.freeOfPromotionId === 1);
    expect(free).toHaveLength(1);
    expect(free[0]).toMatchObject({ productId: 9, qty: 2, unitPrice: 0, amount: 0, vat: 0 });
    expect(cart.total).toBe(535);
    expect(cart.itemCount).toBe(7);

    cart = priceCart(
      [item(1, 5)],
      ctx(products, [
        freePromo(1, {
          freeGoods: { items: [{ productId: 9, qty: 1 }], repeat: false, maxSets: null },
        }),
      ]),
    );
    expect(cart.lines[1].qty).toBe(1);

    cart = priceCart(
      [item(1, 9)],
      ctx(products, [
        freePromo(1, {
          freeGoods: { items: [{ productId: 9, qty: 1 }], repeat: true, maxSets: 3 },
        }),
      ]),
    );
    expect(cart.lines[1].qty).toBe(3);
  });

  it('counts free-goods amount after item discounts', () => {
    const products = [product(1, { currentPrice: 1000 }), product(9)];
    const byAmount = freePromo(1, { minQty: 0, minAmount: 2000, stackable: true });
    const discount = promo(2, { stackable: true, priority: 5 });
    // 2 × 1000 = 2000 at list price, but 1800 after 10% → no free item
    const cart = priceCart([item(1, 2)], ctx(products, [byAmount, discount]));
    expect(cart.lines).toHaveLength(1);
    expect(cart.lines[0].promotionIds).toEqual([2, 1]);
    expect(priceCart([item(1, 3)], ctx(products, [byAmount, discount])).lines).toHaveLength(2);
  });

  it('caps free items at the stock left after paid lines (warning only)', () => {
    const products = [product(1), product(9, { stock: 3 })];
    const cart = priceCart(
      [item(1, 6), item(9, 2)],
      ctx(products, [freePromo(1, { scope: { all: false, productIds: [1], categoryIds: [] } })]),
    );
    const free = cart.lines.find((l) => l.freeOfPromotionId === 1);
    expect(free?.qty).toBe(1);
    expect(cart.issues).toEqual([expect.objectContaining({ productId: 9, blocking: false })]);
    expect(cartError(cart)).toBeNull();
  });

  it('needs a scanned serial for each free serial item', () => {
    const products = [product(1), product(9, { serialControl: true, stock: 5 })];
    const promos = [freePromo(1)];
    let cart = priceCart([item(1, 4)], ctx(products, promos));
    expect(cart.lines.filter((l) => l.freeOfPromotionId)).toHaveLength(2);
    expect(cartError(cart)).toBe('ต้องสแกนซีเรียลของแถม SKU-9');

    cart = priceCart([item(1, 4)], ctx(products, promos), [
      { promotionId: 1, productId: 9, serial: 'SN1' },
      { promotionId: 1, productId: 9, serial: 'SN2' },
    ]);
    expect(cart.lines.filter((l) => l.freeOfPromotionId).map((l) => l.serial)).toEqual([
      'SN1',
      'SN2',
    ]);
    expect(cartError(cart)).toBeNull();
  });

  it('applies bill discounts on the total after item discounts', () => {
    const p = product(1, { currentPrice: 600 });
    const itemPromo = promo(1, { discount: { kind: 'amount', value: 100, maxDiscount: null } });
    // 2 × 600 − 200 = 1000 → reaches minAmount 1000
    let cart = priceCart([item(1, 2)], ctx([p], [itemPromo, billPromo(2)]));
    expect(cart.billDiscount).toBe(100);
    expect(cart.billPromotionIds).toEqual([2]);
    expect(cart.total).toBe(900);

    // 1100 → not reached once the item discount is taken
    cart = priceCart(
      [item(1, 2)],
      ctx(
        [p],
        [promo(1, { discount: { kind: 'amount', value: 150, maxDiscount: null } }), billPromo(2)],
      ),
    );
    expect(cart.billDiscount).toBe(0);
    expect(cart.billPromotionIds).toEqual([]);
  });

  it('compounds stackable bill discounts and stops at a non-stackable one', () => {
    const p = product(1, { currentPrice: 2000 });
    const pct = { kind: 'percent' as const, value: 10, maxDiscount: null };
    const a = billPromo(1, { priority: 5, stackable: true, discount: pct });
    const b = billPromo(2, { priority: 3, stackable: true });
    const c = billPromo(3, { priority: 1 });
    // 2000 → −10% = 1800 → −100 = 1700; c is non-stackable so it is skipped
    const cart = priceCart([item(1)], ctx([p], [c, b, a]));
    expect(cart.billPromotionIds).toEqual([1, 2]);
    expect(cart.billDiscount).toBe(300);
  });

  it('allocates the bill discount pro rata with the remainder on the largest line', () => {
    const vat = product(1, { currentPrice: 700 });
    const exempt = product(2, { currentPrice: 300, vatType: 'exempt' });
    const third = product(3, { currentPrice: 300 });
    const cart = priceCart(
      [item(1), item(2), item(3)],
      ctx(
        [vat, exempt, third],
        [billPromo(9, { discount: { kind: 'amount', value: 100, maxDiscount: null } })],
      ),
    );
    // 100 × 700/1300 = 53.85, 100 × 300/1300 = 23.08 (×2) → 100.01 → −0.01 on the largest
    expect(cart.lines.map((l) => l.billDiscount)).toEqual([53.84, 23.08, 23.08]);
    expect(cart.total).toBe(1200);
    expect(cart.lines[1].vat).toBe(0);
    expect(cart.vat).toBe(cart.lines[0].vat + cart.lines[2].vat);
  });

  it('reports items that cannot be sold', () => {
    const products = [
      product(1, { currentPrice: null }),
      product(2, { saleStatus: 'no_sale' }),
      product(3, { stock: 1 }),
      product(4, { serialControl: true, stock: 2 }),
      product(5, { itemType: 'service', stock: 0 }),
    ];
    const cart = priceCart(
      [
        item(1),
        item(2),
        item(3, 2),
        item(4, 1, { serial: 'A' }),
        item(4, 1, { serial: 'A' }),
        item(4),
        item(5, 3),
        item(99),
        item(3, 1, { factor: 6 }),
      ],
      ctx(products),
    );
    expect(cart.issues.map((i) => i.message)).toEqual([
      'SKU-1 ยังไม่กำหนดราคาขาย',
      'SKU-2 ห้ามขาย',
      'ซีเรียล A ซ้ำในบิล',
      'SKU-4 ต้องระบุซีเรียล',
      'ไม่พบสินค้า #99',
      'SKU-3 ไม่มีหน่วยขายนี้',
      'SKU-3 สต็อกไม่พอ (คงเหลือ 1 ชิ้น)',
      'SKU-4 สต็อกไม่พอ (คงเหลือ 2 ชิ้น)',
    ]);
    expect(cart.issues.every((i) => i.blocking)).toBe(true);
    // the service line is priced without any stock check
    expect(cart.lines.some((l) => l.productId === 5 && l.qty === 3)).toBe(true);
  });

  it('rejects an empty cart', () => {
    expect(cartError(priceCart([], ctx([])))).toBe('ยังไม่มีสินค้าในบิล');
  });
});

describe('priceCart – promotions chosen at the POS', () => {
  const pct = (value: number) => ({ kind: 'percent' as const, value, maxDiscount: null });
  const five = [1, 2, 3, 4, 5].map((id) =>
    promo(id, { priority: 10 - id, discount: pct(id * 10) }),
  );
  const products = [product(1, { currentPrice: 1000 }), product(9)];

  it('uses the priority default without a choice', () => {
    const cart = priceCart([item(1)], ctx(products, five));
    expect(cart.lines[0].promotionIds).toEqual([1]);
    expect(cart.total).toBe(900);
  });

  it('applies any one of five non-stackable promotions', () => {
    const cart = priceCart([item(1)], ctx(products, five), [], null, [4]);
    expect(cart.lines[0].promotionIds).toEqual([4]);
    expect(cart.total).toBe(600);
  });

  it('falls back to the default when the chosen one stops fitting', () => {
    const promos = [promo(1, { priority: 9, discount: pct(10) }), promo(2, { minQty: 2 })];
    const cart = priceCart([item(1)], ctx(products, promos), [], null, [2]);
    expect(cart.lines[0].promotionIds).toEqual([1]);
  });

  it('lists five options and marks the applied one', () => {
    expect(promotionConflicts([item(1)], ctx(products, five), [3])).toEqual([
      { level: 'item', cartIndexes: [0], options: [[1], [2], [3], [4], [5]], selected: 2 },
    ]);
  });

  it('shares one choice between lines with the same options (serial lines)', () => {
    const conflicts = promotionConflicts([item(1), item(1)], ctx(products, five));
    expect(conflicts.length).toBe(1);
    expect(conflicts[0].cartIndexes).toEqual([0, 1]);
  });

  it('offers all the stackable ones as one option', () => {
    const promos = [
      promo(1, { priority: 9, stackable: true, discount: pct(10) }),
      promo(2, { priority: 5, discount: pct(30) }),
      promo(3, { priority: 1, stackable: true, discount: pct(10) }),
    ];
    expect(promotionConflicts([item(1)], ctx(products, promos))[0].options).toEqual([[1, 3], [2]]);
    expect(
      priceCart([item(1)], ctx(products, promos), [], null, [3]).lines[0].promotionIds,
    ).toEqual([1, 3]);
  });

  it('has no conflict when only the stackable group fits', () => {
    const promos = [
      promo(1, { stackable: true, discount: pct(10) }),
      promo(2, { stackable: true, discount: pct(10) }),
    ];
    expect(promotionConflicts([item(1)], ctx(products, promos))).toEqual([]);
  });

  it('counts only promotions that are eligible for the line', () => {
    const promos = [promo(1, { discount: pct(10) }), promo(2, { minQty: 2, discount: pct(20) })];
    expect(promotionConflicts([item(1)], ctx(products, promos))).toEqual([]);
    expect(promotionConflicts([item(1, 2)], ctx(products, promos)).length).toBe(1);
  });

  it('keeps item and bill conflicts apart', () => {
    const promos = [
      ...five.slice(0, 2),
      billPromo(6, { priority: 9, minAmount: 100 }),
      billPromo(7, { priority: 1, minAmount: 100 }),
    ];
    const conflicts = promotionConflicts([item(1)], ctx(products, promos), [7]);
    expect(conflicts.map((c) => c.level)).toEqual(['item', 'bill']);
    expect(conflicts[1]).toEqual({
      level: 'bill',
      cartIndexes: [],
      options: [[6], [7]],
      selected: 1,
    });
    expect(priceCart([item(1)], ctx(products, promos), [], null, [7]).billPromotionIds).toEqual([
      7,
    ]);
  });

  it('counts free goods only for lines that chose them', () => {
    const promos = [promo(1, { priority: 9, discount: pct(10) }), freePromo(2, { priority: 1 })];
    const cart = priceCart([item(1, 2)], ctx(products, promos), [], null, [2]);
    expect(cart.total).toBe(2000);
    expect(cart.lines.map((l) => l.freeOfPromotionId)).toEqual([null, 2]);
  });
});

describe('priceCart – no promotions (ขายราคาเต็ม, E60)', () => {
  const pct = (value: number) => ({ kind: 'percent' as const, value, maxDiscount: null });
  const products = [product(1, { currentPrice: 1000 }), product(9)];
  const promos = [
    promo(1, { priority: 9, discount: pct(50) }),
    promo(2, { priority: 5, discount: pct(10) }),
    freePromo(3, { priority: 1, stackable: true }),
    billPromo(4, { minAmount: 100 }),
  ];

  it('prices every line at list price, without free goods or a bill discount', () => {
    const cart = priceCart([item(1, 2)], ctx(products, promos), [], null, [2], true);
    expect(cart.total).toBe(2000);
    expect(cart.itemDiscount).toBe(0);
    expect(cart.billDiscount).toBe(0);
    expect(cart.billPromotionIds).toEqual([]);
    expect(cart.lines.map((l) => l.promotionIds)).toEqual([[]]);
  });

  it('offers no promotion to choose from', () => {
    expect(promotionConflicts([item(1, 2)], ctx(products, promos)).length).toBeGreaterThan(0);
    expect(promotionConflicts([item(1, 2)], ctx(products, promos), [], true)).toEqual([]);
  });

  it('needs a reason', () => {
    expect(noPromotionError(true, '  ')).toBe('กรุณาระบุเหตุผลที่ไม่ใช้โปรโมชั่น');
    expect(noPromotionError(true, 'ลูกค้าขอ')).toBeNull();
    expect(noPromotionError(false, '')).toBeNull();
  });
});

describe('priceCart – manual discounts (ส่วนลดพิเศษ)', () => {
  const tenPercent = promo(1, {
    scope: { all: false, productIds: [1], categoryIds: [] },
    discount: { kind: 'percent', value: 10, maxDiscount: null },
  });

  it('takes line discounts after the promotions, in percent or baht', () => {
    const cart = priceCart(
      [
        item(1, 1, { manualDiscount: { kind: 'percent', value: 10 } }),
        item(2, 1, { manualDiscount: { kind: 'amount', value: 50 } }),
      ],
      ctx([product(1, { currentPrice: 1000 }), product(2, { currentPrice: 500 })], [tenPercent]),
    );
    // 1000 − 10% promo = 900, then −10% manual = 810; 500 − 50 = 450
    expect(cart.lines.map((l) => [l.itemDiscount, l.manualDiscount, l.amount])).toEqual([
      [100, 90, 810],
      [0, 50, 450],
    ]);
    expect(cart.manualDiscount).toBe(140);
    expect(cart.total).toBe(1260);
    for (const l of cart.lines) expect(l.vat).toBe(vatBreakdown(l.amount, 'vat7').vat);
  });

  it('spreads the bill discount pro rata over what is left, satang included', () => {
    const cart = priceCart(
      [item(1, 1, { manualDiscount: { kind: 'percent', value: 10 } }), item(2)],
      ctx([product(1, { currentPrice: 1000 }), product(2, { currentPrice: 500 })], [tenPercent]),
      [],
      { kind: 'amount', value: 100 },
    );
    expect(cart.manualBillDiscount).toBe(100);
    expect(cart.manualDiscount).toBe(190);
    expect(cart.total).toBe(1210); // 810 + 500 − 100
    const shares = cart.lines.map((l, i) => l.manualDiscount - [90, 0][i]);
    expect(shares.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 2);
    expect(shares[0]).toBeCloseTo((100 * 810) / 1310, 1);
  });

  it('never goes below zero and reports invalid values', () => {
    const p = product(1, { currentPrice: 900 });
    const capped = priceCart(
      [item(1, 1, { manualDiscount: { kind: 'amount', value: 2000 } })],
      ctx([p]),
    );
    expect(capped.lines[0]).toMatchObject({ manualDiscount: 900, amount: 0 });

    const bad = priceCart(
      [item(1, 1, { manualDiscount: { kind: 'percent', value: 150 } })],
      ctx([p]),
    );
    expect(cartError(bad)).toBe('SKU-1: ส่วนลดพิเศษต้องมากกว่า 0 และไม่เกิน 100%');
    const satang = priceCart([item(1)], ctx([p]), [], { kind: 'amount', value: 1.234 });
    expect(cartError(satang)).toBe('ส่วนลดท้ายบิล: จำนวนเงินส่วนลดพิเศษไม่ถูกต้อง');
  });

  it('warns (without blocking) when the line ends up below cost', () => {
    const p = product(1, { currentPrice: 1070, avgCost: 900 }); // net 1000, cost 900
    const cart = priceCart(
      [item(1, 1, { manualDiscount: { kind: 'percent', value: 20 } })],
      ctx([p]),
    );
    expect(cart.issues).toEqual([
      {
        cartIndex: 0,
        productId: 1,
        message: 'SKU-1 ขายต่ำกว่าทุนหลังส่วนลดพิเศษ',
        blocking: false,
      },
    ]);
    expect(cartError(cart)).toBeNull();
  });

  it('leaves promotion eligibility alone', () => {
    // 1000 reaches the bill promotion; a 50% manual discount does not take it away
    const cart = priceCart(
      [item(1, 1, { manualDiscount: { kind: 'percent', value: 50 } })],
      ctx([product(1, { currentPrice: 1000 })], [billPromo(5)]),
    );
    expect(cart.billDiscount).toBe(100);
    expect(cart.lines[0]).toMatchObject({ billDiscount: 100, manualDiscount: 450, amount: 450 });
  });

  it('needs a reason and keeps staff within the ceiling', () => {
    const at = (value: number) =>
      priceCart(
        [item(1, 1, { manualDiscount: { kind: 'percent', value } })],
        ctx([product(1, { currentPrice: 1000 })]),
      );
    const rule = { reason: 'ลูกค้าประจำ', isAdmin: false, maxPercent: 5 };
    expect(
      manualDiscountError(priceCart([item(1)], ctx([product(1)])), { ...rule, reason: '' }),
    ).toBe(null);
    expect(manualDiscountError(at(5), { ...rule, reason: ' ' })).toBe('กรุณาระบุเหตุผลส่วนลดพิเศษ');
    expect(manualDiscountError(at(5), rule)).toBeNull();
    expect(manualDiscountError(at(6), rule)).toBe(
      'ส่วนลดพิเศษ SKU-1 เกิน 5% — ให้ผู้ดูแลระบบทำรายการ',
    );
    expect(manualDiscountError(at(6), { ...rule, isAdmin: true })).toBeNull();
    expect(manualDiscountError(at(1), { ...rule, maxPercent: 0 })).not.toBeNull();
  });
});
