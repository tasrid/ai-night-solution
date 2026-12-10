"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sessionLock = void 0;
class SessionLockManager {
    queues = new Map();
    async runExclusive(sessionId, task) {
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
exports.sessionLock = new SessionLockManager();
