export const payloadCache = new Map();
export const missingTableCache = new Map();

/**
 * Clear cached field attendance payloads and missing-table hints so
 * employee role or schedule updates take effect immediately.
 */
export function invalidateFieldAttendanceCache() {
  payloadCache.clear();
  missingTableCache.clear();
}
