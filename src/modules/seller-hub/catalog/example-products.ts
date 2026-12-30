import type { FieldValues } from './catalog-fields';
import type { ProductDraft } from './seller-catalog-writer.service';

const HOME = 'Example Traders, 12 Station Road, Ahmedabad 380001';

/** [SKU, MRP, price, cost, pieces, what differs]; money in rupees. */
type Item = [sku: string, mrp: number, price: number, cost: number, stock: number, own?: FieldValues];

const example = (values: FieldValues, ...items: Item[]): ProductDraft => ({
  values: { brand: 'Example', countryOfOrigin: 'India', manufacturer: HOME, packer: HOME, ...values },
  skus: items.map(([sku, mrp, price, cost, stock, own]) => ({
    sku: `DEMO-${sku}`,
    values: { mrpPaise: mrp * 100, pricePaise: price * 100, costPaise: cost * 100, stock, lowStockAt: 5, ...own },
  })),
});

const box = (weightG: number, lengthCm: number, widthCm: number, heightCm: number): FieldValues => ({
  weightG,
  lengthCm,
  widthCm,
  heightCm,
});

/**
 * To try the Seller Hub with. No EAN and no FSSAI number: an invented one can belong to a real product or company. The
 * HSN codes and GST rates are usual ones; a seller must check them for the own product.
 */
