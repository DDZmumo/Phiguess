export interface LibrarySong {
 id:string;title:string;composer:string;illustrator:string;chapter:string;aliases:string[];image:string|null;
 searchAliases?:string[];
 communityAliases?:string[];
 syncedAliases?:string[];
}
export interface AliasProposal {
 id:string;songId:string;alias:string;author:string;authorId:string;expiresAt:string;
 status:'open'|'accepted'|'expired';yes:number;no:number;myVote:-1|0|1;
 moderation?:'approve'|'close'|'revoke'|null;
}
export const ALIAS_DAILY_SUBMISSION_LIMIT=3;
export interface AliasSubmissionQuota {
 limit:number;remaining:number;serverNow:number;resetsAt:number;
}
export interface AliasSubmissionBan {expiresAt:number|null}
export interface AliasProposalAccess {
 quota:AliasSubmissionQuota;ban:AliasSubmissionBan|null;canModerate:boolean;
}
export interface LibraryChapter {
 id:string;name:string;group:'main'|'side'|'collab'|'other';cover:string;count:number;
}
export interface LibraryCatalog {
 songs:LibrarySong[];chapters:LibraryChapter[];updatedAt:string|null;
}
