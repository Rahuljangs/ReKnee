import type {PoolClient} from 'pg';
import {DomainError} from './errors.ts';

export interface ChatBudgetLimits {dailyUserTurns:number;dailyGlobalTurns:number;maxAttemptsPerMessage:number}
export interface ChatBudgetState {ai_budget_day:string|null;generation_attempts:number}
/** Called after locking the account and checking replay/recovery. Global row locking
 * serializes claims across API instances; failures roll back with the chat claim. */
export async function reserveChatBudget(client:PoolClient,userId:string,existing:ChatBudgetState|undefined,limits:ChatBudgetLimits):Promise<{day:string;attempts:number}>{
  for(const value of Object.values(limits))if(!Number.isSafeInteger(value)||value<1)throw new DomainError(503,'AI_BUDGET_INVALID','AI capacity is not configured.');
  const clock=(await client.query<{day:string;reset_at:Date}>("SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date::text AS day,(((clock_timestamp() AT TIME ZONE 'UTC')::date+1)::timestamp AT TIME ZONE 'UTC') AS reset_at")).rows[0]!;
  const sameDay=existing?.ai_budget_day===clock.day,attempts=sameDay?existing.generation_attempts:0;
  const resetAt=clock.reset_at.toISOString();
  if(attempts>=limits.maxAttemptsPerMessage)throw new DomainError(429,'AI_RETRY_LIMIT',`This message has reached its retry limit. It resets at ${resetAt.slice(0,10)} 00:00 UTC. Your saved records remain available.`,resetAt);
  if(!sameDay){
    await client.query('INSERT INTO rk_ai_global_daily_usage(day,turns) VALUES($1,0) ON CONFLICT DO NOTHING',[clock.day]);
    const global=(await client.query<{turns:number}>('SELECT turns FROM rk_ai_global_daily_usage WHERE day=$1 FOR UPDATE',[clock.day])).rows[0]!;
    await client.query('INSERT INTO rk_ai_user_daily_usage(user_id,day,turns) VALUES($1,$2,0) ON CONFLICT DO NOTHING',[userId,clock.day]);
    const user=(await client.query<{turns:number}>('SELECT turns FROM rk_ai_user_daily_usage WHERE user_id=$1 AND day=$2',[userId,clock.day])).rows[0]!;
    if(global.turns>=limits.dailyGlobalTurns||user.turns>=limits.dailyUserTurns)throw new DomainError(429,'AI_DAILY_LIMIT',`Today's AI chat allowance is used. It resets at ${resetAt.slice(0,10)} 00:00 UTC. Your saved records remain available.`,resetAt);
    await client.query('UPDATE rk_ai_global_daily_usage SET turns=turns+1 WHERE day=$1',[clock.day]);
    await client.query('UPDATE rk_ai_user_daily_usage SET turns=turns+1 WHERE user_id=$1 AND day=$2',[userId,clock.day]);
  }
  return {day:clock.day,attempts:attempts+1};
}
