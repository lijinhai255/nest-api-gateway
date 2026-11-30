import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {DataSource} from 'typeorm';
const root=process.env.OAUTH_TEST_DIST??'../../dist';
const {gatewayEntities}=await import(`${root}/infrastructure/database/entities/index.js`),{OAuthFlowEntity,OAuthIdentityClaimEntity}=await import(`${root}/modules/oauth/oauth.entities.js`);
/** 只构建TypeORM元数据，不连接数据库/创建表；Root仍需实际生产index一次注册。 */
test('OAuth entities preserve nullable anonymous ownership exact text subjects and no destructive cascades',async()=>{const source=new DataSource({type:'postgres',entities:[...new Set([...gatewayEntities,OAuthFlowEntity,OAuthIdentityClaimEntity])],synchronize:false,dropSchema:false});await source.buildMetadatas();const flow=source.getMetadata(OAuthFlowEntity),claim=source.getMetadata(OAuthIdentityClaimEntity);assert.equal(flow.tableName,'oauth_flows');assert.equal(flow.columns.find(column=>column.databaseName==='user_id').isNullable,true);assert.equal(claim.columns.find(column=>column.databaseName==='subject').type,'text');assert.equal(source.entityMetadatas.filter(meta=>meta.name==='OAuthFlow').length,1);for(const relation of [...flow.relations,...claim.relations]){assert.equal(relation.isCascadeRemove,false);assert.equal(relation.onDelete,'NO ACTION');}assert.equal(source.options.synchronize,false);assert.equal(source.options.dropSchema,false);});
