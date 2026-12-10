export type CircuitState = 'closed' | 'open' | 'half_open';

/**
 * Outbound downstream resilience circuit breaker for Gateway -> BL calls (NFR-REL-003).
 * Opens after consecutive 5xx / transport failures; never trips on 4xx client responses.
 */
export class GwCircuitBreaker {
  private state: CircuitState = 'closed';
  private consecutiveFailures = 0;
  private openedAtMs = 0;

  constructor(
    private readonly failureThreshold = 5,
    private readonly openWindowMs = 30_000,
    private readonly nowMs: () => number = () => Date.now(),
  ) {}

  canAttempt(): boolean {
    if (this.state === 'open') {
      if (this.nowMs() - this.openedAtMs >= this.openWindowMs) {
        this.state = 'half_open';
        return true;
      }
      return false;
    }
    return true;
  }

  recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.state = 'closed';
    this.openedAtMs = 0;
  }

  recordFailure(): void {
    this.consecutiveFailures += 1;
    if (this.state === 'half_open' || this.consecutiveFailures >= this.failureThreshold) {
      this.state = 'open';
      this.openedAtMs = this.nowMs();
    }
  }

  getState(): CircuitState {
    if (this.state === 'open' && this.nowMs() - this.openedAtMs >= this.openWindowMs) {
      this.state = 'half_open';
    }
    return this.state;
  }

  getNumericState(): 0 | 1 | 2 {
    const s = this.getState();
    if (s === 'closed') return 0;
    if (s === 'open') return 1;
    return 2;
  }
}
