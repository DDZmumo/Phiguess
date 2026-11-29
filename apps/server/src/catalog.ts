import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { INFINITY_ROUNDS, type Difficulty } from '../../../packages/contracts/src';
import { Db } from './db';
import type {ContentKind} from './version-hints';

export interface Artwork { id: string; song_id: string; title: string; aliases: string[]; hints: string[]; storage_key: string|null; mime: string; difficulty: Difficulty; version:string; variant:string; chapter:number|null; chapter_name:string|null; composer:string|null; illustrator?:string|null;source_artwork_id?:string|null;generation_source_key?:string|null;content_kind?:ContentKind;introduced_version?:string|null;removed?:boolean }
function groupBySong(rows:Artwork[]) {const groups=new Map<string,Artwork[]>();for(const art of rows){if(!groups.has(art.song_id))groups.set(art.song_id,[]);groups.get(art.song_id)!.push(art);}return [...groups.values()];}
@Injectable()
export class CatalogService {
  constructor(private readonly db: Db) {}
  async search(q: string) {
    const escaped = q.replace(/[\\%_]/g, '\\$&');
    return (await this.db.query('SELECT s.id,s.title,c.aliases FROM songs s JOIN song_alias_catalog c USING(id) WHERE s.enabled AND (s.title ILIKE $1 OR c.aliases::text ILIKE $1) ORDER BY s.title,s.id LIMIT 50', [`%${escaped}%`])).rows;
  }
  async choose(difficulty: Difficulty, count: number, scopes?:import('../../../packages/contracts/src').ArtworkScope[]) {
    const { rows } = await this.db.query<Artwork>(`SELECT a.*,s.title,c.aliases,s.hints,s.chapter,s.chapter_name,s.composer,COALESCE(settings.illustrator,a.illustrator) AS illustrator
      FROM artworks a JOIN songs s ON s.id=a.song_id JOIN song_alias_catalog c ON c.id=s.id
      LEFT JOIN artwork_settings settings ON settings.song_id=a.song_id AND settings.variant=a.variant
      WHERE a.active AND s.enabled AND COALESCE(settings.in_pool,true) AND a.difficulty=$1 ORDER BY a.id`, [difficulty]);
    const choices=groupBySong(rows.filter(a=>difficulty==='at'||!scopes||scopes.includes(a.content_kind==='april-fools'?'april-fools':a.removed?'removed':a.content_kind==='non-main'?'non-main':'main'))).map(group=>group[randomInt(group.length)]!);
    const limit=count===INFINITY_ROUNDS?choices.length:count;
    if (!choices.length||choices.length < limit) throw new ServiceUnavailableException(`Not enough published songs for ${count===INFINITY_ROUNDS?'Infinity':count} rounds`);
    for (let i = choices.length - 1; i > 0; i--) { const j = randomInt(i + 1); [choices[i], choices[j]] = [choices[j]!, choices[i]!]; }
    return choices.slice(0, limit);
  }
}
