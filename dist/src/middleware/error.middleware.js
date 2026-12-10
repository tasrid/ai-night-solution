"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.errorMiddleware = errorMiddleware;
const decide_validator_1 = require("../validators/decide.validator");
const logger_1 = require("../utils/logger");
function errorMiddleware(err, _req, res, _next) {
    if (err instanceof decide_validator_1.DecideValidationError) {
        res.status(err.httpStatus).json({ error: err.code });
        return;
    }
    logger_1.logger.error('Unhandled error in request pipeline', {
        error: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'INTERNAL_SERVER_ERROR' });
}
