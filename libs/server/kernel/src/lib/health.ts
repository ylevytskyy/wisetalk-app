/** Process-level readiness flag shared by the HTTP and gRPC health endpoints. */
export class HealthState {
  private ready = false;

  markReady(): void {
    this.ready = true;
  }

  markNotReady(): void {
    this.ready = false;
  }

  isReady(): boolean {
    return this.ready;
  }
}
