/**
 * AUD-41: the RedisLike surface + queueRedis extraction moved to
 * `@tornscope/shared` (pure, no bullmq/ioredis import there — this app
 * still constructs its own clients). This shim keeps the local import path
 * (`./redis.js`) working for existing call sites.
 */
export { queueRedis, redisConnectionOptions, type RedisLike } from "@tornscope/shared";
