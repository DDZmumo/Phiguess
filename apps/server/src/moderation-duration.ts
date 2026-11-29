import {z} from 'zod';
import type {Sql} from './db';

export const BanDuration=z.enum(['1d','7d','15d','1mo','permanent']);
const intervals={'1d':'1 day','7d':'7 days','15d':'15 days','1mo':'1 month'} as const;

export async function banExpiresAt(sql:Sql,duration:z.infer<typeof BanDuration>){
  if(duration==='permanent')return null;
  const {rows}=await sql.query<{expiresAt:Date}>(`SELECT ((statement_timestamp() AT TIME ZONE 'Asia/Shanghai')
    + $1::interval) AT TIME ZONE 'Asia/Shanghai' AS "expiresAt"`,[intervals[duration]]);
  return rows[0]!.expiresAt;
}
