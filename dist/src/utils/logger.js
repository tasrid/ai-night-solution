"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.logger = void 0;
function writeLog(level, message, meta) {
    const entry = {
        ts: new Date().toISOString(),
        level,
        message,
        ...(meta ? { meta } : {}),
    };
    const line = JSON.stringify(entry);
    if (level === 'error') {
        console.error(line);
    }
    else if (level === 'warn') {
        console.warn(line);
    }
    else {
        console.log(line);
    }
}
exports.logger = {
    info(message, meta) {
        writeLog('info', message, meta);
    },
    warn(message, meta) {
        writeLog('warn', message, meta);
    },
    error(message, meta) {
        writeLog('error', message, meta);
    },
};
