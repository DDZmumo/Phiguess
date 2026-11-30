import { z } from 'zod';
export {APP_VERSION,APP_VERSION_LABEL} from './version';
export {ALIAS_DAILY_SUBMISSION_LIMIT} from './library';
export type {AliasProposal,AliasProposalAccess,AliasSubmissionBan,AliasSubmissionQuota,LibrarySong,LibraryChapter,LibraryCatalog} from './library';

export const Difficulty = z.enum(['ez', 'hd', 'in', 'at']);
export type Difficulty = z.infer<typeof Difficulty>;
// Zero is a JSON-safe request for every available song, rather than a fixed count.
export const INFINITY_ROUNDS=0;
export function roundCountChoices(difficulty:Difficulty):number[] {
  return difficulty==='at'?[INFINITY_ROUNDS]:difficulty==='in'?[5,10,20,INFINITY_ROUNDS]:[5,10,20];
}
export function roundTimeChoices(difficulty:Difficulty):number[] {
  return difficulty==='at'?[30]:difficulty==='in'?[15,30,60]:[30,60,90];
}
export function normalizeChallengeSettings(difficulty:Difficulty,rounds:number,roundSeconds:number) {
  return {rounds:roundCountChoices(difficulty).includes(rounds)?rounds:difficulty==='at'?INFINITY_ROUNDS:5,roundSeconds:roundTimeChoices(difficulty).includes(roundSeconds)?roundSeconds:30};
}
export const RoundIndex=z.number().int().min(0).max(2147483647);
export const UUID = z.string().uuid();
const UUID_SHAPE=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Sign-in accepts a player name, an email or a UUID in one field, so names may not look like the other two. */
export function detectLoginMethod(identifier:string):'email'|'uuid'|'name'{
  const value=identifier.normalize('NFKC').trim();
  if(UUID_SHAPE.test(value))return 'uuid';
  if(value.includes('@'))return 'email';
  return 'name';
}
export const PLAYER_NAME_RESERVED_MESSAGE='玩家名不能是邮箱或 UUID 格式。';
/** A name chosen by a player (registration, guest upgrade, rename). */
export const PlayerName=z.string().trim().transform(v=>v.normalize('NFKC')).pipe(z.string().min(1).max(24))
  .refine(name=>detectLoginMethod(name)==='name',{message:PLAYER_NAME_RESERVED_MESSAGE});
