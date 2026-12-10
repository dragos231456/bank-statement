/** Seeded categories. `slug` is stable; the user may rename a category or change its color. */
export const DEFAULT_CATEGORIES = [
  { slug: 'groceries', name: 'Groceries', color: '#2f9e44' },
  { slug: 'restaurants', name: 'Restaurants & cafes', color: '#e8590c' },
  { slug: 'delivery', name: 'Food delivery', color: '#f59f00' },
  { slug: 'transport', name: 'Transport', color: '#1c7ed6' },
  { slug: 'fuel', name: 'Fuel', color: '#495057' },
  { slug: 'shopping', name: 'Shopping', color: '#c2255c' },
  { slug: 'subscriptions', name: 'Subscriptions', color: '#7048e8' },
  { slug: 'bills', name: 'Bills & utilities', color: '#0c8599' },
  { slug: 'health', name: 'Health', color: '#e03131' },
  { slug: 'personal-care', name: 'Personal care', color: '#d6336c' },
  { slug: 'sport', name: 'Sport & fitness', color: '#37b24d' },
  { slug: 'entertainment', name: 'Entertainment', color: '#ae3ec9' },
  { slug: 'travel', name: 'Travel', color: '#1098ad' },
  { slug: 'cash', name: 'Cash', color: '#868e96' },
  { slug: 'fees', name: 'Fees', color: '#5c7cfa' },
  { slug: 'people', name: 'People (transfers)', color: '#fd7e14' },
  { slug: 'own-accounts', name: 'Your other accounts', color: '#748ffc' },
  { slug: 'uncategorized', name: 'Uncategorized', color: '#adb5bd' },
] as const;

export type CategorySlug = (typeof DEFAULT_CATEGORIES)[number]['slug'];

/**
 * Keyword rules, matched as whole words against the destination key (lowercase, no diacritics).
 * Longer patterns win, so "bolt food" beats "bolt" and "metro de madrid" beats "metro".
 */
export const BUILTIN_RULES: Record<Exclude<CategorySlug, 'uncategorized' | 'people' | 'cash' | 'own-accounts'>, string[]> = {
  groceries: ['lidl', 'kaufland', 'carrefour', 'carrefour market', 'mega image', 'profi', 'auchan', 'penny', 'metro', 'tesco', 'whole foods market', 'billa', 'spar', 'aldi', 'la doi pasi', 'selgros', 'cora', 'annabella', 'freshful', 'sezamo', 'vilgain', 'mercadona', 'rewe', 'edeka', 'sainsbury', 'co-op', 'waitrose', 'albert heijn', 'delhaize'],
  restaurants: ['burger king', "mcdonald's", 'mcdonalds', 'kfc', 'taco bell', 'pizza hut', 'five guys', 'starbucks', 'costa coffee', 'tucano', 'ted\'s coffee', '5 to go', 'pizza', 'pizzeria', 'restaurant', 'restaurante', 'ristorante', 'bistro', 'cafe', 'caffe', 'coffee', 'coffee house', 'espresso bar', 'bakery', 'patiserie', 'cofetarie', 'trattoria', 'brasserie', 'pub', 'bar', 'grill', 'sushi', 'kebab', 'shaorma', 'burger', 'food truck', 'hawksmoor', 'blank street coffee', 'selecta'],
  delivery: ['bolt food', 'glovo', 'tazz', 'uber eats', 'foodpanda', 'wolt', 'deliveroo', 'just eat', 'takeaway.com'],
  transport: ['bolt', 'uber', 'free now', 'blackcab', 'ctp', 'stb', 'metrorex', 'transport for london', 'tfl', 'metro de madrid', 'greater anglia', 'cfr calatori', 'cfr', 'trenitalia', 'renfe', 'db bahn', 'flixbus', 'parking', 'parcare', 'car wash', 'rovinieta', 'goto', 'lime', 'tier', 'bird'],
  fuel: ['petrom', 'omv', 'rompetrol', 'mol', 'lukoil', 'shell', 'socar', 'gazprom', 'm. petrol', 'bp', 'esso', 'agip', 'repsol', 'circle k'],
  shopping: ['emag', 'altex', 'flanco', 'dedeman', 'ikea', 'jysk', 'pepco', 'decathlon', 'zara', 'h&m', 'primark', 'next', 'puma', 'adidas', 'nike', 'shein', 'temu', 'aliexpress', 'amazon', 'lego store', 'el corte ingles', 'answear', 'bestsecret', 'about you', 'fashion days', 'notino', 'global e', 'scayle payments', 'ridge', 'istyle', 'florarie', 'florariile', 'flowers', 'sport vision', 'hervis', 'mango', 'reserved', 'c&a', 'deichmann', 'libris', 'carturesti', 'elefant'],
  subscriptions: ['netflix', 'spotify', 'youtube', 'apple', 'hbo', 'hbo max', 'disney', 'disney+', 'google', 'icloud', 'chatgpt', 'openai', 'claude.ai', 'anthropic', 'microsoft', 'adobe', 'dropbox', 'amazon prime', 'voyo', 'skyshowtime', 'duolingo', 'udemy', 'pearson.com', 'coursera'],
  bills: ['digi', 'orange', 'vodafone', 'telekom', 'enel', 'engie', 'e.on', 'eon', 'electrica', 'hidroelectrica', 'ppc', 'apa nova', 'compania de apa', 'upc', 'primaria', 'ghiseul.ro', 'anaf', 'asociatia de proprietari'],
  health: ['dr.max', 'catena', 'help net', 'sensiblu', 'farmacia tei', 'remediumfarm', 'ducfarm', 'elmafarm', 'alphega farmacie', 'farmacie', 'farmacia', 'pharmacy', 'regina maria', 'medlife', 'sanador', 'synevo', 'dentist', 'clinica', 'clinic'],
  'personal-care': ['dm drogerie', 'dm', 'rituals', 'sephora', 'douglas', 'barber', 'barbershop', 'salon', 'beauty', 'nails', 'cosmetics'],
  sport: ['wellhub', '7card', 'world class', 'worldclass', 'stay fit', 'facilitati sportive', 'inchiriere teren sport', 'fitness', 'gym', 'climbing', 'swimming'],
  entertainment: ['cinema city', 'cinemacity', 'happy cinema', 'untold', 'neversea', 'electric castle', 'iabilet', 'entertix', 'bilete.ro', 'eventim', 'ticketmaster', 'axs', 'gpticketshop', 'riot games', 'steam', 'playstation', 'xbox', 'nintendo', 'epic games', 'g2a.com', 'hungaroring', 'real madrid cf', 'fc bayern munchen', 'euro disney', 'disneyland', 'the o2', 'therme', 'emozia', 'escape', 'bowling', 'museum', 'muzeul', 'zoo', 'concert'],
  travel: ['wizz air', 'ryanair', 'tarom', 'blue air', 'lufthansa', 'easyjet', 'booking.com', 'airbnb', 'hotel', 'novotel', 'ibis', 'hilton', 'marriott', 'hostel', 'airport', 'aeropuerto', 'resort'],
  fees: ['metal plan fee', 'premium plan fee', 'plus plan fee', 'ultra plan fee', 'plan fee'],
};
