// Limit password guesses per client address. Successful sign-ins do not reset the
// count, so a valid account cannot be used to keep guessing another one.
export function loginLimiter({ limit = 20, period = 60000, capacity = 10000 } = {}) {
  const failures = new Map()
  return {
    // Seconds until this address may try again, or 0.
    wait(address, now = Date.now()) {
      const entry = failures.get(address)
      if (!entry) return 0
      if (entry.until <= now) failures.delete(address)
      else if (entry.count >= limit) return Math.ceil((entry.until - now) / 1000)
      return 0
    },
    fail(address, now = Date.now()) {
      const entry = failures.get(address)
      if (entry?.until > now) {
        entry.count++
        return
      }
      // Entries are in expiry order because the period is constant.
      failures.delete(address)
      if (failures.size >= capacity) failures.delete(failures.keys().next().value)
      failures.set(address, { count: 1, until: now + period })
    },
  }
}
