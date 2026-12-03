import type { Category, Country, Currency } from '../domain/types.js';

/**
 * Initial data in the shape of the existing customer/product modules.
 * Deliberately covers the edge cases the Orders module has to handle (noted per record).
 */

export interface SeedCustomer {
  id: string;
  name: string;
  email: string;
  deliveryCountry: Country;
  orderCurrency: Currency;
  completedOrdersCount: number;
  abandonedOrdersCount: number;
  discountCoupons: { code: string; expired: boolean; discountPercentage: number; category: Category | null }[];
}

export interface SeedProduct {
  id: string;
  name: string;
  shortDescription: string;
  inStock: number;
  allowSellingWhenOutOfStock: boolean;
  category: Category | null;
  priceList: { gbpMinor?: number; eurMinor?: number };
}

export const SEED_CUSTOMERS: SeedCustomer[] = [
  {
    id: 'cus_001',
    name: 'Alice Smith',
    email: 'alice@example.com',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
    completedOrdersCount: 3,
    abandonedOrdersCount: 0,
    discountCoupons: [
      { code: 'WELCOME10', expired: false, discountPercentage: 10, category: null }, // whole order
      { code: 'FURNITURE20', expired: false, discountPercentage: 20, category: 'furniture' }, // category-scoped
      { code: 'SUMMER15', expired: true, discountPercentage: 15, category: null }, // expired
    ],
  },
  {
    id: 'cus_002',
    name: 'Seán Murphy',
    email: 'sean@example.ie',
    deliveryCountry: 'IE', // 23% VAT
    orderCurrency: 'EUR',
    completedOrdersCount: 1,
    abandonedOrdersCount: 2,
    discountCoupons: [{ code: 'TECH15', expired: false, discountPercentage: 15, category: 'electronics' }],
  },
  {
    id: 'cus_003',
    name: 'Bob Jones',
    email: 'bob@example.com',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
    completedOrdersCount: 0,
    abandonedOrdersCount: 0,
    discountCoupons: [], // no coupons
  },
  {
    id: 'cus_004',
    name: 'Aoife Kelly',
    email: 'aoife@example.ie',
    deliveryCountry: 'IE',
    orderCurrency: 'EUR',
    completedOrdersCount: 7,
    abandonedOrdersCount: 1,
    discountCoupons: [
      { code: 'LOYAL12.5', expired: false, discountPercentage: 12.5, category: null }, // fractional %, rounding
    ],
  },
  {
    id: 'cus_005',
    name: 'Emma Brown',
    email: 'emma@example.com',
    deliveryCountry: 'GB', // UK delivery (20% VAT) ...
    orderCurrency: 'EUR', // ... but pays in EUR: currency and VAT country are independent
    completedOrdersCount: 0,
    abandonedOrdersCount: 0,
    discountCoupons: [{ code: 'WELCOME10', expired: false, discountPercentage: 10, category: null }], // same code as Alice's
  },
];

export const SEED_PRODUCTS: SeedProduct[] = [
  {
    id: 'prd_001',
    name: 'Oak Dining Table',
    shortDescription: 'Solid oak table that seats six.',
    inStock: 5,
    allowSellingWhenOutOfStock: false,
    category: 'furniture',
    priceList: { gbpMinor: 49900, eurMinor: 57900 },
  },
  {
    id: 'prd_002',
    name: 'Ergonomic Office Chair',
    shortDescription: 'Adjustable lumbar support and armrests.',
    inStock: 12,
    allowSellingWhenOutOfStock: false,
    category: 'furniture',
    priceList: { gbpMinor: 18999, eurMinor: 21999 },
  },
  {
    id: 'prd_003',
    name: 'Walnut Bookshelf',
    shortDescription: 'Five shelves. Made to order — can be backordered.',
    inStock: 0,
    allowSellingWhenOutOfStock: true, // backorder allowed
    category: 'furniture',
    priceList: { gbpMinor: 12900, eurMinor: 14900 },
  },
  {
    id: 'prd_004',
    name: 'Wireless Headphones',
    shortDescription: 'Noise-cancelling, 30h battery.',
    inStock: 25,
    allowSellingWhenOutOfStock: false,
    category: 'electronics',
    priceList: { gbpMinor: 14999, eurMinor: 16999 },
  },
  {
    id: 'prd_005',
    name: '27" 4K Monitor',
    shortDescription: 'IPS panel, USB-C power delivery.',
    inStock: 3, // low stock
    allowSellingWhenOutOfStock: false,
    category: 'electronics',
    priceList: { gbpMinor: 32900, eurMinor: 37900 },
  },
  {
    id: 'prd_006',
    name: 'Mechanical Keyboard',
    shortDescription: 'Hot-swappable switches.',
    inStock: 0, // sold out, no backorders
    allowSellingWhenOutOfStock: false,
    category: 'electronics',
    priceList: { gbpMinor: 8999, eurMinor: 9999 },
  },
  {
    id: 'prd_007',
    name: 'USB-C Hub',
    shortDescription: '7-in-1 hub. UK only.',
    inStock: 40,
    allowSellingWhenOutOfStock: false,
    category: 'electronics',
    priceList: { gbpMinor: 3999 }, // no EUR price
  },
  {
    id: 'prd_008',
    name: 'Desk Lamp',
    shortDescription: 'Dimmable LED lamp.',
    inStock: 18,
    allowSellingWhenOutOfStock: false,
    category: null, // uncategorised: only whole-order coupons apply
    priceList: { gbpMinor: 2499, eurMinor: 2899 },
  },
  {
    id: 'prd_009',
    name: 'Ceramic Plant Pot',
    shortDescription: 'Hand-glazed, 20cm.',
    inStock: 1, // last unit: good for concurrency demo
    allowSellingWhenOutOfStock: false,
    category: null,
    priceList: { gbpMinor: 1299, eurMinor: 1499 },
  },
  {
    id: 'prd_010',
    name: 'Irish Linen Throw',
    shortDescription: 'Woven in Donegal. Ireland only.',
    inStock: 10,
    allowSellingWhenOutOfStock: false,
    category: null,
    priceList: { eurMinor: 4500 }, // no GBP price
  },
  {
    id: 'prd_011',
    name: 'Standing Desk',
    shortDescription: 'Electric height adjustment.',
    inStock: 2,
    allowSellingWhenOutOfStock: true, // partial stock + backorder
    category: 'furniture',
    priceList: { gbpMinor: 54900, eurMinor: 62900 },
  },
  {
    id: 'prd_012',
    name: 'Smart Speaker',
    shortDescription: 'Voice assistant, multi-room audio.',
    inStock: 15,
    allowSellingWhenOutOfStock: false,
    category: 'electronics',
    priceList: { gbpMinor: 7999, eurMinor: 8999 },
  },
];
