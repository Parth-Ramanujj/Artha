/**
 * Rough running cost per month in rupees (AI tokens, APIs, server share), for the profit view.
 * Kept out of agents.ts: the public brochure loads that file, and customers must not see what an agent costs you.
 */
const PER_MONTH: Record<string, number> = {
  whatsapp: 600,
  social: 900,
  sales: 900,
  // ~₹3.5/min telephony + voice AI for the 300 included minutes, plus server share.
  calling: 1300,
  crm: 300,
  google: 250,
  seller: 200,
};

/** The full team costs what its agents cost together. */
export const monthlyCost = (agentId: string): number =>
  agentId === 'team' ? Object.values(PER_MONTH).reduce((sum, c) => sum + c, 0) : (PER_MONTH[agentId] ?? 0);