export const PlayerNameInput = z.object({ name: PlayerName }).strict();
export const LoginInput=z.object({name:z.string().trim().transform(v=>v.normalize('NFKC')).pipe(z.string().min(1).max(24)),password:z.string().min(8).max(128)}).strict();
export const EmailAddress=z.string().trim().pipe(z.email().max(254)).transform(value=>value.toLowerCase());
export const EmailCodeRequest=z.object({email:EmailAddress}).strict();
export const PublicEmailCodeRequest=EmailCodeRequest.extend({purpose:z.enum(['register','password-reset'])});
export const EmailVerificationInput=EmailCodeRequest.extend({code:z.string().trim().regex(/^[0-9]{6}$/)});
export const RegisterInput=LoginInput.extend({...EmailVerificationInput.shape,name:PlayerName});
export const PasswordResetInput=EmailVerificationInput.extend({password:LoginInput.shape.password});
export const LoginMethod=z.enum(['email','uuid','name']);
export type LoginMethod=z.infer<typeof LoginMethod>;
const signInPassword={password:LoginInput.shape.password};
export const AccountLoginInput=z.union([
  z.discriminatedUnion('method',[
    z.object({method:z.literal('name'),identifier:LoginInput.shape.name,...signInPassword}).strict(),
    z.object({method:z.literal('email'),identifier:EmailAddress,...signInPassword}).strict(),
    z.object({method:z.literal('uuid'),identifier:z.string().trim().pipe(UUID),...signInPassword}).strict(),
  ]),
  // Without a method the server works out whether the identifier is a UUID, an email or a player name.
  z.object({identifier:z.string().trim().min(1).max(254),...signInPassword}).strict()
    .transform(({identifier,password})=>({method:undefined,identifier,password})),
  LoginInput.transform(({name,password})=>({method:'name' as const,identifier:name,password})),
]);
export interface PlayerIdentity {
  id:string; name:string; avatarUrl?:string|null; accountType?:'guest'|'account'; guestUpgradeDeadline?:string;
  emailVerified?:boolean; emailBindingDeadline?:string; gameRestricted?:boolean;
}
export const ArtworkScope=z.enum(['main','non-main','removed','april-fools']);
export type ArtworkScope=z.infer<typeof ArtworkScope>;
export const GameOptions = z.object({
  artworkScopes:z.array(ArtworkScope).min(1).max(4).refine(scopes=>scopes.includes('main')||scopes.includes('non-main'),{message:'主线和非主线至少选择一个'}).optional(),
  difficulty: Difficulty.default('ez'),
  rounds: z.number().int().min(0).max(20).default(5),
  roundSeconds: z.number().int().min(15).max(90).default(30),
  healthEnabled: z.boolean().optional(),
  healthCapacity: z.union([z.literal(0),z.literal(20),z.literal(50)]).optional(),
}).strict().refine(v=>v.rounds!==INFINITY_ROUNDS||v.difficulty==='in'||v.difficulty==='at',{path:['rounds'],message:'Infinity is only available in IN and AT'}).transform(v=>v.difficulty==='in'&&v.rounds===INFINITY_ROUNDS?{...v,healthEnabled:true,healthCapacity:(v.healthCapacity===50?50:20) as 20|50}:v.difficulty==='at'?{...v,artworkScopes:undefined,rounds:INFINITY_ROUNDS,roundSeconds:30,healthEnabled:true,healthCapacity:(v.healthCapacity===50?50:20) as 20|50}:v);
export type GameOptions = z.infer<typeof GameOptions>;
export const ROOM_MATCH_SECONDS=[120,180,300,600,1200] as const;
export const ROOM_RULES_VERSION='room-v1-survival';
export const ROOM_LOADING_TIMEOUT_MS=90_000;
export const ROOM_LOADING_FORCE_START_MS=60_000;
export type RoomOptions=GameOptions&{maxPlayers?:number;matchSeconds?:number};
export const RoomOptions=z.object({maxPlayers:z.number().int().min(2).max(8).optional(),matchSeconds:z.union([z.literal(120),z.literal(180),z.literal(300),z.literal(600),z.literal(1200)]).optional()}).passthrough().transform((input,context):RoomOptions=>{
  const {maxPlayers,matchSeconds,...game}=input,parsed=GameOptions.safeParse(game);
  if(!parsed.success){for(const issue of parsed.error.issues)context.addIssue({code:'custom',path:issue.path,message:issue.message});return z.NEVER;}
  return {...parsed.data,...(maxPlayers===undefined?{}:{maxPlayers}),...(matchSeconds!==undefined?{matchSeconds}:parsed.data.rounds===INFINITY_ROUNDS?{matchSeconds:180}:{})};
});
export const InfinityLeaderboardOptions=z.object({
  difficulty:z.enum(['in','at']).default('at'),
  healthCapacity:z.coerce.number().pipe(z.union([z.literal(20),z.literal(50)])).default(20),
  roundSeconds:z.coerce.number().pipe(z.union([z.literal(15),z.literal(30),z.literal(60)])).default(30),
}).strict().refine(v=>v.difficulty!=='at'||v.roundSeconds===30,{path:['roundSeconds'],message:'AT leaderboards use 30 seconds'});
export type InfinityLeaderboardOptions=z.infer<typeof InfinityLeaderboardOptions>;
export function healthBarEnabled(difficulty:Difficulty,optional=true):boolean {
  return difficulty==='at'||(difficulty!=='ez'&&optional);
}
export function resolveHealthCapacity(difficulty:Difficulty,capacity?:0|20|50,enabled=true):0|20|50 {
  if(difficulty==='ez')return 0;
  const selected=capacity??(enabled?20:0);
  return difficulty==='at'&&selected===0?20:selected;
}
export const timeoutHealthCost=(wrongAttempts:number)=>Math.max(3,5-wrongAttempts);
export const correctHealthGain=(hintCount:number)=>[5,3,2,1][Math.min(3,Math.max(0,hintCount))]!;
export const NoiseHitInput=z.object({requestId:UUID,round:RoundIndex}).strict();
export type NoiseHitInput=z.infer<typeof NoiseHitInput>;
export const ResultPublicationInput=z.object({published:z.boolean()}).strict();
export const GuessInput = z.object({ requestId: UUID, round: RoundIndex, songId: UUID.optional(), answer: z.string().trim().min(1).max(200).optional() }).strict().refine(v => Boolean(v.songId) !== Boolean(v.answer), 'Provide songId or answer, but not both');
export type GuessInput = z.infer<typeof GuessInput>;
export interface GuessOutcome {correct:boolean;score:number;elapsedMs:number;command?:'god'}
export const RoomCode = z.string().regex(/^[A-Z2-9]{6}$/);
export const RoomVisibility=z.enum(['public','private']);
export type RoomVisibility=z.infer<typeof RoomVisibility>;
export const JoinInput = z.object({ code: RoomCode }).strict();
export const ReadyInput = z.object({ ready: z.boolean() }).strict();
export const RoomPlayerInput=z.object({userId:UUID}).strict();
export const ROOM_CHAT_HISTORY_LIMIT=100;
export const ROOM_CHAT_TEXT_LIMIT=200;
export const RoomChatInput=z.object({requestId:UUID,text:z.string().trim().min(1).max(ROOM_CHAT_TEXT_LIMIT).regex(/^[^\p{Cc}]+$/u)}).strict();
export type RoomChatInput=z.infer<typeof RoomChatInput>;
export const RULES_VERSION = 'v5-hint85';
export const DOWNGRADE_HINT_LABEL = '得分减少，难度下降';

