type TaskFn<T> = () => Promise<T>;

class SessionLockManager {
  private readonly queues = new Map<string, Promise<unknown>>();

  async runExclusive<T>(sessionId: string, task: TaskFn<T>): Promise<T> {
    const previous = this.queues.get(sessionId) ?? Promise.resolve();

    const current = previous
      .catch(() => {
        // Ignore prior errors so subsequent tasks in the same session still execute
      })
      .then(task);

    const tracked = current.finally(() => {
      if (this.queues.get(sessionId) === tracked) {
        this.queues.delete(sessionId);
      }
    });

    this.queues.set(sessionId, tracked);
    return current;
  }
}

export const sessionLock = new SessionLockManager();