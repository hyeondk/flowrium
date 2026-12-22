const { samePath } = require('./path-boundary.cjs');
const { pages } = require('./history.cjs');
const { readDetails, updateDetails } = require('./project-details.cjs');

function orderedIds(projects, order) {
  const ids = new Set(projects.map(project => project.id));
  const listed = order.filter(id => ids.delete(id));
  return [...listed, ...ids];
}

function retainRestorablePositions(previous, visible) {
  const active = new Set(visible);
  let index = 0;
  // Keep the saved slots of disconnected projects until they can be restored.
  // Limit old slots so a long-lived workspace cannot grow this list without bound.
  const spare = Math.max(0, 1000 - visible.length);
  let reserved = 0;
  const merged = [];
  for (const id of previous) {
    if (active.has(id)) merged.push(visible[index++]);
    else if (reserved++ < spare) merged.push(id);
  }
  return [...merged, ...visible.slice(index)];
}

function rootMatches(project, row) {
  return row.roots?.some(root => typeof root.path === 'string' && samePath(root.path,project.path));
}
function matchProjects(projects, remote) {
  const matches = new Map();
  const keys = new Set();
  for (const project of projects) {
    const candidates = remote.filter(row => rootMatches(project,row));
    if (candidates.length !== 1 || candidates[0].roots.length !== 1) continue;
    const row = candidates[0];
    // A multi-root project can cover several local cards. Never rename or move
    // somebody else's card by treating that ambiguous association as one-to-one.
    if (keys.has(row.id)) {
      for (const [key, value] of matches) if (value.id === row.id) matches.delete(key);
    } else {
      keys.add(row.id);
      matches.set(project.id, row);
    }
  }
  return matches;
}

function withRemoteOrder(order, matches) {
  const ordered = order.filter(id => matches.has(id)).sort((a, b) => matches.get(a).position - matches.get(b).position);
  let index = 0;
  return order.map(id => matches.has(id) ? ordered[index++] : id);
}

async function catalog(store, getRuntime, verifiedContext) {
  const runtime = getRuntime?.();
  if (!runtime?.controller?.status?.authenticated) return;
  const context = verifiedContext || await runtime.ready(true);
  const guard = () => runtime.guard(context.owner, context.revision, context.epoch);
  guard();
  let remote=[], status="supported";
  try {
    remote = await pages(runtime.client, 'project/list', {limit:100, sortKey:'position', sortDirection:'asc'});
  } catch (error) {
    if (error.rpcCode===-32601 || /experimentalApi|experimental api|not supported/i.test(error.rpcMessage||'')) status='unsupported';
    else status='unavailable';
  }
  guard();
  return {guard, runtime, remote, status, matches:matchProjects(store.state.projects, remote), context};
}

async function projectForNewThread(store,runtime,project,cwd) {
  if(!runtime || !samePath(cwd,project.path))return;
  const pending = project.pendingCodexRegistration;
  if(project.codexNameLink && project.codexNameLink.owner!==runtime.owner?.())return;
  const source=await catalog(store,()=>runtime).catch(()=>undefined);
  if(!source || source.status!=='supported') {
    const link=project.codexNameLink;
    if(link && link.owner===runtime.owner?.())return link.id;
    return;
  }
  source.guard();
  if(store.project(project.id)!==project)throw Error('프로젝트 등록 상태가 바뀌었습니다. 목록에서 다시 선택해 주세요.');
  if (project.pendingCodexRegistration && project.pendingCodexRegistration!==source.context.owner) return;
  const linked = source.matches.get(project.id);
  if (linked) return linked.id;
  if (pending!==source.context.owner) return;
  const newlyLinked = () => project.codexNameLink?.owner===source.context.owner ? project.codexNameLink.id : undefined;
  if (project.codexNameLink) return newlyLinked();
  try {
    return (await registerProject(store, source, project))?.id || newlyLinked();
  } catch {
    // A Codex catalog failure must not stop the user's chat from starting.
    source.guard();
    return;
  }
}

