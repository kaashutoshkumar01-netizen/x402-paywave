// Live updates hub (same idea as the course's useWatchContractEvent, but for the seller server):
// every paid call is broadcast to all open dashboards over Server-Sent Events (SSE).
// Pure and dependency-free so it can be unit tested with fake clients.
export type Client = { write(chunk: string): unknown };

export class EventHub {
  private clients = new Set<Client>();
  add(c: Client) { this.clients.add(c); }
  remove(c: Client) { this.clients.delete(c); }
  get size() { return this.clients.size; }
  broadcast(event: string, data: unknown) {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of [...this.clients]) {
      try { c.write(frame); } catch { this.clients.delete(c); }
    }
  }
}
