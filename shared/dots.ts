export interface DotsState {available:boolean;visible:boolean;suspended?:boolean;loading:boolean;recovery?:'blank'|'slow'|'failed';error?:string;externalHost?:string;noticeKey?:string;loginReady?:boolean;notificationsEnabled?:boolean}
export interface DotsBounds {x:number;y:number;width:number;height:number}
export interface DotsAPI {
 setDotsNotifications(key:string,enabled:boolean):Promise<DotsState>;
 readDotsState():Promise<DotsState>;
 showDotsView(bounds:DotsBounds):Promise<DotsState>;
 hideDotsView():Promise<DotsState>;
 reloadDotsView():Promise<DotsState>;
 openDotsExternal():Promise<{opened:boolean}>;
}
