import {categoryKey} from './project-color.js';

function dayKey(day) {
  return [day.getFullYear(),String(day.getMonth()+1).padStart(2,'0'),String(day.getDate()).padStart(2,'0')].join('-');
}
export function dashboardFacts(cards, now=new Date(), colors=[]) {
  const today=dayKey(now), due=[],goals=[],phases={},projects={};
  const monday=new Date(now);
  monday.setDate(monday.getDate()-((monday.getDay()+6)%7));
  const week=dayKey(monday);
  const byCategory=new Map((Array.isArray(colors)?colors:[]).filter(row=>row&&typeof row.name==='string'&&/^#[0-9a-f]{6}$/i.test(row.hex)).map(row=>[row.name,row.hex]));
  for(const {project,details} of cards){
    if(!details)continue;
    const phase=details.archivedAt?'완료':details.kickoff?.phase||'진행';
    const category=details.kickoff?.category??details.category??'';
    const categoryHex=byCategory.get(categoryKey(category));
    projects[project.id]={
      category, ...(categoryHex&&{categoryHex}),
      goal:details.goal, owner:details.owner, phase, due:details.dueDate, archived:Boolean(details.archivedAt),
      checklist:(details.checklist||[]).map(({text,done})=>({text,done})),
      weeklyGoals:(details.periodGoals||[]).filter(g=>g.period==='week'&&g.key===week&&!g.carriedTo)
        .map(({text,done,due,current,target})=>({text,done,due,current,target})),
    };
    phases[phase]=(phases[phase]||0)+1;
    if(details.archivedAt)continue;
    if(details.dueDate && details.dueDate<=today)due.push({projectId:project.id,due:details.dueDate});
    for(const g of details.periodGoals||[]){
      if(g.done || g.carriedTo)continue;
      const endOfWeek=new Date(g.key+'T12:00:00');
      endOfWeek.setDate(endOfWeek.getDate()+6);
      const current=g.due?g.due<=today:g.period==='month'?g.key===today.slice(0,7):g.key<=today && today<=dayKey(endOfWeek);
      if(current)goals.push({projectId:project.id,text:g.text,due:g.due,current:g.current,target:g.target});
    }
  }
  return {today,due,goals,phases,projects};
}
