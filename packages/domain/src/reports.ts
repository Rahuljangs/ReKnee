import {randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {assistantReportSchema,type AssistantReportInput,type AssistantReportReceipt,type AssistantReportMetadata,type AssistantReportReview,type Message} from '@reeknee/contracts';
import {DomainError} from './errors.ts';

type Row={id:string;message_id:string;reason:AssistantReportInput['reason'];details:string;status:'pending'|'reviewed';created_at:Date;reviewed_at:Date|null;review_decision:string|null;review_note:string|null};
const metadata=(r:Row):AssistantReportMetadata=>({id:r.id,messageId:r.message_id,reason:r.reason,status:r.status,createdAt:r.created_at.toISOString(),reviewedAt:r.reviewed_at?.toISOString()??null});
const receipt=(r:Row,existing:boolean):AssistantReportReceipt=>({id:r.id,messageId:r.message_id,status:r.status,createdAt:r.created_at.toISOString(),existing});
const validId=(id:string)=>{if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))throw new DomainError(404,'NOT_FOUND','This reply is not available.');};

/** Reports remain private and outside assistant context and general application logs. */
export function createReportService(pool:Pool,transaction:<T>(userId:string,fn:(client:PoolClient)=>Promise<T>)=>Promise<T>){
  return {
    async reportAssistantMessage(userId:string,messageId:string,input:AssistantReportInput):Promise<AssistantReportReceipt>{
      validId(messageId);const parsed=assistantReportSchema.safeParse(input);
      if(!parsed.success)throw new DomainError(422,'INVALID_REPORT','Choose a report reason and use at most 1,000 characters.');
      return transaction(userId,async client=>{
        const message=await client.query("SELECT 1 FROM rk_messages WHERE user_id=$1 AND id=$2 AND role='assistant'",[userId,messageId]);
        if(!message.rowCount)throw new DomainError(404,'NOT_FOUND','This assistant reply is not available.');
        const existing=(await client.query<Row>('SELECT * FROM rk_assistant_reports WHERE user_id=$1 AND message_id=$2',[userId,messageId])).rows[0];
        if(existing)return receipt(existing,true);
        const count=await client.query<{count:string}>("SELECT count(*) FROM rk_assistant_reports WHERE user_id=$1 AND created_at>now()-interval '24 hours'",[userId]);
        if(Number(count.rows[0]!.count)>=10)throw new DomainError(429,'REPORT_LIMIT','You have reached the daily reply report limit. Please try again tomorrow.');
        const row=(await client.query<Row>('INSERT INTO rk_assistant_reports(id,user_id,message_id,reason,details) VALUES($1,$2,$3,$4,$5) RETURNING *',[randomUUID(),userId,messageId,parsed.data.reason,parsed.data.details??''])).rows[0]!;
        return receipt(row,false);
      });
    },
    async listAssistantReports(limit=50):Promise<AssistantReportMetadata[]>{
      if(!Number.isInteger(limit)||limit<1||limit>100)throw new DomainError(422,'INVALID_LIMIT','Invalid report limit.');
      const result=await pool.query<Row>("SELECT id,message_id,reason,status,created_at,reviewed_at FROM rk_assistant_reports WHERE status='pending' ORDER BY created_at,id LIMIT $1",[limit]);
      return result.rows.map(metadata);
    },
    async getAssistantReportForReview(id:string):Promise<AssistantReportReview>{
      validId(id);const row=(await pool.query<Row&{message:Message}>('SELECT r.*,m.data AS message FROM rk_assistant_reports r JOIN rk_messages m ON m.user_id=r.user_id AND m.id=r.message_id WHERE r.id=$1',[id])).rows[0];
      if(!row)throw new DomainError(404,'NOT_FOUND','This report is not available.');
      return {...metadata(row),details:row.details,message:row.message,reviewDecision:row.review_decision,reviewNote:row.review_note};
    },
    async reviewAssistantReport(id:string,decision:'acknowledged'|'action_taken'|'dismissed',note:string):Promise<void>{
      validId(id);if(!['acknowledged','action_taken','dismissed'].includes(decision)||typeof note!=='string'||note.trim().length<3||note.length>1000)throw new DomainError(422,'INVALID_REVIEW','A review decision and brief note are required.');
      const result=await pool.query("UPDATE rk_assistant_reports SET status='reviewed',reviewed_at=now(),review_decision=$2,review_note=$3 WHERE id=$1 AND status='pending'",[id,decision,note.trim()]);
      if(!result.rowCount)throw new DomainError(409,'REPORT_NOT_PENDING','This report is unavailable or already reviewed.');
    }
  };
}
