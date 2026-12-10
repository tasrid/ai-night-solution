"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createApp = createApp;
const express_1 = __importDefault(require("express"));
const health_routes_1 = require("./routes/health.routes");
const decide_routes_1 = require("./routes/decide.routes");
const error_middleware_1 = require("./middleware/error.middleware");
const validate_middleware_1 = require("./middleware/validate.middleware");
function createApp() {
    const app = (0, express_1.default)();
    app.disable('x-powered-by');
    app.use(express_1.default.json({ limit: '2mb' }));
    app.use(validate_middleware_1.handleJsonParseError);
    app.use(health_routes_1.healthRouter);
    app.use(decide_routes_1.decideRouter);
    app.use(error_middleware_1.errorMiddleware);
    return app;
}
