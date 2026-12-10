"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handleJsonParseError = handleJsonParseError;
exports.validateDecideRequest = validateDecideRequest;
const decide_validator_1 = require("../validators/decide.validator");
function handleJsonParseError(err, _req, res, next) {
    if (typeof err === 'object' &&
        err !== null &&
        'type' in err &&
        err.type === 'entity.parse.failed') {
        res.status(400).json({ error: 'MALFORMED_JSON' });
        return;
    }
    next(err);
}
function validateDecideRequest(req, _res, next) {
    try {
        (0, decide_validator_1.validateEventPayloadStructure)(req.body);
        next();
    }
    catch (err) {
        if (err instanceof decide_validator_1.DecideValidationError) {
            next(err);
            return;
        }
        next(err);
    }
}
