import {createHash,randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {COMMUNITY_CHANNELS,communityCommandSchema} from '@reeknee/contracts';
import type {CommunityChannel,CommunityCommand,CommunityComment,CommunityExport,CommunityFeed,CommunityMember,CommunityPost,CommunityReaction,CommunityResult,CommunityThread,PendingCommunityItem} from '@reeknee/contracts';
import {DomainError} from './errors.ts';

type UserTransaction=<T>(userId:string,fn:(client:PoolClient)=>Promise<T>)=>Promise<T>;
type MemberRow={id:string;alias:string;joined:boolean};
type PostRow={id:string;member_id:string;alias:string;channel_id:CommunityChannel;title:string;body:string;version:number;created_at:Date;updated_at:Date};
const stable=(value:unknown):string=>Array.isArray(value)?`[${value.map(stable).join(',')}]`:value&&typeof value==='object'?`{${Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,item])=>`${JSON.stringify(key)}:${stable(item)}`).join(',')}}`:JSON.stringify(value)??'null';
const blockedSql=`NOT EXISTS(SELECT 1 FROM rk_community_blocks b WHERE (b.member_id=$1 AND b.blocked_member_id=p.member_id) OR (b.member_id=p.member_id AND b.blocked_member_id=$1))`;

export function createCommunityService(_pool:Pool,transaction:UserTransaction) {
  async function member(client:PoolClient,userId:string):Promise<MemberRow>{
    let row=(await client.query<MemberRow>('SELECT id,alias,joined FROM rk_community_members WHERE user_id=$1',[userId])).rows[0];
    if(!row){row={id:randomUUID(),alias:`Member ${randomUUID().slice(0,6)}`,joined:false};await client.query('INSERT INTO rk_community_members(user_id,id,alias,joined) VALUES($1,$2,$3,false)',[userId,row.id,row.alias]);}
    return row;
  }
  async function post(client:PoolClient,viewer:MemberRow,postId:string,lock=false):Promise<PostRow>{
    const row=(await client.query<PostRow>(`SELECT p.*,m.alias FROM rk_community_posts p JOIN rk_community_members m ON m.id=p.member_id WHERE p.id=$2 AND p.visibility='visible' AND ${blockedSql} ${lock?'FOR UPDATE OF p':''}`,[viewer.id,postId])).rows[0];
    if(!row)throw new DomainError(404,'NOT_FOUND','This community post is unavailable.');return row;
  }
  async function serializePosts(client:PoolClient,viewer:MemberRow,rows:PostRow[]):Promise<CommunityPost[]>{
    if(!rows.length)return [];const ids=rows.map(row=>row.id);
    const counts=await client.query<{post_id:string;reaction:CommunityReaction;count:string;mine:boolean}>('SELECT post_id,reaction,count(*)::text AS count,bool_or(member_id=$2) AS mine FROM rk_community_reactions WHERE post_id=ANY($1::uuid[]) GROUP BY post_id,reaction',[ids,viewer.id]);
    const comments=await client.query<{post_id:string;count:string}>(`SELECT post_id,count(*)::text AS count FROM rk_community_comments p WHERE p.post_id=ANY($2::uuid[]) AND p.visibility='visible' AND ${blockedSql} GROUP BY post_id`,[viewer.id,ids]);
    return rows.map(row=>{const reactions:Record<CommunityReaction,number>={support:0,celebrate:0,helpful:0};let myReaction:CommunityReaction|null=null;for(const item of counts.rows.filter(item=>item.post_id===row.id)){reactions[item.reaction]=Number(item.count);if(item.mine)myReaction=item.reaction;}
      return {id:row.id,author:{id:row.member_id,alias:row.alias,joined:true},channelId:row.channel_id,title:row.title,body:row.body,version:row.version,mine:row.member_id===viewer.id,createdAt:row.created_at.toISOString(),updatedAt:row.updated_at.toISOString(),commentCount:Number(comments.rows.find(item=>item.post_id===row.id)?.count??0),reactions,myReaction};});
  }
  async function serializePost(client:PoolClient,viewer:MemberRow,row:PostRow):Promise<CommunityPost>{return (await serializePosts(client,viewer,[row]))[0]!;}
  async function feed(client:PoolClient,viewer:MemberRow,channelId?:CommunityChannel,limit=30):Promise<CommunityFeed>{
    if(channelId&&!COMMUNITY_CHANNELS.includes(channelId))throw new DomainError(422,'INVALID_CHANNEL','Choose an available community channel.');
    if(!Number.isInteger(limit)||limit<1||limit>100)throw new DomainError(422,'INVALID_LIMIT','Community page size must be between 1 and 100.');
    const rows=await client.query<PostRow>(`SELECT p.*,m.alias FROM rk_community_posts p JOIN rk_community_members m ON m.id=p.member_id WHERE p.visibility='visible' AND ($2::text IS NULL OR p.channel_id=$2) AND ${blockedSql} ORDER BY p.created_at DESC,p.id LIMIT $3`,[viewer.id,channelId??null,limit]);
    const posts=await serializePosts(client,viewer,rows.rows);
    const blocked=await client.query<{blocked_member_id:string}>('SELECT blocked_member_id FROM rk_community_blocks WHERE member_id=$1',[viewer.id]);
    return {member:viewer,posts,blockedMemberIds:blocked.rows.map(row=>row.blocked_member_id),channels:COMMUNITY_CHANNELS};
  }
  return {
    /** Operator-only entry points. Never expose through patient routes or agent tools. */
    async listPendingCommunity(limit=50):Promise<PendingCommunityItem[]>{
      if(!Number.isInteger(limit)||limit<1||limit>200)throw new DomainError(422,'INVALID_LIMIT','Choose a moderation page size between 1 and 200.');
      const rows=await _pool.query<{id:string;target_type:'post'|'comment';post_id:string|null;title:string|null;body:string;member_id:string;alias:string;created_at:Date}>(`SELECT q.*,m.alias FROM (SELECT id,'post'::text AS target_type,NULL::uuid AS post_id,title,body,member_id,created_at FROM rk_community_posts WHERE visibility='pending_review' UNION ALL SELECT id,'comment'::text,post_id,NULL::text,body,member_id,created_at FROM rk_community_comments WHERE visibility='pending_review') q JOIN rk_community_members m ON m.id=q.member_id ORDER BY q.created_at LIMIT $1`,[limit]);
      const result:PendingCommunityItem[]=[];for(const row of rows.rows){const reports=await _pool.query<{reason:string;created_at:Date}>('SELECT reason,created_at FROM rk_community_reports WHERE target_type=$1 AND target_id=$2 ORDER BY created_at',[row.target_type,row.id]);result.push({id:row.id,targetType:row.target_type,...(row.post_id?{postId:row.post_id}:{}),...(row.title?{title:row.title}:{}),body:row.body,author:{id:row.member_id,alias:row.alias,joined:true},createdAt:row.created_at.toISOString(),reports:reports.rows.map(item=>({reason:item.reason,createdAt:item.created_at.toISOString()}))});}return result;
    },
    async moderateCommunity(targetType:'post'|'comment',targetId:string,decision:'approve'|'remove',reason:string):Promise<void>{
      if(!['post','comment'].includes(targetType)||!['approve','remove'].includes(decision)||typeof reason!=='string'||!reason.trim()||reason.length>1000)throw new DomainError(422,'INVALID_MODERATION','Provide a valid decision and a short operator reason.');
      const table=targetType==='post'?'rk_community_posts':'rk_community_comments',client=await _pool.connect();
      try{await client.query('BEGIN');const item=(await client.query<{member_id:string;visibility:string}>(`SELECT member_id,visibility FROM ${table} WHERE id=$1 FOR UPDATE`,[targetId])).rows[0];if(!item)throw new DomainError(404,'NOT_FOUND','This community item is unavailable.');
        await client.query('INSERT INTO rk_community_moderation_audit(id,member_id,target_type,target_id,decision,reason) VALUES($1,$2,$3,$4,$5,$6)',[randomUUID(),item.member_id,targetType,targetId,decision,reason.trim()]);
        if(decision==='approve')await client.query(`UPDATE ${table} SET visibility='visible' WHERE id=$1`,[targetId]);
        else{await client.query('DELETE FROM rk_community_reports WHERE (target_type=$1 AND target_id=$2) OR ($1=\'post\' AND target_type=\'comment\' AND target_id IN(SELECT id FROM rk_community_comments WHERE post_id=$2))',[targetType,targetId]);await client.query(`DELETE FROM ${table} WHERE id=$1`,[targetId]);}
        await client.query('COMMIT');
      }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    },
    async exportCommunity(userId:string):Promise<CommunityExport>{return transaction(userId,async client=>{
      const viewer=await member(client,userId);const rows=await client.query<PostRow>('SELECT p.*,m.alias FROM rk_community_posts p JOIN rk_community_members m ON m.id=p.member_id WHERE p.member_id=$1 ORDER BY p.created_at',[viewer.id]);
      const posts=await serializePosts(client,viewer,rows.rows);
      const comments=await client.query<{id:string;post_id:string;body:string;created_at:Date}>('SELECT id,post_id,body,created_at FROM rk_community_comments WHERE member_id=$1 ORDER BY created_at',[viewer.id]);
      const blocked=await client.query<{blocked_member_id:string}>('SELECT blocked_member_id FROM rk_community_blocks WHERE member_id=$1',[viewer.id]);
      return {member:viewer,posts,comments:comments.rows.map(item=>({id:item.id,postId:item.post_id,author:viewer,body:item.body,mine:true,createdAt:item.created_at.toISOString()})),blockedMemberIds:blocked.rows.map(item=>item.blocked_member_id)};
    });},
    async getCommunityFeed(userId:string,channelId?:CommunityChannel,limit?:number):Promise<CommunityFeed>{return transaction(userId,async client=>feed(client,await member(client,userId),channelId,limit));},
    async getCommunityThread(userId:string,postId:string):Promise<CommunityThread>{return transaction(userId,async client=>{
      const viewer=await member(client,userId),row=await post(client,viewer,postId);
      const comments=await client.query<{id:string;post_id:string;member_id:string;alias:string;body:string;created_at:Date}>(`SELECT p.*,m.alias FROM rk_community_comments p JOIN rk_community_members m ON m.id=p.member_id WHERE p.post_id=$2 AND p.visibility='visible' AND ${blockedSql} ORDER BY p.created_at,p.id LIMIT 200`,[viewer.id,postId]);
      return {post:await serializePost(client,viewer,row),comments:comments.rows.map((item):CommunityComment=>({id:item.id,postId:item.post_id,author:{id:item.member_id,alias:item.alias,joined:true},body:item.body,mine:item.member_id===viewer.id,createdAt:item.created_at.toISOString()}))};
    });},
    async executeCommunity(userId:string,input:CommunityCommand):Promise<CommunityResult>{
      const parsed=communityCommandSchema.safeParse(input);if(!parsed.success)throw new DomainError(422,'INVALID_COMMAND','The community command is invalid.');
      const command=parsed.data,fingerprint=createHash('sha256').update(stable(command)).digest('hex');
      return transaction(userId,async client=>{
        let viewer=await member(client,userId);
        const prior=(await client.query<{fingerprint:string;entity_id:string|null}>('SELECT fingerprint,entity_id FROM rk_community_operations WHERE user_id=$1 AND operation_id=$2',[userId,command.operationId])).rows[0];
        if(prior){if(prior.fingerprint!==fingerprint)throw new DomainError(409,'OPERATION_CONFLICT','This operation ID was used for a different community request.');return {duplicate:true,...(prior.entity_id?{entityId:prior.entity_id}:{}),feed:await feed(client,viewer)};}
        if(command.type!=='member.join'&&!viewer.joined)throw new DomainError(403,'COMMUNITY_JOIN_REQUIRED','Choose a public alias and accept the community rules before participating.');
        let entityId:string|undefined;
        switch(command.type){
          case 'member.join':viewer={...viewer,alias:command.payload.alias,joined:true};entityId=viewer.id;await client.query('UPDATE rk_community_members SET alias=$2,joined=true WHERE user_id=$1',[userId,viewer.alias]);break;
          case 'post.create':entityId=randomUUID();await client.query('INSERT INTO rk_community_posts(id,member_id,channel_id,version,title,body) VALUES($1,$2,$3,1,$4,$5)',[entityId,viewer.id,command.payload.channelId,command.payload.title,command.payload.body]);break;
          case 'post.edit':case 'post.delete':{
            const row=(await client.query<{member_id:string;version:number}>('SELECT member_id,version FROM rk_community_posts WHERE id=$1 FOR UPDATE',[command.entityId])).rows[0];
            if(!row)throw new DomainError(404,'NOT_FOUND','This post is unavailable.');if(row.member_id!==viewer.id)throw new DomainError(403,'NOT_OWNER','Only the author can change this post.');if(row.version!==command.expectedVersion)throw new DomainError(409,'VERSION_CONFLICT','The post changed. Refresh and try again.');entityId=command.entityId;
            if(command.type==='post.delete'){await client.query("DELETE FROM rk_community_reports WHERE (target_type='post' AND target_id=$1) OR (target_type='comment' AND target_id IN(SELECT id FROM rk_community_comments WHERE post_id=$1))",[entityId]);await client.query('DELETE FROM rk_community_posts WHERE id=$1',[entityId]);}
            else await client.query('UPDATE rk_community_posts SET channel_id=$2,title=$3,body=$4,version=version+1,updated_at=now() WHERE id=$1',[entityId,command.payload.channelId,command.payload.title,command.payload.body]);break;
          }
          case 'comment.create':await post(client,viewer,command.payload.postId,true);entityId=randomUUID();await client.query('INSERT INTO rk_community_comments(id,post_id,member_id,body) VALUES($1,$2,$3,$4)',[entityId,command.payload.postId,viewer.id,command.payload.body]);break;
          case 'comment.delete':{
            const row=(await client.query<{member_id:string}>('SELECT member_id FROM rk_community_comments WHERE id=$1 FOR UPDATE',[command.entityId])).rows[0];if(!row)throw new DomainError(404,'NOT_FOUND','This comment is unavailable.');if(row.member_id!==viewer.id)throw new DomainError(403,'NOT_OWNER','Only the author can delete this comment.');entityId=command.entityId;await client.query("DELETE FROM rk_community_reports WHERE target_type='comment' AND target_id=$1",[entityId]);await client.query('DELETE FROM rk_community_comments WHERE id=$1',[entityId]);break;
          }
          case 'reaction.set':await post(client,viewer,command.entityId,true);entityId=command.entityId;
            if(command.payload.reaction)await client.query('INSERT INTO rk_community_reactions(post_id,member_id,reaction) VALUES($1,$2,$3) ON CONFLICT(post_id,member_id) DO UPDATE SET reaction=EXCLUDED.reaction',[entityId,viewer.id,command.payload.reaction]);
            else await client.query('DELETE FROM rk_community_reactions WHERE post_id=$1 AND member_id=$2',[entityId,viewer.id]);break;
          case 'report.create':{
            const table=command.payload.targetType==='post'?'rk_community_posts':'rk_community_comments';
            const target=(await client.query<{id:string}>(`SELECT id FROM ${table} WHERE id=$1 FOR UPDATE`,[command.payload.targetId])).rows[0];if(!target)throw new DomainError(404,'NOT_FOUND','This community item is unavailable.');
            entityId=(await client.query<{id:string}>('INSERT INTO rk_community_reports(id,member_id,target_type,target_id,reason) VALUES($1,$2,$3,$4,$5) ON CONFLICT(member_id,target_type,target_id) DO UPDATE SET reason=EXCLUDED.reason RETURNING id',[randomUUID(),viewer.id,command.payload.targetType,command.payload.targetId,command.payload.reason])).rows[0]!.id;
            await client.query(`UPDATE ${table} SET visibility='pending_review' WHERE id=$1`,[command.payload.targetId]);break;
          }
          case 'member.block':{
            if(command.payload.memberId===viewer.id)throw new DomainError(422,'INVALID_MEMBER','You cannot block your own membership.');
            const target=await client.query('SELECT 1 FROM rk_community_members WHERE id=$1 AND joined',[command.payload.memberId]);if(!target.rowCount)throw new DomainError(404,'NOT_FOUND','This member is unavailable.');entityId=command.payload.memberId;
            if(command.payload.blocked)await client.query('INSERT INTO rk_community_blocks(member_id,blocked_member_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[viewer.id,entityId]);else await client.query('DELETE FROM rk_community_blocks WHERE member_id=$1 AND blocked_member_id=$2',[viewer.id,entityId]);break;
          }
        }
        await client.query('INSERT INTO rk_community_operations(user_id,operation_id,fingerprint,entity_id) VALUES($1,$2,$3,$4)',[userId,command.operationId,fingerprint,entityId??null]);
        await client.query('INSERT INTO rk_audit(id,user_id,action,origin,entity_id,data) VALUES($1,$2,$3,\'ui\',$4,$5)',[randomUUID(),userId,`community.${command.type}`,entityId??null,JSON.stringify({operationId:command.operationId})]);
        return {duplicate:false,...(entityId?{entityId}:{}),feed:await feed(client,viewer)};
      });
    },
  };
}