export interface GuessingActivity { players:number }
export interface PlayerView { id: string; name: string; avatarUrl?:string|null; score: number; answered: boolean; health?:number;dead?:boolean;survivalMs?:number;round?:number;skipped?:boolean }
export interface MatchView {
  godMode?:true;
  loadingDeadlineAt?:number;
  loadingForceStartAt?:number;
  hostId?:string;
  roomCode?:string;
  awaitingReady?:boolean;
  loadedPlayers?:number;
  matchEndsAt?:number;
  matchSeconds?:number;
  skipped?:boolean;
  returnBlocked?:boolean;
  returnBlockedAt?:number;
  id: string; mode: 'practice' | 'room';
  healthEnabled?: boolean;
  healthCapacity?:0|20|50;
  status: 'playing' | 'reveal' | 'finished' | 'interrupted';
  difficulty: Difficulty; round: number; totalRounds: number;
  endless?:boolean;
  serverNow: number; startsAt: number; deadline: number; nextAt: number;
  imageUrl: string | null; answer: { id: string; title: string } | null;
  imageKey?: string;
  players: PlayerView[]; rulesVersion: string;
}
export interface RoomView {
  hostChange?:RoomHostChangeNotice;
  starting?:boolean;
  startError?:string|null;
  code: string; hostId: string; visibility: RoomVisibility; options: RoomOptions; matchId: string | null;
  players: { id: string; name: string; ready: boolean;avatarUrl?:string|null;accountType?:'guest'|'account' }[];
}
export interface RoomDirectoryEntry {
  id:string;visibility:RoomVisibility;joined:boolean;
  host:{name:string;avatarUrl?:string|null};difficulty:Difficulty;rounds:number;
  playerCount:number;maxPlayers:number;status:'waiting'|'starting'|'playing';
  roundSeconds:number;healthCapacity:number;matchSeconds?:number;artworkScopes?:ArtworkScope[];
  /** Public rooms show their code to everyone; private rooms only to their members. */
  code?:string;
}
export interface RoomChatMessage {
  id:string;sequence:number;sentAt:number;text:string;
  author:{id:string;name:string;avatarUrl?:string|null;accountType:'guest'|'account';role:'host'|'player'};
}
export interface RoomChatEvent {code:string;message:RoomChatMessage}
export interface RoomHostChangeNotice {eventId:string;hostId:string;previousHostId:string;matchId?:string;reason:'transfer'|'leave'|'loading'}
export interface RoomPerformanceView {
  difficulty:'in'|'at';
  players:{id:string;best:{score:number;correct:number}|null}[];
}
export interface ResultRoundView {
  round:number; title:string|null; difficulty:Difficulty; score:number; correct:boolean;
  attempts:number;wrongAttempts:number; hintsUsed:number; noiseHits:number; elapsedMs:number|null; imageUrl:string|null;
}
export interface MatchResultView {
  id:string;mode:string;difficulty:Difficulty;status:string;rules_version:string;
  created_at:string;finished_at:string|null;health_capacity:number;round_count:number|null;round_seconds:number|null;
  endless:boolean;published:boolean;rounds:ResultRoundView[];
  match_seconds?:number|null;
  players:{user_id:string;name:string;score:number;correct:number;health:number;avatarUrl?:string|null;dead?:boolean;survivalMs?:number}[];
}
export type Ack<T> = { ok: true; data: T } | { ok: false; error: string };
export interface ServerToClientEvents {
  'player:banned': () => void;
  'room:player-banned': (notice: RoomBanNotice) => void;
  'room:removed': (notice: RoomRemovalNotice) => void;
  'room:state': (room: RoomView) => void;
  'room:chat': (event: RoomChatEvent) => void;
  'match:state': (match: MatchView) => void;
}
export interface RoomRemovalNotice {code:string;matchId?:string;reason:'loading-timeout'|'forced-start'|'left-loading'|'kicked'|'admin-dissolved'}
export interface RoomBanNotice {code:string;playerName:string;dissolved:boolean;matchId?:string}
// Mutations use authenticated HTTP; sockets subscribe to state updates only.
export interface ClientToServerEvents {
  'room:subscribe': (input: { code: string }, ack: (result: Ack<RoomView>) => void) => void;
  'match:subscribe': (input: { id: string }, ack: (result: Ack<MatchView>) => void) => void;
}