export const EXAMPLE_PRODUCTS: ProductDraft[] = [
  example(
    {
      name: 'Cotton Round Neck T-Shirt',
      category: 'Men T-Shirts',
      hsn: '61091000',
      gstRate: 5,
      ...box(180, 28, 22, 2),
      material: '100% cotton, 180 GSM',
      care: 'Machine wash cold with like colours',
      title: 'Example Men Cotton Round Neck Half Sleeve T-Shirt',
      bullets: 'Soft combed cotton|Regular fit|Ribbed round neck|Does not shrink after washing',
      keywords: 'cotton t shirt, half sleeve, round neck, men t shirt, casual',
      description: 'A plain cotton T-shirt for every day, with a ribbed neck that keeps its shape.',
      sizeChart: 'S: chest 38 in\nM: chest 40 in\nL: chest 42 in',
    },
    ['TSHIRT-NAVY-S', 799, 399, 165, 24, { color: 'Navy', size: 'S' }],
    ['TSHIRT-NAVY-M', 799, 399, 165, 40, { color: 'Navy', size: 'M' }],
    ['TSHIRT-NAVY-L', 799, 399, 170, 3, { color: 'Navy', size: 'L' }],
  ),
  example(
    {
      name: 'Block Print Cotton Kurti',
      category: 'Women Kurtis',
      hsn: '62114210',
      gstRate: 5,
      ...box(260, 32, 25, 3),
      material: 'Cotton cambric',
      care: 'Hand wash separately in cold water',
      bullets: 'Hand block print|Three-quarter sleeves|Side pockets|Length 44 inches',
      keywords: 'kurti, block print, cotton kurti, ethnic wear',
      description: 'A straight cotton kurti with a hand block print and two side pockets.',
    },
    ['KURTI-INDIGO-M', 1499, 749, 320, 18, { color: 'Indigo', size: 'M' }],
    ['KURTI-INDIGO-L', 1499, 749, 320, 15, { color: 'Indigo', size: 'L' }],
    ['KURTI-INDIGO-XL', 1499, 749, 330, 0, { color: 'Indigo', size: 'XL' }],
  ),
  example(
    {
      name: 'Banarasi Silk Blend Saree',
      category: 'Women Sarees',
      hsn: '54075490',
      gstRate: 5,
      ...box(650, 38, 28, 5),
      material: 'Art silk with zari border',
      care: 'Dry clean only',
      bullets: 'Woven zari border|5.5 m saree with 0.8 m blouse piece|Festive wear',
      description: 'A woven saree with a zari border and an unstitched blouse piece.',
    },
    ['SAREE-MAROON', 3999, 1899, 980, 12, { color: 'Maroon', size: 'Free size' }],
  ),
  example(
    {
      name: 'King Size Cotton Bedsheet with 2 Pillow Covers',
      category: 'Bedsheets',
      hsn: '63041910',
      gstRate: 5,
      ...box(1100, 36, 28, 6),
      material: '144 TC cotton',
      care: 'Machine wash, do not bleach',
      bullets: 'Fits a 6 x 6.5 ft bed|Two pillow covers included|Colour stays after washing',
      description: 'A printed king size bedsheet, 108 x 108 inches, with two pillow covers.',
    },
    ['BEDSHEET-BLUE-KING', 1999, 899, 470, 30, { color: 'Blue', size: 'King', packSize: '1 sheet, 2 covers' }],
  ),
  example(
    {
      name: 'Stainless Steel Water Bottle 1 Litre',
      category: 'Kitchen',
      hsn: '73239390',
      gstRate: 5,
      ...box(320, 28, 9, 9),
      material: 'Stainless steel 304',
      bullets: 'Food grade steel|Leak proof cap|Single wall, for cold and room temperature water',
      description: 'A one litre single wall bottle for school, office and travel.',
    },
    ['BOTTLE-1L', 699, 349, 170, 60, { color: 'Silver', size: '1 L' }],
  ),
  example(
    {
      name: 'Aluminium Pressure Cooker 3 Litre',
      category: 'Kitchen',
      hsn: '76151030',
      gstRate: 5,
      ...box(1900, 40, 25, 20),
      material: 'Virgin aluminium',
      bullets: 'Works on gas|Outer lid|Safety valve and spare gasket',
      description: 'A three litre outer lid cooker for a family of three or four.',
    },
    ['COOKER-3L', 1895, 1249, 790, 14, { size: '3 L' }],
  ),
  example(
    {
      name: 'Wireless Earbuds with Charging Case',
      category: 'Audio',
      hsn: '85183000',
      gstRate: 18,
      ...box(150, 12, 10, 5),
      material: 'ABS plastic',
      bullets: 'Bluetooth 5.3|Up to 24 hours with the case|Type-C charging',
      description: 'Light earbuds for calls and music, with a pocket size charging case.',
    },
    ['EARBUDS-BLACK', 2999, 1199, 620, 35, { color: 'Black' }],
    ['EARBUDS-WHITE', 2999, 1199, 620, 4, { color: 'White' }],
  ),
  example(
    {
      name: 'LED Bulb 9 W Cool White (Pack of 4)',
      category: 'Lighting',
      hsn: '85395200',
      gstRate: 18,
      ...box(300, 26, 13, 7),
      bullets: 'B22 base|900 lumen each|One year warranty',
      description: 'Four 9 watt LED bulbs with a B22 base for homes and shops.',
    },
    ['LED-9W-4', 560, 299, 172, 80, { packSize: 'Pack of 4' }],
  ),
  example(
    {
      name: 'Haldi Powder 500 g',
      category: 'Spices',
      hsn: '09103030',
      gstRate: 5,
      ...box(540, 22, 15, 4),
      shelfLifeDays: 270,
      bullets: 'From Salem turmeric|No added colour|Resealable pack',
      description: 'Ground turmeric for daily cooking, in a pack that closes again.',
    },
    ['HALDI-500G', 199, 149, 88, 45, { size: '500 g' }],
  ),
  example(
    {
      name: 'Assam CTC Tea 1 kg',
      category: 'Tea & Coffee',
      hsn: '09024020',
      gstRate: 5,
      ...box(1040, 28, 18, 8),
      shelfLifeDays: 365,
      bullets: 'Strong and dark|Good with milk|Packed within 30 days of making',
      description: 'A strong CTC tea from Assam for milk tea.',
    },
    ['TEA-1KG', 560, 445, 310, 28, { size: '1 kg' }],
  ),
  example(
    {
      name: 'Multiflora Honey 1 kg',
      category: 'Grocery',
      hsn: '04090000',
      gstRate: 5,
      ...box(1250, 18, 10, 10),
      shelfLifeDays: 540,
      bullets: 'Filtered, not heated|Glass jar',
      description: 'Honey from many flowers, in a glass jar.',
    },
    ['HONEY-1KG', 499, 379, 235, 20, { size: '1 kg' }],
  ),
  example(
    {
      name: 'Aloe Vera Face Gel 200 ml',
      category: 'Skin Care',
      hsn: '33049990',
      gstRate: 18,
      ...box(240, 8, 8, 7),
      bullets: 'For face and hair|Light, not sticky|No added colour',
      description: 'A light aloe vera gel for face and hair.',
    },
    ['ALOE-200ML', 299, 179, 74, 50, { size: '200 ml' }],
  ),
  example(
    {
      name: 'Sandal Bathing Soap (Pack of 6)',
      category: 'Bath',
      hsn: '34011110',
      gstRate: 5,
      ...box(660, 20, 13, 7),
      bullets: 'Six soaps of 100 g|Sandal fragrance',
      description: 'Six bathing soaps of 100 g with a sandal fragrance.',
    },
    ['SOAP-6', 300, 225, 138, 40, { packSize: 'Pack of 6' }],
  ),
  example(
    {
      name: 'Single Line Notebook 172 Pages (Pack of 6)',
      category: 'Stationery',
      hsn: '48202000',
      gstRate: 0,
      ...box(1500, 25, 18, 8),
      bullets: '57 GSM paper|Size 24 x 18 cm|Hard to tear cover',
      description: 'Six ruled notebooks for school and college.',
    },
    ['NOTEBOOK-6', 420, 330, 228, 55, { packSize: 'Pack of 6' }],
  ),
  example(
    {
      name: 'Wooden Building Blocks 50 Pieces',
      category: 'Toys',
      hsn: '95030020',
      gstRate: 5,
      ...box(900, 25, 20, 8),
      material: 'Neem wood, water based colours',
      bullets: 'For 3 years and above|Smooth edges|Cotton bag included',
      description: 'Fifty coloured wooden blocks in a cotton bag.',
    },
    ['BLOCKS-50', 999, 599, 310, 22, { packSize: '50 pieces' }],
  ),
  example(
    {
      name: 'Anti Slip Yoga Mat 6 mm',
      category: 'Fitness',
      hsn: '95069190',
      gstRate: 5,
      ...box(900, 62, 12, 12),
      material: 'EVA foam',
      bullets: '6 mm thick|72 x 24 inches|Carry strap included',
      description: 'A 6 mm mat with a strap, for yoga and floor exercises.',
    },
    ['YOGA-GREEN', 1299, 549, 285, 26, { color: 'Green' }],
    ['YOGA-PURPLE', 1299, 549, 285, 19, { color: 'Purple' }],
  ),
  example(
    {
      name: 'Laptop Backpack 30 Litre',
      category: 'Bags',
      hsn: '42029200',
      gstRate: 18,
      ...box(720, 46, 32, 8),
      material: 'Polyester',
      bullets: 'Fits a 15.6 inch laptop|Rain cover included|Three compartments',
      description: 'A backpack for college and office with a padded laptop pocket.',
    },
    ['BACKPACK-GREY', 2499, 999, 540, 16, { color: 'Grey', size: '30 L' }],
  ),
  example(
    {
      name: 'Men EVA Slippers',
      category: 'Men Footwear',
      hsn: '64022090',
      gstRate: 5,
      ...box(350, 30, 20, 9),
      material: 'EVA sole, PU strap',
      bullets: 'Light|Can be washed|For home and outside',
      description: 'Light slippers with a soft EVA sole.',
      sizeChart: 'UK 8: 26.5 cm\nUK 9: 27.5 cm',
    },
    ['SLIPPER-BLACK-8', 599, 299, 142, 25, { color: 'Black', size: 'UK 8' }],
    ['SLIPPER-BLACK-9', 599, 299, 142, 2, { color: 'Black', size: 'UK 9' }],
  ),
  example(
    {
      name: 'Rose Agarbatti (Pack of 120 Sticks)',
      category: 'Pooja',
      hsn: '33074100',
      gstRate: 5,
      ...box(190, 24, 7, 4),
      bullets: '120 sticks|Burns about 30 minutes each',
      description: 'Rose incense sticks for daily pooja.',
    },
    ['AGARBATTI-120', 150, 99, 46, 70, { packSize: '120 sticks' }],
  ),
  example(
    {
      name: 'Brass Diya (Set of 2)',
      category: 'Pooja',
      hsn: '74198030',
      gstRate: 5,
      ...box(260, 10, 10, 6),
      material: 'Brass',
      care: 'Clean with lemon or pitambari, then dry',
      bullets: 'Solid brass|8 cm wide|Set of two',
      description: 'Two solid brass diyas for pooja and festivals.',
    },
    ['DIYA-2', 649, 399, 215, 17, { packSize: 'Set of 2' }],
  ),
];
