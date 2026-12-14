'use strict';

// At most one open pane. open() supersedes any in-flight open by ticket: a
// reply that arrives after a newer open is closed and resolves null.
class Panes {
  constructor(client) {
    this.client = client;
    this.ticket = 0;
    this.nextId = 1;
    this.current = null; // { id, address, stream }
  }

  open(address, cols, rows) {
    const ticket = ++this.ticket;
    const prev = this.current;
    this.current = null;
    if (prev) prev.stream.close();
    return this.client.attach(address, cols, rows).then((stream) => {
      if (ticket !== this.ticket) {
        stream.close();
        return null;
      }
      const id = this.nextId++;
      this.current = { id, address, stream };
      return { id, stream };
    });
  }

  get(id) {
    if (this.current && this.current.id === id) return this.current.stream;
    return null;
  }

  close(id) {
    if (this.current && this.current.id === id) {
      const { stream } = this.current;
      this.current = null;
      stream.close();
    }
  }
}

module.exports = { Panes };