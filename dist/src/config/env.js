"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getEnv = getEnv;
const zod_1 = require("zod");
const envSchema = zod_1.z.object({
    NODE_ENV: zod_1.z.enum(['development', 'test', 'production']).default('development'),
    PORT: zod_1.z.coerce.number().int().positive().default(3000),
    DATABASE_URL: zod_1.z.string().min(1, 'DATABASE_URL is required'),
    OPENAI_API_KEY: zod_1.z.string().optional().default(''),
    OPENAI_RULE_COMPILER_MODEL: zod_1.z.string().min(1).default('gpt-4o-mini'),
    RULE_COMPILER_TIMEOUT_MS: zod_1.z.coerce.number().int().positive().default(6000),
});
let cachedEnv = null;
function getEnv() {
    if (cachedEnv) {
        return cachedEnv;
    }
    const parsed = envSchema.safeParse(process.env);
    if (!parsed.success) {
        const formatted = parsed.error.issues
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('; ');
        throw new Error(`Invalid environment configuration: ${formatted}`);
    }
    cachedEnv = parsed.data;
    return cachedEnv;
}
