export interface LibrarySong {
 id:string;title:string;composer:string;illustrator:string;chapter:string;aliases:string[];image:string|null;
 searchAliases?:string[];
 communityAliases?:string[];
 syncedAliases?:string[];
}
export interface AliasProposal {
 id:string;songId:string;alias:string;author:string;authorId:string;expiresAt:string;
 status:'open'|'accepted'|'expired';yes:number;no:number;myVote:-1|0|1;
 moderation?:'close'|'revoke'|null;
}
export interface LibraryChapter {
 id:string;name:string;group:'main'|'side'|'collab'|'other';cover:string;count:number;
}
export interface LibraryCatalog {
 songs:LibrarySong[];chapters:LibraryChapter[];updatedAt:string|null;
}
