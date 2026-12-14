export * from './api/api-error.js';
export * from './checks/index.js';

/** Response body of GET /api/health. */
export type HealthResponse = {
  status: 'ok';
};
