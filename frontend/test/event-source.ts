/** Stands in for the browser's `EventSource`, which jsdom lacks: the test plays the server. */
export class FakeEventSource {
  static instances: FakeEventSource[] = [];

  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  closed = false;

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }

  close() {
    this.closed = true;
  }

  /** The server accepted the connection (again, after a drop). */
  open() {
    this.onopen?.();
  }

  /** The server sent an event. */
  emit(data: object) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
}
