/**
 * 高并发秒杀领券 Redis + Lua 原子脚本（核心壁垒模块 3.2）
 *
 * 为什么必须把这 4 步放进同一个 Lua 脚本？
 * 若在 Node.js 里分步调用 `SISMEMBER` -> `GET` -> `DECR` -> `SADD`，在 1000 并发请求同时到达同一毫秒时，
 * 多个请求会同时读到 `stock == 1` 并同时通过校验，造成严重的「超卖（库存扣成负数）」与「一人多领」！
 * Redis 执行单个 Lua 脚本期间是严格单线程原子的，中间绝不会穿插执行任何其它客户端命令。
 *
 * KEYS[1]: 优惠券剩余库存 Key -> `flash:coupon:{couponId}:stock`
 * KEYS[2]: 已领用户集合 Set Key -> `flash:coupon:{couponId}:users`
 * KEYS[3]: 请求级幂等防重 Key -> `flash:idem:{idempotencyKey}`
 * ARGV[1]: 当前用户 ID (`userId`)
 * ARGV[2]: 幂等键过期秒数（如 `60`）
 *
 * 返回数组 `{ statusCode, remainingStock }`：
 * - `2` : 命中幂等键（弱网重试请求，直接幂等返回成功，不重复扣库存）
 * - `-1`: 用户已在已领集合中（拦截一人多领）
 * - `0` : 库存不足或未预热（拦截超卖）
 * - `1` : 原子扣减成功并写入已领集合与幂等键！
 */
export const CLAIM_COUPON_LUA = `
local stockKey = KEYS[1]
local usersKey = KEYS[2]
local idemKey  = KEYS[3]
local userId   = ARGV[1]
local idemTtl  = tonumber(ARGV[2])

-- 1. 接口幂等拦截（弱网超时客户端带相同 Idempotency-Key 重试时直接返回成功）
if redis.call('EXISTS', idemKey) == 1 then
  local curStock = tonumber(redis.call('GET', stockKey) or '0')
  return { 2, curStock }
end

-- 2. 一人一券防重校验
if redis.call('SISMEMBER', usersKey, userId) == 1 then
  local curStock = tonumber(redis.call('GET', stockKey) or '0')
  return { -1, curStock }
end

-- 3. 库存充足性校验
local stock = tonumber(redis.call('GET', stockKey) or '-1')
if stock <= 0 then
  return { 0, 0 }
end

-- 4. 原子扣减库存 + 记录已领用户名单 + 写入幂等凭证
local remaining = redis.call('DECR', stockKey)
redis.call('SADD', usersKey, userId)
redis.call('SET', idemKey, userId, 'EX', idemTtl)

return { 1, remaining }
`;