async function createRemoteProject(source,project,name) {
  try {
    const result = await source.runtime.client.request('project/create',{
      name,roots:[{path:project.path}],idempotencyKey:project.id
    });
    source.guard();
    const row = result?.project;
    if (!row || !rootMatches(project,row) || row.roots.length!==1) throw Error('등록된 Codex 프로젝트 폴더를 확인할 수 없습니다.');
    return row;
  } catch(error) {
    if(error.rpcCode!==-32601)throw error;
    (source.runtime.projectNameUnsupported??=new Set()).add('create');
  }
}

async function registerProject(store, source, project) {
  if (source?.status!=='supported' || project.codexNameLink ||
      project.pendingCodexRegistration!==source.context.owner ||
      typeof project.name!=='string' || !project.name.trim() || project.name.length>140) return;
  const verify = () => {
    source.guard();
    if (!store.state.projects.includes(project)) throw Error('프로젝트 등록 상태가 바뀌었습니다. 목록에서 다시 선택해 주세요.');
  };
  verify();
  let row = source.matches.get(project.id);
  if (!row) {
    if (source.remote.some(candidate=>rootMatches(project,candidate)) ||
        source.runtime.projectNameUnsupported?.has('create')) return;
    row = await createRemoteProject(source,project,project.name);
  }
  verify();
  if (!row || typeof row.id!=='string' || !row.id || row.id.length>300 ||
      typeof row.name!=='string' || !row.name.trim() || row.name.length>140) return;
  if (project.codexNameLink) return project.codexNameLink.id===row.id ? row : undefined;
  const pending = project.pendingCodexRegistration;
  const link = {owner:source.context.owner,id:row.id,name:row.name};
  project.codexNameLink = link;
  delete project.pendingCodexRegistration;
  try { await store.save({beforePublish:verify}); }
  catch(error) {
    if (project.codexNameLink===link) {
      delete project.codexNameLink;
      if (pending) project.pendingCodexRegistration=pending;
    }
    throw error;
  }
  verify();
  source.matches.set(project.id,row);
  return row;
}

async function shareNewProject(store, runtime, project) {
  if (!runtime || !(runtime.options?.canRegisterProject?.() ?? runtime.controller?.status?.authenticated) ||
      project.codexNameLink || project.pendingCodexRegistration || project.name.length>140) return;
  const {owner,revision,epoch} = runtime.context();
  runtime.guard(owner,revision,epoch);
  project.pendingCodexRegistration = owner;
  try { await store.save({beforePublish:()=>runtime.guard(owner,revision,epoch)}); }
  catch(error) {
    if (project.pendingCodexRegistration===owner) delete project.pendingCodexRegistration;
    throw error;
  }
  // The local card is already saved. Finish the remote registration without
  // holding the project creation UI while the account reconnects.
  if (runtime.controller?.status?.authenticated) {
    void catalog(store,()=>runtime).then(source=>registerProject(store,source,project)).catch(()=>{});
  }
}

function nameStatus(project,source) {
  if (!source) return project.pendingCodexName?'queued':'offline';
  if (project.codexNameLink && project.codexNameLink.owner!==source.context.owner)return 'differentAccount';
  if (project.pendingCodexName && project.pendingCodexName.owner!==source.context.owner)return 'differentAccount';
  if (project.pendingCodexRegistration && project.pendingCodexRegistration!==source.context.owner)return 'differentAccount';
  if (source.status!=='supported') return source.status;
  if (source.matches.has(project.id)) {
    const row=source.matches.get(project.id),pending=project.pendingCodexName;
    if(source.runtime.projectNameUnsupported?.has('update'))return 'unsupported';
    if(row.name?.length>140)return 'longName';
    if(pending && pending.id!==row.id)return 'differentAccount';
    if(pending && row.name!==pending.before && row.name!==pending.name)return 'conflict';
    return 'linked';
  }
  return source.remote.some(row=>rootMatches(project,row)) ? 'ambiguous' : source.runtime.projectNameUnsupported?.has('create') ? 'unsupported' : 'local';
}

