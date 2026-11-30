// Starting points for the configuration (the screen offers the same). Each is a configuration written out, so it can be copied and changed; anything left out takes its default.

export const PRESETS: Record<string, unknown> = {
  /** A real chain in miniature, to see that everything works: about a minute and a half. */
  tiny: {
    name: 'Tiny',
    branches: [{ kind: 'sale', tills: 2 }],
    catalog: { products: 100, customers: 20 },
    traffic: {
      durationSeconds: 20,
      rampUpSeconds: 3,
      salesPerMinutePerTill: 30,
      managerDashboardEverySeconds: 5,
      managerReportEverySeconds: 10,
      hqReadEverySeconds: 5,
    },
    limits: { drainSeconds: 30 },
  },
  /** A small chain: two shops and a warehouse. */
  small: {
    name: 'Small chain',
    branches: [{ kind: 'sale', tills: 4 }, { kind: 'sale', tills: 4 }, { kind: 'stock' }],
    catalog: { products: 1000, customers: 100 },
    traffic: { durationSeconds: 90, rampUpSeconds: 15, salesPerMinutePerTill: 12 },
  },
  /** The default: three shops of five tills and a warehouse. */
  medium: {
    name: 'Medium chain',
    branches: [{ kind: 'sale', tills: 5 }, { kind: 'sale', tills: 5 }, { kind: 'sale', tills: 5 }, { kind: 'stock' }],
  },
  /** A large chain: eight busy shops and two warehouses (needs a strong PC). */
  large: {
    name: 'Large chain',
    branches: [
      { kind: 'sale', tills: 15 },
      { kind: 'sale', tills: 15 },
      { kind: 'sale', tills: 15 },
      { kind: 'sale', tills: 15 },
      { kind: 'sale', tills: 15 },
      { kind: 'sale', tills: 15 },
      { kind: 'sale', tills: 15 },
      { kind: 'sale', tills: 15 },
      { kind: 'stock' },
      { kind: 'stock' },
    ],
    catalog: { products: 5000, customers: 300 },
    traffic: { durationSeconds: 300, rampUpSeconds: 60, salesPerMinutePerTill: 6 },
    limits: { drainSeconds: 120 },
  },
  /**
   * The soak test (docs/20 §10): three shops of twelve tills at a steady, realistic pace (about 2 sales a second a shop, more than a real shop makes) for EIGHT HOURS, with a
   * backup of every program every half hour while the tills sell, a manager's all-history report every minute and HQ reading the chain every 30 s. It is not about speed: it
   * watches what slowly gets worse (memory, database and write-ahead file sizes, the last hour's sales against the first). Turn the PC's sleep off first.
   */
  soak: {
    name: 'Soak, 8 hours',
    branches: [{ kind: 'sale', tills: 12 }, { kind: 'sale', tills: 12 }, { kind: 'sale', tills: 12 }, { kind: 'stock' }],
    catalog: { products: 5000, customers: 400 },
    traffic: {
      durationSeconds: 28_800,
      rampUpSeconds: 120,
      salesPerMinutePerTill: 6,
      managerDashboardEverySeconds: 15,
      managerReportEverySeconds: 60,
      hqReadEverySeconds: 30,
      backupEverySeconds: 1800,
    },
    limits: { drainSeconds: 600 },
  },
};
