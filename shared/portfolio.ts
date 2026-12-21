import type { Project } from "./types";
import type { ProjectDetails } from "./project-details";

export type PortfolioView =
  | "dashboard"
  | "kickoff"
  | "archive"
  | "outputs"
  | "timeline";
export type ProjectTab =
  | "home"
  | "work"
  | "team"
  | "github"
  | "rules"
  | "design"
  | "meetings"
  | "docs"
  | "settings";
export type NoteKind = "rules" | "design" | "meetings";
export interface Kickoff {
  name: string;
  category: string;
  phase: string;
  privacy: string;
  client: string;
  owner: string;
  members: string;
  goal: string;
  startedAt: string;
  dueDate: string;
  repository: string;
  notes: string;
}
export interface KickoffInput extends Kickoff {
  createFolder?: boolean;
  clone?: boolean;
  scaffold?: boolean;
  locationToken?: string;
}
export interface KickoffLocation { token: string; path: string; name: string }
export interface PortfolioCard {
  project: Project;
  details: ProjectDetails | null;
  error?: string;
}
export interface ProjectNote {
  path: string;
  modifiedAt: string;
  size: number;
  preview: boolean;
}
export type ProjectNameLink='linked'|'local'|'ambiguous'|'offline'|'unsupported'|'unavailable'|'differentAccount'|'conflict'|'queued'|'longName';
export interface ProjectNavigationState {order:string[]; names:Record<string,string>; titles:Record<string,string>; nameLinks:Record<string,ProjectNameLink>}
export interface PortfolioAPI {
  portfolioAction(input: {action:"navigation"; sync?:boolean} | {action:"move"; id:string; target:string; sync?:boolean}): Promise<ProjectNavigationState>;
  readPortfolio(): Promise<PortfolioCard[]>;
  selectKickoffLocation(createFolder: boolean): Promise<KickoffLocation | null>;
  kickoffProject(input: KickoffInput): Promise<Project | null>;
  setKickoffDetails(
    projectId: string,
    revision: string | null,
    input: Kickoff,
  ): Promise<ProjectDetails>;
  listProjectNotes(projectId: string, kind: NoteKind): Promise<ProjectNote[]>;
  readProjectNote(
    projectId: string,
    kind: NoteKind,
    path: string,
  ): Promise<string>;
  createProjectNote(
    projectId: string,
    kind: NoteKind,
    title: string,
    text: string,
  ): Promise<ProjectNote>;
  revealProjectNote(
    projectId: string,
    kind: NoteKind,
    path: string,
  ): Promise<void>;
}

export interface ProjectCategoryColor { name: string; hex: string }
export interface PortfolioPreferences { revision: string | null; columns: string[]; order: string[]; shortcuts: Record<string,string>; categoryColors?: ProjectCategoryColor[] }
export interface PortfolioInsights { at:string; commits7:number; dirtyRepositories:number; openPulls:number; projects: { projectId:string; name:string; days:{day:string;count:number}[]; repositories:{id:string;name:string;dirty:number;pulls:number|null}[]; errors:string[] }[] }
export interface PortfolioAPI {
  portfolioAction(input: {action:"navigation"; sync?:boolean} | {action:"move"; id:string; target:string; sync?:boolean}): Promise<ProjectNavigationState>;
  portfolioAction(input: {action:"read"}): Promise<PortfolioPreferences>;
  portfolioAction(input: {action:"categoryColor"; name:string; hex:string|null}): Promise<PortfolioPreferences>;
  portfolioAction(input: {action:"save"; revision:string|null; columns?:string[]; order?:string[]; movedProjectId?:string; shortcuts?:Record<string,string>}): Promise<PortfolioPreferences>;
  portfolioAction(input: {action:"export"}): Promise<unknown>;
  portfolioAction(input: {action:"previewImport"; text:string}): Promise<{token:string; cards:{index:number;name:string;existingId:string|null;willReplace:boolean}[]}>;
  portfolioAction(input: {action:"applyImport"; token:string; selected:number[]; overwrite:boolean}): Promise<{applied:string[];skipped:string[];projects:Project[]}>;
  portfolioAction(input: {action:"insights"}): Promise<PortfolioInsights>;
}