async function renameProject(store,getRuntime,project,name) {
  const source=await catalog(store,getRuntime);
  const status=nameStatus(project,source);
  if (status==='unavailable') throw Error('Codex 프로젝트 목록을 읽지 못했습니다. 이름을 저장하려면 다시 시도해 주세요.');
  if (status==='offline' || status==='queued') {
    const last=project.codexNameLink;
    if(last)return {pending:{owner:last.owner,id:last.id,before:last.name,name}};
    return;
  }
  if (status==='ambiguous' || status==='unsupported') return;
  if (status==='differentAccount')throw Error('이름 변경을 보관한 원래 Codex 계정으로 연결해 주세요.');
  source.guard();
  if(store.project(project.id)!==project)throw Error('프로젝트 등록 상태가 바뀌었습니다. 목록에서 다시 선택해 주세요.');
  if (status==='local') {
    const row=await createRemoteProject(source,project,name);
    if (!row) return;
    if(row.name!==name)await source.runtime.client.request('project/update',{projectId:row.id,name});
    source.guard();return {link:{owner:source.context.owner,id:row.id,name}};
  } else {
    const row=source.matches.get(project.id);
    if(row.name!==name){
      try{await source.runtime.client.request('project/update',{projectId:row.id,name});}
      catch(error){if(error.rpcCode!==-32601)throw error;(source.runtime.projectNameUnsupported??=new Set()).add('update');return;}
    }
    source.guard();return {link:{owner:source.context.owner,id:row.id,name}};
  }
}

async function incomingNames(store, source) {
  if (!source) return [];
  for (const project of store.state.projects.filter(project=>project.pendingCodexRegistration===source.context.owner)) {
    try { await registerProject(store, source, project); }
    catch { source.guard(); }
  }
  const changed=[];
  try {
    for (const [id, row] of source.matches) {
      if (typeof row.name !== 'string' || !row.name.trim() || row.name.length > 140) continue;
      const project=store.project(id), pending=project.pendingCodexName;
      const status=nameStatus(project,source);
      if(status==='differentAccount' || status==='conflict' || status==='unsupported')continue;
      let name=row.name;
      if(pending && pending.name!==name) {
        source.guard();
        await source.runtime.client.request('project/update',{projectId:row.id,name:pending.name});
        source.guard();
        name=pending.name;
      }
      const link=project.codexNameLink;
      if(!pending && link?.owner===source.context.owner && link.id===row.id && link.name===name && project.name===name)continue;
      if(project.name!==name){
        let details;
        try{details=await readDetails(store,id);}catch{continue;}
        source.guard();
        if(details.kickoff && details.kickoff.name!==name)await updateDetails(store,id,details.revision,{action:'display-name',name});
      }
      source.guard();
      changed.push({project,name:project.name,link,pending});
      project.name=name;
      project.codexNameLink={owner:source.context.owner,id:row.id,name};
      delete project.pendingCodexName;
    }
    if(changed.length)await store.save();
  } catch(error) {
    for(const saved of changed){
      saved.project.name=saved.name;
      if(saved.link)saved.project.codexNameLink=saved.link;else delete saved.project.codexNameLink;
      if(saved.pending)saved.project.pendingCodexName=saved.pending;else delete saved.project.pendingCodexName;
    }
    throw error;
  }
  source.guard();
  return changed.filter(({project,name})=>project.name!==name)
    .map(({project})=>({id:project.id,name:project.name}));
}

async function pushMove(source, order, id) {
  if (!source?.matches.has(id)) return;
  const selected = source.matches.get(id);
  const next = order.filter(i => source.matches.has(i)).map(i => source.matches.get(i).id);
  const known = new Set(next);
  const prior = source.remote.filter(row => known.has(row.id)).map(row => row.id);
  if (next.every((key, i) => key === prior[i])) return;
  let before = next[next.indexOf(selected.id) + 1];
  if (!before) {
    const preceding = next[next.length - 2];
    const others = source.remote.filter(row => row.id !== selected.id);
    before = others[others.findIndex(row => row.id === preceding) + 1]?.id;
  }
  source.guard();
  await source.runtime.client.request('project/move', {projectId:selected.id, beforeProjectId:before || null});
  source.guard();
}

module.exports = {orderedIds, retainRestorablePositions, withRemoteOrder, matchProjects, catalog, nameStatus, renameProject, incomingNames, pushMove, projectForNewThread, shareNewProject};
